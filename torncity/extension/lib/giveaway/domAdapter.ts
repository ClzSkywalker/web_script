// 普照助手 · Torn 页面 DOM 适配层（内容脚本专用；选择器 / 成功文案按 2026-12-26 真实页面实测固化）
// 实测记录见 docs/普照助手/技术文档.md §7.3 / §10：
//   现金弹窗 .send-cash（金额可见+隐藏 .input-money、留言 input.send-cash-message-input、SEND button.send-cash-btn）
//   发送确认 .profile-buttons-dialog p：Are you sure you would like to send $1 to pig22325 [4001525] with the message: t?
//   现金成功 .profile-buttons-dialog .text：You sent $1 to pig22325 with the message: t
//   物品行 .items-wrap li[data-item]；发送面板 .action-wrap.send-act（h5 标题 / input.user-id#ac-search-0 /
//   input.amount（可见+隐藏 name=amount）/ input.message[name=tag]）；成功后文本匹配 You sent …
// 红线（SD-4）：只读写发送弹窗自身输入框、只读提示文案、只给物品行打自有属性并临时高亮；
//   不点击按钮、不提交表单、不派发点击事件、不发请求、不读写页面 localStorage / Cookie。
import { normalizeProfileName } from './parse';

export interface PageContext {
  kind: 'profile' | 'item' | 'other';
  profileUid: string | null;
}

export interface CashDialogParts {
  root: HTMLElement;
  amountInput: HTMLInputElement;
  amountHidden: HTMLInputElement[];
  messageInput: HTMLInputElement;
  sendButton: HTMLButtonElement | null;
}

export interface ItemPanelParts {
  panel: HTMLElement;
  row: HTMLElement | null;
  itemId: string;
  uidInput: HTMLInputElement;
  qtyInput: HTMLInputElement;
  qtyHidden: HTMLInputElement[];
  messageInput: HTMLInputElement;
  titleText: string;
}

export interface SendConfirmInfo {
  kind: 'cash' | 'item';
  /** 发送内容：现金 `$1`；物品 `1 Xanax` */
  what: string;
  name: string;
  uid: string;
  message: string | null;
  text: string;
}

export interface YouSentParsed {
  kind: 'cash' | 'item';
  /** 发送内容：现金 `$1`；物品 `1 Xanax` */
  what: string;
  amountText: string | null;
  name: string;
  message: string | null;
  text: string;
}

export interface FillResult {
  ok: boolean;
  reason?: string;
}

const ATTR_HL = 'data-tci-giveaway';
/** 注释：物品行高亮属性值固定 'row'（需求 §5.4 / 技术文档 §7.3） */
export const ITEM_HIGHLIGHT_ATTR_VALUE = 'row';

const highlighted = new Map<HTMLElement, { outline: string; outlineOffset: string; background: string; attr: string | null }>();
let highlightedId: string | null = null;

/** 文本归一：空白折叠（实测 DOM 里 h5 / 提示文本都带换行缩进） */
export function normalizeText(s: string | null | undefined): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** 只取数字（金额 / 数量经 Torn 输入处理后可能带千分位或空格） */
export function digitsOnly(s: string | null | undefined): string {
  return String(s ?? '').replace(/\D+/g, '');
}

/** 当前页面上下文：仅从地址栏取信息，不解析页面内容 */
export function pageContext(href: string): PageContext {
  try {
    const u = new URL(href);
    if (/\/profiles\.php$/i.test(u.pathname)) {
      const x = u.searchParams.get('XID');
      return { kind: 'profile', profileUid: x && /^\d+$/.test(x) ? String(Number(x)) : null };
    }
    if (/\/item\.php$/i.test(u.pathname)) return { kind: 'item', profileUid: null };
  } catch { /* 非法 URL 按其它页处理 */ }
  return { kind: 'other', profileUid: null };
}

/** 元素是否真实可见（.send-cash 在关闭时被移除；.send-act 可能常驻隐藏） */
export function isVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

/**
 * 档案页昵称只读采集（需求 D11：现金档案页读到的昵称补空 name 快照）。
 * 证据：giveaway-helper.js `current[1] = $("span.honor-text").text()`、
 * universal-probe.user.js `cash.honorText = document.querySelector('span.honor-text')`；
 * 备用线索 FF Scouter：`.honor-text-wrap` / `.user-wrap.user-name` / `.user.name`。
 * 只读取一个可见文本节点并归一，不写 DOM / 不点按钮 / 不发请求（SD-4）。
 */
