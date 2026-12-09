// 备份模块纯函数断言（registry.ts；需求 docs/common/备份模块-需求文档.md §9-P1-⑤）
import { describe, it, expect } from 'vitest';
import {
  BACKUP_FORMAT, BACKUP_DOMAINS, CONTAINER_VER, getDomain,
  partitionDomain, filterSensitiveSetting, fnv1aHex, rowsHash, shardChanged, isOverdue,
  planAutoExport, planManualExport, autoPath, manualPath, roundStamp, cloudCutoff, shardKeyFromFileName,
  validateBackupFile, planImport,
  type Watermarks,
} from '../lib/core/backup/registry';
import { must } from './must';


const finance = must(getDomain('company-finance'));
const snapshots = must(getDomain('employee-snapshots'));
const settings = must(getDomain('settings'));
const notes = must(getDomain('employee-notes'));

const finRow = (date: string, income: number) => ({ date, ts: 0, source: 'collect', raw: { dailyIncome: income } });

describe('备份域注册表', () => {
  it('10 个域 id 与 store/keyPath 冻结映射（需求 §3；v0.6 增经济收益域（v12 起 manual 并入 config），v0.7 增行业周快照域、监视目标域；v0.17 增扫货物品池域；2026-12-06 移除 economy-snapshots / faction-targets / training-snapshots，economy-logs 改名 logs 按月分片；2026-12-09 增锁定物品域）', () => {
    expect(BACKUP_DOMAINS.map((d) => d.id)).toEqual([
      'company-finance', 'employee-snapshots', 'employee-notes', 'industry-weekly',
      'logs', 'economy-config', 'watch-targets', 'deals-items', 'settings', 'locked-items',
    ]);
    expect(finance.store).toBe('finance_daily');
    expect(snapshots.store).toBe('snapshots');
    expect(notes.store).toBe('employee_notes');
    expect(notes.keyPath).toBe('player_id');
    expect(settings.keyPath).toBe('key');
    expect(finance.dateKey).toBeDefined();
    expect(notes.dateKey).toBeUndefined();   // 无日期键 → 单文件域
    const watchTargets = must(getDomain('watch-targets'));                     // v10：监视目标（单文件，按 xid 判重）
    expect(watchTargets.store).toBe('watch_target');
    expect(watchTargets.keyPath).toBe('xid');
    expect(watchTargets.dateKey).toBeUndefined();
    expect(getDomain('faction-targets')).toBeUndefined();                      // 2026-12-06：彻底移除备份域（重扫即覆盖的纯缓存）
    expect(getDomain('training-snapshots')).toBeUndefined();                   // 2026-12-06：彻底移除备份域（天数纯公式后历史快照价值低）
    // 个人日志（原 economy-logs，2026-12-06 改名 + 按月分片）：ts → YYYY-MM，当月文件小、历史月份不再重传
    const logs = must(getDomain('logs'));
    expect(logs.dateKey?.({ ts: 1_700_000_000 })).toBe('2023-11');
    expect(logs.shardByMonth).toBe(true);
    expect(logs.cloudMonths).toBe(3);                                          // 云端只保留最近 3 个月（用户 2026-12-06）
    expect(getDomain('economy-logs')).toBeUndefined();                         // 改名后旧 id 不存在（老文件走别名）
    expect(getDomain('economy-manual')).toBeUndefined();                       // 2026-12-06：并入 economy-config（DB v12）
    expect(must(getDomain('economy-config')).version).toBe(2);                 // v2 = 行含 kind（config / manual 同表）
    // 布局 v2（2026-12-06）：公司三域收进 company/ 组，文件名用短名
    expect(finance.group).toBe('company');
    expect(finance.fileBase).toBe('finance');
    expect(snapshots.group).toBe('company');
    expect(snapshots.fileBase).toBe('employee');
    expect(notes.group).toBe('company');
    expect(notes.fileBase).toBe('employee-notes');
    // 行业周快照（docs/行业分析/技术文档.md §11）：按 week 年份分片，只备份不可再生的周聚合
    const industry = must(getDomain('industry-weekly'));
    expect(industry.store).toBe('industry_week');
    expect(industry.keyPath).toBe('key');
    expect(industry.dateKey?.({ week: '2026-11-30' })).toBe('2026-11-30');
  });

  it('settings 行过滤：backup.* 与敏感键剔除，普通设置保留', () => {
    expect(filterSensitiveSetting({ key: 'xanRed', value: 2 })).toBe(true);
    expect(filterSensitiveSetting({ key: 'staffing.38.18', value: {} })).toBe(true);
    expect(filterSensitiveSetting({ key: 'backup.watermarks', value: {} })).toBe(false);
    expect(filterSensitiveSetting({ key: 'backup.lastAutoAt', value: 1 })).toBe(false);
    expect(filterSensitiveSetting({ key: 'apiKey', value: 'x' })).toBe(false);
    expect(filterSensitiveSetting({ key: 'my.api_key', value: 'x' })).toBe(false);
    expect(filterSensitiveSetting({ key: 'webdav.password', value: 'x' })).toBe(false);
    expect(filterSensitiveSetting({ key: 'token.x', value: 'x' })).toBe(false);
  });
});

