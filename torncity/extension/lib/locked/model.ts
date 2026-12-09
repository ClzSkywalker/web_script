// 锁定物品 · 纯模型（Node 可测：禁 DOM / chrome / network）—— 方案 docs/锁定物品/方案.md §1
//
// 双粒度：实例锁（某一件武器/防具）+ 整类锁（某一类物品）。
// 主键自持，不复用 Torn 的 data-rowkey：rowkey 是它 React 列表的内部键（u15710021271 / g732f9356），
// 组成规则随时可能变；armoryid 是业务 ID（探针实测个人库存也有，见方案 §3.3）。
//
// 命名口径：'u:<armoryid>' / 't:<itemId>'，解析失败一律当脏数据丢弃，不猜。

/** 锁的粒度 */
export type LockScope = 'instance' | 'type';

/** 快照里的数值三项——与官方 ItemMarketListingItemStats 同名（方案 §4.3.1） */
export interface LockSnapshotStats {
  damage?: number;
  accuracy?: number;
  armor?: number;
}

/** 一条加成（从行内 title 的 `<b>Warlord</b><br/>15% increased respect…` 拆出来） */
export interface LockSnapshotBonus {
  name: string;
  desc?: string;
}

/** 稀有度：Torn 用 glow-yellow / glow-orange / glow-red 三档，无 glow = 普通 */
export type LockRarity = 'yellow' | 'orange' | 'red';

/** 锁定瞬间拍下的属性。抓取时机只有一次（方案 §4.4），物品没了以后补不了 */
export interface LockSnapshot {
  itemId: number;
  name: string;
  image?: string;
  instanceId?: number | null;
  type?: string;
  subType?: string;
  stats?: LockSnapshotStats;
  bonuses?: LockSnapshotBonus[];
  rarity?: LockRarity;
  /** .tt-item-price 的 $ 数：物品价值，不是市场价 */
  value?: number;
  equipped?: boolean;
  qty?: number;
  /** 未识别字段的兜底（将来新增类型用） */
  attrs?: { k: string; v: string; from: 'row' | 'detail' }[];
  rawText?: string;
  source: 'row' | 'detail' | 'identity';
  capturedAt: number;
}

/** locked_items 的一行 */
export interface LockedItem {
  /** 主键：'u:<armoryid>' | 't:<itemId>' */
  key: string;
  scope: LockScope;
  itemId: number;
  instanceId: number | null;
  name: string;
  note?: string;
  snapshot?: LockSnapshot;
  lockedAt: number;
  updated: number;
  /** 最近一次在库存里见到它的时刻（方案 §4.2 三态判定用） */
  lastSeenAt: number;
}

/** 回收站一条（手动删除后可恢复；只存本机，不进备份） */
export interface LockTrashEntry {
  key: string;
  scope: LockScope;
  itemId: number;
  instanceId: number | null;
  name: string;
  removedAt: number;
  reason: 'manual' | 'restore-overflow';
  snapshot?: LockSnapshot;
}

export const INSTANCE_PREFIX = 'u:';
export const TYPE_PREFIX = 't:';
/** 回收站上限：超过就丢最旧的（方案 §4.5） */
export const TRASH_LIMIT = 30;

export function instanceKey(armoryId: number): string {
  return `${INSTANCE_PREFIX}${armoryId}`;
}

export function typeKey(itemId: number): string {
  return `${TYPE_PREFIX}${itemId}`;
}

/** 解析主键；非本模块格式返回 null（备份/配置包可能夹带脏行） */
export function parseLockKey(key: unknown): { scope: LockScope; id: number } | null {
  if (typeof key !== 'string') return null;
  if (key.startsWith(INSTANCE_PREFIX)) {
    const n = Number(key.slice(INSTANCE_PREFIX.length));
    return Number.isSafeInteger(n) && n > 0 ? { scope: 'instance', id: n } : null;
  }
  if (key.startsWith(TYPE_PREFIX)) {
    const n = Number(key.slice(TYPE_PREFIX.length));
    return Number.isSafeInteger(n) && n > 0 ? { scope: 'type', id: n } : null;
  }
  return null;
}

/** 一行 DOM 的身份（内容脚本与单测共用） */
export interface RowIdentity {
  itemId: number;
  /** 实例号；可堆叠物品为 null（方案 §1.1：有 armoryid 才能建实例锁） */
  instanceId: number | null;
}

/** 拦截判定用的两个集合 */
export interface LockedSets {
  instances: Set<number>;
  types: Set<number>;
}

export function lockedSetsOf(rows: readonly Pick<LockedItem, 'key' | 'scope' | 'instanceId' | 'itemId'>[]): LockedSets {
  const instances = new Set<number>();
  const types = new Set<number>();
  for (const row of rows) {
    const parsed = parseLockKey(row.key);
    if (!parsed) continue;
    if (parsed.scope === 'instance') {
      const id = row.instanceId ?? parsed.id;
      if (Number.isSafeInteger(id)) instances.add(id);
    } else {
      types.add(row.itemId);
    }
  }
  return { instances, types };
}

/** 这一行要不要拦：实例命中 或 整类命中。instanceId 为空时可堆叠物品只能被整类锁命中 */
export function isRowLocked(sets: LockedSets, row: RowIdentity): boolean {
  if (row.instanceId !== null && sets.instances.has(row.instanceId)) return true;
  return sets.types.has(row.itemId);
}

