// 锁定物品 · Torn 页面内容脚本（隔离世界；零新增请求）
//
// 职责：在物品行注入我们自己的「锁 / 已锁」按钮 → capture 阶段拦住已锁行的写操作 →
// 锁定时从行内 HTML 拍快照 → 读页面自己发的 tt-xhr 载荷补全行清单与详情 → 自检告警。
// 红线：只读页面自有事件与 DOM，只加自己的 data-* / 按钮，不删 Torn 节点、不模拟点击、
// 不提交任何表单（方案 §0.1 / AGENTS.md 红线评估）。
import { defineContentScript, browser } from '#imports';
import {
  MSG_LOCKED_CHANGED, MSG_LOCKED_GET, MSG_LOCKED_IMPORT_LEGACY, MSG_LOCKED_OPEN,
  MSG_LOCKED_REMOVE, MSG_LOCKED_SEEN, MSG_LOCKED_TOGGLE, createDetailCache, extractSnapshot,
  getDetail, instanceKey, isRowLocked, isSellSurface, lockedSetsOf, matchedLockOf, parseRows, parseTtPayload, putDetail, typeKey,
  type LockedChanged, type LockedItem, type LockedSets, type ParsedRow, type RowIdentity,
} from '../lib/locked';
import { logger } from '../lib/core/log';

const log = logger('locked');

const ROW_SEL = 'li[data-item][data-rowkey]:not([data-action])';
/** 卖货页行：Big Al 实测是 `.sell-items-list > li[data-id][data-item]`，没有 data-rowkey。
 *  实例号在 data-id（另有隐藏 input[name=armoryID]），由 parseRows 统一解析。 */
const SELL_ROW_SEL = '.sell-items-list li[data-id], .sell-items-list li[data-item], li[data-id][data-item], ul.items-cont li[data-id]';
const SELL_LIST_SEL = '.sell-items-list, ul.items-cont';
const IMG_SEL = 'img[src*="/images/items/"]';
/** 只拦写操作；Equip / 查看 / 详情不拦（方案 §9） */
const ACTION_WORDS = /\b(sell|send|donate|dump|return|place|list|gift|offer|auction|trade)\b/i;
/** 全选控件文字兜底：点下去后延时自动取消锁定项勾选，不阻止全选本身 */
const SELECT_ALL_WORDS = /(?:select|check).{0,4}all|all.{0,4}(?:select|check)|全选/i;
/** 提交类按钮：提交前复查，仍有锁定项被勾上才拦住（最后一道保险） */
const DESTRUCTIVE_WORDS = /\b(sell|delete|remove|trash|dump|donate|send|trade|offer|auction)\b/i;

/** 已锁行里被勾上的复选框——全选可能绕过 CSS 隐藏把隐藏行也勾上，提交前必须复查 */
function checkedLockedRows(): Element[] {
  const out: Element[] = [];
  for (const row of Array.from(document.querySelectorAll('[data-tci-locked]'))) {
    if (row.querySelector('input[type="checkbox"]:checked')) out.push(row);
  }
  return out;
}

