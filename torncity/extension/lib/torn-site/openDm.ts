// Torn 站点交互层 · openDm 三级降级链（自 torn-chat-main.content.ts 抽出，逻辑保持一致）
// 调起 Torn 原生 DM 聊天窗的三条路径：
//   1) 快速通道：该用户的 DM 面板页签已存在 → 直接点击恢复
//   2) 直达：在 #chatRoot 的 React fiber 树中定位 tchat 内部 {openDm} 动作实例并调用
//   3) 兜底：People 面板搜索流程（输入用户名 → React onChange 触发搜索 → 点结果卡）
// 锚点（官方稳定语义 id）：#chatRoot / #people_panel_button / #chat_panel_button:{XID}
// 合规边界：纯 DOM/React fiber 操作、零网络请求；仅由用户在看板中手动逐个点击触发，不批量不自动化。
import { reactPropsOf, nativeClick, setReactInput, waitFor, visible, clickableOf } from './dom';
import { logger } from '../core/log';

const log = logger('chat');

export interface ChatInfo { xid: number; name: string }

export function isActionsObj(v: unknown): boolean {
  try {
    return !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).openDm === 'function';
  } catch { return false; }
}

// 在 #chatRoot 的 React fiber 树中定位 {openDm} 动作实例
//（openDm 由 hook useMemo 创建并挂在使用它的组件 props / hooks 上）
export function findOpenDm(root: HTMLElement): { openDm: (id: number | string) => void } | null {
  const fk = Object.keys(root).find((k) => k.indexOf('__reactContainer$') === 0);
  if (!fk) return null;
  const seen = new Set<unknown>();
  const queue: unknown[] = [(root as unknown as Record<string, unknown>)[fk]];
  let count = 0;
  while (queue.length && count < 10000) {
    const f = queue.shift();
    if (!f || typeof f !== 'object' || seen.has(f)) continue;
    seen.add(f);
    count++;
    const fo = f as { memoizedProps?: unknown; memoizedState?: unknown; child?: unknown; sibling?: unknown };
    // props 上找
    try {
      const props = fo.memoizedProps;
      if (props && typeof props === 'object') {
        for (const v of Object.values(props as Record<string, unknown>)) {
          if (isActionsObj(v)) return v as { openDm: (id: number | string) => void };
        }
      }
    } catch { /* ignore */ }
    // hooks 链上找（注意：useMemo 的 memoizedState 是 [值, deps] 元组）
    try {
      let hook = fo.memoizedState as { memoizedState?: unknown; next?: unknown } | null | undefined;
      let i = 0;
      while (hook && i < 40) {
        const ms = hook.memoizedState;
        if (isActionsObj(ms)) return ms as { openDm: (id: number | string) => void };
        if (Array.isArray(ms)) {
          for (const cand of ms.slice(0, 3)) {
            if (isActionsObj(cand)) return cand as { openDm: (id: number | string) => void };
          }
        }
        hook = hook.next as typeof hook;
        i++;
      }
    } catch { /* ignore */ }
    if (fo.child) queue.push(fo.child);
    if (fo.sibling) queue.push(fo.sibling);
  }
  return null;
}

// People 面板头（官方文本锚点，跨版本稳定）
export function peopleHeader(root: HTMLElement): HTMLButtonElement | null {
  for (const b of root.querySelectorAll('button')) {
    if ((b.textContent || '').trim() === 'Your private chats') return b;
  }
  return null;
}

// 搜索框：从面板头向上找容器，再取其中带 onChange 的可见受控 input
export function findSearchInput(root: HTMLElement): HTMLInputElement | null {
  const head = peopleHeader(root);
  if (!head) return null;
  let node: HTMLElement | null = head;
  for (let i = 0; i < 8 && node; i++) {
    for (const input of node.querySelectorAll('input')) {
      const p = reactPropsOf(input);
      if (visible(input) && p && typeof p.onChange === 'function') return input;
    }
    node = node.parentElement;
  }
  return null;
}

// 结果卡定位（三级）：id 后缀 → 文本 [XID] 最内层 → 精确用户名链接
export function findResultCard(root: HTMLElement, info: ChatInfo): Element | null {
  const byId = root.querySelector('[id$="_' + info.xid + '"]');
  if (byId && visible(byId)) {
    const c = clickableOf(root, byId);
    if (c) return c;
    return byId;
  }
  let best: Element | null = null;
  for (const el of root.querySelectorAll('li, div, span, a, button, td')) {
    const t = el.textContent || '';
    if (t.indexOf('[' + info.xid + ']') !== -1) {
      if (!best || t.length < (best.textContent || '').length) best = el;
    }
  }
  if (best) {
    const c = clickableOf(root, best);
    if (c && visible(c)) return c;
  }
  for (const c of root.querySelectorAll('button, [role="button"]')) {
    if (!visible(c)) continue;
    if (c.querySelector('[aria-label*="Minimize"], [aria-label*="Close chat"]')) continue;
    const link = c.querySelector('a');
    const text = ((link && link.textContent) || c.textContent || '').trim();
    if (text === info.name) return c;
  }
  return null;
}

/** 调起过程诊断（失败时写 torn 控制台 + 摘要进返回消息，用于定位 Torn 聊天 DOM 是否改版） */
export interface Diag {
  chatRoot: boolean;
  reactContainer: boolean;   // chatRoot 上有 __reactContainer$ 键（React 应用已挂载）
  openDmFound: boolean;      // fiber 树里定位到 openDm 动作实例
  peopleBtn: boolean;        // #people_panel_button 存在
  peopleHeader: boolean;     // "Your private chats" 面板头出现
  searchInput: boolean;      // People 搜索框出现
}

