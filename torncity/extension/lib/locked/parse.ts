// 锁定物品 · HTML / 载荷解析（纯函数：Node 可测，零 DOM / 存储 / 网络）
//
// Torn 页面自己发的 tt-xhr 载荷里，分类列表是一整段 <li> HTML，详情是一段 JSON。
// 这里用「字符串扫描」而不是 DOMParser：同一份解析器既能吃载荷，也能吃 DOM 行的 outerHTML，
// 而且 vitest 的 node 环境不需要 jsdom（方案 §3.4 / §4.4）。
//
// 只认 data-* 语义锚点（data-item / data-armoryid / data-rowkey / data-action）与
// bonus-attachment-* 类名前缀，不依赖 Torn 的哈希 class；改版时补夹具即可回归。
import type { LockRarity, LockSnapshot, LockSnapshotBonus, LockSnapshotStats } from './model';

export interface ParsedRow {
  itemId: number;
  instanceId: number | null;
  rowKey: string | null;
  name: string;
  qty: number | null;
  equipped: boolean;
  /** 原始行片段（快照提取与诊断导出用，截到 12000 字符防恶意超长载荷） */
  raw: string;
}

export interface ParsedDetail {
  itemId: number | null;
  instanceId: number | null;
  name: string | null;
  type: string | null;
  subType: string | null;
  description: string | null;
  sell: string | null;
  value: number | null;
  circulation: string | null;
  rarity: LockRarity | undefined;
  bonuses: LockSnapshotBonus[];
}

export interface TtPayload {
  kind: 'category' | 'detail' | 'none';
  html?: string;
  detail?: ParsedDetail;
  /** 诊断用：页面原始请求地址与载荷长度 */
  url?: string;
  length?: number;
}

interface LiTag { closing: boolean; attrs: string; start: number; end: number; }

function positiveInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** 扫描 <li ...> / </li>，属性里的 '>' 不会误截断（title="…<br/>…" 很常见） */
function liTags(html: string): LiTag[] {
  const out: LiTag[] = [];
  for (let i = 0; i < html.length; i++) {
    if (html[i] !== '<') continue;
    const closing = html.startsWith('</li', i) && /[\s>]/.test(html[i + 4] ?? '');
    const opening = html.startsWith('<li', i) && /[\s>]/.test(html[i + 3] ?? '');
    if (!closing && !opening) continue;
    let j = i + 1;
    let quote = '';
    for (; j < html.length; j++) {
      const c = html[j];
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '>') { j++; break; }
    }
    out.push({ closing, attrs: html.slice(i + 1, j - 1), start: i, end: j });
    i = j - 1;
  }
  return out;
}

/** 属性名大小写不敏感：探针里 data-rowKey / data-rowkey 两种都出现过 */
function attrsOf(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const m of src.matchAll(re)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'").replace(/&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/gi, '&');
}

export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ' '));
}

/** 分类列表 HTML → 物品行；嵌套 <li>（加成、动作行）不当成物品行 */
export function parseRows(html: string): ParsedRow[] {
  if (typeof html !== 'string' || !html) return [];
  const rows: ParsedRow[] = [];
  let depth = 0;
  let start = -1;
  let openAttrs = '';
  for (const tag of liTags(html)) {
    if (tag.closing) {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          const row = rowFrom(openAttrs, html.slice(start, tag.end));
          if (row) rows.push(row);
          start = -1;
        }
      }
      continue;
    }
    if (depth === 0) { start = tag.start; openAttrs = tag.attrs; }
    depth++;
  }
  // 截断片段（探针抓的 HTML 可能被裁掉末尾 </li>）：仍应收下这一行
  if (depth > 0 && start >= 0) {
    const row = rowFrom(openAttrs, html.slice(start, start + 12000));
    if (row) rows.push(row);
  }
  return rows;
}

