// 日均 Xan 补拉（技术设计 §6.3）：员工 ID 列表 → 过滤当日已缓存 → 1200ms 串行排队 → 写 xan_cache
// 数据源：v1 /user/{id}/?selections=profile,personalstats（1 次拿 age + xantaken；age 对他人档案可用）
// 公式：日均 = xantaken / age（age = 账号天数）；阈值红 >2 / 黄 >1 来自设置
// 与旧 js/modules/xan.js 行为等价（todayKey 改从 lib/utils/date 导入）
import { API, type TornJson } from '../core/api';
import { DB } from '../core/db';
import { todayKey } from '../utils/date';
import { logger } from '../core/log';

const log = logger('xan');

export interface XanRec {
  player_id: number;
  xantaken: number;
  age: number;
  perDay: number | null;
  ts: number;
}

/** 日均计算（纯函数）：xantaken / age；age 无效返回 null */
export function calcPerDay(xantaken: unknown, age: unknown): number | null {
  const a = Number(age), x = Number(xantaken);
  if (!Number.isFinite(a) || a <= 0 || !Number.isFinite(x)) return null;
  return x / a;
}

/** v1 /user/{id} 响应 → XanRec（纯函数，可单测） */
export function parseXanRecord(id: number, j: TornJson): XanRec {
  const xantaken = Number(j.personalstats?.xantaken) || 0;
  const age = Number(j.age) || 0;
  return {
    player_id: id,
    xantaken,
    age,
    perDay: calcPerDay(xantaken, age),
    ts: Date.now(),
  };
}

export const Xan = {
  /** 拉取单个员工：v1 合并请求 → {player_id, xantaken, age, perDay, ts} */
  async fetchOne(id: number | string): Promise<XanRec> {
    const j = await API.raw('user', 'profile,personalstats', String(id));
    return parseXanRecord(Number(id), j);
  },

  /**
   * 批量后台补拉：当日已缓存的员工直接命中，其余按 1200ms 串行队列逐个拉取
   * @returns id → 缓存记录（含当日命中与本次新拉）
   */
  async backfill(
    ids: (number | string)[],
    opts: { onProgress?: (done: number, total: number, rec?: XanRec | null) => void } = {},
  ): Promise<Map<number, XanRec>> {
    const today = todayKey();
    const out = new Map<number, XanRec>();
    const todo: number[] = [];
    for (const raw of ids) {
      const n = Number(raw);
      if (!Number.isFinite(n)) continue;   // 无效 id（防御）：不产生请求、不写缓存
      let rec: XanRec | null = null;
      try { rec = (await DB.get<XanRec>('xan_cache', n)) ?? null; } catch (_) { /* 忽略缓存读失败 */ }
      if (rec && todayKey(new Date(rec.ts)) === today) out.set(n, rec);
      else todo.push(n);
    }
    const total = todo.length;
    let done = 0;
    opts.onProgress?.(done, total);
    for (const id of todo) {
      let rec: XanRec | null = null;
      try {
        rec = await this.fetchOne(id);
        await DB.put('xan_cache', rec);
      } catch (e) {
        log.warn('员工', id, '拉取失败：', (e as Error).message);
      }
      if (rec) out.set(id, rec);
      done++;
      opts.onProgress?.(done, total, rec);
    }
    return out;
  },
};
