// 通用浮动窗口 · Torn 页面内容脚本用（隔离世界、无框架）
//
// 定位：把「锁定物品 / bazaar 捡漏」这类浮窗共有的窗口壳收敛到一个组件——
// 固定定位、标题栏拖动移动、折叠/展开、关闭、位置与折叠状态持久化、深色主题底样式。
// 内容（meta / body / foot 的 HTML）与业务按钮、追加样式由使用方注入，业务自己渲染。
// 红线：只操作自己的 Shadow DOM，拖动只移动自己的面板，不触碰 Torn 节点、不拦截页面事件。
//
// 持久化：localStorage `tci-fp:<id>`（同源隔离，只存 {l,t,c} 三个数字/布尔）。

/** 浮窗统一 z-index（沿用既有两面板的取值，盖过 Torn 自有 UI） */
export const FLOAT_PANEL_Z = 2147483000;

const STORAGE_PREFIX = 'tci-fp:';

export interface FloatPanelPos {
  l: number;
  t: number;
  /** 折叠状态随位置一起记 */
  c?: boolean;
}

/** 视口内钳制：拖出去的面板收回来，窄视口（面板比视口还宽/高）时贴边。纯函数便于单测 */
export function clampPos(
  left: number, top: number, w: number, h: number, vw: number, vh: number,
): { left: number; top: number } {
  const maxL = Math.max(0, vw - w);
  const maxT = Math.max(0, vh - h);
  const l = Number.isFinite(left) ? Math.min(Math.max(left, 0), maxL) : 0;
  const t = Number.isFinite(top) ? Math.min(Math.max(top, 0), maxT) : 0;
  return { left: l, top: t };
}

/** 持久化数据净化：不是合法数字一律拒绝（localStorage 可能被手改/被旧版污染）。纯函数便于单测 */
export function parsePanelPos(raw: unknown): FloatPanelPos | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const l = Number(r.l);
  const t = Number(r.t);
  if (!Number.isFinite(l) || !Number.isFinite(t) || l < 0 || t < 0) return null;
  return { l, t, c: r.c === true };
}

/** 初始定位（纯函数便于单测）：left 优先于 right；都没给时沿用 CSS 默认（top 76 / right 12） */
export function initialBoxCss(
  opts: Pick<FloatPanelOptions, 'top' | 'left' | 'right'>,
): { top?: number; left?: number; right?: number | 'auto' } {
  const out: { top?: number; left?: number; right?: number | 'auto' } = {};
  if (opts.top !== undefined) out.top = opts.top;
  if (opts.left !== undefined) {
    out.left = opts.left;
    out.right = 'auto';
  } else if (opts.right !== undefined) {
    out.right = opts.right;
  }
  return out;
}

function loadPos(id: string): FloatPanelPos | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + id);
    return raw ? parsePanelPos(JSON.parse(raw)) : null;
  } catch { return null; }
}