export function failDetail(diag: Diag): string {
  const miss: string[] = [];
  if (!diag.reactContainer) miss.push('React容器键');
  if (!diag.openDmFound) miss.push('openDm实例');
  if (!diag.peopleBtn) miss.push('#people_panel_button');
  if (!diag.peopleHeader) miss.push('People面板头');
  if (!diag.searchInput) miss.push('People搜索框');
  return miss.length ? `缺：${miss.join('、')}` : '流程元素齐全但结果卡/DM页签未出现';
}

export async function handleOpenDm(xid: number, rawName: string): Promise<{ ok: boolean; stage: string; message: string }> {
  const info: ChatInfo = { xid, name: rawName || '玩家' + xid };
  const diag: Diag = {
    chatRoot: false, reactContainer: false, openDmFound: false,
    peopleBtn: false, peopleHeader: false, searchInput: false,
  };
  try {
    const root = document.getElementById('chatRoot');
    if (!root) return { ok: false, stage: 'no-chat-root', message: '聊天应用未加载（无 #chatRoot）' };
    diag.chatRoot = true;
    diag.reactContainer = Object.keys(root).some((k) => k.indexOf('__reactContainer$') === 0);
    // 1) 快速通道：该用户的 DM 面板页签已存在，直接点击恢复
    const tab = root.querySelector('[id="chat_panel_button:' + info.xid + '"]');
    if (tab && visible(tab)) {
      nativeClick(tab);
      return { ok: true, stage: 'tab', message: '已恢复与 ' + info.name + ' 的聊天页签' };
    }
    // 2) 直达：定位并调用 tchat 内部 openDm（窗口直接弹出）
    if (await openViaInternal(root, info, diag)) return { ok: true, stage: 'openDm', message: '聊天窗口已打开' };
    // 3) 兜底 A：People 面板搜索流程
    if (await openViaPeopleSearch(root, info, diag)) return { ok: true, stage: 'search', message: '聊天窗口已打开（搜索流程）' };
    const detail = failDetail(diag);
    log.warn('调起失败诊断:', JSON.stringify(diag), '目标:', info.name, info.xid);
    return { ok: false, stage: 'openDm', message: `自动调起失败（${detail}）` };
  } catch (err) {
    log.warn('调起异常:', err);
    return { ok: false, stage: 'error', message: (err as Error)?.message || '调起异常' };
  }
}

// 直达：调用 tchat 内部 openDm 实例
async function openViaInternal(root: HTMLElement, info: ChatInfo, diag: Diag): Promise<boolean> {
  let actions = findOpenDm(root);
  let openedFlyout = false;
  if (!actions) {
    // 部分组件仅在抽屉展开时渲染：先展开 People 面板再找
    const peopleBtn = root.querySelector('#people_panel_button');
    diag.peopleBtn = !!peopleBtn;
    if (!peopleBtn) return false;
    nativeClick(peopleBtn);
    openedFlyout = true;
    const header = await waitFor(() => peopleHeader(root), 2500);
    diag.peopleHeader = !!header;
    actions = findOpenDm(root);
  }
  diag.openDmFound = isActionsObj(actions);
  if (!diag.openDmFound) return false;

  // 依次尝试数字/字符串两种 ID 形态，以 DM 页签出现为成功标志
  for (const cand of [info.xid, String(info.xid)]) {
    try {
      actions!.openDm(cand);
    } catch (err) {
      log.warn('openDm(' + cand + ') 异常:', err);
      continue;
    }
    const ok = await waitFor(() => root.querySelector('[id="chat_panel_button:' + info.xid + '"]'), 2500);
    if (ok) {
      // 若 People 面板是本流程展开的，调用成功后收回，保持界面干净
      if (openedFlyout) {
        const btn = root.querySelector('#people_panel_button');
        try { if (btn) nativeClick(btn); } catch { /* ignore */ }
      }
      return true;
    }
  }
  return false;
}

// 兜底 A：People 面板搜索流程（openDm 定位失败时自动启用，全自动完成）
async function openViaPeopleSearch(root: HTMLElement, info: ChatInfo, diag: Diag): Promise<boolean> {
  let openedFlyout = false;
  if (!findSearchInput(root)) {
    const peopleBtn = root.querySelector('#people_panel_button');
    diag.peopleBtn = diag.peopleBtn || !!peopleBtn;
    if (!peopleBtn) return false;
    nativeClick(peopleBtn);
    openedFlyout = true;
    await waitFor(() => findSearchInput(root), 2500);
    if (!findSearchInput(root)) return false;
  }
  diag.peopleHeader = diag.peopleHeader || !!peopleHeader(root);

  // 输入用户名 → React onChange 触发搜索 → 等待结果卡 → 自动点击
  const input = findSearchInput(root);
  diag.searchInput = !!input;
  if (!input) return false;
  try { input.focus(); } catch { /* ignore */ }
  setReactInput(input, info.name);
  const card = await waitFor(() => findResultCard(root, info), 4000);
  if (!card) return false;
  nativeClick(card);
  const ok = await waitFor(() => root.querySelector('[id="chat_panel_button:' + info.xid + '"]'), 2500);
  // 成功且面板是本流程展开的 → 收回，保持界面干净
  if (ok && openedFlyout) {
    const btn = root.querySelector('#people_panel_button');
    try { if (btn) nativeClick(btn); } catch { /* ignore */ }
  }
  return ok != null;
}