export function readProfileName(doc: Document = document): string | null {
  const selectors = [
    'span.honor-text',
    '.honor-text-wrap .honor-text',
    '.honor-text-wrap',
    '.user-wrap.user-name',
    '.user.name',
  ];
  for (const sel of selectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      if (!isVisible(el)) continue;
      const name = normalizeProfileName(el.textContent);
      if (name) return name;
    }
  }
  return null;
}

/** 原生 value setter + input/change（React / Torn 受控输入都能感知；不依赖页面 jQuery / 框架内部） */
function setNativeInput(el: HTMLInputElement | HTMLTextAreaElement, value: string, dispatch = true): void {
  try {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc?.set) desc.set.call(el, value);
    else el.value = value;
  } catch {
    try { el.value = value; } catch { /* 写入失败由调用方读回判定 */ }
  }
  if (dispatch) {
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { /* 事件派发失败不影响值读取判定 */ }
  }
}

/* ---------- 纯解析（单测直接引用真实样本） ---------- */

/**
 * 发送确认弹窗正文解析（现金 / 物品同一模板）：
 * `Are you sure you would like to send $1 to pig22325 [4001525] with the message: t?`
 * `Are you sure you would like to send 1 Xanax to pig22325 [4001525]?`
 */
export function parseSendConfirmText(raw: string): SendConfirmInfo | null {
  let s = normalizeText(raw);
  if (!s) return null;
  if (s.endsWith('?')) s = s.slice(0, -1).trim();
  const m = /^Are you sure you would like to send\s+(.+?)\s+to\s+(.+?)\s+\[(\d+)\](?:\s+with the message:\s*([\s\S]*))?$/i.exec(s);
  if (!m) return null;
  const what = m[1].trim();
  const name = m[2].trim();
  const uid = m[3];
  const message = m[4] != null ? m[4].trim() : null;
  return { kind: what.startsWith('$') ? 'cash' : 'item', what, name, uid, message, text: s };
}

/**
 * 成功提示解析：
 * 现金实测：`You sent $1 to pig22325 with the message: t`（无留言时无 `with the message:` 段）
 * 物品（参考脚本线索）：`You sent 1 Xanax to pig22325` / 可能带 `with the message: …`
 */
export function parseYouSentText(raw: string): YouSentParsed | null {
  const s = normalizeText(raw);
  if (!s) return null;
  const cash = /^You sent (\$[\d,]+) to (.+?)(?:\s+with the message:\s*([\s\S]*))?$/i.exec(s);
  if (cash) {
    return {
      kind: 'cash', what: cash[1], amountText: cash[1], name: cash[2].trim(),
      message: cash[3] != null ? cash[3].trim() : null, text: s,
    };
  }
  const item = /^You sent (.+) to (.+?)(?:\s+with the message:\s*([\s\S]*))?$/i.exec(s);
  if (item) {
    const what = item[1].trim();
    return {
      kind: 'item', what, amountText: null, name: item[2].trim(),
      message: item[3] != null ? item[3].trim() : null, text: s,
    };
  }
  return null;
}

/** 物品发送面板 h5 标题：`Who would you like to send your Lead Pipe to?` → `Lead Pipe` */
export function parseItemSendTitle(raw: string): string {
  const s = normalizeText(raw);
  if (!s) return '';
  const withYour = /^Who would you like to send your (.+) to\?$/i.exec(s);
  if (withYour) return withYour[1].trim();
  if (/^Who would you like to send your to\?$/i.test(s)) return '';
  const plain = /^Who would you like to send (.+) to\?$/i.exec(s);
  return plain ? plain[1].trim() : '';
}

/* ---------- 确认 / 成功提示严格匹配（需求 §3.5 / §3.7：金额 / 数量 + 物品 + 收件人） ---------- */

/**
 * 确认弹窗解析 + 成功提示解析的严格比对（纯函数，Node 可测）：
 *  - 现金：确认框须是当前目标 UID + 计划金额；成功提示须是当前档案页 UID + 计划金额 + 收件人名（已知时）。
 *  - 物品：确认框须是当前目标 UID + 物品名 + 数量；成功提示须数量 + 物品名（完整一致）+ 收件人名（已知时）。
 * 任一项对不上即拒绝，避免把旧提示 / 手改金额的记录误记成已发。
 */
