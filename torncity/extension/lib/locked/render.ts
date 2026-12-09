// 锁定物品 · 详情卡视图模型（纯函数：类型无关的七区块装配，Node 可测）
//
// 物品消失后能确定的只有「它是什么类型」，不确定「这一件有什么特别」。所以展示分两层：
// L1 catalog 类型级信息（永远在）+ L2 锁定时实例快照（随锁走）。不为 23 类物品各写一套 UI
//（方案 §4.3）。区块有数据才出，顺序按 type 偏好。
import type { ItemInfo } from '../catalog/types';
import type { LockedItem, LockSnapshot } from './model';

export type LockStatus = 'stock' | 'missing' | 'unknown';

export interface DisplayRow { k: string; v: string; hint?: string; }
export interface DisplaySection { title: string; rows: DisplayRow[]; }

export interface LockDisplay {
  key: string;
  name: string;
  image: string | null;
  scopeLabel: string;
  status: LockStatus;
  statusLabel: string;
  summary: string;
  sections: DisplaySection[];
}

const FIELD_ZH: Record<string, string> = {
  damage: 'Damage 伤害', accuracy: 'Accuracy 命中', armor: 'Armor 护甲',
  quality: 'Quality 品质', effect: 'Effect 效果', rarity: 'Rarity 稀有度',
  sell: '回收价', circulation: '流通量', value: '物品价值',
};

export function fieldLabel(k: string): string {
  return FIELD_ZH[k.toLowerCase()] ?? k;
}

