// 通用浮动窗口 · 纯函数单测（clampPos 视口钳制 / parsePanelPos 持久化数据净化）
import { describe, expect, it } from 'vitest';
import { clampPos, parsePanelPos } from '../lib/ui/floatPanel';

describe('clampPos · 拖动位置视口内钳制', () => {
  it('视口内自由移动', () => {
    expect(clampPos(100, 200, 300, 150, 1920, 1080)).toEqual({ left: 100, top: 200 });
  });

  it('拖出左边 / 上边贴回 0', () => {
    expect(clampPos(-50, -10, 300, 150, 1920, 1080)).toEqual({ left: 0, top: 0 });
  });

  it('拖出右边 / 下边钳到视口减面板尺寸', () => {
    expect(clampPos(1800, 1000, 300, 150, 1920, 1080)).toEqual({ left: 1620, top: 930 });
  });

  it('面板比视口还大时贴原点（窄视口 / 缩放极端）', () => {
    expect(clampPos(40, 40, 2000, 1200, 1920, 1080)).toEqual({ left: 0, top: 0 });
  });

  it('非法坐标（NaN / Infinity）归零，不让面板消失', () => {
    expect(clampPos(NaN, Infinity, 300, 150, 1920, 1080)).toEqual({ left: 0, top: 0 });
  });
});

describe('parsePanelPos · localStorage 持久化数据净化', () => {
  it('合法 {l,t} 与 {l,t,c} 都接受', () => {
    expect(parsePanelPos({ l: 120, t: 76 })).toEqual({ l: 120, t: 76, c: false });
    expect(parsePanelPos({ l: 0, t: 0, c: true })).toEqual({ l: 0, t: 0, c: true });
  });

  it('非对象 / 缺字段 / 非有限数字 / 负数一律拒绝', () => {
    for (const bad of [null, 'x', 42, {}, { l: 'a', t: 1 }, { l: 1 }, { l: NaN, t: 1 }, { l: -5, t: 1 }, { l: 1, t: Infinity }]) {
      expect(parsePanelPos(bad), JSON.stringify(bad) ?? String(bad)).toBeNull();
    }
  });

  it('多余字段剥掉，c 只认 true', () => {
    expect(parsePanelPos({ l: 10, t: 20, c: 'yes', x: 9 })).toEqual({ l: 10, t: 20, c: false });
  });
});
