// 普照助手 · 领域纯函数单测（docs/普照助手/技术文档.md §9 / 需求文档 §2–§3、§5）
// 覆盖：粘贴解析 / 单个 ID / 合并规则 / 汇总 / 预检 / 任务与条目状态迁移 / 浮窗状态机 S0–S10。
import { describe, expect, it } from 'vitest';
import {
  addTargetsBlockedReason, applyDefaultsToPending, applyEntryEvent, applyIncoming, applyProfileNameHint, amountSummary, copyTask,
  createDraftTask, derivePanelState, endTask, entryActionInfo, entryChangedFromDefault, entryEditable,
  entryRewardText, entryStatusInfo, entryValue, evalSingle, GIVEAWAY_MESSAGE_LIMIT, memberIncoming, memberErrorText,
  nextPending, normalizeProfileName, parsePaste, planIncoming, precheck, removeEntry, resourcePrecheckHints, restartTask, startTask,
  taskStats, taskStatusInfo, updateEntryFields, updateTaskSettings,
  createMemberService, normalizeCompanyMembers, normalizeFactionMembers, MEMBER_CACHE_TTL_MS,
  createNameService, extractUserName, nameErrorText, NAME_CACHE_TTL_MS, NAME_MAX_CONCURRENCY, NAME_MISS_TTL_MS,
  parseSendConfirmText, parseYouSentText, parseItemSendTitle, pageContext,
  cashConfirmMatches, cashSuccessMatches, itemConfirmMatches, itemSuccessMatches, isStaleSuccessText,
  parseInventoryRows,
  type GiveawayEntryRow, type GiveawayTask, type IdPrefix, type Incoming, type PanelContext,
} from '../lib/giveaway';
import { ApiError } from '../lib/core/api';

/* ---------- 夹具 ---------- */

/** 2026-12-26 14:00 Asia/Shanghai（默认展示时区）对应的 UTC 毫秒 */
const T0 = Date.UTC(2026, 11, 26, 6, 0);
const T_1403 = Date.UTC(2026, 11, 26, 6, 3);

function makeTask(over: Partial<GiveawayTask> = {}): GiveawayTask {
  return {
    id: 'gt_test', name: '测试任务', note: '', form: 'cash', status: 'draft',
    defaultMoney: 100000, defaultMessage: 'monthly', autoFill: true,
    createdAt: T0, updatedAt: T0, entries: [], ...over,
  };
}

function itemTask(over: Partial<GiveawayTask> = {}): GiveawayTask {
  return makeTask({ form: 'item', defaultItemId: '206', defaultItemName: 'Xanax', defaultQty: 2, defaultMoney: undefined, ...over });
}

function cashEntry(over: Partial<GiveawayEntryRow> = {}): GiveawayEntryRow {
  return { id: 'ge_1', taskId: 'gt_test', seq: 1, uid: '2345678', name: '', money: 100000, message: 'monthly', status: 'pending', ...over };
}

function itemEntry(over: Partial<GiveawayEntryRow> = {}): GiveawayEntryRow {
  return {
    id: 'ge_i1', taskId: 'gt_test', seq: 1, uid: '7345678', name: '', itemId: '206', itemName: 'Xanax', qty: 2,
    message: '活动奖品', status: 'pending', ...over,
  };
}

/** 确定性 ID 工厂 */
function idGen() {
  let n = 0;
  return (prefix: IdPrefix): string => `${prefix}_${++n}`;
}

const inc = (uid: string, money: number, message = 'm', name = ''): Incoming => ({ uid, name, patch: { money, message } });

/* =====================================================================
   批量粘贴解析
   ===================================================================== */

describe('parsePaste 批量粘贴解析', () => {
  it('三种分隔符 / 缺省默认值 / 注释与空行 / 留言含分隔符', () => {
    const r = parsePaste([
      '2345678, 1000000, 12 月工资',
      '1988342',
      '3456789\t500000',
      '4567890, 100000, hello, world',   // 第三段起整段作留言：留言可含逗号
      '5123456\t1200000\t辛苦\t了',       // Tab 分隔；留言里保留 Tab
      '6234567，谢谢老板',                // 两段且第 2 段非数字 → 整段视为留言（用默认奖励）
      '# 注释行',
      '// 另一注释',
      '',
    ].join('\n'), { form: 'cash', defaultMoney: 100000, defaultMessage: 'monthly' });
    expect(r.errors).toEqual([]);
    expect(r.dup).toBe(0);
    expect(r.incoming.map((x) => x.uid)).toEqual(['2345678', '1988342', '3456789', '4567890', '5123456', '6234567']);
    expect(r.incoming[0]?.patch).toEqual({ money: 1000000, message: '12 月工资' });
    expect(r.incoming[1]?.patch).toEqual({ money: 100000, message: 'monthly' });
    expect(r.incoming[2]?.patch).toEqual({ money: 500000, message: 'monthly' });
    expect(r.incoming[3]?.patch).toEqual({ money: 100000, message: 'hello, world' });
    expect(r.incoming[4]?.patch).toEqual({ money: 1200000, message: '辛苦\t了' });
    expect(r.incoming[5]?.patch).toEqual({ money: 100000, message: '谢谢老板' });
  });

  it('物品形式：缺省数量与物品取任务默认值', () => {
    const r = parsePaste('2345678, 3, 活动奖品\n1988342', {
      form: 'item', defaultItemId: '206', defaultItemName: 'Xanax', defaultQty: 2, defaultMessage: '默认留言',
    });
    expect(r.errors).toEqual([]);
    expect(r.incoming[0]?.patch).toEqual({ itemId: '206', itemName: 'Xanax', qty: 3, message: '活动奖品' });
    expect(r.incoming[1]?.patch).toEqual({ itemId: '206', itemName: 'Xanax', qty: 2, message: '默认留言' });
  });

  it('逐行错误：UID 非数字 / 奖励非纯数字（三段）/ 缺默认奖励 / 留言超长 / 不能添加自己，行号按原文', () => {
    const long = 'x'.repeat(GIVEAWAY_MESSAGE_LIMIT + 1);
    const r = parsePaste([
      'abc, 100',               // 1 UID
      '2345678, 很多, 欢迎',     // 2 三段中间非数字
      '1000001',                // 3 自己
      `1988342, 100, ${long}`,   // 4 留言超长
      '0, 100',                 // 5 UID = 0
      '3456789, 100',           // 6 OK
    ].join('\n'), { form: 'cash', defaultMoney: 100000, defaultMessage: '', selfUid: '1000001' });
    expect(r.incoming.map((x) => x.uid)).toEqual(['3456789']);
    expect(r.errors.map((e) => e.line)).toEqual([1, 2, 3, 4, 5]);
    expect(r.errors.map((e) => e.reason)).toEqual([
      'UID 不是数字', '奖励须为纯数字', '不能添加自己', `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字`, 'UID 不是数字',
    ]);
  });

  it('缺默认奖励 / 缺默认数量报错', () => {
    const r1 = parsePaste('2345678', { form: 'cash', defaultMessage: '' });
    expect(r1.errors[0]?.reason).toBe('缺奖励（任务没有默认金额）');
    const r2 = parsePaste('2345678', { form: 'item', defaultItemId: '1', defaultItemName: 'x', defaultMessage: '' });
    expect(r2.errors[0]?.reason).toBe('缺数量（任务没有默认数量）');
  });

  it('同一次粘贴内重复 UID 保留首行并计 dup；UID 去前导零', () => {
    const r = parsePaste('02345678, 100\n2345678, 200\n2345678, 300', { form: 'cash', defaultMessage: '' });
    expect(r.incoming).toHaveLength(1);
    expect(r.incoming[0]).toEqual({ uid: '2345678', name: '', patch: { money: 100, message: '' } });
    expect(r.dup).toBe(2);
  });

  it('空串输入 → 空结果', () => {
    expect(parsePaste('', { form: 'cash', defaultMessage: '' })).toEqual({ incoming: [], errors: [], dup: 0 });
  });
});

/* =====================================================================
   合并规则（planIncoming / applyIncoming）
   ===================================================================== */

describe('合并规则（§3.2.6 / D19）', () => {
  const base = () => makeTask({
    status: 'active',
    entries: [
      cashEntry({ id: 'ge_1', seq: 1, uid: '111', name: '甲', money: 100, message: 'old' }),                     // 待发 → 可更新
      cashEntry({ id: 'ge_2', seq: 2, uid: '222', name: '乙', money: 200, message: 'c', confirmAt: T0 }),       // 待确认 → 忽略
      cashEntry({ id: 'ge_3', seq: 3, uid: '333', name: '丙', status: 'sent', settledAt: T0 }),                 // 已发 → 忽略
      cashEntry({ id: 'ge_4', seq: 4, uid: '444', name: '丁', status: 'skipped', settledAt: T0 }),              // 跳过 → 忽略
    ],
  });

  it('新增 / 覆盖待发 / 忽略待确认与已结算；预览计数与实际一致', () => {
    const task = base();
    const incoming = [inc('111', 999, 'new'), inc('222', 1, 'x'), inc('333', 1, 'x'), inc('555', 300, 'm2', '戊'), inc('666', 400)];
    expect(planIncoming(task, incoming)).toEqual({ add: 2, upd: 1, ign: 2 });

    const res = applyIncoming(task, incoming, { now: T0, idFactory: idGen() });
    expect({ add: res.added, upd: res.updated, ign: res.ignored }).toEqual({ add: 2, upd: 1, ign: 2 });
    expect(res.task.entries.map((e) => e.uid)).toEqual(['111', '222', '333', '444', '555', '666']);
    const e111 = res.task.entries.find((e) => e.uid === '111');
    expect(e111).toMatchObject({ money: 999, message: 'new', name: '甲', status: 'pending', seq: 1 });
    const e555 = res.task.entries.find((e) => e.uid === '555');
    expect(e555).toMatchObject({ money: 300, message: 'm2', name: '戊', status: 'pending', seq: 5, taskId: 'gt_test' });
    expect(res.task.updatedAt).toBe(T0);
    // 不改入参
    expect(task.entries).toHaveLength(4);
  });

  it('无变化时不改 updatedAt；新条目的 name 为空保留空串', () => {
    const task = base();
    const res = applyIncoming(task, [inc('333', 1), inc('222', 1)], { now: T0 + 999, idFactory: idGen() });
    expect(res.added + res.updated).toBe(0);
    expect(res.ignored).toBe(2);
    expect(res.task.updatedAt).toBe(T0);
  });

  it('同一次输入里重复的新 UID：预览 add 1 + upd 1，实际写入 added 1 + updated 1（后者覆盖前者）', () => {
    const task = makeTask();
    const incoming = [inc('777', 10, 'a'), inc('777', 20, 'b')];
    expect(planIncoming(task, incoming)).toEqual({ add: 1, upd: 1, ign: 0 });
    const res = applyIncoming(task, incoming, { now: T0, idFactory: idGen() });
    expect({ added: res.added, updated: res.updated }).toEqual({ added: 1, updated: 1 });
    expect(res.task.entries).toHaveLength(1);
    expect(res.task.entries[0]).toMatchObject({ uid: '777', money: 20, message: 'b', seq: 1 });
  });

  it('物品形式写入 itemId / itemName / qty 并覆盖旧值', () => {
    const task = itemTask({ entries: [itemEntry({ id: 'ge_i1', seq: 1, uid: '7345678', qty: 1, message: 'old' })] });
    const incoming: Incoming[] = [{ uid: '7345678', name: '', patch: { itemId: '157', itemName: 'Donut', qty: 5, message: '新' } }];
    const res = applyIncoming(task, incoming, { now: T0, idFactory: idGen() });
    expect(res.updated).toBe(1);
    expect(res.task.entries[0]).toMatchObject({ uid: '7345678', itemId: '157', itemName: 'Donut', qty: 5, message: '新' });
  });

  it('memberIncoming：只取勾选成员，patch 取默认值的独立副本，顺序按名单', () => {
    const defaults = { money: 500, message: '默认' };
    const members = [{ uid: '3', name: '丙' }, { uid: '1', name: '甲' }, { uid: '2', name: '乙' }];
    const out = memberIncoming(members, new Set(['2', '3']), defaults);
    expect(out).toEqual([
      { uid: '3', name: '丙', patch: { money: 500, message: '默认' } },
      { uid: '2', name: '乙', patch: { money: 500, message: '默认' } },
    ]);
    (out[0]?.patch as { money: number; message: string }).money = 1;
    expect(defaults.money).toBe(500);
  });
});

