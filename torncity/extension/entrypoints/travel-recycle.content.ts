// 飞行页（Torn Travel）左上角「海外回收」浮窗 · 隔离世界内容脚本
//
// 职责：展示「哪些国家回收哪些物品、按利润排序」；打开「只看我的库存」后只列我持有、且该城收购的货
//   （库存来自官方 /v2/user/inventory 分页，5min 缓存；见 docs/飞花/技术文档.md §9）。
//   数据一律来自 SW 中转的官方价格池（/v2/torn/items value.shops[]，6h 缓存；点刷新才发 1 次请求），
//   无 key 退包内静态快照。
// 红线：只写自己的 Shadow DOM 浮窗（FloatPanel），不改 Torn 节点、不拦截页面事件、不代买不代飞；
//   买卖与飞行由用户自己操作（docs/海外回收/需求文档.md §1 红线评估）。
import { defineContentScript, browser } from '#imports';
import { FloatPanel, escapeAttr, escapeHtml } from '../lib/ui/floatPanel';
import { logger } from '../lib/core/log';
import { fmtClockAuto, fmtMoney, fmtShort } from '../lib/utils/format';
import {
  MSG_RECYCLE_DATA, RECYCLE_CAPACITY,
  bestSellIndex, betterSellHint,
  panelView, sortRecycleRows, summarizeCountries,
  type BetterSellHint, type OwnedRecycleRow, type RecyclePayload, type RecycleResponse, type RecycleRow, type RecycleSort,
} from '../lib/recycle';

const log = logger('recycle');

const CSS = `
.rx-chips { display:flex; flex-wrap:wrap; gap:4px; padding:6px 9px; border-bottom:1px solid #262b36; }
.rx-chip { background:#232833; border:1px solid #343b4a; color:#c3c9d4; border-radius:10px;
  padding:1px 7px; font:inherit; font-size:11px; line-height:1.5; cursor:pointer; white-space:nowrap; }
.rx-chip:hover { background:#2c3341; color:#fff; }
.rx-chip.on { background:#1e3a52; border-color:#2f6f99; color:#bae6fd; }
.rx-bar { display:flex; align-items:center; gap:4px; padding:5px 9px; border-bottom:1px solid #242935; }
.rx-toggle { margin-left:auto; background:none; border:1px solid #343b4a; color:#9aa3b2; font:inherit;
  font-size:11px; padding:1px 6px; border-radius:4px; cursor:pointer; }
.rx-toggle:hover { color:#fff; }
.rx-toggle.on { border-color:#2f6f99; color:#bae6fd; background:#1e3a52; }
.rx-row { display:flex; align-items:center; gap:7px; padding:6px 9px; border-bottom:1px solid #242935; }
.rx-row:hover { background:#1d212a; }
.rx-row.down .rx-name { color:#9aa3b2; }
.rx-icon { width:26px; height:26px; object-fit:contain; flex:0 0 auto; }
.rx-main { flex:1; min-width:0; }
.rx-name { color:#e7e9ee; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
/* 物品名可点复制：继承行颜色（负利润灰显跟着走），悬停下划线提示可点 */
.rx-copy { background:none; border:none; padding:0; color:inherit; font:inherit; font-weight:600;
  cursor:pointer; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; vertical-align:bottom; }
.rx-copy:hover { text-decoration:underline; color:#bae6fd; }
.rx-sub { color:#8b94a5; font-size:10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
/* 他区更高价提示（选中某国时行内黄字）：同一物品在其他国家回收价更高 */
.rx-better { color:#fbbf24; font-size:10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.rx-num { text-align:right; flex:0 0 auto; max-width:150px; }
.rx-profit { font-weight:700; font-size:12px; white-space:nowrap; }
.rx-profit.up { color:#4ade80; }
.rx-profit.down { color:#f87171; }
.rx-profit.flat, .rx-profit.muted { color:#9aa3b2; }
.rx-empty { padding:16px 11px; color:#9aa3b2; text-align:center; line-height:1.6; }
.rx-foot { display:flex; flex-direction:column; gap:5px; padding:7px 9px; }
.rx-foot button { background:#262b36; border:1px solid #3b4150; color:#cbd5e1; border-radius:4px;
  cursor:pointer; font-size:11px; padding:4px 8px; }
.rx-foot button:hover { background:#323947; }
.rx-foot button:disabled { opacity:.6; cursor:default; }
.rx-note { color:#798294; font-size:10px; line-height:1.45; }
/* 库存模式：持有量徽标 + 表尾合计 */
.rx-own { display:inline-block; margin-left:5px; font-size:10px; font-weight:700; line-height:1.5;
  padding:0 5px; border-radius:4px; background:#1e3a52; border:1px solid #2f6f99; color:#bae6fd; }
.rx-sum { padding:6px 9px; border-top:1px solid #303542; background:#1a1f25; color:#c3c9d4; font-size:11px; }
.rx-sum b { color:#e7e9ee; }
.rx-sum .up { color:#4ade80; }
.rx-sum .muted { color:#9aa3b2; }
`;