export interface CashExpect {
  uid: string;
  money?: number;
  name?: string;
}

export interface ItemExpect {
  uid: string;
  itemName: string;
  qty: number;
  name?: string;
}

function parseSendWhat(what: string): { qty: number; name: string } | null {
  const s = normalizeText(what);
  const m = /^([\d,]+)\s+(.+)$/.exec(s);
  if (!m) return null;
  const qty = Number((m[1] ?? '').replace(/,/g, ''));
  const name = (m[2] ?? '').trim();
  if (!Number.isSafeInteger(qty) || qty <= 0 || !name) return null;
  return { qty, name };
}

export function cashConfirmMatches(info: SendConfirmInfo, e: CashExpect): boolean {
  if (info.kind !== 'cash' || info.uid !== e.uid) return false;
  if (e.money != null && digitsOnly(info.what) !== String(e.money)) return false;
  return true;
}

export function cashSuccessMatches(parsed: YouSentParsed, e: CashExpect, pageUid: string | null): boolean {
  if (parsed.kind !== 'cash') return false;
  if (!pageUid || pageUid !== e.uid) return false;
  if (e.money != null && digitsOnly(parsed.amountText) !== String(e.money)) return false;
  const expected = normalizeText(e.name).toLowerCase();
  const got = normalizeText(parsed.name).toLowerCase();
  if (expected && got && expected !== got) return false;
  return true;
}

export function itemConfirmMatches(info: SendConfirmInfo, e: ItemExpect): boolean {
  if (info.kind === 'cash' || info.uid !== e.uid) return false;
  const want = normalizeText(e.itemName);
  if (!want) return false;
  const what = parseSendWhat(info.what);
  if (!what) return false;
  if (what.name.toLowerCase() !== want.toLowerCase()) return false;
  if (e.qty > 0 && what.qty !== e.qty) return false;
  return true;
}

export function itemSuccessMatches(parsed: YouSentParsed, e: ItemExpect): boolean {
  if (parsed.kind !== 'item') return false;
  const want = normalizeText(e.itemName);
  if (!want) return false;
  const what = parseSendWhat(parsed.what);
  if (!what) return false;
  if (what.name.toLowerCase() !== want.toLowerCase()) return false;
  if (e.qty > 0 && what.qty !== e.qty) return false;
  const expected = normalizeText(e.name).toLowerCase();
  if (expected) {
    const got = normalizeText(parsed.name).toLowerCase();
    if (!got || got !== expected) return false;
  }
  return true;
}

/**
 * 成功提示基线判定：同元素在基线里的文本与当前文本完全一致 → 旧提示（不参与记账）。
 * 基线在目标切换 / 进入目标时由内容脚本记录（element → 文本），新提示若换节点或改文案即视为新鲜。
 */
export function isStaleSuccessText(baselineText: string | undefined, currentText: string): boolean {
  return baselineText != null && baselineText === currentText;
}

/* ---------- 现金发送弹窗 ---------- */

export function findCashDialog(): HTMLElement | null {
  const el = document.querySelector('.send-cash');
  return el instanceof HTMLElement && isVisible(el) ? el : null;
}

export function readCashDialog(root: HTMLElement): CashDialogParts | null {
  const amountInput = root.querySelector<HTMLInputElement>('.input-money-group input.input-money:not([type="hidden"])')
    ?? root.querySelector<HTMLInputElement>('.input-money-group input:not([type="button"]):not([type="hidden"])');
  const messageInput = root.querySelector<HTMLInputElement>('input.send-cash-message-input');
  if (!amountInput || !messageInput) return null;
  const amountHidden = Array.from(root.querySelectorAll<HTMLInputElement>('.input-money-group input.input-money[type="hidden"]'));
  const sendButton = root.querySelector<HTMLButtonElement>('button.send-cash-btn, button[type="submit"]');
  return { root, amountInput, amountHidden, messageInput, sendButton };
}