/* =====================================================================
   单个 ID
   ===================================================================== */

describe('evalSingle 单个 ID 校验', () => {
  const task = makeTask({
    status: 'active',
    entries: [
      cashEntry({ id: 'ge_1', seq: 1, uid: '111', name: '甲', money: 100, message: 'old' }),
      cashEntry({ id: 'ge_2', seq: 2, uid: '222', confirmAt: T0 }),
      cashEntry({ id: 'ge_3', seq: 3, uid: '333', status: 'sent', settledAt: T0 }),
    ],
  });

  it('空 / 非法 UID / 自己 / 非法奖励 / 超长留言', () => {
    expect(evalSingle(task, { uid: '' })).toEqual({ state: 'empty', msg: '输入 UID 后查看将添加 / 更新的结果' });
    expect(evalSingle(task, { uid: 'abc' })).toEqual({ state: 'error', msg: 'UID 须为正整数' });
    expect(evalSingle(task, { uid: '0' })).toEqual({ state: 'error', msg: 'UID 须为正整数' });
    expect(evalSingle(task, { uid: '1', reward: '1' }, '1')).toEqual({ state: 'error', msg: '不能添加自己' });
    expect(evalSingle(task, { uid: '555', reward: 'abc' })).toEqual({ state: 'error', msg: '金额须为正整数' });
    expect(evalSingle(task, { uid: '555', reward: '0' })).toEqual({ state: 'error', msg: '金额须为正整数' });
    expect(evalSingle(task, { uid: '555', message: 'x'.repeat(GIVEAWAY_MESSAGE_LIMIT + 1) }).state).toBe('error');
  });

  it('新 UID：默认值 / 自定义金额与留言 / 去千分位', () => {
    expect(evalSingle(task, { uid: '555' })).toEqual({
      state: 'ok', mode: 'add', incoming: { uid: '555', name: '', patch: { money: 100000, message: 'monthly' } },
    });
    expect(evalSingle(task, { uid: '555', reward: '$1,500', message: ' 辛苦 ' })).toEqual({
      state: 'ok', mode: 'add', incoming: { uid: '555', name: '', patch: { money: 1500, message: '辛苦' } },
    });
    // 解析到的昵称随 Incoming 带入并落库（避免只显示 #uid）
    expect(evalSingle(task, { uid: '555', name: ' 小明 ' })).toEqual({
      state: 'ok', mode: 'add', incoming: { uid: '555', name: '小明', patch: { money: 100000, message: 'monthly' } },
    });
  });

  it('已存在：待发 → update（保留名字）；待确认 / 已结算 → 报错', () => {
    expect(evalSingle(task, { uid: '111', reward: '999', message: '' })).toEqual({
      state: 'ok', mode: 'update', incoming: { uid: '111', name: '甲', patch: { money: 999, message: 'monthly' } },
    });
    // 已有名字优先于本次解析结果
    expect(evalSingle(task, { uid: '111', name: '别人' })).toMatchObject({ incoming: { name: '甲' } });
    // 旧条目没名字，这次解析到了 → 更新时顺手补上
    const noName = makeTask({ entries: [cashEntry({ id: 'ge_9', uid: '999', name: '' })] });
    expect(evalSingle(noName, { uid: '999', name: '补名' })).toMatchObject({
      state: 'ok', mode: 'update', incoming: { uid: '999', name: '补名' },
    });
    expect(evalSingle(task, { uid: '222' })).toEqual({ state: 'error', msg: '这个 UID 有一条待确认记录，先在条目里处理它' });
    expect(evalSingle(task, { uid: '333' })).toEqual({ state: 'error', msg: '这个 UID 已在任务里（已发 / 跳过 / 失败），不重复添加' });
  });

  it('物品形式：奖励字段为数量，物品取默认', () => {
    const t = itemTask();
    expect(evalSingle(t, { uid: '555', reward: '3', message: '活动' })).toEqual({
      state: 'ok', mode: 'add', incoming: { uid: '555', name: '', patch: { itemId: '206', itemName: 'Xanax', qty: 3, message: '活动' } },
    });
    expect(evalSingle(t, { uid: '555' })).toEqual({
      state: 'ok', mode: 'add', incoming: { uid: '555', name: '', patch: { itemId: '206', itemName: 'Xanax', qty: 2, message: 'monthly' } },
    });
  });

  it('任务没有默认金额时报错', () => {
    const t = makeTask({ defaultMoney: undefined });
    expect(evalSingle(t, { uid: '555' })).toEqual({ state: 'error', msg: '缺金额（任务没有默认金额）' });
  });
});

/* =====================================================================
   汇总 / 展示 / 预检
   ===================================================================== */

describe('taskStats / 展示 / 预检', () => {
  const task = makeTask({
    status: 'active',
    entries: [
      cashEntry({ id: 'e1', seq: 1, uid: '1', money: 100, status: 'sent', settledAt: T0 }),
      cashEntry({ id: 'e2', seq: 2, uid: '2', money: 200, status: 'skipped', settledAt: T0 }),
      cashEntry({ id: 'e3', seq: 3, uid: '3', money: 300, confirmAt: T0 }),
      cashEntry({ id: 'e4', seq: 4, uid: '4', money: 400, message: 'long message', status: 'pending' }),
      cashEntry({ id: 'e5', seq: 5, uid: '5', money: 500, status: 'failed', settledAt: T0 }),
    ],
  });

  it('计数 / 合计 / 首个待发与首个可执行', () => {
    const st = taskStats(task);
    expect(st).toMatchObject({ total: 5, sent: 1, skipped: 1, failed: 1, pending: 2, confirm: 1, processed: 3, plan: 1500, sentSum: 100 });
    expect(st.firstPending?.uid).toBe('3');
    expect(st.firstActionable?.uid).toBe('4');
    expect(amountSummary(task, st)).toEqual({ done: '$100', plan: '$1,500' });
    expect(nextPending(task)).toMatchObject({ uid: '3' });
    expect(nextPending(task, '3')).toMatchObject({ uid: '4' });
    expect(nextPending(task, '4')).toMatchObject({ uid: '3' });
  });

  it('物品总计按件数', () => {
    const t = itemTask({ entries: [itemEntry({ id: 'i1', seq: 1, uid: '1', qty: 2, status: 'sent' }), itemEntry({ id: 'i2', seq: 2, uid: '2', qty: 3 })] });
    const st = taskStats(t);
    expect(st.plan).toBe(5);
    expect(st.sentSum).toBe(2);
    expect(amountSummary(t, st)).toEqual({ done: '2 件', plan: '5 件' });
  });

  it('奖励文案 / 是否覆盖默认 / 徽标 / 行操作', () => {
    expect(entryRewardText(task, task.entries[0])).toBe('$100');
    expect(entryChangedFromDefault(makeTask({ defaultMoney: 100 }), cashEntry({ id: 'x', uid: 'x', money: 100 }))).toBe(false);
    expect(entryChangedFromDefault(makeTask({ defaultMoney: 100 }), cashEntry({ id: 'x', uid: 'x', money: 101 }))).toBe(true);
    const it2 = itemTask();
    expect(entryRewardText(it2, itemEntry({ id: 'i', uid: '1', itemName: 'Xanax', qty: 2 }))).toBe('Xanax × 2');
    expect(entryChangedFromDefault(it2, itemEntry({ id: 'i', uid: '1', itemId: '206', qty: 2 }))).toBe(false);
    expect(entryChangedFromDefault(it2, itemEntry({ id: 'i', uid: '1', itemId: '157', qty: 2 }))).toBe(true);

    expect(taskStatusInfo(makeTask())).toEqual({ cls: 'b-gray', text: '草稿' });
    expect(taskStatusInfo(makeTask({ status: 'active' }))).toEqual({ cls: 'b-blue', text: '进行中' });
    expect(taskStatusInfo(makeTask({ status: 'finished', entries: [cashEntry()] }))).toEqual({ cls: 'b-yellow', text: '已结束' });
    expect(taskStatusInfo(makeTask({ status: 'finished', entries: [cashEntry({ status: 'sent' })] }))).toEqual({ cls: 'b-green', text: '已完成' });
    expect(entryStatusInfo(cashEntry({ status: 'pending' }))).toEqual({ cls: 'b-blue', text: '待发' });
    expect(entryStatusInfo(cashEntry({ status: 'pending', confirmAt: T0 }))).toEqual({ cls: 'b-yellow', text: '待确认' });
    expect(entryStatusInfo(cashEntry({ status: 'sent' }))).toEqual({ cls: 'b-green', text: '已发' });
    expect(entryStatusInfo(cashEntry({ status: 'skipped' }))).toEqual({ cls: 'b-gray', text: '跳过' });
    expect(entryStatusInfo(cashEntry({ status: 'failed' }))).toEqual({ cls: 'b-red', text: '失败' });

    const activeWith = (e: GiveawayEntryRow) => makeTask({ status: 'active', entries: [e] });
    expect(entryEditable(activeWith(cashEntry({ status: 'pending' })), cashEntry({ status: 'pending' }))).toBe(true);
    expect(entryEditable(activeWith(cashEntry({ status: 'pending', confirmAt: T0 })), cashEntry({ status: 'pending', confirmAt: T0 }))).toBe(false);
    expect(entryEditable(makeTask({ status: 'finished', entries: [cashEntry()] }), cashEntry())).toBe(false);
    expect(entryActionInfo(activeWith(cashEntry({ status: 'pending', confirmAt: T0 })), cashEntry({ status: 'pending', confirmAt: T0 })).label).toBe('处理');
    expect(entryActionInfo(activeWith(cashEntry()), cashEntry()).label).toBe('编辑');
    expect(entryActionInfo(activeWith(cashEntry({ status: 'sent' })), cashEntry({ status: 'sent' })).label).toBe('详情');
  });

  it('entryValue 现金取 money、物品取 qty', () => {
    expect(entryValue(makeTask(), cashEntry({ money: 123 }))).toBe(123);
    expect(entryValue(itemTask(), itemEntry({ qty: 7 }))).toBe(7);
  });

  it('precheck：空任务 / 草稿提示 / 各类阻断（重复、自己、金额、留言、待发为 0）', () => {
    const empty = precheck(makeTask());
    expect(empty.blockers[0]?.code).toBe('empty');
    expect(empty.notes[0]?.text).toContain('自动预填已开启');

    const manual = precheck(makeTask({ autoFill: false }));
    expect(manual.notes[0]?.text).toContain('自动预填已关闭');

    const bad = makeTask({
      entries: [
        cashEntry({ id: 'b1', uid: '1000001', money: 0, message: 'x'.repeat(GIVEAWAY_MESSAGE_LIMIT + 1) }),
        cashEntry({ id: 'b2', uid: '1000001', money: 100 }),
        cashEntry({ id: 'b3', uid: 'abc', money: 100 }),
      ],
    });
    const codes = precheck(bad, '1000001').blockers.map((b) => b.code);
    expect(codes).toContain('self');
    expect(codes).toContain('money');
    expect(codes).toContain('msg');
    expect(codes).toContain('dup');
    expect(codes).toContain('uid');

    const noPending = precheck(makeTask({ entries: [cashEntry({ status: 'sent' })] }));
    expect(noPending.blockers.map((b) => b.code)).toContain('none-pending');

    const itemBad = precheck(itemTask({ entries: [itemEntry({ itemId: '', qty: 0 })] }));
    expect(itemBad.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(['item', 'qty']));
  });
});

