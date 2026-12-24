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
.tci-sub { flex:0 0 100%; margin-top:-1px; font-size:10px; color:#c9a227; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tci-foot { padding:7px 11px; color:#798294; font-size:10px; }
.tci-empty { padding:16px 11px; color:#9aa3b2; text-align:center; }
.tci-warn { color:#fbbf24; }
`;

class BazaarPanel {
  private fp: FloatPanel;
  /** 原始挂单 JSON 样本（诊断导出用，不参与判定） */
  private rawSamples: unknown[] = [];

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
    this.fp.setFoot(`<div class="tci-foot">同名商品全部挂单合计判定 · 点名字复制 · 搜索与购买由你完成 · 基准不保证成交 · 列表为进店扫描快照，已购/撤单的条目下次搜到该商品时才会刷新</div>`);
    // 点商品名复制到剪贴板
    this.fp.body.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.tci-name') as HTMLElement | null;
      if (!el) return;
      const name = el.dataset.name ?? '';
      void copyText(name).then((ok) => {
        if (!ok) { el.textContent = '复制失败'; return; }
        el.textContent = '✓ 已复制';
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
    if (deals.length === 0) {
      const hint = blocked > 0 ? `未发现可买的便宜货（${blocked} 件为锁定抽奖商品，已排除）` : '未发现便宜货（池内物品需先在扫货页配置）';
      this.fp.setBody(`<div class="tci-empty">${hint}</div>`);
      return;
    }
    this.fp.setBody(deals.map((d) => {
      const label = d.reason === 'pool' ? (d.profileId === 'A' ? '配置A' : '配置B') : 'NPC回收';
      const src = d.baseSource === 'sellPrice' ? '官方回收价' : '市场价';
      // 「最高价在哪卖」：官方回收口径显示 中文国名 · 店名 + 基准价；市场价（配置 B）无地点，只标基准
      const place = d.baseCountry ? `${regionZh(d.baseCountry)}${d.baseShop ? ` · ${d.baseShop}` : ''}` : '';
      const bestLine = d.baseSource === 'sellPrice'
        ? (place ? `最高价：${place} ${fmtMoney(d.base)}` : `最高价：${fmtMoney(d.base)}（${src}）`)
        : `基准：${src} ${fmtMoney(d.base)}`;
      const tip = `基准 ${fmtMoney(d.base)}（${src}${place ? ` · ${place}` : ''}）· 点位 ${d.pct.toFixed(1)}%`;
      return `<div class="tci-row">
        <button class="tci-name" data-name="${escapeAttr(d.name)}" title="点击复制：${escapeAttr(d.name)}">${escapeHtml(d.name)}</button>
        <span class="tci-price" title="最低单价 × 合计数量 · ${d.rows} 条挂单">${fmtMoney(d.price)} ×${d.qty}${d.rows > 1 ? ` · ${d.rows}条` : ''}</span>
        <span class="tci-profit" title="全买利润与利润率 · ${escapeAttr(tip)}">+${fmtMoney(d.profit)} · ${d.pct.toFixed(1)}%</span>
        <span class="tci-badge ${d.reason === 'npc' ? 'npc' : ''}" title="${escapeAttr(tip)}">${label}</span>
        <span class="tci-sub" title="${escapeAttr(tip)}">${escapeHtml(bestLine)}</span>
      </div>`;
    }).join(''));
  }

  warn(msg: string): void {
    this.fp.setMetaHtml(`<span class="tci-warn">${escapeHtml(msg)}</span>`, true);
  }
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
