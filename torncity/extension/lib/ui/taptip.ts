// TapTip：触屏可用的字段释义浮层（规范 §3.3-2「禁止仅 hover 承载信息」的存量待办落地，2026-12-06）。
// hover title 在触屏上不可触发；这里用 data-tip 属性 + document 级点击委托 = 一次绑定全站生效：
// 任何元素写 data-tip="…"（tableShell 的表头 ?、视图里的说明 ?），点按即显示；再点同一个 / 点别处 /
// 滚动 / Esc / 缩放窗口都收起。桌面端同样生效（元素原有的 title 原生提示照旧，两者不冲突）。
// 零依赖、零 Vue 状态：单例 DOM + 原生事件，Vue 组件不需要为此引入任何 prop。

let tipEl: HTMLDivElement | null = null;
/** 当前展示的文案：再点同一个 data-tip 时用于「收起」判定 */
let currentTip = '';

function ensureEl(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'taptip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
    // 点浮层本身不关闭（方便选中复制文案）；滚动（capture 捕获 .content/.tbl-wrap 的滚动）、
    // 窗口缩放、Esc 都收起——浮层是 fixed 定位，锚点元素滚走后留在原地没有意义
    tipEl.addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }
  return tipEl;
}

function close(): void {
  if (tipEl) tipEl.classList.remove('on');
  currentTip = '';
}

/** 释义文案是给 HTML 属性写的手工转义串（COL_TIPS 里的 &lt; 等）：经 RCDATA 的 textarea 解码回原文。
 *  用 textarea 而不是 innerHTML + textContent：textarea 内容不解析标签（无脚本面），只解码实体 */
function decodeEntities(text: string): string {
  const d = document.createElement('textarea');
  d.innerHTML = text;
  return d.value;
}

function show(target: HTMLElement, text: string): void {
  const el = ensureEl();
  const decoded = decodeEntities(text);
  if (currentTip === decoded && el.classList.contains('on')) { close(); return; }
  currentTip = decoded;
  el.textContent = decoded;
  el.classList.add('on');
  // 定位：优先目标下方，放不下翻到上方；左右钳制在视口内（8px 边距）。
  // 先归零再量尺寸，避免上一次的定位影响 offsetWidth 测量
  const r = target.getBoundingClientRect();
  el.style.left = '0px';
  el.style.top = '0px';
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const M = 8;
  const x = Math.min(Math.max(r.left, M), window.innerWidth - w - M);
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - M) y = r.top - h - 6;
  el.style.left = `${x}px`;
  el.style.top = `${Math.max(y, M)}px`;
}

/** 应用启动时调用一次（App.vue onMounted）：挂 document 点击委托，此后全站 data-tip 自动可用 */
export function initTapTip(): void {
  document.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (target) { show(target, target.getAttribute('data-tip') ?? ''); return; }
    close();
  });
}