/* =====================================================================
   任务级动作
   ===================================================================== */

describe('任务级动作：创建 / 改设置 / 默认值覆盖 / 复制 / 开始 / 结束 / 重新开始', () => {
  it('createDraftTask 校验与生成', () => {
    const ids = idGen();
    expect(createDraftTask({ name: ' ', form: 'cash', defaultMoney: 1, defaultMessage: '', autoFill: true }, { now: T0, idFactory: ids }))
      .toEqual({ ok: false, reason: '请填任务名称' });
    expect(createDraftTask({ name: 'x', form: 'cash', defaultMoney: 0, defaultMessage: '', autoFill: true }, { now: T0, idFactory: ids }).ok).toBe(false);
    expect(createDraftTask({ name: 'x', form: 'item', defaultItemId: '', defaultQty: 1, defaultMessage: '', autoFill: true }, { now: T0, idFactory: ids }).ok).toBe(false);
    expect(createDraftTask({ name: 'x', form: 'item', defaultItemId: '206', defaultQty: 0, defaultMessage: '', autoFill: true }, { now: T0, idFactory: ids }).ok).toBe(false);

    const r = createDraftTask({ name: ' 12 月活动 ', form: 'item', defaultItemId: '206', defaultItemName: 'Xanax', defaultQty: 2, defaultMessage: ' hi ', autoFill: false }, { now: T0, idFactory: ids });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.task).toMatchObject({
        id: 'gt_1', name: '12 月活动', form: 'item', status: 'draft', defaultItemId: '206', defaultItemName: 'Xanax',
        defaultQty: 2, defaultMessage: 'hi', autoFill: false, createdAt: T0, updatedAt: T0, entries: [],
      });
    }
  });

  it('updateTaskSettings：校验 + 局部更新；已结束只读', () => {
    const task = makeTask({ entries: [cashEntry()] });
    const r = updateTaskSettings(task, { name: '新名字', note: '备注', defaultMoney: 500, defaultMessage: '新留言', autoFill: false }, T0 + 5);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.task).toMatchObject({ name: '新名字', note: '备注', defaultMoney: 500, defaultMessage: '新留言', autoFill: false, updatedAt: T0 + 5 });
      expect(r.task.entries).toEqual(task.entries);
    }
    expect(updateTaskSettings(task, { name: '' }, T0)).toEqual({ ok: false, reason: '任务名称不能为空' });
    expect(updateTaskSettings(task, { defaultMoney: 0 }, T0).ok).toBe(false);
    expect(updateTaskSettings(itemTask(), { defaultItemId: '' }, T0).ok).toBe(false);
    expect(updateTaskSettings(itemTask(), { defaultQty: 0 }, T0).ok).toBe(false);
    expect(updateTaskSettings(makeTask({ status: 'finished' }), { name: 'x' }, T0)).toEqual({ ok: false, reason: '任务已结束，只读' });
  });

  it('applyDefaultsToPending：覆盖待发（非待确认）的奖励与留言；其它不动', () => {
    const task = makeTask({
      status: 'active',
      defaultMoney: 500,
      defaultMessage: '新默认',
      entries: [
        cashEntry({ id: 'p1', seq: 1, uid: '1', money: 100, message: 'old' }),
        cashEntry({ id: 'p2', seq: 2, uid: '2', money: 200, message: 'c', confirmAt: T0 }),
        cashEntry({ id: 'p3', seq: 3, uid: '3', money: 300, message: 'sent', status: 'sent', settledAt: T0 }),
      ],
    });
    const r = applyDefaultsToPending(task, T0 + 1);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.updated).toBe(1);
      expect(r.task.entries[0]).toMatchObject({ money: 500, message: '新默认' });
      expect(r.task.entries[1]).toMatchObject({ money: 200, message: 'c', confirmAt: T0 });
      expect(r.task.entries[2]).toMatchObject({ money: 300, message: 'sent' });
    }
  });

  it('copyTask：新草稿、条目全重置、清时间与待确认、名称加副本截 40 字', () => {
    const src = makeTask({
      id: 'gt_src', name: 'A'.repeat(40), status: 'finished',
      entries: [cashEntry({ id: 'e1', seq: 1, uid: '1', status: 'sent', settledAt: T0 }), cashEntry({ id: 'e2', seq: 2, uid: '2', confirmAt: T0 })],
    });
    const ids = idGen();
    const copy = copyTask(src, { now: T0 + 10, idFactory: ids });
    expect(copy.id).toBe('gt_1');
    expect(copy.name).toBe(`${'A'.repeat(40)} 副本`.slice(0, 40));
    expect(copy.name.length).toBe(40);
    expect(copy.status).toBe('draft');
    expect(copy.createdAt).toBe(T0 + 10);
    expect(copy.startedAt).toBeUndefined();
    expect(copy.finishedAt).toBeUndefined();
    expect(copy.entries.map((e) => ({ id: e.id, uid: e.uid, status: e.status, confirmAt: e.confirmAt, settledAt: e.settledAt }))).toEqual([
      { id: 'ge_2', uid: '1', status: 'pending', confirmAt: undefined, settledAt: undefined },
      { id: 'ge_3', uid: '2', status: 'pending', confirmAt: undefined, settledAt: undefined },
    ]);
    expect(src.entries[0]?.status).toBe('sent');
  });

  it('startTask：需草稿 / 无其它进行中 / 有可执行条目 / 预检通过', () => {
    const draft = makeTask({ entries: [cashEntry()] });
    expect(startTask(draft, { now: T0 + 1, hasOtherActive: false })).toMatchObject({ ok: true, task: { status: 'active', startedAt: T0 + 1 } });
    expect(startTask(makeTask({ entries: [cashEntry()] }), { now: T0, hasOtherActive: true })).toEqual({ ok: false, reason: '已有进行中任务，同一时间只能进行一个' });
    expect(startTask(makeTask(), { now: T0, hasOtherActive: false })).toEqual({ ok: false, reason: '还没有目标：先添加至少 1 条再开始' });
    expect(startTask(makeTask({ entries: [cashEntry({ money: 0 })] }), { now: T0, hasOtherActive: false }).ok).toBe(false);
    expect(startTask(makeTask({ entries: [cashEntry({ uid: '9' })] }), { now: T0, hasOtherActive: false, selfUid: '9' }).ok).toBe(false);
    expect(startTask(makeTask({ status: 'active', entries: [cashEntry()] }), { now: T0, hasOtherActive: false })).toEqual({ ok: false, reason: '只有草稿可以开始发放' });
  });

  it('endTask / restartTask', () => {
    const active = makeTask({ status: 'active', startedAt: T0, entries: [cashEntry(), cashEntry({ id: 'e2', seq: 2, uid: '2' })] });
    const ended = endTask(active, T0 + 5);
    expect(ended.ok).toBe(true);
    if (ended.ok) {
      expect(ended.task).toMatchObject({ status: 'finished', finishedAt: T0 + 5 });
      expect(ended.task.entries.every((e) => e.status === 'pending')).toBe(true);
      expect(restartTask(ended.task, { now: T0 + 10, hasOtherActive: false })).toMatchObject({ ok: true, task: { status: 'active', startedAt: T0, finishedAt: undefined } });
      expect(restartTask(ended.task, { now: T0 + 10, hasOtherActive: true }).ok).toBe(false);
    }
    expect(endTask(makeTask(), T0)).toEqual({ ok: false, reason: '任务不在进行中' });
    const done = makeTask({ status: 'finished', entries: [cashEntry({ status: 'sent' })] });
    expect(restartTask(done, { now: T0, hasOtherActive: false })).toEqual({ ok: false, reason: '没有待发条目，无需重新开始' });
  });

  it('updateEntryFields / removeEntry：草稿全可改、进行中只待发、已结束只读；删最后待发自动完成', () => {
    const draft = makeTask({ entries: [cashEntry({ id: 'e1', uid: '1' })] });
    const upd = updateEntryFields(draft, 'e1', { money: 888, message: '改' }, T0 + 1);
    expect(upd).toMatchObject({ ok: true, task: { entries: [{ money: 888, message: '改' }] } });
    expect(updateEntryFields(draft, 'nope', { money: 1 }, T0)).toEqual({ ok: false, reason: '条目不存在' });
    expect(updateEntryFields(draft, 'e1', { money: 0 }, T0).ok).toBe(false);
    expect(updateEntryFields(makeTask({ status: 'finished', entries: [cashEntry({ id: 'e1', uid: '1' })] }), 'e1', { money: 5 }, T0).ok).toBe(false);

    const it = itemTask({ entries: [itemEntry({ id: 'ie', uid: '1', qty: 2 })] });
    const updItem = updateEntryFields(it, 'ie', { itemId: '157', itemName: 'Donut', qty: 4 }, T0);
    expect(updItem).toMatchObject({ ok: true, task: { entries: [{ itemId: '157', itemName: 'Donut', qty: 4 }] } });
    expect(updateEntryFields(makeTask({ status: 'active', startedAt: T0, entries: [cashEntry({ id: 'c', uid: '1', confirmAt: T0 })] }), 'c', { money: 1 }, T0).ok).toBe(false);

    const active1 = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '1' })] });
    const removed = removeEntry(active1, 'e1', T0 + 7);
    expect(removed).toMatchObject({ ok: true, task: { status: 'finished', finishedAt: T0 + 7, entries: [] } });
    const active2 = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '1' }), cashEntry({ id: 'e2', seq: 2, uid: '2', status: 'sent' })] });
    expect(removeEntry(active2, 'e2', T0)).toEqual({ ok: false, reason: '已结算或待确认的条目不能删除；可先重置为待发' });
    expect(removeEntry(makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '1', confirmAt: T0 })] }), 'e1', T0).ok).toBe(false);
    expect(removeEntry(draft, 'e1', T0)).toMatchObject({ ok: true, task: { status: 'draft', entries: [] } });
  });
});