const CSS = `
:host { all: initial; }
.tci-lbox {
  position: fixed; top: 76px; right: 12px; z-index: 2147483000; width: 216px;
  background: #16181d; color: #e7e9ee; border: 1px solid #3b4150; border-radius: 9px;
  box-shadow: 0 8px 24px rgba(0,0,0,.45);
  font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  overflow: hidden;
}
.tci-lhead { display:flex; align-items:center; gap:5px; padding:7px 9px; border-bottom:1px solid #303542; }
.tci-lhead b { flex:1; color:#7dd3fc; font-size:12px; }
.tci-lhead button { background:none; border:none; color:#9aa3b2; cursor:pointer; font-size:14px; padding:0 3px; }
.tci-lhead button:hover { color:#fff; }
.tci-lmeta { padding:6px 9px; color:#9aa3b2; font-size:11px; border-bottom:1px solid #262b36; }
.tci-lmeta.warn { color:#fbbf24; }
.tci-llist { max-height: 180px; overflow:auto; }
.tci-lrow { display:flex; align-items:center; gap:5px; padding:5px 9px; border-bottom:1px solid #242935; }
.tci-lrow span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.tci-lrow button { background:#3a2430; border:1px solid #7f1d1d; color:#fca5a5; border-radius:4px;
  cursor:pointer; font-size:10px; padding:1px 5px; }
.tci-lempty { padding:9px; color:#798294; text-align:center; }
.tci-lfoot { display:flex; gap:5px; padding:7px 9px; border-top:1px solid #303542; }
.tci-lfoot button { flex:1; background:#262b36; border:1px solid #3b4150; color:#cbd5e1; border-radius:4px;
  cursor:pointer; font-size:11px; padding:3px 2px; }
.tci-lfoot button:hover { background:#323947; }
.tci-toast { position:fixed; left:50%; bottom:64px; transform:translateX(-50%); z-index:2147483000;
  background:#2b1116; border:1px solid #b91c1c; color:#fecaca; border-radius:6px;
  padding:8px 12px; font:12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow:0 6px 18px rgba(0,0,0,.4); max-width:340px; text-align:center; }
`;
/** 注入到页面文档（不是 Shadow DOM）：按钮与守卫标记都作用在 Torn 的行上，必须是普通 CSS。
 *  图标与摆放照 Rem4rk 脚本：🔒 / 🔓 prepend 到物品名容器，margin-right:8px、font-size:16px，
 *  未锁半透明、已锁实心；和名字同一行，不占 Torn grid 的一格（此前 append 到 li 会整行换行）。
 *  找不到名字容器时退化为行内绝对定位，保证仍不换行。 */
const DOC_CSS = `
/*
 * 分页面（用户 2026-12-09 实机裁定）：
 * - 库存页 item.php：行照常可见，只显示 🔒/🔓 标签；
 * - 写操作页（商店 / 交易 / 市场 / bazaar / 军械库）：锁定行由 data-tci-hide 整个剔除，
 *   防止被选中或被 select all 带上一起卖/送。
 * data-tci-locked 始终是 capture 点击守卫的标记。
 */
[data-tci-locked][data-tci-hide] { display: none !important; }
[data-tci-lock-btn] {
  display: inline-flex !important; align-items: center !important; justify-content: center !important;
  margin-right: 8px !important; padding: 0 2px !important;
  border: none !important; background: none !important;
  font-size: 16px !important; line-height: 1 !important; vertical-align: middle !important;
  cursor: pointer !important; opacity: .5 !important; position: relative !important; z-index: 99 !important;
  transition: opacity .2s !important;
}
[data-tci-lock-btn]:hover { opacity: 1 !important; }
[data-tci-lock-btn][data-on="1"] { opacity: 1 !important; }
[data-tci-lock-btn][data-tci-fallback] {
  position: absolute !important; left: 56px !important; top: 50% !important;
  transform: translateY(-50%) !important; margin: 0 !important; padding: 0 !important;
}
`;

class LockPanel {
  private host: HTMLElement;
  private root: ShadowRoot;
  private meta: HTMLElement;
  private list: HTMLElement;
  private collapsed = false;

