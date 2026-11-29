// torn-site 层 Node 可测部分单测：协议常量 / requestId、React fiber 定位、诊断摘要、waitFor/visible。
// DOM/浏览器专有路径（handleOpenDm 全链、chatClient 的 tabs 编排）属浏览器环境，依赖真机回归。
import { describe, it, expect } from 'vitest';
import {
  TORN_POST_FLAG, MSG_OPEN_DM, MSG_OPEN_DM_RESULT, MSG_OPEN_BOARD,
  DM_BRIDGE_TIMEOUT_MS, STAGE_HINTS, newRequestId,
} from '../lib/torn-site/protocol';
import { findOpenDm, isActionsObj, failDetail, type Diag } from '../lib/torn-site/openDm';
import { waitFor, visible } from '../lib/torn-site/dom';

const openDmActions = () => ({ openDm: (_id: number | string) => { /* noop */ } });

/** 伪造带 __reactContainer$ 键的 chatRoot（findOpenDm 只读 Object.keys + fiber 结构，无需真 DOM） */
function fakeRoot(container: unknown): HTMLElement {
  return Object.assign({}, { ['__reactContainer$test']: container }) as unknown as HTMLElement;
}

describe('torn-site/protocol', () => {
  it('消息类型与通道标记常量（三方契约：background / 桥 / MAIN 世界）', () => {
    expect(TORN_POST_FLAG).toBe('__tornSite');
    expect(MSG_OPEN_DM).toBe('torn:openDm');
    expect(MSG_OPEN_DM_RESULT).toBe('torn:openDmResult');
    expect(MSG_OPEN_BOARD).toBe('torn:openBoard');
    expect(DM_BRIDGE_TIMEOUT_MS).toBe(15_000);
  });

  it('newRequestId：非空且不重复（桥按其配对请求/响应）', () => {
    const ids = Array.from({ length: 200 }, () => newRequestId());
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('STAGE_HINTS 覆盖 MAIN 世界已知的两个超时阶段', () => {
    expect(Object.keys(STAGE_HINTS)).toContain('no-chat-root');
    expect(Object.keys(STAGE_HINTS)).toContain('timeout');
  });
});

describe('torn-site/openDm · findOpenDm fiber 定位', () => {
  it('isActionsObj：仅 openDm 函数形态命中', () => {
    expect(isActionsObj(openDmActions())).toBe(true);
    expect(isActionsObj(null)).toBe(false);
    expect(isActionsObj({})).toBe(false);
    expect(isActionsObj({ openDm: 'not-fn' })).toBe(false);
  });

  it('props 上定位 openDm 动作实例', () => {
    const actions = openDmActions();
    const root = fakeRoot({ memoizedProps: { chatActions: actions } });
    expect(findOpenDm(root)).toBe(actions);
  });

  it('hooks 链上定位（useMemo 元组形态 [值, deps]）', () => {
    const actions = openDmActions();
    const root = fakeRoot({ memoizedState: { memoizedState: [actions, []], next: null } });
    expect(findOpenDm(root)).toBe(actions);
  });

  it('hooks 链上直接命中 memoizedState', () => {
    const actions = openDmActions();
    const root = fakeRoot({ memoizedState: { memoizedState: actions, next: null } });
    expect(findOpenDm(root)).toBe(actions);
  });

  it('沿 child/sibling 递归定位', () => {
    const actions = openDmActions();
    const root = fakeRoot({ child: { sibling: { memoizedProps: { a: actions } } } });
    expect(findOpenDm(root)).toBe(actions);
  });

  it('无 openDm 实例 / 无容器键 / fiber 环引用：返回 null 且不死循环', () => {
    expect(findOpenDm(fakeRoot({ memoizedProps: { a: 1 } }))).toBeNull();
    expect(findOpenDm({} as unknown as HTMLElement)).toBeNull();
    const circular: Record<string, unknown> = { memoizedProps: { x: 1 } };
    circular.child = circular;
    expect(findOpenDm(fakeRoot(circular))).toBeNull();
  });
});

describe('torn-site/openDm · failDetail 诊断摘要', () => {
  const fullDiag: Diag = {
    chatRoot: true, reactContainer: true, openDmFound: true,
    peopleBtn: true, peopleHeader: true, searchInput: true,
  };
  const emptyDiag: Diag = {
    chatRoot: false, reactContainer: false, openDmFound: false,
    peopleBtn: false, peopleHeader: false, searchInput: false,
  };

  it('全齐 → 指向结果卡/页签未出现', () => {
    expect(failDetail(fullDiag)).toBe('流程元素齐全但结果卡/DM页签未出现');
  });

  it('全缺 → 按序列出缺件', () => {
    expect(failDetail(emptyDiag)).toBe('缺：React容器键、openDm实例、#people_panel_button、People面板头、People搜索框');
  });

  it('部分缺 → 只列缺失项', () => {
    expect(failDetail({ ...fullDiag, searchInput: false })).toBe('缺：People搜索框');
  });
});

describe('torn-site/dom · waitFor / visible', () => {
  it('waitFor：立即命中返回值', async () => {
    expect(await waitFor(() => 'hit')).toBe('hit');
  });

  it('waitFor：超时返回 null（短超时实测，不挂测试）', async () => {
    const t0 = Date.now();
    expect(await waitFor(() => null, 60, 20)).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
  });

  it('waitFor：轮询至条件成立', async () => {
    let n = 0;
    expect(await waitFor(() => (++n >= 3 ? n : null), 500, 5)).toBe(3);
  });

  it('visible：offsetParent / getClientRects 双形态 + null 防御', () => {
    const hidden = { offsetParent: null, getClientRects: () => [] } as unknown as HTMLElement;
    const shown = { offsetParent: null, getClientRects: () => [{}] } as unknown as HTMLElement;
    expect(visible(null)).toBe(false);
    expect(visible(hidden)).toBe(false);
    expect(visible(shown)).toBe(true);
  });
});