/* =====================================================================
   条目事件与状态迁移
   ===================================================================== */

describe('applyEntryEvent 条目事件', () => {
  const active = (entries: GiveawayEntryRow[]) => makeTask({ status: 'active', startedAt: T0, entries });

  it('markSent / markFail / skip：只接受待发；最后一条结算后任务自动完成', () => {
    const t1 = active([cashEntry({ id: 'e1', uid: '1' }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    const r1 = applyEntryEvent(t1, { type: 'markSent', entryId: 'e1' }, { now: T0 + 1 });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.task.status).toBe('active');
      expect(r1.task.entries[0]).toMatchObject({ status: 'sent', settledAt: T0 + 1 });
      expect(r1.task.entries[0]?.confirmAt).toBeUndefined();
    }
    const r2 = applyEntryEvent(t1, { type: 'skip', entryId: 'e1' }, { now: T0 + 2 });
    if (r2.ok) expect(r2.task.entries[0]).toMatchObject({ status: 'skipped', settledAt: T0 + 2 });
    const r3 = applyEntryEvent(t1, { type: 'markFail', entryId: 'e1' }, { now: T0 + 3 });
    if (r3.ok) expect(r3.task.entries[0]).toMatchObject({ status: 'failed', settledAt: T0 + 3 });

    const single = active([cashEntry({ id: 'e1', uid: '1' })]);
    const done = applyEntryEvent(single, { type: 'markSent', entryId: 'e1' }, { now: T0 + 1 });
    expect(done).toMatchObject({ ok: true, task: { status: 'finished', finishedAt: T0 + 1 } });

    expect(applyEntryEvent(t1, { type: 'markSent', entryId: 'nope' }, { now: T0 })).toEqual({ ok: false, reason: '条目不存在' });
    const settled = active([cashEntry({ id: 'e1', uid: '1', status: 'sent' })]);
    expect(applyEntryEvent(settled, { type: 'markSent', entryId: 'e1' }, { now: T0 })).toEqual({ ok: false, reason: '只有待发条目可以标记已发' });
    expect(applyEntryEvent(makeTask({ status: 'finished', entries: [cashEntry()] }), { type: 'markSent', entryId: 'ge_1' }, { now: T0 }).ok).toBe(false);
  });

  it('confirm（幂等）→ success（要求已点确认）→ sent；notSent 恢复待发', () => {
    const t = active([cashEntry({ id: 'e1', uid: '1' }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    // 未点确认时 success 被拒（防误记）
    expect(applyEntryEvent(t, { type: 'success', entryId: 'e1' }, { now: T0 }).ok).toBe(false);

    const c = applyEntryEvent(t, { type: 'confirm', entryId: 'e1' }, { now: T0 + 1 });
    expect(c.ok).toBe(true);
    if (c.ok) {
      expect(c.task.entries[0]).toMatchObject({ status: 'pending', confirmAt: T0 + 1 });
      expect(c.task.entries[1]).toMatchObject({ uid: '2', status: 'pending' });
      const again = applyEntryEvent(c.task, { type: 'confirm', entryId: 'e1' }, { now: T0 + 2 });
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.task.entries[0]?.confirmAt).toBe(T0 + 1);

      const s = applyEntryEvent(c.task, { type: 'success', entryId: 'e1' }, { now: T0 + 3 });
      expect(s.ok).toBe(true);
      if (s.ok) {
        expect(s.task.entries[0]).toMatchObject({ status: 'sent', settledAt: T0 + 3 });
        expect(s.task.entries[0]?.confirmAt).toBeUndefined();
      }

      const ns = applyEntryEvent(c.task, { type: 'notSent', entryId: 'e1' }, { now: T0 + 4 });
      expect(ns.ok).toBe(true);
      if (ns.ok) {
        expect(ns.task.entries[0]).toMatchObject({ status: 'pending' });
        expect(ns.task.entries[0]?.confirmAt).toBeUndefined();
      }
    }
    expect(applyEntryEvent(t, { type: 'notSent', entryId: 'e1' }, { now: T0 })).toEqual({ ok: false, reason: '只有待确认条目可以恢复待发' });
    const confirmed = active([cashEntry({ id: 'e1', uid: '1', confirmAt: T0 }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    expect(applyEntryEvent(confirmed, { type: 'markSent', entryId: 'e1' }, { now: T0 + 1 })).toMatchObject({ ok: true, task: { entries: [{ status: 'sent' }, { status: 'pending' }] } });
  });

  it('reset：已结算 → 待发；已结束任务按 reopenFinished 决定是否重新打开；草稿 / 待发拒绝', () => {
    const finished = makeTask({ status: 'finished', startedAt: T0, finishedAt: T0 + 5, entries: [cashEntry({ id: 'e1', uid: '1', status: 'sent', settledAt: T0 + 1 }), cashEntry({ id: 'e2', seq: 2, uid: '2' })] });
    const reopened = applyEntryEvent(finished, { type: 'reset', entryId: 'e1', reopenFinished: true }, { now: T0 + 10 });
    expect(reopened).toMatchObject({ ok: true, task: { status: 'active', startedAt: T0, finishedAt: undefined } });
    if (reopened.ok) {
      expect(reopened.task.entries[0]).toMatchObject({ status: 'pending' });
      expect(reopened.task.entries[0]?.settledAt).toBeUndefined();
    }
    const kept = applyEntryEvent(finished, { type: 'reset', entryId: 'e1', reopenFinished: false }, { now: T0 + 10 });
    expect(kept).toMatchObject({ ok: true, task: { status: 'finished', finishedAt: T0 + 5 } });
    const activeTask = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '1', status: 'skipped' })] });
    expect(applyEntryEvent(activeTask, { type: 'reset', entryId: 'e1' }, { now: T0 })).toMatchObject({ ok: true, task: { status: 'active', entries: [{ status: 'pending' }] } });
    expect(applyEntryEvent(makeTask({ entries: [cashEntry({ status: 'sent' })] }), { type: 'reset', entryId: 'ge_1' }, { now: T0 }).ok).toBe(false);
    expect(applyEntryEvent(activeTask, { type: 'reset', entryId: 'nope' }, { now: T0 }).ok).toBe(false);
    const pending = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '1' })] });
    expect(applyEntryEvent(pending, { type: 'reset', entryId: 'e1' }, { now: T0 })).toEqual({ ok: false, reason: '待发条目无需重置' });
  });
});

/* =====================================================================
   浮窗状态机 S0–S10
   ===================================================================== */

