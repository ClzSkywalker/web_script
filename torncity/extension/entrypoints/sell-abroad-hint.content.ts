// 卖货页（Torn 本地收购店）「海外更贵」行内提示 · 隔离世界内容脚本
//
// 职责：在 Torn 本地收购店卖货列表（Recycling Center / Big Al's 等）的每一行，
//   若该物品在海外商店回收价更高，追加一个徽标（国名 + 海外价 + 多赚多少），悬停看各国明细；
//   列表上方一行汇总（本页 N 行、单件最多多赚、按行合计）。
// 数据：SW 中转的价格池（/v2/torn/items value.shops[]，6h 缓存，与海外回收浮窗同源）；
//   无 key / 不可用退包内静态快照并标「静态快照（旧）」。
// 红线：只读官方 API + 只读页面 DOM，只追加自己的节点；不改 Torn 节点、不拦点击、不代卖。
import { defineContentScript, browser } from '#imports';
import { logger } from '../lib/core/log';
import { esc, fmtClockAuto, fmtMoney } from '../lib/utils/format';
import {
  MSG_SELL_HINT_DATA, detectShopFromText, hintForItem, knownTornShops, parseRowPrice,
  sellHintText, shopNameFromLocation, summarizeSellHints,
  type SellHint, type SellHintPayload, type SellHintResponse,
} from '../lib/recycle';

const log = logger('sell-hint');

/** 卖货列表容器（汇总条插在它前面；没有这个容器 = 不是卖货列表，不注入任何东西） */
const LIST_SEL = '.sell-items-list, ul.items-cont';
/** 容器内的卖货行：与 locked-items 的 SELL_ROW_SEL 同源（Big Al 实测 li[data-id][data-item] + 通用兜底） */
const ROW_SEL = 'li[data-id], li[data-item]';
const ENABLED_KEY = 'tci-sa:enabled';

const CSS = `
.tci-sa-badge { display:inline-flex; align-items:center; gap:4px; margin:2px 0 2px 6px; padding:2px 8px;
  border-radius:10px; background:#3a2c0e; border:1px solid #b45309; color:#fcd34d;
  font:11px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; white-space:nowrap;
  vertical-align:middle; cursor:default; }
.tci-sa-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:6px 0; padding:6px 10px;
  border-radius:6px; background:#2a2110; border:1px solid #8a5a12; color:#fde68a;
  font:12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.tci-sa-bar.warn { border-color:#b45309; color:#fbbf24; }
.tci-sa-bar .tci-sa-sum b { color:#fbbf24; font-weight:700; }
.tci-sa-bar .tci-sa-meta { color:#c9a227; font-size:11px; }
.tci-sa-bar button { margin-left:auto; background:#3a2c0e; border:1px solid #b45309; color:#fcd34d;
  border-radius:4px; font:inherit; font-size:11px; padding:1px 8px; cursor:pointer; }
.tci-sa-bar button:hover { background:#4a3812; }
.tci-sa-bar button.off { background:transparent; border-color:#5f5e5a; color:#9aa3b2; }
`;

function readEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== '0'; } catch { return true; }
}

function writeEnabled(v: boolean): void {
  try { localStorage.setItem(ENABLED_KEY, v ? '1' : '0'); } catch { /* 存储不可用 → 仅本次生效 */ }
}

function ensureStyle(): void {
  if (document.getElementById('tci-sa-style')) return;
  const style = document.createElement('style');
  style.id = 'tci-sa-style';
  style.textContent = CSS;
  (document.head ?? document.documentElement).appendChild(style);
}