/** 一行的实际锁定粒度与主键——解锁必须删「命中的那把锁」，不能按行的形态猜。
 *  反例（2026-12-09 审查）：行带实例号但库里只有整类锁时，isRowLocked 因 types 命中显示「已锁」，
 *  若按行形态算出实例 key，SW removeLocked 删不到锁仍回 ok，本地却删了 types → 显示已解锁、守卫失效、库里锁还在。
 *  优先级与 isRowLocked 一致：实例锁优先，其次整类锁；都没命中返回 null（无可解锁目标）。 */
export function matchedLockOf(sets: LockedSets, row: RowIdentity): { scope: LockScope; key: string } | null {
  if (row.instanceId !== null && sets.instances.has(row.instanceId)) {
    return { scope: 'instance', key: instanceKey(row.instanceId) };
  }
  if (sets.types.has(row.itemId)) {
    return { scope: 'type', key: typeKey(row.itemId) };
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toPositiveInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function snapshotOf(raw: unknown, itemId: number, name: string): LockSnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const statsRaw = isRecord(raw.stats) ? raw.stats : null;
  const stats: LockSnapshotStats | undefined = statsRaw
    ? {
      damage: typeof statsRaw.damage === 'number' ? statsRaw.damage : undefined,
      accuracy: typeof statsRaw.accuracy === 'number' ? statsRaw.accuracy : undefined,
      armor: typeof statsRaw.armor === 'number' ? statsRaw.armor : undefined,
    }
    : undefined;
  const bonuses = Array.isArray(raw.bonuses)
    ? raw.bonuses.filter(isRecord).map((b) => ({ name: String(b.name ?? ''), desc: str(b.desc) })).filter((b) => b.name)
    : undefined;
  const rarity = raw.rarity === 'yellow' || raw.rarity === 'orange' || raw.rarity === 'red' ? raw.rarity : undefined;
  const source = raw.source === 'row' || raw.source === 'detail' ? raw.source : 'identity';
  return {
    itemId: toPositiveInt(raw.itemId) ?? itemId,
    name: str(raw.name) ?? name,
    image: str(raw.image),
    instanceId: toPositiveInt(raw.instanceId),
    type: str(raw.type),
    subType: str(raw.subType),
    stats: stats && (stats.damage !== undefined || stats.accuracy !== undefined || stats.armor !== undefined) ? stats : undefined,
    bonuses: bonuses?.length ? bonuses : undefined,
    rarity,
    value: typeof raw.value === 'number' && Number.isFinite(raw.value) ? raw.value : undefined,
    equipped: typeof raw.equipped === 'boolean' ? raw.equipped : undefined,
    qty: typeof raw.qty === 'number' && Number.isFinite(raw.qty) ? raw.qty : undefined,
    rawText: str(raw.rawText),
    source,
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : 0,
  };
}

/** 内容脚本送来的快照同样要过防御：消息通道是 any，脏字段不能进库 */
export function normalizeSnapshot(raw: unknown, itemId: number, name: string): LockSnapshot | undefined {
  return snapshotOf(raw, itemId, name);
}

/**
 * 把外部来的行（备份文件 / 配置包 / 内容脚本消息）规整成 LockedItem；不合法返回 null。
 * 备份导入是「整行覆盖」，脏行直接丢，别让它把库写坏。
 */
export function normalizeLockedItem(raw: unknown): LockedItem | null {
  if (!isRecord(raw)) return null;
  const parsed = parseLockKey(raw.key);
  if (!parsed) return null;
  const itemId = toPositiveInt(raw.itemId);
  if (itemId === null) return null;
  const name = str(raw.name) ?? `#${itemId}`;
  const now = Date.now();
  const instanceId = parsed.scope === 'instance' ? (toPositiveInt(raw.instanceId) ?? parsed.id) : null;
  return {
    key: String(raw.key),
    scope: parsed.scope,
    itemId,
    instanceId,
    name,
    note: str(raw.note),
    snapshot: snapshotOf(raw.snapshot, itemId, name),
    lockedAt: typeof raw.lockedAt === 'number' ? raw.lockedAt : now,
    updated: typeof raw.updated === 'number' ? raw.updated : now,
    lastSeenAt: typeof raw.lastSeenAt === 'number' ? raw.lastSeenAt : 0,
  };
}

/** 回收站入栈：新的在前，超过上限丢最旧的 */
export function pushTrash(list: readonly LockTrashEntry[], entry: LockTrashEntry, limit = TRASH_LIMIT): LockTrashEntry[] {
  const next = [entry, ...list];
  return next.length > limit ? next.slice(0, limit) : next;
}

/** 从一行锁生成回收站条目（删除时用） */
export function trashEntryOf(row: LockedItem, reason: LockTrashEntry['reason'], now = Date.now()): LockTrashEntry {
  return {
    key: row.key,
    scope: row.scope,
    itemId: row.itemId,
    instanceId: row.instanceId,
    name: row.name,
    removedAt: now,
    reason,
    snapshot: row.snapshot,
  };
}

/** 列表展示排序：先实例后整类，同组按名字（稳定、与入库顺序无关） */
export function compareLocked(a: LockedItem, b: LockedItem): number {
  if (a.scope !== b.scope) return a.scope === 'instance' ? -1 : 1;
  const byName = a.name.localeCompare(b.name);
  return byName !== 0 ? byName : a.key.localeCompare(b.key);
}
