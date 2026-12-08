// 扫货 store · 首帧安全回归（ProfileCard/模板在 init 完成前读取 settings.profiles）
// 回归背景：settings 曾以空对象起步——DB 打开慢或被挡（如旧 SW 持连接阻塞 v12→v13 升级）时，
// 首帧渲染读 profiles 抛 TypeError → 扫货页永久空白（顶栏/侧栏正常，内容区全空）。
// store 必须以完整默认值起底，任何 DB 状态下首帧都可渲染。
import { describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useDealsStore } from '../lib/stores/deals';

describe('deals store 首帧安全（未 init 即渲染）', () => {
  it('store 创建即具备完整默认 settings：profiles.A/B 可直接渲染', () => {
    setActivePinia(createPinia());
    const store = useDealsStore();
    expect(store.settings.profiles.A).toMatchObject({
      subBase: 'sellPrice', showAmt: 500, showPct: 3, notifyAmt: 1_000, notifyPct: 8, minProfit: 300, qtyMin: 0,
    });
    expect(store.settings.profiles.B).toMatchObject({
      subBase: 'market_price', showAmt: 10_000, showPct: 5, notifyAmt: 20_000, notifyPct: 15, minProfit: 5_000, qtyMin: 0,
    });
    expect(store.settings.interval).toBe(60);
    expect(store.settings.quiet.on).toBe(true);
    expect(store.viewMode).toBe('card');
  });

  it('settings 是默认值的克隆，改动不跨 store 实例污染模块级 DEFAULT_SETTINGS', () => {
    setActivePinia(createPinia());
    useDealsStore().settings.profiles.A.showAmt = 999;
    setActivePinia(createPinia());
    expect(useDealsStore().settings.profiles.A.showAmt).toBe(500);
  });
});