describe('derivePanelState 浮窗状态机', () => {
  const activeCash = (entries: GiveawayEntryRow[], over: Partial<GiveawayTask> = {}) => makeTask({ status: 'active', startedAt: T0, entries, ...over });
  const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({ profileUid: '1', ...over });

  it('S0：无任务 / 草稿 / null 不渲染', () => {
    expect(derivePanelState(null).code).toBe('S0');
    expect(derivePanelState(makeTask()).code).toBe('S0');
    expect(derivePanelState(null).actions).toEqual([]);
  });

  it('现金 S1 / S2 / S10 / S3 / S7：文案与按钮随状态变化', () => {
    const task = activeCash([cashEntry({ id: 'e1', uid: '1', name: '甲' }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    const s1 = derivePanelState(task, ctx());
    expect(s1).toMatchObject({
      code: 'S1', meta: '进行中 · 现金 · 第 1 / 2 位', metaWarn: false, canPrefill: true,
      actions: ['skip', 'markSent'], idx: 1, total: 2,
      notes: [{ level: 'plain', text: '点开 Send Money 后自动填入，确认键由你点。' }],
    });
    expect(s1.next).toBeUndefined();
    expect(s1.counts).toEqual({ sent: 0, skipped: 0, failed: 0, pending: 2 });

    const s2 = derivePanelState(task, ctx({ dialogFilled: true }));
    expect(s2).toMatchObject({
      code: 'S2', meta: '进行中 · 已填入', canPrefill: false, actions: ['skip', 'markSent'],
      notes: [{ level: 'info', text: '已填入金额与留言，请核对后点确认。' }],
    });
    expect(derivePanelState(task, ctx({ dialogFilled: true, dialogEdited: true })).code).toBe('S10');

    const s3 = derivePanelState(activeCash([cashEntry({ id: 'e1', uid: '1', confirmAt: T0 })]), ctx());
    expect(s3).toMatchObject({
      code: 'S3', meta: '进行中 · 待确认', metaWarn: true, canPrefill: false, actions: ['notSent', 'markSentConfirm'],
      notes: [{ level: 'warn', text: '上次点过确认，但没识别到成功提示。先到 Torn 日志确认是否已发。' }],
    });

    const s7 = derivePanelState(task, ctx({ prefillFail: true }));
    expect(s7).toMatchObject({
      code: 'S7', meta: '进行中 · 未能自动填入', metaWarn: true, canPrefill: false, actions: ['skip', 'markSent'],
      notes: [{ level: 'warn', text: '未能自动填入（可能页面改版）。点金额 / 留言复制后手动填写。' }],
    });
  });

  it('S1：autoFill 关闭时提示换文案且 canPrefill=false', () => {
    const task = activeCash([cashEntry({ id: 'e1', uid: '1' })], { autoFill: false });
    const s = derivePanelState(task, ctx());
    expect(s.code).toBe('S1');
    expect(s.canPrefill).toBe(false);
    expect(s.notes).toEqual([{ level: 'plain', text: '已关闭自动预填：点金额 / 留言可复制，填好后你自己点确认。' }]);
  });

  it('S5：当前页不在名单（含没有传 profileUid 的档案页）给下一位；无待发给打开明细', () => {
    const task = activeCash([cashEntry({ id: 'e1', uid: '1' }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    const s5 = derivePanelState(task, ctx({ profileUid: '999' }));
    expect(s5).toMatchObject({
      code: 'S5', meta: '进行中 · 现金', metaWarn: false, canPrefill: false, actions: ['next'],
      notes: [{ level: 'warn', text: '此页不在本任务名单。' }],
    });
    expect(s5.next?.uid).toBe('1');    // 下一位优先非待确认
    expect(derivePanelState(task, { profileUid: null }).code).toBe('S5');

    const onlyConfirm = activeCash([cashEntry({ id: 'e1', uid: '1', confirmAt: T0 })]);
    expect(derivePanelState(onlyConfirm, ctx({ profileUid: '999' })).next?.uid).toBe('1');
  });

  it('S4：已发（含时间）/ 跳过 / 失败；下一位按名单顺序且可指向待确认；无下一位给打开明细', () => {
    const task = activeCash([
      cashEntry({ id: 'e1', seq: 1, uid: '1', name: '甲', status: 'sent', settledAt: T_1403 }),
      cashEntry({ id: 'e2', seq: 2, uid: '2', name: '乙' }),
      cashEntry({ id: 'e3', seq: 3, uid: '3', name: '丙', confirmAt: T0 }),
    ]);
    const s4 = derivePanelState(task, ctx({ profileUid: '1' }));
    expect(s4).toMatchObject({
      code: 'S4', meta: '进行中 · 已发（14:03）', settledText: '已发 · 12-26 14:03', canPrefill: false,
      actions: ['next'], idx: 1, total: 3,
    });
    expect(s4.next?.uid).toBe('2');

    const skipped = activeCash([
      cashEntry({ id: 'e1', uid: '1', status: 'skipped', settledAt: T_1403 }),
      cashEntry({ id: 'e2', seq: 2, uid: '2' }),
    ]);
    const sk = derivePanelState(skipped, ctx({ profileUid: '1' }));
    expect(sk).toMatchObject({
      code: 'S4', meta: '进行中 · 跳过', settledText: '跳过 · 12-26 14:03', actions: ['next'], canPrefill: false,
    });
    expect(sk.next?.uid).toBe('2');

    const failed = activeCash([cashEntry({ id: 'e1', uid: '1', status: 'failed', settledAt: T_1403 }), cashEntry({ id: 'e2', seq: 2, uid: '2' })]);
    expect(derivePanelState(failed, ctx({ profileUid: '1' }))).toMatchObject({ code: 'S4', meta: '进行中 · 失败', actions: ['next'] });

    // 只有待确认的下一位：S4 的 next 指向它（跳到该页即 S3）
    const nextConfirm = activeCash([cashEntry({ id: 'e1', seq: 1, uid: '1', status: 'sent', settledAt: T_1403 }), cashEntry({ id: 'e2', seq: 2, uid: '2', confirmAt: T0 })]);
    const s4b = derivePanelState(nextConfirm, ctx({ profileUid: '1' }));
    expect(s4b.next?.uid).toBe('2');
    expect(derivePanelState(nextConfirm, ctx({ profileUid: '2' })).code).toBe('S3');
  });

  it('S6：任务已结束有未发 / 全部处理完（已完成）', () => {
    const ended = makeTask({ status: 'finished', finishedAt: T0, entries: [cashEntry({ id: 'e1', uid: '1', status: 'sent', settledAt: T0 }), cashEntry({ id: 'e2', seq: 2, uid: '2' })] });
    const s6 = derivePanelState(ended, ctx());
    expect(s6).toMatchObject({
      code: 'S6', meta: '已结束', canPrefill: false, actions: ['openDetail'],
      notes: [{ level: 'plain', text: '任务已结束，还有 1 条未发。' }],
    });
    expect(s6.counts).toEqual({ sent: 1, skipped: 0, failed: 0, pending: 1 });

    const done = activeCash([cashEntry({ id: 'e1', uid: '1', status: 'sent', settledAt: T0 }), cashEntry({ id: 'e2', seq: 2, uid: '2', status: 'skipped', settledAt: T0 })]);
    const s6done = derivePanelState(done, ctx());
    expect(s6done).toMatchObject({
      code: 'S6', meta: '已完成', actions: ['openDetail'],
      notes: [{ level: 'plain', text: '已全部处理：已发 1 · 跳过 1 · 失败 0。' }],
    });
  });

  it('物品 S8 / S2 / S10 / S3 / S7 / S9 / S6：目标取首位 pending，文案换物品版', () => {
    const task = itemTask({
      status: 'active', startedAt: T0,
      entries: [
        itemEntry({ id: 'i1', seq: 1, uid: '1', name: '甲', itemName: 'Donut', qty: 1, status: 'sent', settledAt: T0 }),
        itemEntry({ id: 'i2', seq: 2, uid: '2', name: '乙', itemName: 'Xanax', qty: 3 }),
        itemEntry({ id: 'i3', seq: 3, uid: '3', name: '丙' }),
      ],
    });
    const s8 = derivePanelState(task, {});
    expect(s8).toMatchObject({
      code: 'S8', meta: '进行中 · 物品 · 第 2 / 3 位', canPrefill: true, idx: 2, total: 3,
      actions: ['skip', 'markSent'], notes: [{ level: 'plain', text: '打开该物品的 Send 弹窗后自动填入，确认键由你点。' }],
    });
    expect(s8.entry?.uid).toBe('2');
    expect(s8.next).toBeUndefined();

    const s2 = derivePanelState(task, { dialogFilled: true });
    expect(s2).toMatchObject({ code: 'S2', notes: [{ level: 'info', text: '已填入 UID、数量与留言，请核对后点确认。' }], canPrefill: false });
    expect(derivePanelState(task, { dialogFilled: true, dialogEdited: true }).code).toBe('S10');

    const s9 = derivePanelState(task, { itemFound: false });
    expect(s9).toMatchObject({
      code: 'S9', meta: '进行中 · 物品', canPrefill: false, actions: ['skip', 'markSent'],
      notes: [{ level: 'plain', text: '没在背包里找到 Xanax 的可发送行，请展开对应分类。' }],
    });

    const confirmTask = itemTask({ status: 'active', startedAt: T0, entries: [itemEntry({ id: 'i1', uid: '1', confirmAt: T0 })] });
    expect(derivePanelState(confirmTask, {})).toMatchObject({
      code: 'S3', meta: '进行中 · 待确认', metaWarn: true, canPrefill: false, actions: ['notSent', 'markSentConfirm'],
    });

    const failTask = itemTask({ status: 'active', startedAt: T0, entries: [itemEntry({ id: 'i1', uid: '1' })] });
    expect(derivePanelState(failTask, { prefillFail: true })).toMatchObject({
      code: 'S7', meta: '进行中 · 未能自动填入', metaWarn: true, notes: [{ level: 'warn', text: '未能自动填入（可能页面改版）。点金额 / 留言复制后手动填写。' }],
    });

    const off = itemTask({ status: 'active', startedAt: T0, autoFill: false, entries: [itemEntry({ id: 'i1', uid: '1' })] });
    const s8off = derivePanelState(off, {});
    expect(s8off.code).toBe('S8');
    expect(s8off.canPrefill).toBe(false);
    expect(s8off.notes[0]?.text).toBe('已关闭自动预填：点金额 / 留言可复制，填好后你自己点确认。');

    const done = itemTask({ status: 'finished', finishedAt: T0, entries: [itemEntry({ id: 'i1', uid: '1', status: 'sent', settledAt: T0 })] });
    expect(derivePanelState(done, {})).toMatchObject({ code: 'S6', meta: '已完成' });
  });
});

/* =====================================================================
   成员来源（服务：缓存 / 合并 / 错误映射 / 自身身份）
   ===================================================================== */

describe('成员服务（members.ts）', () => {
  function fakeDeps() {
    const calls: string[] = [];
    let now = T0;
    let failNext = false;
    const delays: Promise<void>[] = [];
    const deps = {
      v2: async (path: string): Promise<Record<string, unknown>> => {
        await Promise.resolve();
        calls.push(`v2:${path}`);
        if (failNext) throw new ApiError('NO_KEY', null, '未配置 API key');
        if (path === '/company/100/employees') {
          return { employees: [{ id: 2345678, name: 'Kresk', position: { id: 1, name: 'Manager' }, days_in_company: 180 }, { id: 1, name: 'Boss', position: 'Director', days_in_company: 12 }] };
        }
        if (path === '/company/100/profile') return { profile: { name: 'Aurora Logistics' } };
        if (path === '/company/200/employees') return { employees: [{ user_id: 2, name: 'Riven', position: null, days_in_company: 3 }, { id: 0, name: 'bad' }] };
        if (path === '/company/200/profile') return {};
        if (path === '/faction/50/members') return { members: [{ id: 3, name: 'Sage', position: 'Officer', level: 51 }, { id: 4, name: 'Umi', level: 0 }] };
        if (path === '/faction/50/basic') return { basic: { name: 'Solaris', tag: 'SLR' } };
        if (path === '/faction/60/members') return { members: [{ id: 5, name: 'Tom', position: 'Leader', level: 60 }] };
        if (path === '/faction/60/basic') return { name: 'Nightfall', tag: 'NFL' };
        if (path === '/user/faction') return { faction: { id: 50, name: 'Solaris', tag: 'SLR' } };
        return {};
      },
      v1: async (category: 'company' | 'user', selections: string): Promise<Record<string, unknown>> => {
        await Promise.resolve();
        calls.push(`v1:${category}:${selections}`);
        if (category === 'user') return { player_id: 1000001, name: 'NightOwl' };
        return { id: 100, company_id: 100, name: 'Aurora Logistics' };
      },
      now: () => now,
      setNow: (v: number) => { now = v; },
      setFail: (v: boolean) => { failNext = v; },
      calls,
      delays,
    };
    return deps;
  }

  it('公司：留空 = 我的公司（先解析自身身份），2 次请求 + 自身 3 次；5 分钟内命中缓存不再发请求', async () => {
    const deps = fakeDeps();
    const svc = createMemberService(deps);
    const r1 = await svc.fetchMembers('company', '');
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.cached).toBe(false);
      expect(r1.data).toMatchObject({ id: '100', name: 'Aurora Logistics', tag: '' });
      expect(r1.data.members).toEqual([
        { uid: '2345678', name: 'Kresk', extra: 'Manager · 180 天' },
        { uid: '1', name: 'Boss', extra: 'Director · 12 天' },
      ]);
    }
    // 自身 3 次（user basic / faction / company profile）+ 公司 2 次
    expect(deps.calls.filter((c) => c.startsWith('v2:/company/100/'))).toHaveLength(2);
    expect(deps.calls).toContain('v1:user:basic');
    expect(deps.calls).toContain('v2:/user/faction');
    expect(deps.calls).toContain('v1:company:profile');

    const before = deps.calls.length;
    const r2 = await svc.fetchMembers('company', '100');
    expect(r2).toMatchObject({ ok: true, cached: true, data: { id: '100' } });
    expect(deps.calls.length).toBe(before);   // 缓存命中零请求

    // force 绕过缓存：只重复公司 2 次（自身不重查）
    const r3 = await svc.fetchMembers('company', '100', { force: true });
    expect(r3).toMatchObject({ ok: true, cached: false });
    expect(deps.calls.length).toBe(before + 2);

    // TTL 过期后重查
    deps.setNow(T0 + MEMBER_CACHE_TTL_MS + 1);
    const r4 = await svc.fetchMembers('company', '100');
    expect(r4).toMatchObject({ ok: true, cached: false });
    expect(deps.calls.length).toBe(before + 4);
  });

  it('指定其它公司：资料缺名称退回「公司 #id」，异常成员行被过滤', async () => {
    const deps = fakeDeps();
    const svc = createMemberService(deps);
    const r = await svc.fetchMembers('company', '200');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.name).toBe('公司 #200');
      expect(r.data.members).toEqual([{ uid: '2', name: 'Riven', extra: '3 天' }]);
    }
    expect(deps.calls).toContain('v2:/company/200/employees');
    expect(deps.calls).toContain('v2:/company/200/profile');
  });

  it('帮派：留空 = 我的帮派（名称 / Tag 来自 basic）；其它帮派可按 id 指定', async () => {
    const deps = fakeDeps();
    const svc = createMemberService(deps);
    const own = await svc.fetchMembers('faction', '');
    expect(own.ok).toBe(true);
    if (own.ok) {
      expect(own.data).toMatchObject({ id: '50', name: 'Solaris', tag: 'SLR' });
      expect(own.data.members).toEqual([
        { uid: '3', name: 'Sage', extra: 'Officer · Lv 51' },
        { uid: '4', name: 'Umi', extra: '' },
      ]);
    }
    expect(deps.calls).toContain('v2:/faction/50/members');
    expect(deps.calls).toContain('v2:/faction/50/basic');

    const other = await svc.fetchMembers('faction', '60');
    expect(other).toMatchObject({ ok: true, data: { id: '60', name: 'Nightfall', tag: 'NFL', members: [{ uid: '5', name: 'Tom', extra: 'Leader · Lv 60' }] } });
  });

  it('非法 ID → 明确错误；无 key → 错误文案且不写缓存（重试会再发请求）', async () => {
    const deps = fakeDeps();
    const svc = createMemberService(deps);
    expect(await svc.fetchMembers('company', 'abc')).toEqual({ ok: false, error: 'ID 需为数字' });

    deps.setFail(true);
    const bad = await svc.fetchMembers('company', '100');
    expect(bad).toEqual({ ok: false, error: '未配置 API key：先在设置页填 key 才能读取成员' });
    const n = deps.calls.length;
    deps.setFail(false);
    const good = await svc.fetchMembers('company', '100');
    expect(good).toMatchObject({ ok: true, cached: false });
    expect(deps.calls.length).toBe(n + 2);   // 失败不缓存 → 重试重新发 2 次
  });

  it('自身取不到公司时，留空读取给出手填提示', async () => {
    const svc = createMemberService({
      v2: () => Promise.resolve({}),
      v1: () => Promise.resolve({}),
      now: () => T0,
    });
    expect(await svc.fetchMembers('company', '')).toEqual({ ok: false, error: '未获取到我的公司 ID，请手动填写公司 ID' });
    expect(await svc.fetchMembers('faction', '')).toEqual({ ok: false, error: '未获取到我的帮派 ID，请手动填写帮派 ID' });
  });

  it('同 key 并发合并为一次请求', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    let calls = 0;
    const svc = createMemberService({
      v2: (path) => {
        calls++;
        return gate.then(() => {
          if (path === '/company/100/employees') return { employees: [] };
          if (path === '/company/100/profile') return { name: 'Co' };
          return {};
        });
      },
      v1: () => Promise.resolve({}),
      now: () => T0,
    });
    const p1 = svc.fetchMembers('company', '100');
    const p2 = svc.fetchMembers('company', '100');
    release();
    const [a, b] = await Promise.all([p1, p2]);
    expect(a.ok && b.ok).toBe(true);
    expect(calls).toBe(2);   // employees + profile 各 1 次，两个调用共享
  });

  it('归一化与错误文案', () => {
    expect(normalizeCompanyMembers(null)).toEqual([]);
    expect(normalizeFactionMembers({ members: 'x' })).toEqual([]);
    expect(normalizeCompanyMembers({ employees: { 5: { id: 5, name: 'Map', days_in_company: -1 } } })).toEqual([{ uid: '5', name: 'Map', extra: '' }]);
    expect(memberErrorText(new ApiError('BAD_KEY', 2, 'x'))).toBe('API key 无效：到设置页更新 key');
    expect(memberErrorText(new ApiError('NO_ACCESS', 7, 'x'))).toBe('当前 key 权限不足，读不到该名单');
    expect(memberErrorText(new ApiError('RATE', 5, 'x'))).toBe('官方 API 限速，稍后再试');
    expect(memberErrorText(new ApiError('API', 9, 'API 错误 9: bad id'))).toBe('API 错误 9: bad id');
    expect(memberErrorText(new ApiError('NETWORK', null, 'Failed to fetch'))).toBe('网络错误：连不上 api.torn.com，稍后再试');
    expect(memberErrorText(new ApiError('HTTP', null, 'HTTP 500 Internal Server Error'))).toBe('官方接口暂时异常，稍后再试');
    expect(memberErrorText(new Error('boom'))).toBe('读取失败，请稍后再试');
    expect(memberErrorText('str')).toBe('读取失败，请稍后再试');
  });
});

/* =====================================================================
   昵称解析（names.ts：单个 ID / 粘贴添加时展示昵称，避免加错）
   ===================================================================== */

describe('昵称解析服务（names.ts）', () => {
  function fakeDeps() {
    const calls: string[] = [];
    let now = T0;
    let mode: 'ok' | 'apierr' | 'nokey' | 'empty' = 'ok';
    return {
      calls,
      setNow: (v: number) => { now = v; },
      setMode: (m: typeof mode) => { mode = m; },
      v2: async (path: string): Promise<Record<string, unknown>> => {
        await Promise.resolve();
        calls.push(path);
        if (mode === 'nokey') throw new ApiError('NO_KEY', null, '未配置 API key');
        if (mode === 'apierr') throw new ApiError('API', 6, 'Incorrect ID-entity relation');
        if (mode === 'empty') return { profile: { id: 1, name: '   ' } };
        const uid = /^\/user\/(\d+)\/basic$/.exec(path)?.[1] ?? '?';
        return { profile: { id: Number(uid), name: `玩家${uid}`, level: 10 } };
      },
      now: () => now,
    };
  }

  it('extractUserName 兼容三种嵌套与空值', () => {
    expect(extractUserName({ profile: { name: ' Alice ' } })).toBe('Alice');
    expect(extractUserName({ user: { name: 'Bob' } })).toBe('Bob');
    expect(extractUserName({ name: 'Carol' })).toBe('Carol');
    expect(extractUserName({ profile: { name: '   ' }, name: '' })).toBe('');
    expect(extractUserName(null)).toBe('');
  });

  it('成功解析 / 非法 UID 不发请求 / 30 分钟内命中缓存，过期重查', async () => {
    const deps = fakeDeps();
    const svc = createNameService(deps);
    expect(await svc.lookup('abc')).toEqual({ uid: 'abc', name: null, error: 'UID 须为正整数' });
    expect(deps.calls).toHaveLength(0);

    expect(await svc.lookup(' 2345678 ')).toEqual({ uid: '2345678', name: '玩家2345678' });
    expect(deps.calls).toEqual(['/user/2345678/basic']);

    expect(await svc.lookup('2345678')).toEqual({ uid: '2345678', name: '玩家2345678', cached: true });
    expect(deps.calls).toHaveLength(1);
    deps.setNow(T0 + NAME_CACHE_TTL_MS - 1);
    expect((await svc.lookup('2345678')).cached).toBe(true);
    expect(deps.calls).toHaveLength(1);

    deps.setNow(T0 + NAME_CACHE_TTL_MS + 1);
    expect(await svc.lookup('2345678')).toEqual({ uid: '2345678', name: '玩家2345678' });
    expect(deps.calls).toHaveLength(2);

    svc.clear();
    expect((await svc.lookup('2345678')).cached).toBeUndefined();
    expect(deps.calls).toHaveLength(3);
  });

  it('空名字 / 官方 API 错误 → 短缓存 1 分钟内不重复请求；无 key 失败不缓存，重试可恢复', async () => {
    const deps = fakeDeps();
    const svc = createNameService(deps);

    deps.setMode('empty');
    expect(await svc.lookup('9')).toEqual({ uid: '9', name: null, error: '查不到该 UID 的昵称' });
    expect(await svc.lookup('9')).toMatchObject({ name: null, error: '查不到该 UID 的昵称', cached: true });
    expect(deps.calls).toHaveLength(1);
    deps.setNow(T0 + NAME_MISS_TTL_MS + 1);
    expect((await svc.lookup('9')).cached).toBeUndefined();
    expect(deps.calls).toHaveLength(2);

    deps.setMode('apierr');
    expect(await svc.lookup('404')).toEqual({ uid: '404', name: null, error: '查不到该 UID 的玩家' });
    expect((await svc.lookup('404')).cached).toBe(true);
    expect(deps.calls).toHaveLength(3);

    deps.setMode('nokey');
    expect(await svc.lookup('5')).toEqual({ uid: '5', name: null, error: '未配置 API key' });
    expect(await svc.lookup('5')).toEqual({ uid: '5', name: null, error: '未配置 API key' });   // 不缓存 → 重试会再发
    expect(deps.calls).toHaveLength(5);
    deps.setMode('ok');
    expect(await svc.lookup('5')).toEqual({ uid: '5', name: '玩家5' });
  });

  it('同 UID 并发合并为一次请求；不同 UID 并发不超过上限', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const single = createNameService({
      v2: () => { calls++; return gate.then(() => ({ profile: { name: 'Solo' } })); },
      now: () => T0,
    });
    const p1 = single.lookup('42');
    const p2 = single.lookup('42');
    release();
    expect(await p1).toMatchObject({ name: 'Solo' });
    expect(await p2).toMatchObject({ name: 'Solo' });
    expect(calls).toBe(1);

    let active = 0;
    let maxActive = 0;
    const started: string[] = [];
    const gates: (() => void)[] = [];
    const many = createNameService({
      v2: (path) => new Promise((resolve) => {
        active++;
        started.push(path);
        maxActive = Math.max(maxActive, active);
        gates.push(() => { active--; resolve({ profile: { name: `N:${path}` } }); });
      }),
      now: () => T0,
    });
    const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
    const ps = ['1', '2', '3', '4'].map((u) => many.lookup(u));
    await flush();
    expect(active).toBe(NAME_MAX_CONCURRENCY);
    expect(started).toEqual(['/user/1/basic', '/user/2/basic']);
    gates.shift()?.();
    await flush();
    expect(active).toBe(NAME_MAX_CONCURRENCY);
    expect(started).toEqual(['/user/1/basic', '/user/2/basic', '/user/3/basic']);   // 释放一个名额后第 3 个才开始
    while (gates.length) { gates.shift()?.(); await flush(); }
    const res = await Promise.all(ps);
    expect(res.map((r) => r.uid)).toEqual(['1', '2', '3', '4']);
    expect(res.map((r) => r.name)).toEqual(['N:/user/1/basic', 'N:/user/2/basic', 'N:/user/3/basic', 'N:/user/4/basic']);
    expect(maxActive).toBe(NAME_MAX_CONCURRENCY);
  });

  it('lookupMany 去重、只返回解析成功的', async () => {
    const deps = fakeDeps();
    const svc = createNameService({
      v2: async (path) => {
        if (path === '/user/999/basic') throw new ApiError('API', 6, 'Incorrect ID-entity relation');
        return deps.v2(path);
      },
      now: () => T0,
    });
    const map = await svc.lookupMany(['1', '01', '2', '999', 'bad']);
    expect([...map.entries()]).toEqual([['1', '玩家1'], ['2', '玩家2']]);
    expect([...deps.calls].sort()).toEqual(['/user/1/basic', '/user/2/basic']);
  });

  it('nameErrorText 映射（中文可读，不透出英文原始串）', () => {
    expect(nameErrorText(new ApiError('NO_KEY', null, 'x'))).toBe('未配置 API key');
    expect(nameErrorText(new ApiError('BAD_KEY', 2, 'x'))).toBe('API key 无效');
    expect(nameErrorText(new ApiError('NO_ACCESS', 7, 'x'))).toBe('当前 key 权限不足');
    expect(nameErrorText(new ApiError('RATE', 5, 'x'))).toBe('官方 API 限速，稍后再试');
    expect(nameErrorText(new ApiError('NETWORK', null, 'Failed to fetch'))).toBe('网络错误：连不上 api.torn.com');
    expect(nameErrorText(new ApiError('HTTP', null, 'HTTP 500'))).toBe('官方接口暂时异常');
    expect(nameErrorText(new ApiError('API', 6, 'x'))).toBe('查不到该 UID 的玩家');
    expect(nameErrorText(new Error('boom'))).toBe('解析失败，请稍后再试');
  });
});

