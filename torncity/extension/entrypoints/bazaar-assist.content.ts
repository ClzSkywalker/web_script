// bazaar 捡漏侧栏 · 隔离世界内容脚本（无 MAIN world 脚本，遵守审核 C1）
//
// 职责：被动监听 Torn bazaar 页自身 dispatch 的 window 'tt-fetch' CustomEvent →
//   读出商品 JSON（itemID/name/price/amount/sell）与店主人 UID → 交 SW 评定 + 读取卖家档案
//   （1 次官方只读 profile+personalstats + 1 次 ffscouter 可选权限，60s 缓存，需求 F4）→
//   在页面右侧注入 Shadow DOM 侧栏 → 点商品名填入页面搜索框并复制到剪贴板；底部「清空搜索框」按钮清空页面搜索框。
// 红线：只读页面自有事件、只读本地扩展数据、只写页面搜索框输入值（不提交/不点击/不发请求）、
//   只写本地剪贴板；不爬接口、不模拟点击、不自动搜索、不代买。
//   点击商品名预填搜索框是用户 2026-12-27 明确要求的灰区辅助（SD-5，见安全设计决策基线）；
//   用户自己按回车/点放大镜搜索与下单（docs/weav3r/需求文档-bazaar侧栏.md）。
import { defineContentScript, browser } from '#imports';
import {
  MSG_BAZAAR_EVAL,
  MSG_BAZAAR_OWNER,
  accumulateRows,
  countBlocked,
  fmtMoney,
  onlineZh,
  ownerIdFromBazaarUrl,
  parseBazaarDetail,
  storeSwitched,
  type BazaarDeal,
  type BazaarInfo,
  type BazaarOwnerInfo,
  type BazaarOwnerResponse,
  type BazaarRow,
} from '../lib/deals';
import { escapeAttr, escapeHtml, FloatPanel } from '../lib/ui/floatPanel';
import { regionZh } from '../lib/catalog/regions';
import { logger } from '../lib/core/log';

const log = logger('bazaar');

/** 业务自有样式：列表行 / 徽章 / foot 文案（窗口壳样式来自 FloatPanel 基础样式） */
const BIZ_CSS = `
.tci-list { padding: 4px 0; }
.tci-row { display:flex; align-items:center; gap:7px; flex-wrap:wrap; padding:6px 11px; border-bottom:1px solid #242935; }
.tci-row:hover { background:#1d212a; }
.tci-name { flex:1; text-align:left; background:none; border:none; padding:0; color:#7dd3fc; cursor:pointer; font:inherit; font-weight:600; }
.tci-name:hover { text-decoration:underline; color:#bae6fd; }
.tci-price { color:#c3c9d4; white-space:nowrap; }
.tci-profit { color:#4ade80; font-weight:600; white-space:nowrap; min-width:104px; text-align:right; }
.tci-badge { font-size:10px; padding:1px 5px; border-radius:8px; background:#26303f; color:#93c5fd; white-space:nowrap; }
.tci-badge.npc { background:#3a2f22; color:#fcd34d; }
.tci-badge.special { background:#3b2452; color:#d8b4fe; }
.tci-sub { flex:0 0 100%; margin-top:-1px; font-size:10px; color:#c9a227; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tci-foot { padding:7px 11px; color:#798294; font-size:10px; }
.tci-foot-btn { display:inline-flex; align-items:center; gap:4px; margin-bottom:5px; padding:2px 8px; border:1px solid #3b4150; border-radius:6px; background:#1f2430; color:#c3c9d4; cursor:pointer; font:inherit; font-size:10px; }
.tci-foot-btn:hover { background:#28303e; color:#fff; border-color:#4b5568; }
.tci-foot-btn.ok { color:#4ade80; border-color:#2f5d45; }
.tci-empty { padding:16px 11px; color:#9aa3b2; text-align:center; }
.tci-warn { color:#fbbf24; }
.tci-owner { padding:7px 11px; border-bottom:1px solid #242935; background:#171b24; }
.tci-owner-top { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px; }
.tci-owner-name { font-weight:600; color:#e5e7eb; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:170px; }
.tci-owner-loading { padding:7px 11px; border-bottom:1px solid #242935; font-size:10px; color:#8b93a1; }
.tci-owner-note { margin-top:3px; font-size:10px; color:#8b93a1; }
.tci-kv { display:flex; gap:10px; flex-wrap:wrap; font-size:10px; color:#9aa3b2; }
.tci-kv b { color:#d5dae3; font-weight:600; }
.tci-ob { font-size:10px; padding:1px 6px; border-radius:8px; background:#26303f; color:#9aa3b2; white-space:nowrap; }
.tci-ob.on { background:#1f3a2c; color:#4ade80; }
.tci-ob.idle { background:#3a3220; color:#fbbf24; }
.tci-ob.off, .tci-ob.unk { background:#2a2d36; color:#8b93a1; }
.tci-tier { font-size:10px; padding:1px 6px; border-radius:8px; font-weight:600; white-space:nowrap; }
.tci-tier.good { background:#1f3a2c; color:#4ade80; }
.tci-tier.bad { background:#3a3220; color:#fbbf24; }
.tci-tier.evil { background:#3f2020; color:#f87171; }
`;

