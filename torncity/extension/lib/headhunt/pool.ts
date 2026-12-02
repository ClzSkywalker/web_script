// 挖人域 · 人池与运行记录（技术文档 §2.3 / §3）
// 池子 = 事实表：按 playerId 存原始事实，逐字段带时点；筛选永远本地重算。
import { DB } from '../core/db';
import { clearEmployeeCache } from './api';
import type { PoolRow, RunRow } from './types';

const DAY = 86_400_000;

/**
 * 字段级过期（§6.1）：只剩 WS 7 天、名单 7 天。
 * profile 的 24h 复用取消了 —— 日均 Xan / 连续活跃是「判断用」，设了条件就本轮现取（D17）。
 */
export const TTL = { ws: 7 * DAY, list: 7 * DAY };

export type PoolPatch = Partial<PoolRow> & { playerId: number };

function blank(playerId: number, name: string): PoolRow {
  const now = Date.now();
  return {
    playerId, name,
    companyId: null, companyName: null, rating: null, position: null,
    tenureDaysAtFetch: null, jobKind: null, jobName: null, listAt: 0,
    ws: null, wsAt: 0, age: null, xantaken: null, activestreak: null, profileAt: null,
    icons: null, lastActiveTs: null,
    lastStat: null, createdAt: now, updatedAt: now,
  };
}

export const Pool = {
  async get(playerId: number): Promise<PoolRow | undefined> {
    try { return await DB.get<PoolRow>('headhunt_player', playerId); } catch { return undefined; }
  },

  async getMany(ids: number[]): Promise<Map<number, PoolRow>> {
    const out = new Map<number, PoolRow>();
    if (!ids.length) return out;
    try {
      const rows = await DB.getMany<PoolRow>('headhunt_player', ids);
      for (const [k, v] of rows) out.set(Number(k), v);
    } catch { /* 池子读失败当空池：只是多花请求，不崩页 */ }
    return out;
  },

  async all(): Promise<PoolRow[]> {
    try { return await DB.getAll<PoolRow>('headhunt_player'); } catch { return []; }
  },

  /** 增量合并：只覆盖本次拿到的字段（不整行替换，避免抹掉别的阶段的结果） */
  async upsert(patch: PoolPatch): Promise<PoolRow> {
    const prev = (await this.get(patch.playerId)) ?? blank(patch.playerId, patch.name ?? '');
    const next: PoolRow = { ...prev, ...patch, updatedAt: Date.now() };
    if (!next.createdAt) next.createdAt = Date.now();
    try { await DB.put('headhunt_player', next); } catch { /* 写失败不影响本次结果 */ }
    return next;
  },

  /** 记「最近一次给此人发消息」的时刻（来自官方日志 Message send；0 请求的本地事实） */
  async setStat(playerId: number, stat: 'ok' | 'fail'): Promise<void> {
    const row = await this.get(playerId);
    if (!row) return;
    try { await DB.put('headhunt_player', { ...row, lastStat: stat, updatedAt: Date.now() }); } catch { /* ignore */ }
  },

  async stats(): Promise<{ people: number; companies: number }> {
    const rows = await this.all();
    const companies = new Set<number>();
    for (const r of rows) if (r.companyId) companies.add(r.companyId);
    return { people: rows.length, companies: companies.size };
  },

  /** 清池：同时清相关名单缓存（否则会出现「名单 15 人、池里 9 人」的错位） */
  async clearAll(): Promise<void> {
    const keys = await DB.getAllKeys('headhunt_player');
    for (const k of keys) await DB.remove('headhunt_player', k);
    await clearEmployeeCache();
  },

  async clearByCompany(companyId: number): Promise<void> {
    try {
      const rows = await DB.getAllByIndex<PoolRow>('headhunt_player', 'by_company', companyId);
      for (const r of rows) await DB.remove('headhunt_player', r.playerId);
    } catch { /* ignore */ }
    await clearEmployeeCache(companyId);
  },

  /** 清理超龄行（list/ws 都过期且没有活跃数据可用的） */
  async sweep(maxAgeMs = 90 * DAY): Promise<number> {
    const now = Date.now();
    const rows = await this.all();
    let removed = 0;
    for (const r of rows) {
      const newest = Math.max(r.wsAt || 0, r.listAt || 0, r.profileAt || 0, r.updatedAt || 0);
      if (now - newest > maxAgeMs) {
        try { await DB.remove('headhunt_player', r.playerId); removed++; } catch { /* 单行删失败不影响其它行 */ }
      }
    }
    return removed;
  },

  wsFresh(row: PoolRow, now = Date.now()): boolean { return row.ws != null && now - row.wsAt < TTL.ws; },
  listFresh(row: PoolRow, now = Date.now()): boolean { return now - row.listAt < TTL.list; },
};

export const RUNS_KEEP = 20;

export const Runs = {
  async save(run: RunRow): Promise<void> {
    try {
      await DB.put('headhunt_run', run);
      await this.trim();
    } catch { /* ignore */ }
  },

  async list(limit = RUNS_KEEP): Promise<RunRow[]> {
    try {
      const rows = await DB.getAll<RunRow>('headhunt_run');
      return rows.sort((a, b) => b.ts - a.ts).slice(0, limit);
    } catch { return []; }
  },

  async trim(keep = RUNS_KEEP): Promise<void> {
    try {
      const rows = await DB.getAll<RunRow>('headhunt_run');
      if (rows.length <= keep) return;
      rows.sort((a, b) => b.ts - a.ts).slice(keep).forEach((r) => { void DB.remove('headhunt_run', r.id); });
    } catch { /* ignore */ }
  },
};