/* =====================================================================
   DOM 适配层 · 纯解析（domAdapter.ts；样本来自 2026-12-26 universal-probe 真实页面）
   ===================================================================== */

describe('DOM 适配层纯解析（domAdapter.ts）', () => {
  it('发送确认正文：现金带留言 / 不带留言 / 金额千分位；物品同模板（推断）', () => {
    const cash = parseSendConfirmText('Are you sure you would like to send $1 to pig22325 [4001525] with the message: t?');
    expect(cash).toEqual({
      kind: 'cash', what: '$1', name: 'pig22325', uid: '4001525', message: 't',
      text: 'Are you sure you would like to send $1 to pig22325 [4001525] with the message: t',
    });
    expect(parseSendConfirmText('  Are you sure you would like to send $1,000 to pig22325 [4001525]?  ')).toEqual({
      kind: 'cash', what: '$1,000', name: 'pig22325', uid: '4001525', message: null,
      text: 'Are you sure you would like to send $1,000 to pig22325 [4001525]',
    });
    const msgQ = parseSendConfirmText('Are you sure you would like to send $5 to Smile [123] with the message: why??');
    expect(msgQ).toMatchObject({ kind: 'cash', message: 'why?' });
    const item = parseSendConfirmText('Are you sure you would like to send 1 Xanax to pig22325 [4001525]?');
    expect(item).toMatchObject({ kind: 'item', what: '1 Xanax', name: 'pig22325', uid: '4001525', message: null });
    expect(parseSendConfirmText('Are you sure you want to delete this?')).toBeNull();
    expect(parseSendConfirmText('')).toBeNull();
  });

  it('成功提示：现金实测（带/不带走留言段）+ 物品线索（You sent <数量 物品> to <名字>）', () => {
    expect(parseYouSentText('You sent $1 to pig22325 with the message: t')).toEqual({
      kind: 'cash', what: '$1', amountText: '$1', name: 'pig22325', message: 't',
      text: 'You sent $1 to pig22325 with the message: t',
    });
    expect(parseYouSentText('You sent $1,000,000 to pig22325')).toEqual({
      kind: 'cash', what: '$1,000,000', amountText: '$1,000,000', name: 'pig22325', message: null,
      text: 'You sent $1,000,000 to pig22325',
    });
    expect(parseYouSentText('You sent 1 Xanax to pig22325')).toEqual({
      kind: 'item', what: '1 Xanax', amountText: null, name: 'pig22325', message: null,
      text: 'You sent 1 Xanax to pig22325',
    });
    expect(parseYouSentText('You sent 3x Xanax to pig22325 with the message: 活动奖品')).toEqual({
      kind: 'item', what: '3x Xanax', amountText: null, name: 'pig22325', message: '活动奖品',
      text: 'You sent 3x Xanax to pig22325 with the message: 活动奖品',
    });
    // 物品名自带 to 时按贪婪匹配归入 what，避免拆错收件人
    expect(parseYouSentText('You sent 1 Ticket to the Fair to pig22325')).toMatchObject({
      kind: 'item', what: '1 Ticket to the Fair', name: 'pig22325',
    });
    expect(parseYouSentText('Are you sure you would like to send $1 to pig22325?')).toBeNull();
  });

  it('物品 Send 面板 h5 标题取物品名（真实文本带换行缩进 / 嵌套 span）', () => {
    expect(parseItemSendTitle('\n\t\t Who would you like to send your Lead Pipe to?\n   ')).toBe('Lead Pipe');
    expect(parseItemSendTitle('Who would you like to send your Xanax to?')).toBe('Xanax');
    expect(parseItemSendTitle('Who would you like to send your to?')).toBe('');
    expect(parseItemSendTitle('Send this Item')).toBe('');
  });

  it('pageContext 只认地址栏：档案页 XID / 物品页 / 其它页', () => {
    expect(pageContext('https://www.torn.com/profiles.php?XID=4001525')).toEqual({ kind: 'profile', profileUid: '4001525' });
    expect(pageContext('https://www.torn.com/profiles.php?XID=004001525#/something')).toEqual({ kind: 'profile', profileUid: '4001525' });
    expect(pageContext('https://www.torn.com/profiles.php?XID=abc')).toEqual({ kind: 'profile', profileUid: null });
    expect(pageContext('https://www.torn.com/item.php')).toEqual({ kind: 'item', profileUid: null });
    expect(pageContext('https://www.torn.com/item.php?rfcv=x')).toEqual({ kind: 'item', profileUid: null });
    expect(pageContext('https://www.torn.com/index.php')).toEqual({ kind: 'other', profileUid: null });
    expect(pageContext('not a url')).toEqual({ kind: 'other', profileUid: null });
  });
});