type OwnerView =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; info: BazaarOwnerInfo }
  | { status: 'error'; message: string };

class BazaarPanel {
  private fp: FloatPanel;
  /** 原始挂单 JSON 样本（诊断导出用，不参与判定） */
  private rawSamples: unknown[] = [];
  private owner: OwnerView = { status: 'idle' };
  private hasDealsRender = false;
  private lastDeals: BazaarDeal[] = [];
  private lastBlocked = 0;

  constructor() {
    this.fp = new FloatPanel({
      id: 'bazaar-deals',
      title: 'bazaar 捡漏',
      width: 340,
      closable: true,
      actions: [{ act: 'diag', icon: 'ⓘ', title: '导出原始商品数据（诊断用）' }],
      css: BIZ_CSS,
      onAction: (act, el) => {
        if (act !== 'diag') return;   // close 已由组件销毁
        const data = JSON.stringify(this.rawSamples.slice(0, 3), null, 2);
        void copyText(data).then((ok) => {
          el.textContent = ok ? '✓' : '!';
          el.title = ok ? '已复制 3 条原始商品数据到剪贴板' : '复制失败';
          window.setTimeout(() => { el.textContent = 'ⓘ'; }, 1500);
        });
      },
    });
    this.fp.setFoot(`<div class="tci-foot"><button class="tci-foot-btn" type="button" data-act="clear-search" title="清空 Torn 页面搜索框里的搜索词（不提交搜索）">清空搜索框</button><div>同名商品全部挂单合计判定 · 点名字填入搜索框并复制 · 搜索与购买由你完成 · 基准不保证成交 · 列表为进店扫描快照，已购/撤单的条目下次搜到该商品时才会刷新</div></div>`);
    // 清空 Torn 页面搜索框（仅写值 + 聚焦，不提交搜索）
    this.fp.foot.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest?.('.tci-foot-btn') as HTMLElement | null;
      if (!btn) return;
      const ok = clearBazaarSearchInput();
      btn.textContent = ok ? '✓ 已清空' : '未找到搜索框';
      btn.classList.toggle('ok', ok);
      window.setTimeout(() => {
        btn.textContent = '清空搜索框';
        btn.classList.remove('ok');
      }, 1200);
    });
    // 点商品名：填入 Torn 页面搜索框（仅写值，不提交）+ 复制到剪贴板
    this.fp.body.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.tci-name') as HTMLElement | null;
      if (!el) return;
      const name = el.dataset.name ?? '';
      if (!name) return;
      const copied = copyText(name);
      const filled = fillBazaarSearchInput(name);
      void copied.then((ok) => {
        if (!filled && !ok) { el.textContent = '填入/复制失败'; return; }
        el.textContent = filled ? '✓ 已填入' : '✓ 已复制';
        window.setTimeout(() => { el.textContent = name; }, 1200);
      });
    });
  }

  captureRaw(rows: readonly unknown[] | undefined): void {
    if (!Array.isArray(rows)) return;
    for (const r of rows) {
      if (this.rawSamples.length >= 3) break;
      this.rawSamples.push(r);
    }
  }

  setMeta(info: BazaarInfo | null, count: number, events: number, blocked = 0): void {
    const who = info?.ownerName ? `${info.ownerName} 的 bazaar · ` : '';
    const skip = blocked > 0 ? ` · 跳过 ${blocked} 件锁定` : '';
    this.fp.setMeta(`${who}已扫描 ${count} 件${skip} · ${events} 次数据更新`);
  }

  render(deals: BazaarDeal[], info: BazaarInfo | null, count: number, events: number, blocked = 0): void {
    this.setMeta(info, count, events, blocked);
    this.lastDeals = deals;
    this.lastBlocked = blocked;
    this.hasDealsRender = true;
    this.paint();
  }

  setOwner(view: OwnerView): void {
    this.owner = view;
    this.paint();
  }

  private paint(): void {
    const ownerHtml = this.ownerHtml();
    if (!this.hasDealsRender) {
      this.fp.setBody(ownerHtml);
      return;
    }
    const deals = this.lastDeals;
    const blocked = this.lastBlocked;
    if (deals.length === 0) {
      const hint = blocked > 0 ? `未发现可买的便宜货（${blocked} 件为锁定抽奖商品，已排除）` : '未发现便宜货（池内物品需先在扫货页配置）';
      this.fp.setBody(`${ownerHtml}<div class="tci-empty">${hint}</div>`);
      return;
    }
    const rowsHtml = deals.map((d) => {
      const label = d.reason === 'pool' ? (d.profileId === 'A' ? '配置A' : '配置B') : 'NPC回收';
      const src = d.baseSource === 'sellPrice' ? '官方回收价' : (d.baseSource ? '市场价' : '');
      // 「最高价在哪卖」：官方回收口径显示 中文国名 · 店名 + 基准价；市场价（配置 B）无地点，只标基准
      const place = d.baseCountry ? `${regionZh(d.baseCountry)}${d.baseShop ? ` · ${d.baseShop}` : ''}` : '';
      const baseText = d.base != null ? fmtMoney(d.base) : '待补';
      const bestLine = d.base == null
        ? '基准待补'
        : d.baseSource === 'sellPrice'
          ? (place ? `最高价：${place} ${baseText}` : `最高价：${baseText}（${src}）`)
          : `基准：${src} ${baseText}`;
      const tip = d.base == null
        ? `基准待补 · 点位 ${d.pct.toFixed(1)}%`
        : `基准 ${baseText}（${src}${place ? ` · ${place}` : ''}）· 点位 ${d.pct.toFixed(1)}%`;
      // 特殊价值过滤命中：用价格/折价文案替代利润，徽章标「特殊」
      const isSpecial = d.specialHit === true;
      const profitHtml = isSpecial
        ? (d.specialMode === 'priceBelow'
          ? `价 ${fmtMoney(d.price)} &lt; ${fmtMoney(d.specialValue ?? 0)}`
          : `低 ${fmtMoney(d.specialValue ?? 0)} · 基准 ${baseText}`)
        : `+${fmtMoney(d.profit)} · ${d.pct.toFixed(1)}%`;
      const badgeCls = isSpecial ? 'special' : (d.reason === 'npc' ? 'npc' : '');
      const badgeLabel = isSpecial ? '特殊' : label;
      const subLine = isSpecial ? '' : `<span class="tci-sub" title="${escapeAttr(tip)}">${escapeHtml(bestLine)}</span>`;
      return `<div class="tci-row">
        <button class="tci-name" data-name="${escapeAttr(d.name)}" title="点击填入搜索框并复制：${escapeAttr(d.name)}">${escapeHtml(d.name)}</button>
        <span class="tci-price" title="最低单价 × 合计数量 · ${d.rows} 条挂单">${fmtMoney(d.price)} ×${d.qty}${d.rows > 1 ? ` · ${d.rows}条` : ''}</span>
        <span class="tci-profit" title="${escapeAttr(isSpecial ? `特殊价值过滤：${d.specialMode === 'priceBelow' ? `价格低于目标 ${fmtMoney(d.specialValue ?? 0)}` : `比基准 ${baseText} 低 ≥ ${fmtMoney(d.specialValue ?? 0)}`}` : tip)}">${profitHtml}</span>
        <span class="tci-badge ${badgeCls}" title="${escapeAttr(tip)}">${badgeLabel}</span>
        ${subLine}
      </div>`;
    }).join('');
    this.fp.setBody(ownerHtml + rowsHtml);
  }

  private ownerHtml(): string {
    const o = this.owner;
    if (o.status === 'idle') return '';
    if (o.status === 'loading') return '<div class="tci-owner-loading">卖家信息读取中…</div>';
    if (o.status === 'error') {
      return `<div class="tci-owner"><div class="tci-owner-note tci-warn">卖家信息不可用：${escapeHtml(o.message)}</div></div>`;
    }
    const i = o.info;
    const onlineCls = i.online === 'Online' ? 'on' : i.online === 'Idle' ? 'idle' : i.online === 'Offline' ? 'off' : 'unk';
    const tierCls = i.tier === '大恶人' ? 'evil' : i.tier === '坏人' ? 'bad' : 'good';
    const ffTxt = i.ff != null ? i.ff.toFixed(2) : '—';
    const bsTxt = i.bsHuman ?? (i.bs != null ? String(i.bs) : '');
    const ffTip = i.ffNote ? `FF 不可用：${i.ffNote}` : (bsTxt ? `BS 估算 ${bsTxt}` : 'BS 估算暂无');
    const actionTip = `最后动作 ${i.online || '未知'}${i.onlineTs ? `（${new Date(i.onlineTs * 1000).toLocaleString()}）` : ''} · 状态 ${i.state || '未知'}`;
    const scoreTxt = i.score != null ? String(i.score) : '—';
    const scoreTip = '坏比指数 = parseInt(敌人/10 - 好友/20 + mug额/2e8 + 收到悬赏/50)'
      + ` · 敌人 ${i.enemies ?? '—'} / 好友 ${i.friends ?? '—'} / mug 额 ${i.mugged ?? '—'} / 收到悬赏 ${i.bountiesReceived ?? '—'}`
      + ' · 0及以下 大善人 / 1-10 好人 / 11-100 坏人 / >100 大恶人';
    const tierTip = `坏比指数 ${scoreTxt} · 0及以下 大善人 / 1-10 好人 / 11-100 坏人 / >100 大恶人`;
    const tierHtml = i.tier
      ? `<span class="tci-tier ${tierCls}" title="${escapeAttr(tierTip)}">${i.tier}</span>`
      : '<span class="tci-tier bad" title="缺少敌人/好友数量，无法计算坏比指数">分级不可用</span>';
    return `<div class="tci-owner">
      <div class="tci-owner-top">
        <span class="tci-owner-name" title="${escapeAttr(i.name || `UID ${i.ownerId}`)}">${escapeHtml(i.name || `UID ${i.ownerId}`)}</span>
        <span class="tci-ob ${onlineCls}" title="${escapeAttr(actionTip)}">${onlineZh(i.online)}</span>
        ${tierHtml}
      </div>
      <div class="tci-kv">
        <span>等级 <b>${i.level ?? '—'}</b></span>
        <span title="${escapeAttr(ffTip)}">FF <b>${ffTxt}</b></span>
        <span title="${escapeAttr(`敌人 ${i.enemies ?? '—'} · 好友 ${i.friends ?? '—'}`)}">敌人 <b>${i.enemies ?? '—'}</b></span>
        <span title="${escapeAttr(scoreTip)}">坏比 <b>${scoreTxt}</b></span>
      </div>
      ${i.ffNote ? `<div class="tci-owner-note">FF 不可用：${escapeHtml(i.ffNote)}</div>` : ''}
    </div>`;
  }

  warn(msg: string): void {
    this.fp.setMetaHtml(`<span class="tci-warn">${escapeHtml(msg)}</span>`, true);
  }
}