/** 写入现金弹窗：金额（纯数字，经原生 setter + input/change）与留言；只写不点 */
export function fillCashDialog(root: HTMLElement, v: { money: number; message: string }): FillResult {
  const parts = readCashDialog(root);
  if (!parts) return { ok: false, reason: '未找到金额或留言输入框' };
  const moneyText = String(v.money);
  setNativeInput(parts.amountInput, moneyText);
  for (const h of parts.amountHidden) setNativeInput(h, moneyText, false);
  setNativeInput(parts.messageInput, v.message);
  if (digitsOnly(parts.amountInput.value) !== moneyText) return { ok: false, reason: '金额写入后未生效' };
  if (parts.messageInput.value !== v.message) return { ok: false, reason: '留言写入后未生效' };
  return { ok: true };
}

export function isCashSendEnabled(root: HTMLElement): boolean {
  const btn = root.querySelector<HTMLButtonElement>('button.send-cash-btn, button[type="submit"]');
  return !!btn && !btn.disabled && !btn.classList.contains('disable');
}

/* ---------- 通用确认 / 成功提示 ---------- */

/** 发送确认弹窗（`.profile-buttons-dialog` 内含 p 的 Yes/No 确认；成功提示不走这里） */
export function readSendConfirmFromDialog(dialog: Element): SendConfirmInfo | null {
  const p = dialog.querySelector('p');
  if (p) return parseSendConfirmText(p.textContent ?? '');
  return null;
}

export interface YouSentHit {
  el: Element;
  parsed: YouSentParsed;
}

/**
 * 页面里当前「You sent …」成功提示（含节点引用，供基线新旧判定）。
 * 每个节点单独返回（不去重同文本：旧节点残留 + 新节点可能文案相同）；只看纯文本匹配，不做可见性假设。
 */
export function collectYouSentEntries(doc: Document = document): YouSentHit[] {
  const out: YouSentHit[] = [];
  const els = doc.querySelectorAll('.profile-buttons-dialog .text, .profile-buttons-dialog p, p');
  for (const el of Array.from(els)) {
    if (out.length >= 12) break;
    const raw = normalizeText(el.textContent);
    if (!/^You sent\b/i.test(raw)) continue;
    const parsed = parseYouSentText(raw);
    if (!parsed) continue;
    out.push({ el, parsed });
  }
  return out;
}

/** 成功提示解析列表（只取解析结果；兼容旧调用） */
export function collectYouSent(doc: Document = document): YouSentParsed[] {
  return collectYouSentEntries(doc).map((h) => h.parsed);
}

/* ---------- 物品发送 ---------- */

export function findItemRow(itemId: string): HTMLElement | null {
  if (!/^\d+$/.test(itemId)) return null;
  const rows = document.querySelectorAll<HTMLElement>('.items-wrap li[data-item], li[data-item]');
  for (const row of Array.from(rows)) {
    if (row.getAttribute('data-item') === itemId) return row;
  }
  return null;
}

/** 物品行有没有 Send 操作（没有的不可发，如装备中 / 绑定物品） */
export function itemRowHasSend(row: HTMLElement): boolean {
  return !!row.querySelector('.actions-wrap li.send[data-action="send"], .actions-wrap li.send, button.option-send');
}

/** 当前打开且可见的物品 Send 面板（`.send-act`；同类节点只应有一个可见） */
export function findItemSendPanel(): HTMLElement | null {
  const list = Array.from(document.querySelectorAll<HTMLElement>('.send-act'));
  for (const el of list) {
    if (isVisible(el)) return el;
  }
  return null;
}

export function readItemSendPanel(panel: HTMLElement): ItemPanelParts | null {
  const uidInput = panel.querySelector<HTMLInputElement>('input.user-id, input[name="userID"]');
  const qtyInput = panel.querySelector<HTMLInputElement>('.amount-wrap input.amount:not([type="hidden"]), input.amount.input-money:not([type="hidden"]), input.amount:not([type="hidden"])');
  const messageInput = panel.querySelector<HTMLInputElement>('input.message, input[name="tag"]');
  if (!uidInput || !qtyInput || !messageInput) return null;
  const qtyHidden = Array.from(panel.querySelectorAll<HTMLInputElement>('input.amount[type="hidden"], input[name="amount"][type="hidden"]'));
  const row = panel.closest<HTMLElement>('li[data-item]');
  const h5 = panel.querySelector('h5');
  return {
    panel,
    row,
    itemId: row?.getAttribute('data-item') ?? '',
    uidInput,
    qtyInput,
    qtyHidden,
    messageInput,
    titleText: normalizeText(h5?.textContent),
  };
}

