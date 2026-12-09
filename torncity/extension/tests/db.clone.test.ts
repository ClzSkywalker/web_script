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

  // 2026-12-09：settings 行没有天然修改时间，跨设备冲突裁决出不了「哪边较新」建议（只能显示「无修改时间」）。
  // setSetting 是 settings store 的统一业务写入口，顺手打 updated（rowTs 可读）；恢复/导入/裁决采用云端
  // 走 importDomainRows / DB.put 原样落库，不重打——时间戳保真由这一条测试与 backup.io 的裁决流共同守住。
  it('setSetting 落库带 updated 行内时间戳（冲突裁决「较新建议」的数据源）', async () => {
    const before = Date.now();
    await setSetting('travel.tsProbe', { capacity: 30 });
    const row = await DB.get<{ key: string; value: { capacity: number }; updated?: number }>('settings', 'travel.tsProbe');
    expect(row?.updated).toBeGreaterThanOrEqual(before);
    expect(row?.updated).toBeLessThanOrEqual(Date.now());
    expect(await getSetting('travel.tsProbe', null)).toEqual({ capacity: 30 });
    await DB.remove('settings', 'travel.tsProbe');
  });
});