/* ---------- 页面搜索框预填（SD-5：只写值 + 聚焦，不提交 / 不点击 / 不回车 / 不发请求） ---------- */

function isVisibleEl(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

/**
 * 在当前页面找 bazaar 搜索框（按 2026-12-27 截图：列表工具栏内 placeholder 为 `search...`）。
 * 不依赖单一 Torn 类名：按 placeholder / name / type=search 收集可见输入框，再按
 * 「精确 search 占位 + bazaar 语义 + 位于主内容区（排除站点头尾导航）」打分取最高。
 */
function findBazaarSearchInput(doc: Document = document): HTMLInputElement | null {
  const selectors = [
    'input[name="searchname" i]',
    'input#searchname',
    'input#searchName',
    'input[placeholder*="search" i]',
    'input[aria-label*="search" i]',
    'input[type="search"]',
    'input.search-input',
    '.search-wrap input[type="text"]',
  ];
  const seen = new Set<HTMLInputElement>();
  let best: HTMLInputElement | null = null;
  let bestScore = 0;
  for (const sel of selectors) {
    let list: NodeListOf<HTMLInputElement>;
    try { list = doc.querySelectorAll<HTMLInputElement>(sel); } catch { continue; }
    for (const input of Array.from(list)) {
      if (seen.has(input)) continue;
      seen.add(input);
      const type = (input.getAttribute('type') ?? 'text').toLowerCase();
      if (type !== 'text' && type !== 'search') continue;
      if (input.disabled || input.readOnly || !isVisibleEl(input)) continue;
      let score = 10; // 能进入候选池即说明命中了 search 相关选择器
      const ph = (input.getAttribute('placeholder') ?? '').trim();
      if (/^search(\.{3}|…)?$/i.test(ph)) score += 100;
      else if (/search/i.test(ph)) score += 60;
      const meta = `${input.name} ${input.id} ${input.className} ${input.getAttribute('aria-label') ?? ''}`;
      if (/searchname|bazaar/i.test(meta)) score += 80;
      else if (/search/i.test(meta)) score += 30;
      if (input.closest('[id*="bazaar" i], [class*="bazaar" i]')) score += 60;
      const inChrome = !!input.closest('header, nav, #header, .header-wrap, #topHeader, [role="navigation"]');
      if (inChrome) score -= 300;
      if (score > bestScore) { bestScore = score; best = input; }
    }
  }
  return best;
}

/** 原生 value setter + input/change（React 受控输入可感知）；读回校验，不触发搜索 */
function setBazaarSearchValue(input: HTMLInputElement, value: string): boolean {
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (desc?.set) desc.set.call(input, value);
    else input.value = value;
  } catch {
    try { input.value = value; } catch { return false; }
  }
  if (input.value !== value) return false;
  try {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch { /* 值已写入即可 */ }
  return true;
}

/** 聚焦搜索框并把光标放到指定位置（防页面滚动跳动） */
function focusSearchInput(input: HTMLInputElement, caret: number): void {
  try {
    input.focus({ preventScroll: true });
    input.setSelectionRange(caret, caret);
  } catch { /* 聚焦失败不影响已写入的值 */ }
}

/** 写入 Torn 页面搜索框物品名；只写值不触发搜索 */
function fillBazaarSearchInput(name: string): boolean {
  const input = findBazaarSearchInput();
  if (!input) return false;
  if (!setBazaarSearchValue(input, name)) return false;
  focusSearchInput(input, name.length);
  return true;
}

/** 清空 Torn 页面搜索框；只写空值不触发搜索 */
function clearBazaarSearchInput(): boolean {
  const input = findBazaarSearchInput();
  if (!input) return false;
  if (!setBazaarSearchValue(input, '')) return false;
  focusSearchInput(input, 0);
  return true;
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 回退 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

export default defineContentScript({
  matches: ['https://www.torn.com/bazaar.php*'],
  runAt: 'document_start',
  main() {
    let rows: BazaarRow[] = [];
    let info: BazaarInfo | null = null;
    let ownerId: number | null = null; // 换店判定用：ownerId 变化才清空累积（start=0 不再清空——搜索/翻页也是 start=0）
    let ownerLoadedId: number | null = null; // 已发起档案读取的卖家（换店才重拉；同页不重复请求）
    let ownerReqSeq = 0;
    let events = 0;
    let panel: BazaarPanel | null = null;
    let timer: number | null = null;
    let inFlight = false;
    let requeue = false;
    const seenDetails = new WeakSet<object>();

    const ensurePanel = (): BazaarPanel => {
      if (!panel) panel = new BazaarPanel();
      return panel;
    };

    const loadOwner = async (id: number): Promise<void> => {
      ownerLoadedId = id;   // 请求发出即占位：同店后续事件不重复发请求
      const seq = ++ownerReqSeq;
      ensurePanel().setOwner({ status: 'loading' });
      // 失败释放占位：限速 / 网络抖动后同一家店的后续 tt-fetch（翻页 / 搜索）可重试，
      // 不把卖家信息永久钉在错误态（切店或刷新同样会重拉）
      const fail = (message: string): void => {
        ownerLoadedId = null;
        ensurePanel().setOwner({ status: 'error', message });
      };
      try {
        const raw: unknown = await browser.runtime.sendMessage({ type: MSG_BAZAAR_OWNER, ownerId: id });
        if (seq !== ownerReqSeq) return;   // 已切店，丢弃旧卖家的迟到响应
        const resp = raw && typeof raw === 'object' ? raw as BazaarOwnerResponse : null;
        if (resp?.error) { fail(resp.error); return; }
        if (!resp?.info) { fail('卖家信息为空'); return; }
        ensurePanel().setOwner({ status: 'ready', info: resp.info });
      } catch (e) {
        if (seq !== ownerReqSeq) return;
        log.warn('卖家信息消息失败', e);
        fail('卖家信息通道不可用');
      }
    };

    const evaluate = async (): Promise<void> => {
      if (inFlight) { requeue = true; return; }
      inFlight = true;
      try {
        const raw: unknown = await browser.runtime.sendMessage({ type: MSG_BAZAAR_EVAL, rows });
        const resp = raw && typeof raw === 'object' ? raw as { deals?: BazaarDeal[]; error?: string } : null;
        if (resp?.error) { ensurePanel().warn(`评定失败：${resp.error}`); return; }
        ensurePanel().render(resp?.deals ?? [], info, rows.length, events, countBlocked(rows));
      } catch (e) {
        log.warn('评定消息失败', e);
        ensurePanel().warn('评定通道不可用，请刷新页面重试');
      } finally {
        inFlight = false;
        if (requeue) { requeue = false; schedule(); }
      }
    };

    const schedule = (): void => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = null; void evaluate(); }, 250);
    };

    // tt-fetch 是页面自己 dispatch 的 CustomEvent：只读旁路，等同 DevTools 看网络响应。
    const onTtFetch = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail;
      if (detail && typeof detail === 'object') {
        if (seenDetails.has(detail)) return;   // window + document 双监听去重
        seenDetails.add(detail);
      }
      const feed = parseBazaarDetail(detail);
      if (!feed) return;
      // 换店判定：getBazaarContent 的 ownerId 变化才清空旧店累积。start=0 不再清空——
      // 搜索 / 翻页同样以 start=0 开批，按它清空会把其他便宜货一起丢掉（2026-12-09 实机反馈）
      if (feed.info) {
        const next = feed.info.ownerId;
        if (storeSwitched(ownerId, next)) { rows = []; events = 0; }
        if (next !== null) {
          ownerId = next;
          if (next !== ownerLoadedId) void loadOwner(next);
        }
        info = feed.info;
      }
      events++;
      ensurePanel().captureRaw(feed.rawRows);
      rows = accumulateRows(rows, feed);
      log.info(`捕获 bazaar 数据：累计 ${rows.length} 件（事件 ${events}）`);
      ensurePanel().setMeta(info, rows.length, events, countBlocked(rows));
      schedule();
    };

    window.addEventListener('tt-fetch', onTtFetch);
    document.addEventListener('tt-fetch', onTtFetch);
    // 卖空的 bazaar 不会触发 tt-fetch：URL 带 userId 时直接拉卖家档案，不依赖商品事件
    const initialOwner = ownerIdFromBazaarUrl(window.location.href);
    if (initialOwner !== null) {
      ownerId = initialOwner;
      void loadOwner(initialOwner);
    }
    log.info('bazaar 侧栏已注入（等待 tt-fetch 事件）');
    // 诊断：若事件通道变更（Torn 改版）或本店已售空，明确提示而不是静默空白
    window.setTimeout(() => {
      if (events === 0) ensurePanel().warn('未捕获商品数据（本店可能已售空，或页面事件通道变更）；可刷新 bazaar 页重试');
    }, 4000);
  },
});
