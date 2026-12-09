// bazaar 捡漏侧栏 · 隔离世界内容脚本（无 MAIN world 脚本，遵守审核 C1）
//
// 职责：被动监听 Torn bazaar 页自身 dispatch 的 window 'tt-fetch' CustomEvent →
//   读出商品 JSON（itemID/name/price/amount/sell，零请求）→ 交 SW 评定 →
//   在页面右侧注入 Shadow DOM 侧栏 → 点商品名复制到剪贴板。
// 红线：只读页面自有事件、只读本地扩展数据、只写本地剪贴板；不爬接口、不模拟点击、
//   不自动搜索、不代买。用户自己搜索与下单（docs/weav3r/需求文档-bazaar侧栏.md）。
import { defineContentScript, browser } from '#imports';
import {
  MSG_BAZAAR_EVAL,
  accumulateRows,
  countBlocked,
  fmtMoney,
  parseBazaarDetail,
  storeSwitched,
  type BazaarDeal,
  type BazaarInfo,
  type BazaarRow,
} from '../lib/deals';
import { logger } from '../lib/core/log';

const log = logger('bazaar');

const CSS = `
:host { all: initial; }
.tci-panel {
  position: fixed; top: 76px; right: 12px; width: 340px; max-height: calc(100vh - 100px);
  display: flex; flex-direction: column; z-index: 2147483000;
  background: #16181d; color: #e7e9ee; border: 1px solid #3b4150; border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0,0,0,.5);
  font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
.tci-head { display:flex; align-items:center; gap:6px; padding:9px 11px; border-bottom:1px solid #303542; flex:0 0 auto; }
.tci-title { font-weight:600; font-size:13px; flex:1; color:#7dd3fc; }
.tci-icon { background:none; border:none; color:#9aa3b2; cursor:pointer; font-size:15px; padding:0 4px; line-height:1; }
.tci-icon:hover { color:#fff; }
.tci-meta { padding:6px 11px; color:#9aa3b2; border-bottom:1px solid #262b36; font-size:11px; flex:0 0 auto; }
.tci-list { overflow:auto; padding:4px 0; }
.tci-row { display:flex; align-items:center; gap:7px; padding:6px 11px; border-bottom:1px solid #242935; }
.tci-row:hover { background:#1d212a; }
.tci-name { flex:1; text-align:left; background:none; border:none; padding:0; color:#7dd3fc; cursor:pointer; font:inherit; font-weight:600; }
.tci-name:hover { text-decoration:underline; color:#bae6fd; }
.tci-price { color:#c3c9d4; white-space:nowrap; }
.tci-profit { color:#4ade80; font-weight:600; white-space:nowrap; min-width:76px; text-align:right; }
.tci-badge { font-size:10px; padding:1px 5px; border-radius:8px; background:#26303f; color:#93c5fd; white-space:nowrap; }
.tci-badge.npc { background:#3a2f22; color:#fcd34d; }
.tci-foot { padding:7px 11px; color:#798294; font-size:10px; border-top:1px solid #303542; flex:0 0 auto; }
.tci-empty { padding:16px 11px; color:#9aa3b2; text-align:center; }
.tci-warn { color:#fbbf24; }
`;