describe('分片（需求 §4：域级配置）', () => {
  it('按年分片：跨年数据 → 每年一片，from/to/min-max 正确', () => {
    const rows = [finRow('2024-12-31', 1), finRow('2024-01-01', 2), finRow('2025-06-01', 3), finRow('2026-11-29', 4)];
    const shards = partitionDomain(finance, rows);
    expect(shards.map((s) => s.shardKey)).toEqual(['2024', '2025', '2026']);
    expect(shards[0].meta).toEqual({ type: 'year', year: 2024, from: '2024-01-01', to: '2024-12-31', count: 2 });
    expect(shards[2].meta.to).toBe('2026-11-29');
  });

  it('单文件域：无 dateKey → 一个 all 分片（settings 显然不分年）', () => {
    const rows = [{ key: 'a', value: 1 }, { key: 'b', value: 2 }];
    const shards = partitionDomain(settings, rows);
    expect(shards).toHaveLength(1);
    expect(shards[0].shardKey).toBe('all');
    expect(shards[0].meta).toEqual({ type: 'all', count: 2 });
  });

  it('settings 过滤在分片层生效：backup.* 行不入分片', () => {
    const rows = [{ key: 'xanRed', value: 2 }, { key: 'backup.lastAutoAt', value: 9 }];
    expect(partitionDomain(settings, rows)[0].rows).toHaveLength(1);
  });

  it('无日期键行防御性丢弃（year 域）', () => {
    const shards = partitionDomain(finance, [{ ts: 1 }, finRow('2026-02-02', 5)]);
    expect(shards).toHaveLength(1);
    expect(shards[0].rows).toHaveLength(1);
  });
});

describe('水位线（需求 §6.1）', () => {
  it('fnv1a 稳定且区分内容', () => {
    expect(fnv1aHex('abc')).toBe(fnv1aHex('abc'));
    expect(fnv1aHex('abc')).not.toBe(fnv1aHex('abd'));
  });

  it('count 与 hash 双判据：同 count 但内容变化 → 判变（覆盖修复场景）', () => {
    const rows = [finRow('2026-01-01', 100), finRow('2026-01-02', 200)];
    const wm = { count: rows.length, hash: rowsHash(rows) };
    expect(shardChanged(wm, rows)).toBe(false);
    const edited = [finRow('2026-01-01', 100), finRow('2026-01-02', 999)];   // 冰蛙覆盖修复
    expect(shardChanged(wm, edited)).toBe(true);
    expect(shardChanged(wm, [...rows, finRow('2026-01-03', 1)])).toBe(true);
    expect(shardChanged(undefined, rows)).toBe(true);
  });

  it('提醒判定：从未备份不提醒；阈值 0 关闭；超期触发', () => {
    const now = Date.now();
    expect(isOverdue(0, 7, now)).toBe(false);
    expect(isOverdue(now - 3 * 86400_000, 0, now)).toBe(false);
    expect(isOverdue(now - 3 * 86400_000, 7, now)).toBe(false);
    expect(isOverdue(now - 8 * 86400_000, 7, now)).toBe(true);
  });
});