export default defineContentScript({
  // 2026-12-22 用户确认：Recycling Center 是 shops.php?step=recyclingcenter；Big Al's 走 bigalgunshop.php
  matches: ['https://www.torn.com/shops.php*', 'https://www.torn.com/bigalgunshop.php*'],
  runAt: 'document_start',
  main() {
    const boot = (): void => {
      ensureStyle();
      let payload: SellHintPayload | null = null;
      let enabled = readEnabled();
      /** undefined = 还没解析出来；null = 解析过但没认出当前店 */
      let shopCache: string | null | undefined;
      let scanTimer: number | null = null;

      const schedule = (): void => {
        if (scanTimer !== null) return;
        scanTimer = window.setTimeout(() => { scanTimer = null; scan(); }, 250);
      };

      const currentShop = (): string | null => {
        if (shopCache !== undefined) return shopCache;
        const fromUrl = shopNameFromLocation(location.pathname, location.search);
        if (fromUrl) { shopCache = fromUrl; return shopCache; }
        if (!payload) return null;
        const head = [
          document.title,
          document.querySelector('h1')?.textContent ?? '',
          document.querySelector('.content-head, .shop-title, .title')?.textContent ?? '',
        ].join(' ');
        const hit = detectShopFromText(head, knownTornShops(payload.index));
        if (hit) shopCache = hit;
        return hit;
      };

      const ctx = (): { sourceNote?: string; asOfText?: string } => {
        if (!payload) return {};
        return {
          sourceNote: payload.source === 'catalog' ? '静态快照（旧）' : payload.fresh ? '价格池 6h 缓存' : '旧缓存',
          asOfText: fmtClockAuto(payload.asOf),
        };
      };

      const clearBadges = (): void => {
        for (const el of Array.from(document.querySelectorAll('.tci-sa-badge'))) el.remove();
      };

      const renderBar = (hints: readonly SellHint[], disabled: boolean, list: Element): void => {
        if (!list.parentElement) return;
        let bar = document.getElementById('tci-sa-bar');
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'tci-sa-bar';
          bar.className = 'tci-sa-bar';
          bar.addEventListener('click', (e) => {
            const btn = (e.target as Element | null)?.closest?.('[data-tci-sa-toggle]');
            if (!btn) return;
            enabled = !enabled;
            writeEnabled(enabled);
            scan();
          });
        }
        // 容器被 Torn 重渲染后 bar 会掉出文档 → 重新插到列表前面
        if (bar.parentElement !== list.parentElement || bar.nextElementSibling !== list) {
          list.parentElement.insertBefore(bar, list);
        }
        const sum = summarizeSellHints(hints);
        const meta = ctx();
        const key = `${disabled}|${sum.rows}|${sum.maxDelta}|${sum.totalDelta}|${meta.sourceNote ?? ''}|${meta.asOfText ?? ''}`;
        if (bar.dataset.key === key) return;
        bar.dataset.key = key;
        const info = disabled
          ? '已关闭「标记海外更贵」'
          : sum.rows
            ? `本页 <b>${sum.rows}</b> 行海外更贵 · 单件最多多赚 <b>${fmtMoney(sum.maxDelta)}</b> · 按行合计 <b>${fmtMoney(sum.totalDelta)}</b>`
            : '本页没有海外更贵的物品';
        const warn = payload?.source === 'catalog' || payload?.fresh === false;
        bar.className = `tci-sa-bar${warn ? ' warn' : ''}`;
        const tail = [meta.sourceNote, meta.asOfText ? `数据时点 ${meta.asOfText}` : ''].filter(Boolean).join(' · ');
        bar.innerHTML = `<span class="tci-sa-sum">${info}</span>`
          + `<span class="tci-sa-meta">未计机票${tail ? ` · ${esc(tail)}` : ''}</span>`
          + `<button type="button" data-tci-sa-toggle class="${enabled ? '' : 'off'}">${enabled ? '标记海外更贵：开' : '标记海外更贵：关'}</button>`;
      };

      const scan = (): void => {
        const lists = Array.from(document.querySelectorAll<HTMLElement>(LIST_SEL));
        if (!lists.length) return;                     // 不是卖货列表（购买页 / 其他页面）
        const rows: HTMLElement[] = [];
        const seen = new Set<HTMLElement>();
        for (const l of lists) {
          for (const r of Array.from(l.querySelectorAll<HTMLElement>(ROW_SEL))) {
            if (!seen.has(r)) { seen.add(r); rows.push(r); }
          }
        }
        if (!rows.length || !payload) return;         // 列表是空的 / 数据还没到
        if (!enabled) { clearBadges(); renderBar([], true, lists[0]); return; }
        const shop = currentShop();
        const textCtx = ctx();
        const hints: SellHint[] = [];
        for (const row of rows) {
          const itemId = Number(row.getAttribute('data-item'));
          const item = Number.isFinite(itemId) && itemId > 0 ? payload.index[String(itemId)] : undefined;
          const hint = item ? hintForItem(itemId, item, shop, parseRowPrice(row.textContent ?? '')) : null;
          const old = row.querySelector<HTMLElement>('.tci-sa-badge');
          if (!hint) { old?.remove(); continue; }
          hints.push(hint);
          const text = sellHintText(hint, textCtx);
          let badge = old;
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'tci-sa-badge';
            badge.setAttribute('data-tci-sa', '');
            row.appendChild(badge);
          }
          if (badge.dataset.badge !== text.badge) {
            badge.dataset.badge = text.badge;
            badge.textContent = text.badge;
          }
          if (badge.title !== text.tooltip) badge.title = text.tooltip;
        }
        renderBar(hints, false, lists[0]);
      };

      const load = async (force = false): Promise<void> => {
        try {
          const raw: unknown = await browser.runtime.sendMessage({ type: MSG_SELL_HINT_DATA, force });
          const resp = raw && typeof raw === 'object' ? raw as SellHintResponse : null;
          if (!resp?.ok || !resp.data) {
            log.warn('卖货页海外提示数据不可用', resp?.error);
            return;
          }
          payload = resp.data;
          shopCache = undefined;
          scan();
        } catch (e) {
          log.warn('卖货页海外提示消息失败', e);
        }
      };

      const observer = new MutationObserver(() => schedule());
      observer.observe(document.body, { childList: true, subtree: true });
      void load();
      schedule();
      log.info('卖货页海外提示已注入');
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  },
});
