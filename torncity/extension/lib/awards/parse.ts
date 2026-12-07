// 荣誉奖项域 · API 响应解析（纯函数层：防御性归一化，vitest 直测）
// 契约依据 docs/torn-openapi.json 快照 + 需求文档 §2.2；运行时以 API 实际返回为准（F1 实测后校准）。
import type { AwardDetail, RawRosterEntry } from './types';

const toNum = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const toProg = (v: unknown): AwardDetail['prog'] => {
  if (v == null || typeof v !== 'object') return null;
  const current = toNum((v as Record<string, unknown>).current);
  const target = toNum((v as Record<string, unknown>).target);
  if (current == null || target == null || target <= 0) return null;
  return { current, target };
};

/** cat=all 清单：{ honors: [{id, timestamp}] } / { medals: [...]}（v2 偶有 data 包裹形态，兼容） */
export function parseRoster(json: unknown): RawRosterEntry[] {
  const root = json as Record<string, unknown> | null;
  const arr =
    (root?.honors as unknown[] | undefined) ??
    (root?.medals as unknown[] | undefined) ??
    ((root?.data as Record<string, unknown> | undefined)?.honors as unknown[] | undefined) ??
    ((root?.data as Record<string, unknown> | undefined)?.medals as unknown[] | undefined) ??
    [];
  if (!Array.isArray(arr)) return [];
  const out: RawRosterEntry[] = [];
  for (const row of arr) {
    const r = row as Record<string, unknown>;
    const id = toNum(r?.id);
    const ts = toNum(r?.timestamp);
    if (id == null || ts == null) continue;
    out.push({ id, ts });
  }
  return out;
}

/** 荣誉逐类别 detailed：含 is_unlocked / is_tracked / timestamp / progress（需求 §2.2） */
export function parseHonorsDetailed(json: unknown): AwardDetail[] {
  const root = json as Record<string, unknown> | null;
  const arr =
    (root?.honors as unknown[] | undefined) ??
    ((root?.data as Record<string, unknown> | undefined)?.honors as unknown[] | undefined) ??
    [];
  if (!Array.isArray(arr)) return [];
  const out: AwardDetail[] = [];
  for (const row of arr) {
    const r = row as Record<string, unknown>;
    const id = toNum(r?.id);
    if (id == null) continue;
    out.push({
      id,
      unlocked: r?.is_unlocked === true,
      ts: r?.is_unlocked === true ? toNum(r?.timestamp) : null,
      tracked: typeof r?.is_tracked === 'boolean' ? r.is_tracked : null,
      prog: r?.is_unlocked === true ? null : toProg(r?.progress),
    });
  }
  return out;
}

/** 奖章逐类别 detailed：无 is_tracked 字段（需求 §2.4 矩阵） */
export function parseMedalsDetailed(json: unknown): AwardDetail[] {
  const root = json as Record<string, unknown> | null;
  const arr =
    (root?.medals as unknown[] | undefined) ??
    ((root?.data as Record<string, unknown> | undefined)?.medals as unknown[] | undefined) ??
    [];
  if (!Array.isArray(arr)) return [];
  const out: AwardDetail[] = [];
  for (const row of arr) {
    const r = row as Record<string, unknown>;
    const id = toNum(r?.id);
    if (id == null) continue;
    out.push({
      id,
      unlocked: r?.is_unlocked === true,
      ts: r?.is_unlocked === true ? toNum(r?.timestamp) : null,
      tracked: null,
      prog: r?.is_unlocked === true ? null : toProg(r?.progress),
    });
  }
  return out;
}