  constructor(onAction: (act: string, key?: string) => void) {
    this.host = document.createElement('div');
    this.host.id = 'tci-locked-panel';
    this.host.setAttribute('data-tci-panel', '');
    this.root = this.host.attachShadow({ mode: 'open' });
    this.root.innerHTML = `<style>${CSS}</style><div class="tci-lbox">
      <div class="tci-lhead"><b>锁定物品</b><button data-act="fold" title="折叠">−</button></div>
      <div class="tci-lmeta">读取锁定列表…</div>
      <div class="tci-llist"></div>
      <div class="tci-lfoot">
        <button data-act="open" title="打开扩展的锁定管理页">管理页</button>
        <button data-act="verify" title="看完所有分类后点这里，校验哪些锁未在库存见到">校验完成</button>
        <button data-act="diag" title="导出诊断信息">诊断</button>
      </div>
    </div>`;
    this.meta = this.root.querySelector('.tci-lmeta') as HTMLElement;
    this.list = this.root.querySelector('.tci-llist') as HTMLElement;
    this.root.addEventListener('click', (e) => {
      const el = (e.target as Element | null)?.closest?.('[data-act]');
      if (!el) return;
      const act = el.getAttribute('data-act') ?? '';
      if (act === 'fold') {
        this.collapsed = !this.collapsed;
        this.list.style.display = this.collapsed ? 'none' : '';
        el.textContent = this.collapsed ? '+' : '−';
        return;
      }
      onAction(act, el.getAttribute('data-key') ?? undefined);
    });
    (document.body ?? document.documentElement).appendChild(this.host);
  }

  setMeta(text: string, warn = false): void {
    this.meta.textContent = text;
    this.meta.classList.toggle('warn', warn);
  }