describe('导出计划与路径（需求 §5.1）', () => {
  const inputs = [
    { domain: finance, rows: [finRow('2025-05-05', 1), finRow('2026-01-01', 2)] },
    { domain: settings, rows: [{ key: 'xanRed', value: 2 }] },
  ];

  it('auto 计划：分组域收进组目录用短名，未分组分年域出年份文件，单文件域平铺无子文件夹', () => {
    const plans = planAutoExport(inputs, {}, '0.4.0', 1234);
    const files = plans.map((p) => p.filename);
    expect(files).toContain('TornWorkbench/auto/company/finance-2025.json');
    expect(files).toContain('TornWorkbench/auto/company/finance-2026.json');
    expect(files).toContain('TornWorkbench/auto/settings.json');
    expect(files.some((f) => f.includes('TornWorkbench/auto/settings/'))).toBe(false);
    expect(files.some((f) => f.includes('TornWorkbench/auto/company-finance'))).toBe(false);   // v1 布局不再产出
  });

  it('auto 计划：水位线命中 → 零写入（auto 二次运行）', () => {
    const first = planAutoExport(inputs, {}, '0.4.0', 1);
    const wm: Watermarks = {};                        // 与 io.runAutoBackup 相同的累加方式
    for (const p of first) wm[p.domainId] = { ...(wm[p.domainId] ?? {}), [p.shardKey]: p.watermark };
    expect(planAutoExport(inputs, wm, '0.4.0', 2)).toHaveLength(0);
    // 一行内容变化（count 不变）→ 只重写受影响分片
    const edited = [{ domain: finance, rows: [finRow('2025-05-05', 777), finRow('2026-01-01', 2)] }, inputs[1]];
    const second = planAutoExport(edited, wm, '0.4.0', 3);
    expect(second.map((p) => p.filename)).toEqual(['TornWorkbench/auto/company/finance-2025.json']);
  });

  it('manual 计划：全量不比水位线，路径含轮次目录', () => {
    const plans = planManualExport(inputs, '0.4.0', 1, '20261129-193000');
    expect(plans.map((p) => p.filename)).toContain('TornWorkbench/manual/20261129-193000/company/finance-2025.json');
    expect(plans.map((p) => p.filename)).toContain('TornWorkbench/manual/20261129-193000/settings.json');
  });

  it('manualPath/autoPath：分组域短名 + 未分组单文件域平铺；roundStamp 本地时间格式', () => {
    expect(manualPath('R', notes, 'all')).toBe('TornWorkbench/manual/R/company/employee-notes.json');
    expect(manualPath('R', snapshots, '2026')).toBe('TornWorkbench/manual/R/company/employee-2026.json');
    expect(autoPath(notes, 'all')).toBe('TornWorkbench/auto/company/employee-notes.json');
    expect(autoPath(snapshots, '2026')).toBe('TornWorkbench/auto/company/employee-2026.json');
    expect(roundStamp(new Date(2026, 10, 29, 19, 3, 7))).toBe('20261129-190307');
  });

  it('计划 JSON：文件头自描述（format/domainVer/shard/rows 原样）', () => {
    const plan = must(planAutoExport(inputs, {}, '0.4.0', 1234).find((p) => p.domainId === 'company-finance' && p.shardKey === '2026'));
    const parsed = JSON.parse(plan.json);
    expect(parsed.format).toBe(BACKUP_FORMAT);
    expect(parsed.containerVer).toBe(CONTAINER_VER);
    expect(parsed.appVersion).toBe('0.4.0');
    expect(parsed.domain).toBe('company-finance');
    expect(parsed.domainVer).toBe(2);
    expect(parsed.shard).toEqual({ type: 'year', year: 2026, from: '2026-01-01', to: '2026-01-01', count: 1 });
    expect(parsed.rows).toEqual([finRow('2026-01-01', 2)]);
    expect(plan.watermark).toEqual({ count: 1, hash: rowsHash([finRow('2026-01-01', 2)]) });
  });
});