/* =====================================================================
   2026-12-26 review 修复：已结束只读 / 预检资源提示 / 页面类型引导 / 严格成功匹配
   ===================================================================== */

describe('已结束任务只读（添加目标 / 单个 ID）', () => {
  it('addTargetsBlockedReason 仅 finished 拒绝；evalSingle 对已结束任务直接报错', () => {
    expect(addTargetsBlockedReason(makeTask({ status: 'draft' }))).toBe('');
    expect(addTargetsBlockedReason(makeTask({ status: 'active' }))).toBe('');
    expect(addTargetsBlockedReason(makeTask({ status: 'finished' }))).toContain('任务已结束');
    const done = makeTask({ status: 'finished', entries: [cashEntry({ id: 'e1', status: 'sent', settledAt: T0 })] });
    expect(evalSingle(done, { uid: '999' }, null)).toEqual({ state: 'error', msg: '任务已结束，只读；要再用请「复制任务」' });
  });
});

describe('预检资源提示 resourcePrecheckHints（不阻断）', () => {
  it('现金：预计支出超过钱包现金给差额提示；足够或资源不可用不提示', () => {
    const t = makeTask({
      status: 'draft',
      entries: [
        cashEntry({ id: 'e1', uid: '1', money: 100000 }),
        cashEntry({ id: 'e2', uid: '2', money: 100000 }),
      ],
    });
    const hit = resourcePrecheckHints(t, { cash: 150000 });
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ code: 'cash' });
    expect(hit[0]?.text).toContain('$200,000');
    expect(hit[0]?.text).toContain('$150,000');
    expect(hit[0]?.text).toContain('还差 $50,000');
    expect(resourcePrecheckHints(t, { cash: 200000 })).toEqual([]);
    expect(resourcePrecheckHints(t, { cash: 999999 })).toEqual([]);
    expect(resourcePrecheckHints(t, { cash: null })).toEqual([]);
    expect(resourcePrecheckHints(t, {})).toEqual([]);
  });

  it('物品：按待发条目聚合各物品需求，库存不足逐物品提示差额；已结算不计入', () => {
    const t = itemTask({
      status: 'draft',
      entries: [
        itemEntry({ id: 'i1', uid: '1', itemId: '206', itemName: 'Xanax', qty: 2 }),
        itemEntry({ id: 'i2', uid: '2', itemId: '206', itemName: 'Xanax', qty: 1 }),
        itemEntry({ id: 'i3', uid: '3', itemId: '207', itemName: 'Donut', qty: 1 }),
        itemEntry({ id: 'i4', uid: '4', itemId: '206', itemName: 'Xanax', qty: 99, status: 'sent', settledAt: T0 }),
      ],
    });
    const hit = resourcePrecheckHints(t, { inventory: { '206': 2, '207': 1 } });
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ code: 'item' });
    expect(hit[0]?.text).toContain('Xanax');
    expect(hit[0]?.text).toContain('待发共 3 件');
    expect(hit[0]?.text).toContain('库存 2 件');
    expect(hit[0]?.text).toContain('还差 1 件');
    expect(resourcePrecheckHints(t, { inventory: { '206': 3, '207': 1 } })).toEqual([]);
    // 库存里完全没有该物品 → 按 0 件提示
    expect(resourcePrecheckHints(t, { inventory: {} })).toHaveLength(2);
    expect(resourcePrecheckHints(t, { inventory: null })).toEqual([]);
    expect(resourcePrecheckHints(t, {})).toEqual([]);
  });
});