function signedShort(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}$${fmtShort(Math.abs(n))}`;
}

function signedFull(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${fmtMoney(Math.abs(n))}`;
}

function pctText(p: number): string {
  const v = Math.round(p * 1000) / 10;
  return `${v > 0 ? '+' : ''}${v}%`;
}

function iconUrl(itemId: number): string {
  return `https://www.torn.com/images/items/${itemId}/medium.png`;
}

/** 页内复制（与 bazaar 侧栏同款）：clipboard API 失败时退 execCommand */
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

function rowHtml(r: OwnedRecycleRow, showCountry: boolean, showOwned: boolean, hint: BetterSellHint | null = null): string {
  const cls = r.profit == null ? 'muted' : r.profit > 0 ? 'up' : r.profit < 0 ? 'down' : 'flat';
  // 库存模式：右侧大数字改成「这 N 件的合计增益」，没有估值时退回单件利润
  const useTotal = showOwned && r.totalGain != null;
  const head = useTotal ? r.totalGain : r.profit;
  const headCls = head == null ? 'muted' : head > 0 ? 'up' : head < 0 ? 'down' : 'flat';
  const profitText = head == null ? '—' : signedShort(head);
  const where = showCountry ? `${r.flag} ${escapeHtml(r.countryZh)} · ${escapeHtml(r.shop)}` : escapeHtml(r.shop);
  const betterText = hint
    ? `⬆ ${hint.flag} ${escapeHtml(hint.countryZh)} 回收 ${fmtShort(hint.sell)}（多赚 ${signedShort(hint.gain)}）`
    : '';
  const betterTip = hint
    ? `${hint.flag} ${hint.countryZh} · ${hint.shop} 回收价更高 ${fmtMoney(hint.sell)}（比当前多赚 ${signedFull(hint.gain)}）`
    : '';
  const tip = [
    `回收价 ${fmtMoney(r.sell)}（${r.countryZh} · ${r.shop}）`,
    r.market != null ? `官方市场估值 ${fmtMoney(r.market)}` : '无官方市场估值（利润不可算）',
    r.profit != null ? `单件利润 ${fmtMoney(r.profit)}` : '',
    showOwned ? `我持有 ${r.owned} 件 · 合计回收 ${fmtMoney(r.totalSell)}${r.totalGain != null ? ` · 合计增益 ${fmtMoney(r.totalGain)}` : ''}` : '',
    r.tornSell != null
      ? `Torn 本地回收 ${fmtMoney(r.tornSell)}（较本地 ${signedFull(r.deltaTorn ?? 0)}）`
      : 'Torn 本地不收',
    betterTip,
    r.flightMinutes != null ? `标准航班单程 ${r.flightMinutes} 分` : '',
  ].filter(Boolean).join(' · ');
  const subRight = useTotal
    ? `×${r.owned} 件 · 合计回收 ${fmtShort(r.totalSell)}`
    : r.profitPct != null
    ? `回收 ${fmtShort(r.sell)} · ${pctText(r.profitPct)}`
    : r.deltaTorn != null
      ? `回收 ${fmtShort(r.sell)} · 较本地 ${signedShort(r.deltaTorn)}`
      : `回收 ${fmtShort(r.sell)}`;
  const ownTag = showOwned ? `<span class="rx-own" title="我持有 ${r.owned} 件">×${r.owned}</span>` : '';
  return `<div class="rx-row ${cls === 'down' ? 'down' : ''}">
    <img class="rx-icon" src="${escapeAttr(iconUrl(r.itemId))}" alt="" loading="lazy">
    <div class="rx-main" title="${escapeAttr(tip)}">
      <div class="rx-name"><button class="rx-copy" data-rx="copy" data-name="${escapeAttr(r.name)}" title="点击复制：${escapeAttr(r.name)}">${escapeHtml(r.name)}</button>${ownTag}</div>
      <div class="rx-sub">${where}</div>
      ${betterText ? `<div class="rx-better" title="${escapeAttr(betterTip)}">${betterText}</div>` : ''}
    </div>
    <div class="rx-num" title="${escapeAttr(tip)}">
      <div class="rx-profit ${headCls}">${profitText}</div>
      <div class="rx-sub">${subRight}</div>
    </div>
  </div>`;
}

