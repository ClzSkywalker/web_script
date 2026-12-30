// 普照助手 · 存储层测试（fake-indexeddb 跑真实 DB v15 建表与读写；数据不云同步断言）
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';
import { getGiveawayTask, listGiveawayTasks, makeGiveawayId, removeGiveawayTask, saveGiveawayTask } from '../lib/giveaway';
import type { GiveawayEntryRow, GiveawayTask } from '../lib/giveaway';
import { BACKUP_DOMAINS } from '../lib/core/backup/registry';
import { CONFIG_DOMAIN_IDS } from '../lib/core/configSync/model';

const T0 = 1_790_000_000_000;

function task(id: string, over: Partial<GiveawayTask> = {}): GiveawayTask {
  return {
    id, name: `任务 ${id}`, note: '', form: 'cash', status: 'draft',
    defaultMoney: 100000, defaultMessage: 'monthly', autoFill: true,
    createdAt: T0, updatedAt: T0, entries: [], ...over,
  };
}
function entry(id: string, taskId: string, seq: number, uid: string, over: Partial<GiveawayEntryRow> = {}): GiveawayEntryRow {
  return { id, taskId, seq, uid, name: '', money: 100000, message: 'monthly', status: 'pending', ...over };
}

beforeEach(async () => {
  await DB.init();
  await DB.clear('giveaway_task');
  await DB.clear('giveaway_entry');
});

describe('DB v15 建表（普照助手）', () => {
  it('新增 giveaway_task / giveaway_entry（带 by_task 索引），当前版本 v16（rings 同库建出；存量迁移见 db.migration-v16.test.ts）', async () => {
    await DB.init();
    expect(DB.VERSION).toBe(16);
    const db = DB.db;
    expect(db).not.toBeNull();
    if (!db) return;
    expect(db.objectStoreNames.contains('giveaway_task')).toBe(true);
    expect(db.objectStoreNames.contains('giveaway_entry')).toBe(true);
    expect(db.objectStoreNames.contains('rings')).toBe(true);
    const os = db.transaction('giveaway_entry', 'readonly').objectStore('giveaway_entry');
    expect(os.indexNames.contains('by_task')).toBe(true);
  });

  it('不注册备份域、不进配置同步包（用户 2026-12-26 决定：数据不云同步）', () => {
    expect(BACKUP_DOMAINS.some((d) => d.store === 'giveaway_task' || d.store === 'giveaway_entry')).toBe(false);
    expect(BACKUP_DOMAINS.some((d) => /giveaway/i.test(`${d.id} ${d.store} ${d.label}`))).toBe(false);
    expect((CONFIG_DOMAIN_IDS as readonly string[]).some((id) => /giveaway/i.test(id))).toBe(false);
  });
});

describe('giveaway repo 读写', () => {
  it('保存 → 读取：任务行与条目分表存；条目按 seq 升序返回；undefined 字段不落库', async () => {
    const t = task('gt_1', {
      entries: [
        entry('ge_b', 'gt_1', 2, '222', { name: '乙' }),
        entry('ge_a', 'gt_1', 1, '111', { name: '甲', status: 'sent', settledAt: T0 + 5 }),
      ],
    });
    await saveGiveawayTask(t);

    const rowsTask = await DB.getAll<Record<string, unknown>>('giveaway_task');
    expect(rowsTask).toHaveLength(1);
    expect(rowsTask[0]).not.toHaveProperty('entries');
    expect(rowsTask[0]).not.toHaveProperty('startedAt');    // undefined 经 JSON 往返被剔除
    expect(rowsTask[0]).toMatchObject({ id: 'gt_1', name: '任务 gt_1', defaultMoney: 100000 });

    const rowsEntry = await DB.getAll<GiveawayEntryRow>('giveaway_entry');
    expect(rowsEntry.map((e) => e.id).sort()).toEqual(['ge_a', 'ge_b']);
    expect(rowsEntry.every((e) => e.taskId === 'gt_1')).toBe(true);

    const got = await getGiveawayTask('gt_1');
    expect(got?.entries.map((e) => e.uid)).toEqual(['111', '222']);
    expect(got?.entries[0]).toMatchObject({ status: 'sent', settledAt: T0 + 5, name: '甲' });

    const list = await listGiveawayTasks();
    expect(list).toHaveLength(1);
    expect(list[0]?.entries.map((e) => e.id)).toEqual(['ge_a', 'ge_b']);
    expect(await getGiveawayTask('nope')).toBeNull();
  });

  it('更新保存会删掉从条目列表里移除的旧行；任务行按 id 覆盖', async () => {
    await saveGiveawayTask(task('gt_1', { entries: [entry('ge_1', 'gt_1', 1, '111'), entry('ge_2', 'gt_1', 2, '222')] }));
    await saveGiveawayTask(task('gt_1', { name: '改名', status: 'active', startedAt: T0 + 9, entries: [entry('ge_1', 'gt_1', 1, '111', { money: 5 })] }));

    const got = await getGiveawayTask('gt_1');
    expect(got).toMatchObject({ name: '改名', status: 'active', startedAt: T0 + 9 });
    expect(got?.entries).toHaveLength(1);
    expect(got?.entries[0]).toMatchObject({ id: 'ge_1', money: 5 });
    expect((await DB.getAll<GiveawayEntryRow>('giveaway_entry')).map((e) => e.id)).toEqual(['ge_1']);
  });

  it('多任务互不串条目；删除任务连同条目一起删', async () => {
    await saveGiveawayTask(task('gt_1', { entries: [entry('ge_1', 'gt_1', 1, '111'), entry('ge_2', 'gt_1', 2, '222')] }));
    await saveGiveawayTask(task('gt_2', { form: 'item', defaultMoney: undefined, defaultItemId: '206', defaultItemName: 'Xanax', defaultQty: 2, entries: [
      { id: 'ge_3', taskId: 'gt_2', seq: 1, uid: '333', name: '', itemId: '206', itemName: 'Xanax', qty: 2, message: '奖品', status: 'pending' },
    ] }));

    const list = await listGiveawayTasks();
    expect(list.map((t) => t.id).sort()).toEqual(['gt_1', 'gt_2']);
    expect(list.find((t) => t.id === 'gt_1')?.entries).toHaveLength(2);
    expect(list.find((t) => t.id === 'gt_2')?.entries).toHaveLength(1);

    await removeGiveawayTask('gt_1');
    expect(await getGiveawayTask('gt_1')).toBeNull();
    expect(await getGiveawayTask('gt_2')).not.toBeNull();
    expect((await DB.getAll<GiveawayEntryRow>('giveaway_entry')).map((e) => e.id)).toEqual(['ge_3']);
  });

  it('保存前做 JSON 往返：Vue 代理对象等非纯对象也能落库（存的是副本，之后改原对象不影响库）', async () => {
    const t = task('gt_proxy', { entries: [entry('ge_p', 'gt_proxy', 1, '111')] });
    const reactiveLike = new Proxy(t, {});
    await saveGiveawayTask(reactiveLike);
    t.name = '外部改名';
    const first = t.entries[0];
    if (first) first.money = 1;
    const got = await getGiveawayTask('gt_proxy');
    expect(got?.name).toBe('任务 gt_proxy');
    expect(got?.entries[0]?.money).toBe(100000);
  });

  it('ID 工厂：gt_ / ge_ 前缀 + 唯一', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 30; i++) ids.add(makeGiveawayId(i % 2 ? 'ge' : 'gt'));
    expect(ids.size).toBe(30);
    for (const id of ids) expect(/^(gt|ge)_/.test(id)).toBe(true);
  });
});