function savePos(id: string, pos: FloatPanelPos): void {
  try { localStorage.setItem(STORAGE_PREFIX + id, JSON.stringify(pos)); } catch { /* 隐私模式等场景静默 */ }
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
export const escapeAttr = escapeHtml;

/** 标题栏自定义图标按钮（折叠 / 关闭之外的，如诊断 ⓘ） */
export interface FloatPanelAction {
  act: string;
  icon: string;
  title: string;
}

export interface FloatPanelOptions {
  /** 持久化 key（位置 + 折叠），同一面板各页共用一个记忆 */
  id: string;
  title: string;
  /** 面板宽度 px，默认 300 */
  width?: number;
  /** 初始 top px，默认 76 */
  top?: number;
  /** 初始 left px（优先于 right；适用于需要停左上角的浮窗） */
  left?: number;
  /** 初始 right px，默认 12（拖动过后改为记 left） */
  right?: number;
  /** 标题栏自定义按钮（排在折叠按钮前） */
  actions?: readonly FloatPanelAction[];
  /** 显示关闭按钮 */
  closable?: boolean;
  /** 自定义 action 与 close 的回调；'fold' 由组件内部处理，不经此回调 */
  onAction?: (act: string, el: HTMLElement) => void;
  /** 业务追加样式（列表行 / 徽章 / foot 按钮布局等），追加在基础样式之后 */
  css?: string;
}

const BASE_CSS = `
:host { all: initial; }
.tci-fp {
  position: fixed; top: 76px; right: 12px; z-index: ${FLOAT_PANEL_Z};
  display: flex; flex-direction: column; overflow: hidden;
  max-height: calc(100vh - 96px);
  background: #16181d; color: #e7e9ee; border: 1px solid #3b4150; border-radius: 9px;
  box-shadow: 0 8px 24px rgba(0,0,0,.45);
  font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
.tci-fp-head {
  display: flex; align-items: center; gap: 5px; padding: 7px 9px; flex: 0 0 auto;
  border-bottom: 1px solid #303542;
  cursor: move; user-select: none; touch-action: none;
}
.tci-fp-head b { flex: 1; color: #7dd3fc; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tci-fp-head button { background: none; border: none; color: #9aa3b2; cursor: pointer; font-size: 14px; padding: 0 3px; }
.tci-fp-head button:hover { color: #fff; }
.tci-fp-meta { padding: 6px 9px; color: #9aa3b2; font-size: 11px; border-bottom: 1px solid #262b36; flex: 0 0 auto; }
.tci-fp-meta.warn { color: #fbbf24; }
.tci-fp-meta:empty { display: none; border-bottom: none; }
.tci-fp-body { flex: 1 1 auto; min-height: 0; overflow: auto; }
.tci-fp-foot { border-top: 1px solid #303542; flex: 0 0 auto; }
.tci-fp-foot:empty { display: none; border-top: none; }
`;

export class FloatPanel {
  readonly host: HTMLElement;
  readonly root: ShadowRoot;
  private box: HTMLElement;
  private head: HTMLElement;
  private metaEl: HTMLElement;
  private bodyEl: HTMLElement;
  private footEl: HTMLElement;
  private collapsed = false;
  private readonly id: string;
  private readonly onAction: (act: string, el: HTMLElement) => void;

  constructor(opts: FloatPanelOptions) {
    this.id = opts.id;
    this.onAction = opts.onAction ?? (() => {});
    this.host = document.createElement('div');
    this.host.setAttribute('data-tci-float', '');
    this.root = this.host.attachShadow({ mode: 'open' });
    this.root.innerHTML = `<style>${BASE_CSS}${opts.css ?? ''}</style><div class="tci-fp">
      <div class="tci-fp-head"><b>${escapeHtml(opts.title)}</b>${(opts.actions ?? [])
        .map((a) => `<button data-act="${escapeAttr(a.act)}" title="${escapeAttr(a.title)}">${escapeHtml(a.icon)}</button>`)
        .join('')}<button data-act="fold" title="折叠/展开">−</button>${opts.closable ? '<button data-act="close" title="关闭">×</button>' : ''}</div>
      <div class="tci-fp-meta"></div>
      <div class="tci-fp-body"></div>
      <div class="tci-fp-foot"></div>
    </div>`;
    this.box = this.root.querySelector('.tci-fp') as HTMLElement;
    this.head = this.root.querySelector('.tci-fp-head') as HTMLElement;
    this.metaEl = this.root.querySelector('.tci-fp-meta') as HTMLElement;
    this.bodyEl = this.root.querySelector('.tci-fp-body') as HTMLElement;
    this.footEl = this.root.querySelector('.tci-fp-foot') as HTMLElement;

    if (opts.width) this.box.style.width = `${opts.width}px`;
    const saved = loadPos(this.id);
    this.collapsed = saved?.c === true;
    this.applyFold();
    if (saved) {
      // 恢复记忆位置（拖动后记 left/top）；视口变小（换屏/旋转）时钳回可视区
      const r = this.box.getBoundingClientRect();
      const { left, top } = clampPos(saved.l, saved.t, r.width || (opts.width ?? 300), r.height || 120, innerWidth, innerHeight);
      this.place(left, top);
    } else {
      const init = initialBoxCss(opts);
      if (init.top !== undefined) this.box.style.top = `${init.top}px`;
      if (init.left !== undefined) this.box.style.left = `${init.left}px`;
      if (init.right !== undefined) this.box.style.right = `${init.right}px`;
    }

    this.head.addEventListener('pointerdown', (e) => this.startDrag(e));
    this.root.addEventListener('click', (e) => {
      const el = (e.target as Element | null)?.closest?.('[data-act]') as HTMLElement | null;
      if (!el) return;
      const act = el.dataset.act ?? '';
      if (act === 'fold') { this.toggleFold(); return; }
      if (act === 'close') { this.destroy(); return; }   // 面板已销毁，不再回调业务（el 已脱离 DOM）
      this.onAction(act, el);
    });
    (document.body ?? document.documentElement).appendChild(this.host);
  }

  get meta(): HTMLElement { return this.metaEl; }
  get body(): HTMLElement { return this.bodyEl; }
  get foot(): HTMLElement { return this.footEl; }

  setMeta(text: string, warn = false): void {
    this.metaEl.textContent = text;
    this.metaEl.classList.toggle('warn', warn);
  }

  /** meta 需要内联标记（如警告高亮 span）时用；内容必须先经业务侧 escapeHtml */
  setMetaHtml(html: string, warn = false): void {
    this.metaEl.innerHTML = html;
    this.metaEl.classList.toggle('warn', warn);
  }

  setBody(html: string): void { this.bodyEl.innerHTML = html; }
  setFoot(html: string): void { this.footEl.innerHTML = html; }

  toggleFold(): void {
    this.collapsed = !this.collapsed;
    this.applyFold();
    this.persist();
  }

  private applyFold(): void {
    for (const el of [this.bodyEl, this.footEl]) el.style.display = this.collapsed ? 'none' : '';
    const btn = this.head.querySelector('[data-act="fold"]');
    if (btn) btn.textContent = this.collapsed ? '+' : '−';
  }

  private place(left: number, top: number): void {
    this.box.style.left = `${left}px`;
    this.box.style.top = `${top}px`;
    this.box.style.right = 'auto';
  }

  private persist(): void {
    const r = this.box.getBoundingClientRect();
    savePos(this.id, { l: Math.round(r.left), t: Math.round(r.top), c: this.collapsed });
  }

  private startDrag(e: PointerEvent): void {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest?.('[data-act]')) return;   // 按钮照常点，不进入拖动
    const r = this.box.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const move = (ev: PointerEvent): void => {
      const { left, top } = clampPos(ev.clientX - dx, ev.clientY - dy, r.width, r.height, innerWidth, innerHeight);
      this.place(left, top);
    };
    const up = (): void => {
      this.head.removeEventListener('pointermove', move);
      this.head.removeEventListener('pointerup', up);
      this.head.removeEventListener('pointercancel', up);
      this.persist();
    };
    try { this.head.setPointerCapture(e.pointerId); } catch { /* 已释放时静默 */ }
    this.head.addEventListener('pointermove', move);
    this.head.addEventListener('pointerup', up);
    this.head.addEventListener('pointercancel', up);
    e.preventDefault();
  }

  destroy(): void {
    this.host.remove();
  }
}