class BazaarPanel {
  private host: HTMLElement;
  private root: ShadowRoot;
  private meta: HTMLElement;
  private list: HTMLElement;
  private collapsed = false;
  /** 原始挂单 JSON 样本（诊断导出用，不参与判定） */
  private rawSamples: unknown[] = [];

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'tci-bazaar-assist';
    this.root = this.host.attachShadow({ mode: 'open' });
    this.root.innerHTML = `<style>${CSS}</style>
      <div class="tci-panel">
        <div class="tci-head">
          <span class="tci-title">bazaar 捡漏</span>
          <button class="tci-icon" data-act="diag" title="导出原始商品数据（诊断用）">ⓘ</button>
          <button class="tci-icon" data-act="fold" title="折叠">−</button>
          <button class="tci-icon" data-act="close" title="关闭">×</button>
        </div>
        <div class="tci-meta">等待页面数据…</div>
        <div class="tci-list"><div class="tci-empty">扫描中</div></div>
        <div class="tci-foot">同名商品全部挂单合计判定 · 点名字复制 · 搜索与购买由你完成 · 基准不保证成交 · 列表为进店扫描快照，已购/撤单的条目下次搜到该商品时才会刷新</div>
      </div>`;
    (document.body ?? document.documentElement).appendChild(this.host);
    this.meta = this.root.querySelector('.tci-meta') as HTMLElement;
    this.list = this.root.querySelector('.tci-list') as HTMLElement;
    this.root.addEventListener('click', (e) => this.onClick(e));
  }

  private onClick(e: Event): void {
    const el = e.target as HTMLElement;
    const act = el.dataset?.act;
    if (act === 'close') { this.host.remove(); return; }
    if (act === 'diag') {
      const data = JSON.stringify(this.rawSamples.slice(0, 3), null, 2);
      void copyText(data).then((ok) => {
        el.textContent = ok ? '✓' : '!';
        el.title = ok ? '已复制 3 条原始商品数据到剪贴板' : '复制失败';
        window.setTimeout(() => { el.textContent = 'ⓘ'; }, 1500);
      });
      return;
    }
    if (act === 'fold') {
      this.collapsed = !this.collapsed;
      const l = this.root.querySelector('.tci-list') as HTMLElement;
      const f = this.root.querySelector('.tci-foot') as HTMLElement;
      l.style.display = this.collapsed ? 'none' : '';
      f.style.display = this.collapsed ? 'none' : '';
      el.textContent = this.collapsed ? '+' : '−';
      return;
    }
    if (el.classList.contains('tci-name')) {
      const name = el.dataset.name ?? '';
      void copyText(name).then((ok) => {
        if (!ok) { el.textContent = '复制失败'; return; }
        el.textContent = '✓ 已复制';
        window.setTimeout(() => { el.textContent = name; }, 1200);
      });
    }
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
    this.meta.textContent = `${who}已扫描 ${count} 件${skip} · ${events} 次数据更新`;
  }

  render(deals: BazaarDeal[], info: BazaarInfo | null, count: number, events: number, blocked = 0): void {
    this.setMeta(info, count, events, blocked);
    if (deals.length === 0) {
      const hint = blocked > 0 ? `未发现可买的便宜货（${blocked} 件为锁定抽奖商品，已排除）` : '未发现便宜货（池内物品需先在扫货页配置）';
      this.list.innerHTML = `<div class="tci-empty">${hint}</div>`;
      return;
    }
    this.list.innerHTML = deals.map((d) => {
      const label = d.reason === 'pool' ? (d.profileId === 'A' ? '配置A' : '配置B') : 'NPC回收';
      const src = d.baseSource === 'sellPrice' ? '官方回收价' : '市场价';
      return `<div class="tci-row">
        <button class="tci-name" data-name="${escapeAttr(d.name)}" title="点击复制：${escapeAttr(d.name)}">${escapeHtml(d.name)}</button>
        <span class="tci-price" title="最低单价 × 合计数量 · ${d.rows} 条挂单">${fmtMoney(d.price)} ×${d.qty}${d.rows > 1 ? ` · ${d.rows}条` : ''}</span>
        <span class="tci-profit">+${fmtMoney(d.profit)}</span>
        <span class="tci-badge ${d.reason === 'npc' ? 'npc' : ''}" title="基准 ${fmtMoney(d.base)}（${src}）· 点位 ${d.pct.toFixed(1)}%">${label}</span>
      </div>`;
    }).join('');
  }

  warn(msg: string): void {
    this.meta.innerHTML = `<span class="tci-warn">${escapeHtml(msg)}</span>`;
  }
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
}
function escapeAttr(s: string): string { return escapeHtml(s).replace(/'/g, '&#39;'); }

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
        if (next !== null) ownerId = next;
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
    log.info('bazaar 侧栏已注入（等待 tt-fetch 事件）');
    // 诊断：若事件通道变更（Torn 改版），明确提示而不是静默空白
    window.setTimeout(() => {
      if (events === 0) ensurePanel().warn('未捕获页面数据事件，请刷新 bazaar 页；若持续如此可能是页面事件通道变更');
    }, 4000);
  },
});