/**
 * 写入物品 Send 面板：UID / 数量（可见+隐藏）/ 留言。
 * UID 输入框挂有 jQuery autocomplete，直接写值不派发键盘/输入事件（与参考脚本 .val() 等价），避免触发联想请求。
 */
export function fillItemSendPanel(panel: HTMLElement, v: { uid: string; qty: number; message: string }): FillResult {
  const parts = readItemSendPanel(panel);
  if (!parts) return { ok: false, reason: '未找到 UID / 数量 / 留言输入框' };
  const qtyText = String(v.qty);
  setNativeInput(parts.uidInput, v.uid, false);
  setNativeInput(parts.qtyInput, qtyText);
  for (const h of parts.qtyHidden) setNativeInput(h, qtyText, false);
  setNativeInput(parts.messageInput, v.message);
  if (digitsOnly(parts.uidInput.value) !== v.uid) return { ok: false, reason: 'UID 写入后未生效' };
  if (digitsOnly(parts.qtyInput.value) !== qtyText) return { ok: false, reason: '数量写入后未生效' };
  if (parts.messageInput.value !== v.message) return { ok: false, reason: '留言写入后未生效' };
  return { ok: true };
}

/**
 * 展开物品 Send 面板的留言栏（2026-12-26 用户要求：不需要再手动点一次 Add message）：
 * 实测 Torn 用 `.send-act.msg-active` 控制留言框显示（点 Add message 只是切换该 class）。
 * 这里只加 class 展开字段、不派发任何点击；由内容脚本仅在「新面板 + autoFill 开 + 条目有留言」时调用一次，
 * 用户之后点 Remove message 隐藏则不自动再展开。
 */
export function openItemMessageField(panel: HTMLElement): boolean {
  try {
    panel.classList.add('msg-active');
    return panel.classList.contains('msg-active');
  } catch { return false; }
}

/**
 * 物品留言补写（实测：面板未展开留言时写入的值可能在 Torn 切到 `msg-active` / 点 Add message 时被清掉）：
 * 仅当 `.send-act` 已带 `msg-active` 且留言框为空时调用，由内容脚本在未手改前提下补写一次。
 */
export function fillItemMessage(panel: HTMLElement, message: string): FillResult {
  const parts = readItemSendPanel(panel);
  if (!parts) return { ok: false, reason: '未找到留言输入框' };
  setNativeInput(parts.messageInput, message);
  if (parts.messageInput.value !== message) return { ok: false, reason: '留言写入后未生效' };
  return { ok: true };
}

/**
 * 物品行高亮（需求 §5.4 / 技术文档 §7.3）：只给目标行打自有属性 data-tci-giveaway="row" + 保存后改行内
 * outline / outlineOffset / background；切换目标 / 卸载时逐一还原。不注入全局样式、不改 Torn 自己的 class。
 */
export function syncItemHighlight(itemId: string | null): void {
  const id = itemId && /^\d+$/.test(itemId) ? itemId : null;
  if (id && id === highlightedId && Array.from(highlighted.keys()).some((el) => el.isConnected)) return;
  clearItemHighlight();
  if (!id) return;
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.items-wrap li[data-item], li[data-item]'))
    .filter((li) => li.getAttribute('data-item') === id);
  for (const row of rows) {
    highlighted.set(row, {
      outline: row.style.outline,
      outlineOffset: row.style.outlineOffset,
      background: row.style.background,
      attr: row.getAttribute(ATTR_HL),
    });
    row.setAttribute(ATTR_HL, ITEM_HIGHLIGHT_ATTR_VALUE);
    row.style.outline = '2px solid #4ade80';
    row.style.outlineOffset = '-2px';
    row.style.background = 'rgba(74, 222, 128, .10)';
  }
  highlightedId = id;
}

export function clearItemHighlight(): void {
  for (const [el, saved] of highlighted) {
    try {
      if (saved.attr == null) el.removeAttribute(ATTR_HL);
      else el.setAttribute(ATTR_HL, saved.attr);
      el.style.outline = saved.outline;
      el.style.outlineOffset = saved.outlineOffset;
      el.style.background = saved.background;
    } catch { /* 行已被页面移除 */ }
  }
  highlighted.clear();
  highlightedId = null;
}