  render(rows: readonly LockedItem[]): void {
    if (!rows.length) {
      this.list.innerHTML = '<div class="tci-lempty">尚未锁定任何物品</div>';
      return;
    }
    this.list.innerHTML = rows.map((r) => `<div class="tci-lrow">
      <span title="${escapeAttr(r.key)}">${escapeHtml(r.name)}</span>
      <button data-act="unlock" data-key="${escapeAttr(r.key)}" title="手动解锁这一条">解锁</button>
    </div>`).join('');
  }
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
const escapeAttr = escapeHtml;

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

let toastTimer: number | null = null;
function toast(msg: string): void {
  document.querySelector('.tci-locked-toast')?.remove();
  const el = document.createElement('div');
  el.className = 'tci-locked-toast tci-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.remove(); toastTimer = null; }, 2600);
}

function countImages(el: Element): number {
  return el.querySelectorAll(IMG_SEL).length + (el.matches?.(IMG_SEL) ? 1 : 0);
}

/** 有 rowkey 直接归属；没有（bazaar / 交易 / 市场页）用「唯一物品图 + 同构兄弟」兜底，不依赖 class */
function rowOf(target: Element): Element | null {
  const direct = target.closest(ROW_SEL);
  if (direct) return direct;
  const locked = target.closest('[data-tci-locked]');
  if (locked) return locked;
  let el: Element | null = target;
  for (let i = 0; i < 12 && el; i++, el = el.parentElement) {
    if (countImages(el) !== 1) continue;
    const siblings = el.parentElement?.children ?? [];
    let same = 0;
    for (const s of Array.from(siblings)) if (countImages(s) >= 1) same++;
    if (same >= 2 && !(el as HTMLElement).hasAttribute?.('data-action')) return el;
  }
  return null;
}

function identityOf(el: Element): RowIdentity | null {
  const itemId = Number(el.getAttribute('data-item'));
  if (!Number.isSafeInteger(itemId) || itemId <= 0) {
    const src = el.querySelector(IMG_SEL)?.getAttribute('src') ?? '';
    const fromImg = /\/images\/items\/(\d+)\//.exec(src)?.[1];
    const id = fromImg ? Number(fromImg) : 0;
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return { itemId: id, instanceId: null };
  }
  const rawArmory = el.getAttribute('data-armoryid') ?? el.getAttribute('data-armory') ?? el.getAttribute('data-id');
  const hiddenArmory = el.querySelector('input[name="armoryID"]')?.getAttribute('value');
  const n = Number(rawArmory ?? hiddenArmory);
  return { itemId, instanceId: Number.isSafeInteger(n) && n > 0 ? n : null };
}

function keyOf(row: RowIdentity): string {
  return row.instanceId !== null ? instanceKey(row.instanceId) : typeKey(row.itemId);
}

function rowName(el: Element): string {
  return el.getAttribute('data-name')
    || el.querySelector(IMG_SEL)?.getAttribute('alt')
    || el.getAttribute('data-sort')?.replace(/^\d+\s+/, '')
    || `#${el.getAttribute('data-item') ?? '?'}`;
}

/** 图标落点：优先名字容器（Rem4rk 脚本用 .name-wrap/.name），找不到就按名字文本找一个小容器；
 *  仍然找不到才退化为行内绝对定位。不依赖 Torn 的哈希 class 作为唯一依据。 */
function nameHostOf(row: Element, name: string): Element | null {
  const preferred = row.querySelector('.name-wrap, .name');
  if (preferred) return preferred;
  const text = name.trim();
  if (!text || /^#\d+$/.test(text)) return null;
  for (const n of Array.from(row.querySelectorAll('div,span'))) {
    if (n.children.length > 3) continue;
    if ((n.textContent ?? '').trim().startsWith(text)) return n;
  }
  return null;
}

function isActionControl(el: Element): boolean {
  const text = `${el.getAttribute('data-action') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.textContent ?? ''} ${el.getAttribute('href') ?? ''}`;
  return ACTION_WORDS.test(text);
}

export default defineContentScript({
  matches: [
    'https://www.torn.com/item.php*',
    'https://www.torn.com/bazaar.php*',
    'https://www.torn.com/trade.php*',
    'https://www.torn.com/page.php?sid=ItemMarket*',
    'https://www.torn.com/factions.php*',
    'https://www.torn.com/shops.php*',
    'https://www.torn.com/bigalgunshop.php*',
  ],
  runAt: 'document_start',
  main() {
    let sets: LockedSets = { instances: new Set(), types: new Set() };
    let locks: LockedItem[] = [];
    let panel: LockPanel | null = null;
    const detailCache = createDetailCache();
    const seenKeys = new Set<string>();
    const seenDetails = new WeakSet<object>();
    let hostInjected = false;
    let decorateTimer: number | null = null;
    let seenTimer: number | null = null;
    let payloadRows = 0;
    let domRows = 0;
    let blocked = 0;
    let autoUnchecked = 0;
    let pendingUncheck = 0;
    let uncheckTimer: number | null = null;
    let lastPayload: { url?: string; length?: number; sample?: string } = {};

    const ensurePanel = (): LockPanel => {
      if (!panel) panel = new LockPanel((act, key) => { void onPanelAction(act, key); });
      return panel;
    };
    const metaText = (): string => {
      const n = locks.length;
      const inst = locks.filter((r) => r.scope === 'instance').length;
      const hit = document.querySelectorAll('[data-tci-locked]').length;
      const sell = isSellSurface(location.pathname, location.search);
      return `已锁 ${n} 件（实例 ${inst} / 整类 ${n - inst}）· 识别 ${domRows} 行 / 命中 ${hit}${sell ? ' · 本页已剔除' : ''}${autoUnchecked ? ` · 自动取消 ${autoUnchecked} 件` : ''}${blocked ? ` · 已拦截 ${blocked} 次` : ''}`;
    };
    const refreshMeta = (warn = false): void => {
      const sell = isSellSurface(location.pathname, location.search);
      const broken = sell
        ? !!document.querySelector(SELL_LIST_SEL) && domRows === 0
        : payloadRows === 0 && domRows === 0 && document.querySelectorAll(IMG_SEL).length > 0;
      ensurePanel().setMeta(
        broken ? '⚠ 找到卖货列表但识别 0 行，剔除可能失效；点「诊断」导出样本' : metaText(),
        warn || broken,
      );
    };
    /** 每次拦截都计数 + 弹提示，杜绝「静默失效」 */
    const noteBlock = (msg: string): void => {
      blocked++;
      refreshMeta();
      toast(`已拦截：${msg}`);
    };
    /** 第一层保险：全选之后自动取消锁定项的勾选，让其余物品能正常卖。
     *  合并短时间内的多次 change，只弹一条提示，避免全选 10 件刷 10 个 toast。 */
    const autoUncheckLocked = (notify: boolean): number => {
      let n = 0;
      for (const row of Array.from(document.querySelectorAll('[data-tci-locked]'))) {
        for (const box of Array.from(row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) {
          if (box.checked) { box.checked = false; n++; }
        }
      }
      if (!n) return 0;
      autoUnchecked += n;
      refreshMeta();
      if (notify) {
        pendingUncheck += n;
        if (uncheckTimer === null) {
          uncheckTimer = window.setTimeout(() => {
            const count = pendingUncheck;
            pendingUncheck = 0;
            uncheckTimer = null;
            toast(`已自动取消 ${count} 件锁定物品的勾选，其余物品可正常出售`);
          }, 150);
        }
      }
      return n;
    };

    /** DOM 扫描：库存页加按钮；写操作页只标记剔除，不注入按钮（行会被藏掉）。只加自己的属性，不动 Torn 节点。 */
    const decorate = (): void => {
      const sell = isSellSurface(location.pathname, location.search);
      domRows = 0;
      const selector = sell ? `${ROW_SEL}, ${SELL_ROW_SEL}` : ROW_SEL;
      const done = new Set<Element>();
      for (const el of Array.from(document.querySelectorAll(selector))) {
        if (done.has(el)) continue;
        done.add(el);
        // 同一套字符串解析器吃库存行与卖货行；卖货行没有 data-rowkey，靠 data-id 认实例
        const parsed = parseRows(`<div>${el.outerHTML}</div>`)[0];
        const identity: RowIdentity | null = parsed
          ? { itemId: parsed.itemId, instanceId: parsed.instanceId }
          : identityOf(el);
        if (!identity) continue;
        domRows++;
        if (!sell) seenKeys.add(keyOf(identity));   // 卖货页的行不算「在库」
        const locked = isRowLocked(sets, identity);
        const htmlEl = el as HTMLElement;
        if (locked) htmlEl.setAttribute('data-tci-locked', '');
        else htmlEl.removeAttribute('data-tci-locked');
        if (locked && sell) htmlEl.setAttribute('data-tci-hide', '');
        else htmlEl.removeAttribute('data-tci-hide');
        if (sell) continue;                          // 写操作页不注入锁按钮
        if (!htmlEl.hasAttribute('data-tci-row')) {
          htmlEl.setAttribute('data-tci-row', '');
          if (window.getComputedStyle(htmlEl).position === 'static') {
            htmlEl.style.setProperty('position', 'relative', 'important');
          }
        }
        let btn = htmlEl.querySelector('[data-tci-lock-btn]');
        if (!btn) {
          btn = document.createElement('button');
          btn.setAttribute('data-tci-lock-btn', '');
          (btn as HTMLButtonElement).type = 'button';
          const host = nameHostOf(htmlEl, parsed?.name || rowName(el));
          if (host) host.prepend(btn);
          else {
            btn.setAttribute('data-tci-fallback', '');
            htmlEl.appendChild(btn);
          }
        }
        btn.setAttribute('data-on', locked ? '1' : '0');
        btn.textContent = locked ? '🔒' : '🔓';
        btn.setAttribute('title', locked
          ? `解锁：${identity.instanceId !== null ? `只锁的这一件 #${identity.instanceId}` : `整类 #${identity.itemId}`}`
          : identity.instanceId !== null ? '只锁这一件（不影响同型号其他件）' : '锁这一类');
      }
      // 动作行有时是同级 li[data-action]（不套在物品行里）：按 item + id 一起标记，守卫才能拦住
      for (const el of Array.from(document.querySelectorAll('li[data-action]'))) {
        const itemId = Number(el.getAttribute('data-item'));
        const inst = Number(el.getAttribute('data-id'));
        const identity: RowIdentity = {
          itemId: Number.isSafeInteger(itemId) && itemId > 0 ? itemId : 0,
          instanceId: Number.isSafeInteger(inst) && inst > 0 ? inst : null,
        };
        const locked = !!identity.itemId && isRowLocked(sets, identity);
        if (locked) el.setAttribute('data-tci-locked', '');
        else el.removeAttribute('data-tci-locked');
        if (locked && sell) el.setAttribute('data-tci-hide', '');
        else el.removeAttribute('data-tci-hide');
      }
      refreshMeta();
    };
    const scheduleDecorate = (): void => {
      if (decorateTimer !== null) window.clearTimeout(decorateTimer);
      decorateTimer = window.setTimeout(() => { decorateTimer = null; decorate(); }, 200);
    };

    const sendSeen = (complete: boolean): void => {
      if (!seenKeys.size) return;
      void browser.runtime.sendMessage({
        type: MSG_LOCKED_SEEN, keys: [...seenKeys], complete, at: Date.now(),
      }).catch((e: unknown) => log.warn('刷新在库状态失败', e));
    };
    const scheduleSeen = (): void => {
      if (seenTimer !== null) window.clearTimeout(seenTimer);
      seenTimer = window.setTimeout(() => { seenTimer = null; sendSeen(false); }, 600);
    };

    const refresh = async (): Promise<void> => {
      try {
        const raw = await browser.runtime.sendMessage({ type: MSG_LOCKED_GET });
        const r = raw && typeof raw === 'object' ? raw as {
          rows?: LockedItem[]; error?: string; lastScanAt?: number;
        } : null;
        if (r?.error) { refreshMeta(true); ensurePanel().setMeta(r.error, true); return; }
        locks = Array.isArray(r?.rows) ? r.rows : [];
        sets = lockedSetsOf(locks);
        ensurePanel().render(locks);
        refreshMeta();
        decorate();
      } catch (e) {
        log.warn('读取锁定列表失败', e);
        ensurePanel().setMeta('读取锁定列表失败：请刷新页面重试', true);
      }
    };

    const toggle = async (el: Element): Promise<void> => {
      const rows = parseRows(`<div>${el.outerHTML}</div>`);
      const parsed: ParsedRow | undefined = rows[0];
      const identity = identityOf(el);
      if (!identity) { toast('这一行没有可识别的物品 ID'); return; }
      const locked = isRowLocked(sets, identity);
      // 解锁删「实际命中的那把锁」；不能按行形态猜 key——带实例号的行可能只被整类锁命中。
      // 加锁（locked=false）才按行形态新建：有实例号 → instance，否则 type。
      const matched = locked ? matchedLockOf(sets, identity) : null;
      const key = matched?.key ?? keyOf(identity);
      const scope = matched?.scope ?? (identity.instanceId !== null ? 'instance' : 'type');
      const name = parsed?.name || rowName(el) || `#${identity.itemId}`;
      const snapshot = identity.instanceId !== null
        ? extractSnapshot(parsed ?? {
          itemId: identity.itemId, instanceId: identity.instanceId, rowKey: null,
          name, qty: null, equipped: false, raw: el.outerHTML,
        }, Date.now(), getDetail(detailCache, identity.itemId))
        : undefined;
      try {
        const raw = await browser.runtime.sendMessage({
          type: MSG_LOCKED_TOGGLE,
          input: {
            scope,
            itemId: identity.itemId,
            instanceId: identity.instanceId,
            name,
            snapshot,
            unlock: locked,
          },
        });
        const r = raw && typeof raw === 'object' ? raw as { ok?: boolean; error?: string } : null;
        if (!r?.ok) { toast(`操作失败：${r?.error ?? '未知错误'}`); return; }
        // 本地先改一份，等 SW 广播再到也幂等；否则广播没到本页时按钮会显示旧状态。
        // 只动「实际命中的那一档」（scope 来自 matchedLockOf）：实例锁命中就只删 instances、
        // 整类锁命中就只删 types——两档都删会造成「显示已解锁但库里另一档锁还在」的假解锁。
        if (locked) {
          if (scope === 'instance' && identity.instanceId !== null) sets.instances.delete(identity.instanceId);
          else sets.types.delete(identity.itemId);
          locks = locks.filter((l) => l.key !== key);
        } else {
          if (scope === 'instance' && identity.instanceId !== null) sets.instances.add(identity.instanceId);
          else sets.types.add(identity.itemId);
        }
        ensurePanel().render(locks);
        decorate();
        toast(locked ? `已解锁「${name}」` : `已锁定「${name}」${scope === 'instance' ? '（只这一件）' : '（整类）'}`);
      } catch (e) {
        log.warn('锁定切换失败', e);
        toast('锁定通道不可用，请刷新页面重试');
      }
    };

    const onPanelAction = async (act: string, key?: string): Promise<void> => {
      if (act === 'open') {
        try { await browser.runtime.sendMessage({ type: MSG_LOCKED_OPEN }); }
        catch (e) { log.warn('打开管理页失败', e); }
        return;
      }
      if (act === 'verify') {
        sendSeen(true);
        toast('本轮校验完成：未在库存见到的锁会在管理页标出');
        return;
      }
      if (act === 'diag') {
        const data = {
          url: location.href,
          payloadRows, domRows, blocked, autoUnchecked,
          checkedLocked: checkedLockedRows().length,
          rows: {
            payload: [...seenKeys].slice(0, 30),
            sampleHtml: lastPayload.sample ?? '',
          },
          xhr: lastPayload,
          locks: locks.length,
        };
        const ok = await copyText(JSON.stringify(data, null, 2));
        toast(ok ? '诊断信息已复制到剪贴板（不含个人信息）' : '复制失败，请检查剪贴板权限');
        return;
      }
      if (act === 'unlock' && key) {
        try {
          const raw = await browser.runtime.sendMessage({ type: MSG_LOCKED_REMOVE, key });
          const r = raw && typeof raw === 'object' ? raw as { ok?: boolean } : null;
          if (!r?.ok) { toast('解锁失败'); return; }
          locks = locks.filter((l) => l.key !== key);
          ensurePanel().render(locks);
          await refresh();
          toast('已解锁');
        } catch (e) { log.warn('解锁失败', e); toast('解锁通道不可用'); }
      }
    };

    // 三层守卫（全部 capture，抢在 Torn 监听器之前）：
    // ① 已锁行上的复选框 / 动作控件直接拦；② 全选等全局控件拦；
    // ③ 提交出售/删除前复查「已锁行是否被勾上」，即使前两层被绕过也不会真的卖掉。
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest('[data-tci-lock-btn],[data-tci-panel]')) return;

      const row = rowOf(t);
      if (row?.hasAttribute('data-tci-locked')) {
        if (t.closest('input[type="checkbox"]')) {
          e.preventDefault(); e.stopPropagation();
          noteBlock(`「${rowName(row)}」已锁定，不能被勾选；请到「锁定物品」页解锁`);
          return;
        }
        const rowCtrl = t.closest('a,button,[role="button"],[data-action]');
        if (rowCtrl && isActionControl(rowCtrl)) {
          e.preventDefault(); e.stopPropagation();
          noteBlock(`「${rowName(row)}」已锁定：请到「锁定物品」页解锁后再操作`);
          return;
        }
        return;
      }

      const ctrl = t.closest('input[type="checkbox"],button,a,label,[role="checkbox"],[role="button"]');
      if (!ctrl) return;
      const meta = `${ctrl.getAttribute('aria-label') ?? ''} ${ctrl.getAttribute('title') ?? ''} ${ctrl.getAttribute('id') ?? ''} ${ctrl.getAttribute('name') ?? ''} ${ctrl.getAttribute('class') ?? ''} ${ctrl.textContent ?? ''}`;

      const outsideRow = !ctrl.closest(`${ROW_SEL}, ${SELL_ROW_SEL}`);

      // ② 全选不拦：让页面照常勾选，随后自动取消锁定项的勾选（第一层保险）。
      //    用 setTimeout 等 Torn 自己的 handler 跑完再取消，避免被它覆盖回来。
      if (document.querySelector('[data-tci-locked]') && SELECT_ALL_WORDS.test(meta)) {
        window.setTimeout(() => autoUncheckLocked(true), 0);
      }

      // ③ 最后一道：提交类按钮被点击时复查，仍有锁定行被勾上才拦（第二层保险）
      if (DESTRUCTIVE_WORDS.test(meta) && outsideRow) {
        const hit = checkedLockedRows();
        if (hit.length) {
          e.preventDefault(); e.stopPropagation();
          noteBlock(`有 ${hit.length} 件已锁定物品处于选中状态，已阻止出售/删除`);
        }
      }
    }, true);

    // 我们自己的按钮：capture 拦截 + stopPropagation，页面不会收到这次点击
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const btn = t.closest('[data-tci-lock-btn]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const row = rowOf(btn);
      if (row) void toggle(row);
    }, true);

    // 兜底感知：全选若由 Torn 脚本直接设置（不产生 change/click），提交前第③层仍会复查；
    // 普通 change 则在这里立刻自动取消锁定项勾选（第一层保险）。不派发合成事件，避免模拟操作。
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement) || t.type !== 'checkbox' || !t.checked) return;
      if (!t.closest('[data-tci-locked]')) return;
      autoUncheckLocked(true);
    });

    const onTt = (ev: Event): void => {
      const d = (ev as CustomEvent).detail;
      if (d && typeof d === 'object') {
        if (seenDetails.has(d)) return;
        seenDetails.add(d);
      }
      const feed = parseTtPayload(d);
      if (feed.kind === 'category' && feed.html) {
        const rows = parseRows(feed.html);
        payloadRows += rows.length;
        for (const r of rows) seenKeys.add(keyOf(r));
        lastPayload = {
          url: feed.url, length: feed.length,
          sample: rows[0]?.raw.slice(0, 400),
        };
        scheduleDecorate();
        scheduleSeen();
      } else if (feed.kind === 'detail' && feed.detail) {
        putDetail(detailCache, feed.detail);
      }
    };
    window.addEventListener('tt-xhr', onTt);
    document.addEventListener('tt-xhr', onTt);

    browser.runtime.onMessage.addListener((msg: unknown) => {
      const m = msg as { type?: string } | null;
      if (m?.type !== MSG_LOCKED_CHANGED) return;
      const c = msg as LockedChanged;
      if (typeof c.count === 'number' && Array.isArray(c.keys)) void refresh();
    });

    const style = document.createElement('style');
    style.id = 'tci-locked-style';
    style.textContent = DOC_CSS;
    (document.head ?? document.documentElement).appendChild(style);

    const boot = (): void => {
      if (hostInjected) return;
      hostInjected = true;
      ensurePanel();
      void refresh();
      const observer = new MutationObserver(() => scheduleDecorate());
      observer.observe(document.body, { childList: true, subtree: true });
      scheduleDecorate();

      // 旧脚本迁移：只在 item.php、只导一次（SW 侧还有 legacyDone 兜底）
      if (location.pathname.includes('item.php')) {
        try {
          const raw = localStorage.getItem('torn_locked_items');
          const namesRaw = localStorage.getItem('torn_locked_names');
          if (raw) {
            const items = JSON.parse(raw);
            const names = namesRaw ? JSON.parse(namesRaw) : {};
            void browser.runtime.sendMessage({ type: MSG_LOCKED_IMPORT_LEGACY, items, names })
              .then(() => refresh())
              .catch((e: unknown) => log.warn('旧脚本锁定数据导入失败', e));
          }
        } catch (e) { log.debug('没有可迁移的旧锁定数据', e); }
      }

      // 失效可见：4 秒后两个通道都 0 且页面明显有物品 → 面板黄条
      window.setTimeout(() => refreshMeta(), 4000);
    };
    if (document.body) boot();
    else document.addEventListener('DOMContentLoaded', boot, { once: true });
  },
});
