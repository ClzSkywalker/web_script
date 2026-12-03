// 行业分析域 · 静态资料句柄（catalog：39 类的成本/默认人数/岗位/特殊能力）
// 唯一碰"扩展包内本地文件"的文件（fetch 白名单加入 eslint.config.mjs，理由同 lib/catalog/loader.ts：
// 读 public/data/catalog/*.json 是本地资源，不是网络请求面）。
// 装载一次常驻内存；失败不抛，调用方降级（F5/F7 显示"静态资料缺失"）。
import { logger } from '../core/log';
import type { IndustryType } from './types';

const log = logger('industry-catalog');
const DIR = 'data/catalog';
const FILE = 'company-types.json';

interface CatalogDoc {
  schema: number;
  generatedAt: string;
  source: string;
  types: Record<string, IndustryType>;
  meta?: { count?: number; note?: string };
}

export interface IndustryCatalog {
  list: IndustryType[];
  byId: Map<number, IndustryType>;
  generatedAt: string;
  source: string;
  /** 有岗位表的类型数（wiki 模式为 0，提示用户跑 --api 生成） */
  withPositions: number;
}

let cached: IndustryCatalog | null = null;
let pending: Promise<IndustryCatalog | null> | null = null;

function fileUrl(): string | null {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  if (runtime?.getURL) return runtime.getURL(`${DIR}/${FILE}`);
  // 本地预览（有 window）用绝对路径；Node / 单测没有可解析的基线 URL，直接判「无资料」——
  // 否则 fetch('/data/...') 每次都抛 TypeError 并打一条 warn，把测试输出染红（审核 B6）
  if (typeof window === 'undefined') return null;
  return `/${DIR}/${FILE}`;
}

/** 装载静态资料（幂等）。失败返回 null，不抛。 */
export function loadIndustryCatalog(): Promise<IndustryCatalog | null> {
  if (cached) return Promise.resolve(cached);
  const url = fileUrl();
  if (!url) return Promise.resolve(null);
  pending ??= (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = (await res.json()) as CatalogDoc;
      const list = Object.values(doc.types ?? {})
        .map((t) => ({
          ...t,
          positions: Array.isArray(t.positions) ? t.positions : [],
          specials: Array.isArray(t.specials) ? t.specials : [],
        }))
        .sort((a, b) => a.cost - b.cost || a.id - b.id);
      const byId = new Map(list.map((t) => [t.id, t]));
      cached = {
        list,
        byId,
        generatedAt: doc.generatedAt ?? '',
        source: doc.source ?? '',
        withPositions: list.filter((t) => t.positions.length > 0).length,
      };
      log.info(`catalog 装载 ${list.length} 类，含岗位 ${cached.withPositions} 类`);
      return cached;
    } catch (err) {
      log.warn('catalog 装载失败，F5/F7 将降级', err);
      return null;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

export function industryCatalog(): IndustryCatalog | null {
  return cached;
}

export function industryType(id: number): IndustryType | null {
  return cached?.byId.get(id) ?? null;
}

export function industryTypes(): IndustryType[] {
  return cached?.list ?? [];
}
