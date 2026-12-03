// torn-site 层 Node 可测部分：消息协议 + DOM 可见性判定。
// handleOpenDm（真实 #chatRoot）与 nativeClick（需要 window/MouseEvent）属浏览器环境，由真机回归覆盖
// ——这里只锁「协议别悄悄改」和「可见性口径」，不给 Node 造假的 DOM 全局。
import { describe, it, expect } from 'vitest';
import { MSG_OPEN_DM, STAGE_HINTS } from '../lib/torn-site/protocol';
import { visible } from '../lib/torn-site/dom';

describe('torn-site/protocol', () => {
  it('消息类型固定（扩展页 ↔ 隔离世界契约）', () => {
    expect(MSG_OPEN_DM).toBe('torn:openDm');
  });

  it('STAGE_HINTS 覆盖 handleOpenDm 会产出的失败阶段', () => {
    expect(Object.keys(STAGE_HINTS).sort()).toEqual(['no-chat-root', 'no-tab']);
  });
});

describe('torn-site/dom · visible', () => {
  it('offsetParent / getClientRects 双形态 + null 防御', () => {
    expect(visible(null)).toBe(false);
    expect(visible({ offsetParent: {}, getClientRects: () => [] } as unknown as Element)).toBe(true);
    expect(visible({ offsetParent: null, getClientRects: () => [1] } as unknown as Element)).toBe(true);
    expect(visible({ offsetParent: null, getClientRects: () => [] } as unknown as Element)).toBe(false);
  });
});