export function fmtNum(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 三态：从未扫描 / 最后一次全量校验见过 / 全量校验时没见到（方案 §4.2，文案不说「已消失」） */
export function statusOf(row: LockedItem, now: number, lastScanAt: number): LockStatus {
  if (lastScanAt <= 0 || row.lastSeenAt <= 0) return 'unknown';
  return row.lastSeenAt >= lastScanAt ? 'stock' : 'missing';
}

export const STATUS_LABEL: Record<LockStatus, string> = {
  stock: '在库',
  missing: '未在库存见到',
  unknown: '未校验',
};

function section(title: string, rows: DisplayRow[]): DisplaySection | null {
  return rows.length ? { title, rows } : null;
}

function numberRows(snap: LockSnapshot | undefined, item: ItemInfo | null): DisplayRow[] {
  const base = item?.details?.baseStats;
  const stats = snap?.stats ?? {};
  const order = item?.details?.kind === 'armor'
    ? (['armor', 'damage', 'accuracy'] as const)
    : (['damage', 'accuracy', 'armor'] as const);
  const rows: DisplayRow[] = [];
  for (const key of order) {
    const v = stats[key];
    if (typeof v !== 'number') continue;
    const b = base?.[key];
    const hint = typeof b === 'number' && b !== 0 ? `基础 ${b}` : undefined;
    rows.push({ k: fieldLabel(key), v: String(v), hint });
  }
  if (snap?.rarity) rows.push({ k: fieldLabel('rarity'), v: snap.rarity });
  if (typeof snap?.value === 'number') rows.push({ k: fieldLabel('value'), v: `$${fmtNum(snap.value)}` });
  if (snap?.qty !== undefined && snap.qty !== null) rows.push({ k: '数量', v: String(snap.qty) });
  if (snap?.equipped) rows.push({ k: '装备中', v: '是' });
  return rows;
}

function catalogRows(item: ItemInfo | null): DisplayRow[] {
  if (!item) return [];
  const rows: DisplayRow[] = [];
  if (item.type) rows.push({ k: '类型', v: item.type });
  if (item.subType) rows.push({ k: '子类型', v: item.subType });
  if (item.category) rows.push({ k: '分类', v: item.category });
  rows.push({ k: '可交易', v: item.tradable ? '是' : '否' });
  if (item.sellPrice !== null) rows.push({ k: '官方回收价', v: `$${fmtNum(item.sellPrice)}` });
  if (item.requirement) rows.push({ k: '使用门槛', v: String(item.requirement) });
  return rows;
}

function detailRows(item: ItemInfo | null): DisplayRow[] {
  if (!item) return [];
  const rows: DisplayRow[] = [];
  if (item.effect) rows.push({ k: fieldLabel('effect'), v: item.effect });
  const d = item.details;
  if (d?.kind === 'weapon') {
    if (d.stealth !== null) rows.push({ k: '隐蔽等级', v: String(d.stealth) });
    if (d.ammo) rows.push({ k: '弹药', v: `${d.ammo.name} · ${d.ammo.rounds} 发 · 射速 ${d.ammo.rofMin}–${d.ammo.rofMax}` });
    if (d.mods.length) rows.push({ k: '改装位', v: `${d.mods.length} 个` });
  }
  return rows;
}

export function displayOf(row: LockedItem, item: ItemInfo | null, now = Date.now(), lastScanAt = 0): LockDisplay {
  const snap = row.snapshot;
  const status = statusOf(row, now, lastScanAt);
  const blocks = [
    section('身份', catalogRows(item)),
    section('数值 · 基线 vs 实例', numberRows(snap, item)),
    section('覆盖率', item?.details?.kind === 'armor'
      ? item.details.coverage.map((c) => ({ k: c.name, v: `${c.value}%` })) : []),
    section('效果', detailRows(item)),
    section('锁定时抓到的其他属性', snap?.attrs?.map((a) => ({
      k: fieldLabel(a.k), v: a.v, hint: a.from === 'detail' ? '详情面板' : '物品行',
    })) ?? []),
    section('加成', snap?.bonuses?.map((b) => ({ k: b.name, v: b.desc ?? '—' })) ?? []),
  ].filter((b): b is DisplaySection => b !== null);
  if (!blocks.length) {
    blocks.push({ title: '快照', rows: [{ k: '仅记录身份', v: snap?.rawText ?? '锁定前点开物品详情可捕获属性' }] });
  }
  if (item?.description) blocks.push({ title: '描述', rows: [{ k: '官方描述', v: item.description }] });
  if (snap?.rawText && snap.source === 'identity' && blocks.every((b) => b.title !== '快照')) {
    blocks.push({ title: '快照', rows: [{ k: '行内原文', v: snap.rawText }] });
  }
  return {
    key: row.key,
    name: item?.name ?? row.name,
    image: item?.image ?? snap?.image ?? null,
    scopeLabel: row.scope === 'instance' ? `实例锁 · #${row.instanceId ?? row.key}` : `整类锁 · #${row.itemId}`,
    status,
    statusLabel: STATUS_LABEL[status],
    summary: summarize(row, item),
    sections: blocks,
  };
}

/** 列表页一行摘要：整类锁讲类型，实例锁讲属性，什么都没有就讲身份 */
export function summarize(row: LockedItem, item: ItemInfo | null): string {
  if (row.scope === 'type') {
    const bits: string[] = [item?.type ?? '未知类型'];
    if (item?.effect) bits.push(item.effect.slice(0, 40));
    else if (item?.subType) bits.push(item.subType);
    return bits.join(' · ');
  }
  const snap = row.snapshot;
  if (!snap || snap.source === 'identity') return '仅记录身份';
  const parts: string[] = [];
  for (const key of ['damage', 'accuracy', 'armor'] as const) {
    const v = snap.stats?.[key];
    if (typeof v === 'number') parts.push(`${key} ${v}`);
  }
  if (snap.bonuses?.length) parts.push(snap.bonuses.slice(0, 2).map((b) => b.name).join(' / '));
  if (!parts.length && snap.attrs?.length) parts.push(snap.attrs.slice(0, 2).map((a) => `${a.k} ${a.v}`.trim()).join(' / '));
  return parts.join(' · ') || '仅记录身份';
}