function rowFrom(attrsSrc: string, raw: string): ParsedRow | null {
  const a = attrsOf(attrsSrc);
  const itemId = positiveInt(a['data-item']);
  const rowKey = a['data-rowkey'] ?? null;
  // 动作行（Sell / Trash / Equip…）也是 li[data-item]，但带 data-action，必须排除（方案 §3.3 证据五）
  if (itemId === null || (!rowKey && !a['data-id']) || 'data-action' in a) return null;
  // 库存页：data-armoryid；卖货页（bigalgunshop / shops ...）：data-id 就是实例号，
  // 探针实测 <li data-id="22249718997" data-item="34"> + <input name="armoryID" value="22249718997">。
  const instanceId = positiveInt(a['data-armoryid'] ?? a['data-armory'] ?? a['data-id'])
    ?? positiveInt(/name=["']armoryID["']\s+value=["'](\d+)["']/i.exec(raw)?.[1])
    ?? (rowKey?.startsWith('u') ? positiveInt(rowKey.slice(1)) : null);
  const name = a['data-name']
    || /<img[^>]*\balt="([^"]+)"/i.exec(raw)?.[1]
    || /<span[^>]*\bclass=["'][^"']*\bname\b[^"']*["'][^>]*>([^<]+)</i.exec(raw)?.[1]
    || a['data-sort']?.replace(/^\d+\s+/, '')
    || '';
  return {
    itemId,
    instanceId,
    rowKey,
    name: decodeEntities(name).trim(),
    qty: positiveInt(a['data-qty']),
    equipped: a['data-equipped'] === 'true',
    raw: raw.slice(0, 12000),
  };
}

/** 行内加成：<i class="bonus-attachment-warlord" title="<b>Warlord</b><br/>…"> */
export function extractBonuses(html: string): LockSnapshotBonus[] {
  if (typeof html !== 'string' || !html) return [];
  const out: LockSnapshotBonus[] = [];
  for (const m of html.matchAll(/<i\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    const cls = a.class ?? '';
    if (!cls.includes('bonus-attachment-')) continue;
    if (cls.includes('bonus-attachment-item-') || cls.includes('blank-bonus')) continue;
    const title = a.title ?? '';
    if (!title) continue;
    const parts = decodeEntities(title)
      .split(/<br\s*\/?>|\n/i)
      .map((p) => stripTags(p).trim())
      .filter(Boolean);
    if (parts.length && !out.some((b) => b.name === parts[0])) {
      out.push({ name: parts[0], desc: parts.slice(1).join(' ') || undefined });
    }
  }
  return out;
}

function rarityOf(text: string): LockRarity | undefined {
  const cls = /glow-(yellow|orange|red)/i.exec(text)?.[1]
    ?? /(?:yellow|orange|red)[-_ ]rarity/i.exec(text)?.[0]?.split(/[-_ ]/)[0];
  const r = cls?.toLowerCase();
  return r === 'yellow' || r === 'orange' || r === 'red' ? r : undefined;
}

/** 数值：<i class="bonus-attachment-item-damage-bonus"></i><span>47.15</span>
 *  用 \w+ 通用匹配，防具的 armor 与将来新增的数值字段走同一段代码（方案 §4.4） */
function statsOf(html: string): LockSnapshotStats | undefined {
  const stats: LockSnapshotStats = {};
  for (const m of html.matchAll(/<i\b([^>]*)>\s*(?:<\/i>)?\s*<span[^>]*>\s*([\d][\d,.]*)\s*<\/span>/gi)) {
    const cls = attrsOf(m[1]).class ?? '';
    const key = /bonus-attachment-item-(\w+)-bonus/i.exec(cls)?.[1];
    if (!key) continue;
    const value = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const keyLower = key.toLowerCase();
    // Torn 防具行实测类名是 bonus-attachment-item-defence-bonus（英式拼写），归一到 armor
    const field = (keyLower === 'defence' ? 'armor' : keyLower) as keyof LockSnapshotStats;
    if (field === 'damage' || field === 'accuracy' || field === 'armor') {
      stats[field] = Math.round(value * 100) / 100;
    }
  }
  return stats.damage !== undefined || stats.accuracy !== undefined || stats.armor !== undefined ? stats : undefined;
}

function valueOf(html: string): number | undefined {
  const text = /tt-item-price[^>]*>\s*<span[^>]*>\s*\$?([\d,]+)/i.exec(html)?.[1];
  if (!text) return undefined;
  const n = Number(text.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

/** 锁定瞬间的行内快照；详情缓存只在用户点开过详情时才有，不主动请求 */
export function extractSnapshot(row: ParsedRow, now: number, detail?: ParsedDetail | null): LockSnapshot {
  const stats = statsOf(row.raw);
  const bonuses = extractBonuses(row.raw);
  const rarity = rarityOf(row.raw) ?? detail?.rarity;
  const image = /\/images\/items\/(\d+)\//i.exec(row.raw)?.[0] ?? undefined;
  const attrs: LockSnapshot['attrs'] = [];
  if (detail?.description) attrs.push({ k: 'Effect', v: detail.description, from: 'detail' });
  if (detail?.sell) attrs.push({ k: 'Sell', v: detail.sell, from: 'detail' });
  if (detail?.circulation) attrs.push({ k: 'Circulation', v: detail.circulation, from: 'detail' });
  if (detail?.bonuses?.length && !bonuses.length) {
    for (const b of detail.bonuses) attrs.push({ k: b.name, v: b.desc ?? '', from: 'detail' });
  }
  const source = stats || bonuses.length ? 'row' : attrs.length ? 'detail' : 'identity';
  return {
    itemId: row.itemId,
    name: row.name || detail?.name || `#${row.itemId}`,
    image,
    instanceId: row.instanceId,
    type: detail?.type ?? undefined,
    subType: detail?.subType ?? undefined,
    stats,
    bonuses: bonuses.length ? bonuses : undefined,
    rarity,
    value: valueOf(row.raw) ?? detail?.value ?? undefined,
    equipped: row.equipped,
    qty: row.qty ?? undefined,
    attrs: attrs.length ? attrs.slice(0, 8) : undefined,
    rawText: stripTags(row.raw).replace(/\s+/g, ' ').slice(0, 300) || undefined,
    source,
    capturedAt: now,
  };
}

/** 详情面板载荷：page 自己发的 POST /page.php?sid=inventory，只读旁路 */
export function parseDetailPayload(json: unknown): ParsedDetail | null {
  if (typeof json !== 'object' || json === null) return null;
  const j = json as Record<string, unknown>;
  const itemId = positiveInt(j.itemID);
  if (itemId === null) return null;
  const valueText = typeof j.itemValue === 'string' ? /[\d,]+/.exec(j.itemValue)?.[0] : undefined;
  const content = typeof j.itemInfoContent === 'string' ? j.itemInfoContent : '';
  return {
    itemId,
    instanceId: positiveInt(j.armouryID ?? j.armoryID),
    name: typeof j.itemName === 'string' && j.itemName ? j.itemName : null,
    type: typeof j.itemType === 'string' && j.itemType ? j.itemType : null,
    subType: typeof j.itemSubType === 'string' && j.itemSubType ? j.itemSubType : null,
    description: typeof j.itemInfo === 'string' && j.itemInfo ? j.itemInfo : null,
    sell: typeof j.itemSell === 'string' && j.itemSell ? j.itemSell : null,
    value: valueText ? Number(valueText.replace(/,/g, '')) : null,
    circulation: typeof j.itemCirculation === 'string' && j.itemCirculation ? j.itemCirculation : null,
    rarity: rarityOf(`${String(j.itemRareIcon ?? '')} ${String(j.itemRareTitle ?? '')}`),
    bonuses: extractBonuses(content),
  };
}

/** 页面是否为「写操作面」（会把物品卖/送出去的页面）。
 *  库存页 item.php 不算：用户要在那里看到锁标签；trade / 商店 / 市场要剔除锁定行。
 *  bazaar.php（2026-12-10 用户裁定）整页退出：别人的 bazaar 是买方视角，剔除会把卖家挂的
 *  锁定同类商品藏掉；自己的 bazaar 管理不在防护范围。factions.php 同样整页退出（含军械库）。 */
export function isSellSurface(path: string, query = ''): boolean {
  const p = String(path).toLowerCase();
  const q = String(query).toLowerCase();
  if (p.includes('item.php')) return false;
  return ['trade.php', 'shops.php', 'bigalgunshop.php', 'itemmarket']
    .some((part) => p.includes(part) || q.includes(part));
}

/** tt-xhr CustomEvent.detail → 统一载荷。page 由页面自己给，不猜 URL。 */
export function parseTtPayload(detail: unknown): TtPayload {
  if (typeof detail !== 'object' || detail === null) return { kind: 'none' };
  const d = detail as Record<string, unknown>;
  const json = d.json as Record<string, unknown> | undefined;
  const xhr = d.xhr as Record<string, unknown> | undefined;
  const url = typeof xhr?.responseURL === 'string' ? xhr.responseURL : undefined;
  const length = typeof json?.html === 'string' ? json.html.length : undefined;
  if (d.page === 'item' && typeof json?.html === 'string') {
    return { kind: 'category', html: json.html, url, length };
  }
  if ((d.page === 'page' || d.page === 'item') && json && positiveInt(json.itemID) !== null) {
    const parsed = parseDetailPayload(json);
    if (parsed) return { kind: 'detail', detail: parsed, url, length };
  }
  return { kind: 'none', url, length };
}