describe('导入校验与判重（需求 §7）', () => {
  const goodFile = {
    format: BACKUP_FORMAT, containerVer: 1, appVersion: '0.4.0', createdAt: 1,
    domain: 'company-finance', domainVer: 2,
    shard: { type: 'year', year: 2026, from: '2026-01-01', to: '2026-01-01', count: 1 },
    rows: [finRow('2026-01-01', 100)],
  };

  it('合法文件通过；域/版本/格式错误各有明确拒绝原因', () => {
    expect(validateBackupFile(goodFile).ok).toBe(true);
    const bad = (o: object) => (validateBackupFile({ ...goodFile, ...o }) as { ok: false; reason: string }).reason;
    expect(bad({ format: 'other' })).toContain('不是本工具');
    expect(bad({ containerVer: 99 })).toContain('容器版本');
    expect(bad({ domain: 'faction-xxx' })).toContain('未知业务域');
    expect(bad({ domainVer: 3 })).toContain('版本较新');
    expect(validateBackupFile('str').ok).toBe(false);
    expect(validateBackupFile({ ...goodFile, rows: 'x' }).ok).toBe(false);
  });

  it('老备份兼容：economy-manual 文件按 economy-config 域导入（2026-12-06 合并域）', () => {
    const legacy = { ...goodFile, domain: 'economy-manual', domainVer: 1 };
    const v = validateBackupFile(legacy);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.file.domain).toBe('economy-config');
  });

  it('老备份兼容：economy-logs 文件按 logs 域导入（2026-12-06 改名；按年分片的旧行照常入库）', () => {
    const legacy = { ...goodFile, domain: 'economy-logs', domainVer: 1, shard: { type: 'year', year: 2024, from: '2024', to: '2024', count: 2 } };
    const v = validateBackupFile(legacy);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.file.domain).toBe('logs');
  });

  it('云端保留窗口：cloudCutoff 含当月共 N 个月（UTC 口径）；shardKeyFromFileName 是 davSegments 命名的逆运算', () => {
    const logs = must(getDomain('logs'));
    expect(cloudCutoff(logs, new Date(Date.UTC(2026, 11, 6, 7, 28)))).toBe('2026-10');   // N=3：2026-10/11/12
    expect(cloudCutoff(logs, new Date(Date.UTC(2027, 0, 1)))).toBe('2026-11');           // 跨年回退
    expect(cloudCutoff(settings)).toBeNull();                                            // 无窗口的域
    expect(cloudCutoff({ ...logs, cloudMonths: undefined })).toBeNull();
    // 文件名反解：未分组分片域 = `${shardKey}.json`；分组域 = `${短名}-${shardKey}.json`；单文件域 → null
    expect(shardKeyFromFileName(logs, '2026-08.json')).toBe('2026-08');
    expect(shardKeyFromFileName(logs, 'logs.json')).toBeNull();
    expect(shardKeyFromFileName(finance, 'finance-2026.json')).toBe('2026');
    expect(shardKeyFromFileName(finance, 'employee-notes.json')).toBeNull();
    expect(shardKeyFromFileName(settings, 'settings.json')).toBeNull();
  });

  it('merge 判重：已有键跳过（先到先得），新键新增', () => {
    const existing = new Set(['2026-01-01']);
    const r = planImport(existing, [finRow('2026-01-01', 1), finRow('2026-01-02', 2)], 'date', 'merge');
    expect(r.stats).toEqual({ applied: 1, skipped: 1, overwritten: 0 });
    expect(r.toWrite).toEqual([finRow('2026-01-02', 2)]);
  });

  it('overwrite 判重：已有键计入 overwritten 并写入', () => {
    const r = planImport(new Set(['2026-01-01']), [finRow('2026-01-01', 9)], 'date', 'overwrite');
    expect(r.stats).toEqual({ applied: 0, skipped: 0, overwritten: 1 });
    expect(r.toWrite).toEqual([finRow('2026-01-01', 9)]);
  });

  it('无主键行防御性跳过（notes 用 player_id）', () => {
    const r = planImport(new Set<string>(), [{ text: '无主键' }, { player_id: 42, text: 'ok' }], 'player_id', 'merge');
    expect(r.stats).toEqual({ applied: 1, skipped: 1, overwritten: 0 });
  });
});
