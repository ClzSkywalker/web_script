// 回归：往 IndexedDB 写 Vue 响应式代理会抛 DataCloneError（2026-12-04 飞花参数弹窗报的正是这个）
// 飞花页的 overrides / planCountries 都是 reactive，保存时必须先转普通对象（lib/stores/travel.ts 的 plain()）。
import 'fake-indexeddb/auto';
import { reactive } from 'vue';
import { beforeAll, describe, expect, it } from 'vitest';
import { DB, getSetting, setSetting } from '../lib/core/db';

beforeAll(async () => {
  await DB.init();
});

describe('IndexedDB 落库口径', () => {
  it('直接写响应式代理会失败（这就是 DataCloneError 的来源）', async () => {
    const row = reactive({ key: 'travel.probe', value: { capacity: 28 } });
    await expect(DB.put('settings', { ...row })).rejects.toBeTruthy();
  });

  it('setSetting 自己会净化：直接传响应式代理也能存进去（v0.12.6 起的兜底）', async () => {
    const ov = reactive({ capacity: 32, itemTypes: ['Drug'], nested: { a: [1, 2] } });
    await expect(setSetting('travel.probe2', ov)).resolves.toBeTruthy();
    const back = await getSetting<{ capacity: number; itemTypes: string[] }>('travel.probe2', null);
    expect(back?.capacity).toBe(32);
    expect(back?.itemTypes).toEqual(['Drug']);
    // 读回来必须是普通对象，不能再是代理
    expect(Object.getPrototypeOf(back)).toBe(Object.prototype);
    await DB.remove('settings', 'travel.probe2');
  });

  it('先 JSON 往返再写就没事（调用方自带 plain() 的更稳妥做法）', async () => {
    const row = reactive({ key: 'travel.probe', value: { capacity: 28, countries: ['mex'] } });
    const plain = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
    await expect(DB.put('settings', plain)).resolves.toBeTruthy();
    const back = await DB.get<{ value: { capacity: number } }>('settings', 'travel.probe');
    expect(back?.value.capacity).toBe(28);
    await DB.remove('settings', 'travel.probe');
  });
});