describe('面板状态补充：pageKind 引导 / 脚本未覆盖用户手填', () => {
  it('物品任务在档案页给 S5 中性引导 + 打开物品页按钮（不再显示误导性 S9）', () => {
    const t = itemTask({ status: 'active', entries: [itemEntry({ id: 'i1', uid: '1', name: '甲' })] });
    const s = derivePanelState(t, { pageKind: 'profile' });
    expect(s).toMatchObject({ code: 'S5', form: 'item', meta: '进行中 · 物品', actions: ['openItem'], canPrefill: false });
    expect(s.notes[0]?.text).toContain('物品页');
    expect(s.next?.uid).toBe('1');
    // 未传 pageKind 维持旧口径（测试 / 旧调用不破）
    expect(derivePanelState(t, {}).code).toBe('S8');
  });

  it('现金任务不在档案页时 S5 文案改为提示打开档案页；不在名单仍保留原文案', () => {
    const t = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '111', name: '甲' })] });
    const onItem = derivePanelState(t, { pageKind: 'item' });
    expect(onItem.code).toBe('S5');
    expect(onItem.notes[0]?.text).toContain('档案页');
    const notListed = derivePanelState(t, { pageKind: 'profile', profileUid: '999' });
    expect(notListed.notes[0]?.text).toBe('此页不在本任务名单。');
  });

  it('弹窗已有用户手填（dialogPreexisting）→ S10 文案说明脚本未覆盖（现金 / 物品）', () => {
    const cash = makeTask({ status: 'active', entries: [cashEntry({ id: 'e1', uid: '2345678', name: '甲' })] });
    const c = derivePanelState(cash, { pageKind: 'profile', profileUid: '2345678', dialogFilled: true, dialogEdited: true, dialogPreexisting: true });
    expect(c.code).toBe('S10');
    expect(c.notes[0]?.text).toContain('脚本未覆盖');
    const item = itemTask({ status: 'active', entries: [itemEntry({ id: 'i1', uid: '1', name: '甲' })] });
    const i = derivePanelState(item, { pageKind: 'item', dialogFilled: true, dialogEdited: true, dialogPreexisting: true });
    expect(i.code).toBe('S10');
    expect(i.notes[0]?.text).toContain('脚本未覆盖');
    const edited = derivePanelState(cash, { pageKind: 'profile', profileUid: '2345678', dialogFilled: true, dialogEdited: true });
    expect(edited.code).toBe('S10');
    expect(edited.notes[0]?.text).toContain('不再覆盖');
  });
});

describe('确认 / 成功提示严格匹配（金额 / 数量 + 物品 + 收件人）', () => {
  it('现金确认框：UID + 计划金额一致才通过', () => {
    const info = parseSendConfirmText('Are you sure you would like to send $1,000 to pig22325 [4001525] with the message: t?');
    if (!info) throw new Error('fixture parse failed');
    expect(cashConfirmMatches(info, { uid: '4001525', money: 1000 })).toBe(true);
    expect(cashConfirmMatches(info, { uid: '4001525', money: 2000 })).toBe(false);
    expect(cashConfirmMatches(info, { uid: '999', money: 1000 })).toBe(false);
    const itemInfo = parseSendConfirmText('Are you sure you would like to send 1 Xanax to pig22325 [4001525]?');
    expect(itemInfo && cashConfirmMatches(itemInfo, { uid: '4001525', money: 1000 })).toBe(false);
  });

  it('现金成功提示：当前档案页 UID + 金额 + 收件人名一致才通过', () => {
    const p = parseYouSentText('You sent $1,000 to pig22325 with the message: t');
    if (!p) throw new Error('fixture parse failed');
    const e = { uid: '4001525', money: 1000, name: 'pig22325' };
    expect(cashSuccessMatches(p, e, '4001525')).toBe(true);
    expect(cashSuccessMatches(p, e, '4001526')).toBe(false);                 // 不在该档案页
    expect(cashSuccessMatches(p, { ...e, money: 500 }, '4001525')).toBe(false); // 金额不符
    expect(cashSuccessMatches(p, { ...e, name: 'someone' }, '4001525')).toBe(false); // 收件人不符
    expect(cashSuccessMatches(p, { ...e, name: '' }, '4001525')).toBe(true); // 空名快照只靠 UID + 金额
    expect(cashSuccessMatches(p, e, null)).toBe(false);
  });

  it('物品确认框 / 成功提示：数量 + 物品名一致；已知收件人名也必须一致', () => {
    const info = parseSendConfirmText('Are you sure you would like to send 2 Xanax to Tester [12345] with the message: 加油?');
    if (!info) throw new Error('fixture parse failed');
    const exp = { uid: '12345', itemName: 'Xanax', qty: 2, name: 'Tester' };
    expect(itemConfirmMatches(info, exp)).toBe(true);
    expect(itemConfirmMatches(info, { ...exp, qty: 3 })).toBe(false);
    expect(itemConfirmMatches(info, { ...exp, itemName: 'Donut' })).toBe(false);
    expect(itemConfirmMatches(info, { ...exp, uid: '54321' })).toBe(false);
    const cashInfo = parseSendConfirmText('Are you sure you would like to send $1 to Tester [12345]?');
    expect(cashInfo && itemConfirmMatches(cashInfo, exp)).toBe(false);

    const p = parseYouSentText('You sent 2 Xanax to Tester with the message: 加油');
    if (!p) throw new Error('fixture parse failed');
    expect(itemSuccessMatches(p, exp)).toBe(true);
    expect(itemSuccessMatches(p, { ...exp, qty: 3 })).toBe(false);
    expect(itemSuccessMatches(p, { ...exp, itemName: 'Donut' })).toBe(false);
    expect(itemSuccessMatches(p, { ...exp, name: 'Other' })).toBe(false);
    expect(itemSuccessMatches(p, { ...exp, itemName: '' })).toBe(false);   // 无物品名不匹配任意提示
    expect(itemSuccessMatches(p, { ...exp, name: '' })).toBe(true);        // 空名快照只靠数量 + 物品名
    const cash = parseYouSentText('You sent $2 to Tester');
    expect(cash && itemSuccessMatches(cash, exp)).toBe(false);
  });

  it('旧成功提示基线：同节点同文本视为残留（不记账），新文本 / 无基线视为新鲜', () => {
    expect(isStaleSuccessText(undefined, 'You sent $1 to A')).toBe(false);
    expect(isStaleSuccessText('You sent $1 to A', 'You sent $1 to A')).toBe(true);
    expect(isStaleSuccessText('You sent $1 to A', 'You sent $2 to A')).toBe(false);
  });

  it('库存响应行归一：兼容嵌套 / 裸结构，排除非法行并保留 equipped/faction_owned 标记', () => {
    expect(parseInventoryRows({ inventory: { items: [{ id: 206, amount: 3 }, { id: 0, amount: 1 }, { id: 207, amount: 0 }] } }))
      .toEqual([{ id: 206, amount: 3, equipped: false, factionOwned: false }]);
    expect(parseInventoryRows({ items: [{ id: 206, amount: 2, equipped: true }, { id: 207, amount: 5, faction_owned: true }] }))
      .toEqual([
        { id: 206, amount: 2, equipped: true, factionOwned: false },
        { id: 207, amount: 5, equipped: false, factionOwned: true },
      ]);
    expect(parseInventoryRows(null)).toEqual([]);
    expect(parseInventoryRows({ inventory: {} })).toEqual([]);
  });

  it('D11 档案页昵称归一：空白折叠、拒绝纯数字 / 过长 / 结构符 / 占位词', () => {
    expect(normalizeProfileName('  pig22325  ')).toBe('pig22325');
    expect(normalizeProfileName('Sir  Lancelot')).toBe('Sir Lancelot');
    expect(normalizeProfileName('4001525')).toBeNull();
    expect(normalizeProfileName('')).toBeNull();
    expect(normalizeProfileName(null)).toBeNull();
    expect(normalizeProfileName('a'.repeat(41))).toBeNull();
    expect(normalizeProfileName('pig [4001525]')).toBeNull();
    expect(normalizeProfileName('loading')).toBeNull();
    expect(normalizeProfileName('N/A')).toBeNull();
  });

  it('D11 昵称回填：只补空 name、不覆盖已有名字、不 bump updatedAt、不改状态', () => {
    const t = makeTask({
      status: 'active', startedAt: T0, updatedAt: T0,
      entries: [
        cashEntry({ id: 'ge_1', uid: '4001525', name: '', status: 'pending' }),
        cashEntry({ id: 'ge_2', seq: 2, uid: '4001526', name: 'Nova', status: 'pending' }),
        cashEntry({ id: 'ge_3', seq: 3, uid: '4001527', name: '', status: 'sent', settledAt: T_1403 }),
      ],
    });
    const r = applyProfileNameHint(t, '4001525', 'pig22325');
    expect(r.changed).toBe(1);
    expect(r.task.entries[0].name).toBe('pig22325');
    expect(r.task.updatedAt).toBe(T0);                       // 不 bump 更新时间
    expect(r.task.entries[0].status).toBe('pending');
    expect(r.task.entries[0].confirmAt).toBeUndefined();
    expect(r.task.entries[1].name).toBe('Nova');             // 已有名字不动
    expect(r.task.entries[2].name).toBe('');                 // 不同 UID 不动
    // 已有名字的 UID 回填无效（幂等）
    expect(applyProfileNameHint(t, '4001526', 'SomeoneElse').changed).toBe(0);
    // 已结算 / 任意状态但空 name 的同 UID 条目也补（不碰 settledAt）
    const r2 = applyProfileNameHint(t, '4001527', 'Third');
    expect(r2.changed).toBe(1);
    expect(r2.task.entries[2].settledAt).toBe(T_1403);
    expect(r2.task.entries[2].name).toBe('Third');
    expect(applyProfileNameHint(t, '4001525', '').changed).toBe(0);
    expect(applyProfileNameHint(t, '9999999', 'Nobody').changed).toBe(0);
  });
});