class RecyclePanel {
  private readonly fp: FloatPanel;
  private payload: RecyclePayload | null = null;
  private loading = false;
  private error: string | null = null;
  private country = '';
  private sort: RecycleSort = 'profit';
  private onlyProfit = true;   // 默认只看正利润（2026-12-18 用户要求）；关掉开关可看全部（含负利润灰显）
  /** 只看我的库存（2026-12-19）：只列我持有、且该城收购的货，右侧显示合计增益 */
  private onlyMine = false;

  constructor() {
    this.fp = new FloatPanel({
      id: 'travel-recycle',
      title: '海外回收',
      width: 372,
      top: 76,
      left: 12,
      closable: true,
      css: CSS,
    });
    this.fp.body.addEventListener('click', (e) => this.onClick(e));
    this.fp.foot.addEventListener('click', (e) => this.onClick(e));
    this.render();
  }

  async load(force = false): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const raw: unknown = await browser.runtime.sendMessage({ type: MSG_RECYCLE_DATA, force });
      const resp = raw && typeof raw === 'object' ? raw as RecycleResponse : null;
      if (!resp?.ok || !resp.data) {
        this.error = resp?.error || '读取失败（后台未返回数据）';
      } else {
        this.payload = resp.data;
        if (this.country && !resp.data.rows.some((r) => r.country === this.country)) this.country = '';
      }
    } catch (e) {
      log.warn('海外回收消息失败', e);
      this.error = '后台通道不可用，请刷新页面重试';
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private onClick(e: Event): void {
    const el = (e.target as Element | null)?.closest?.('[data-rx]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.rx ?? '';
    if (act === 'refresh') { void this.load(true); return; }
    if (act === 'country') { this.country = el.dataset.country ?? ''; this.render(); return; }
    if (act === 'onlyprofit') {
      this.onlyProfit = !this.onlyProfit;
      // 切回「只看正利润」时，若当前选中的国家没有正利润物品，回到「全部」避免空列表困惑
      const pool = this.payload?.rows ?? [];
      if (this.onlyProfit && this.country && !pool.some((r) => r.country === this.country && r.profit != null && r.profit > 0)) {
        this.country = '';
      }
      this.render();
      return;
    }
    if (act === 'copy') {
      // 点物品名复制，方便去 bazaar / 市场搜索（交互与 bazaar 捡漏侧栏一致）
      const name = el.dataset.name ?? '';
      void copyText(name).then((ok) => {
        el.textContent = ok ? '✓ 已复制' : '复制失败';
        window.setTimeout(() => { el.textContent = name; }, 1200);
      });
      return;
    }
    if (act === 'onlymine') {
      this.onlyMine = !this.onlyMine;
      this.render();
    }
  }

  private metaText(rows: readonly RecycleRow[]): string {
    if (!this.payload) return this.loading ? '正在读取海外回收数据…' : this.error ? '读取失败' : '';
    const parts = [`数据时点 ${fmtClockAuto(this.payload.asOf)}`, `${rows.length} 条`];
    if (this.payload.source === 'catalog') parts.push('静态快照（旧·无市场估值）');
    else parts.push(this.payload.fresh ? '价格池 6h 缓存' : '旧缓存');
    const inv = this.payload.inventory;
    if (this.onlyMine) {
      parts.push(inv?.error ? `库存不可用（${inv.error}）` : `库存 ${inv?.asOf ? fmtClockAuto(inv.asOf) : '—'}`);
    }
    return parts.join(' · ');
  }

  private render(): void {
    const rows = this.payload?.rows ?? [];
    const invBad = this.onlyMine && !!this.payload?.inventory?.error;
    this.fp.setMeta(this.metaText(rows), invBad || !!this.error || this.payload?.source === 'catalog' || this.payload?.fresh === false);
    this.fp.body.innerHTML = this.bodyHtml(rows);
    this.fp.foot.innerHTML = this.footHtml();
  }

  private bodyHtml(rows: readonly RecycleRow[]): string {
    if (!this.payload) {
      if (this.loading) return '<div class="rx-empty">读取中…</div>';
      if (this.error) return `<div class="rx-empty">${escapeHtml(this.error)}<br>可在扩展「设置」里填 Torn API key 后点刷新</div>`;
      return '';
    }
    // 国家筛选条与件数跟着「只看正利润」口径走（开关打开时不再把负利润物品算进国家件数）
    // 库存模式再叠一层「我持有」：先按持有量过滤，再算国家件数与排序（否则国家按钮上的数字是假的）
    const view = panelView(
      rows,
      this.payload.inventory?.items ?? [],
      { onlyProfit: this.onlyProfit, onlyMine: this.onlyMine, country: this.country },
      this.sort,
      (list, s) => sortRecycleRows(list, s) as OwnedRecycleRow[],
    );
    const base = view.base;
    const summaries = summarizeCountries(base);
    // 他区更高价提示：索引必须用全量矩阵行（rows 未筛选），否则被国家筛选掉的高价国参与不了比较；
    // 只在选中某国时给提示——「全部」视图本来就每国一行，再挂提示是噪音
    const idx = this.country ? bestSellIndex(rows) : null;
    const chips = [
      `<button class="rx-chip ${this.country === '' ? 'on' : ''}" data-rx="country" data-country="">全部 ${base.length}</button>`,
      ...summaries.map((c) => `<button class="rx-chip ${this.country === c.country ? 'on' : ''}" data-rx="country" data-country="${escapeAttr(c.country)}" title="${escapeAttr(`该国最佳：${c.bestItem || '—'}（${c.bestProfit == null ? '—' : signedFull(c.bestProfit)}）`)}">${c.flag} ${escapeHtml(c.countryZh)} ${c.count}</button>`),
    ].join('');
    const list = view.list;
    const sum = view.summary;
    const sumHtml = this.onlyMine && list.length
      ? `<div class="rx-sum">我持有 <b>${sum.units}</b> 件 · 合计回收 <b>${fmtMoney(sum.totalSell)}</b>`
        + (sum.totalGain != null ? ` · 合计增益 <b class="${sum.totalGain > 0 ? 'up' : sum.totalGain < 0 ? '' : 'muted'}">${signedFull(sum.totalGain)}</b>` : '')
        + '</div>'
      : '';
    const body = list.length
      ? list.map((r) => rowHtml(r, this.country === '', this.onlyMine, idx ? betterSellHint(r, idx) : null)).join('')
      : `<div class="rx-empty">${this.emptyText()}</div>`;
    return `<div class="rx-chips">${chips}</div>
      <div class="rx-bar">
        <button class="rx-toggle ${this.onlyProfit ? 'on' : ''}" data-rx="onlyprofit" title="只列出单件利润 > 0 的物品">只看正利润</button>
        <button class="rx-toggle ${this.onlyMine ? 'on' : ''}" data-rx="onlymine" title="只列出我库存里持有、且该城商店收购的货（不含身上装备与帮派物资）">只看我的库存</button>
      </div>
      ${body}${sumHtml}`;
  }

  private emptyText(): string {
    if (this.onlyMine) {
      const inv = this.payload?.inventory;
      if (inv?.error) {
        return `读不到库存：${escapeHtml(inv.error)}<br>确认 key 有 Minimal 以上权限后点「⟳ 刷新」重试。`;
      }
      if (!inv || !inv.items.length) return '库存是空的，或还没读到——点下方「刷新」重读一次。';
      return '这个城不收你库存里的货——换个国家，或关掉「只看我的库存」。';
    }
    return this.onlyProfit ? '当前筛选下没有正利润物品——关掉「只看正利润」看全部' : '该国家暂无可回收物品';
  }

  private footHtml(): string {
    return `<button data-rx="refresh" ${this.loading ? 'disabled' : ''}>${this.loading ? '读取中…' : '⟳ 刷新（重拉官方物品数据 + 我的库存）'}</button>
      <div class="rx-note">回收价 = 当地商店收购价；单件利润 = 回收价 − 官方市场估值（两者独立，无估值显示 —）；满箱 / 每分钟按 ${RECYCLE_CAPACITY} 件标准行李箱与标准航班航程折算。<b>只看我的库存</b>只列我持有、且该城收购的货，右侧显示这 N 件的合计增益。<b>选中某国时</b>，若该物品在其他国家回收价更高，行内黄字提示。<b>点物品名复制</b>，方便去 bazaar / 市场搜索。只读展示，买卖与飞行由你操作。</div>`;
  }
}

export default defineContentScript({
  // 现行 Torn 旅行页是 page.php?sid=travel（2026-12-18 用户截图实测）；保留旧路径 travelagency.php 兼容
  matches: ['https://www.torn.com/page.php?sid=travel*', 'https://www.torn.com/travelagency.php*'],
  runAt: 'document_start',
  main() {
    const boot = (): void => {
      const panel = new RecyclePanel();
      void panel.load(false);
      log.info('海外回收浮窗已注入');
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  },
});
