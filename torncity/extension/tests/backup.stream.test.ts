// 备份导出 · 分片流式（审核 F2）：一次只持有一年的行，写完即释放。
// 用 fake-indexeddb 跑真实的游标 / 索引范围语义，锁住「分年边界」与「水位线仍然生效」。
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';
import { forEachDomainShard } from '../lib/core/backup/domains';
import {
  autoPath, getDomain, makeShardPlan, rowsHash, shardChanged, validateBackupFile,
  type Shard, type Watermarks,
} from '../lib/core/backup/registry';import { must } from './must';


const logs = must(getDomain('logs'));
const settings = must(getDomain('settings'));
const finance = must(getDomain('company-finance'));

const tsOf = (y: number, m = 6, d = 15) => Date.UTC(y, m - 1, d) / 1000;

async function collect(domain: Parameters<typeof forEachDomainShard>[0]): Promise<Shard[]> {
  const out: Shard[] = [];
  await forEachDomainShard(domain, (shard) => { out.push(shard); return Promise.resolve(); });
  return out;
}

beforeAll(async () => {
  await DB.init();
  // 三年日志，每年两条（id 段避开其他测试用的低位）
  const rows = [
    { id: 901_001, ts: tsOf(2023), title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 100 } },
    { id: 901_002, ts: tsOf(2023, 12, 31), title: 'Job pay', category: 'Job', data: { pay: 200 } },
    { id: 901_003, ts: tsOf(2024), title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 300 } },
    { id: 901_004, ts: tsOf(2024, 12, 31), title: 'Job pay', category: 'Job', data: { pay: 400 } },
    { id: 901_005, ts: tsOf(2025, 1, 1), title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 500 } },
    { id: 901_006, ts: tsOf(2025, 12, 31, ), title: 'Job pay', category: 'Job', data: { pay: 600 } },
  ];
  for (const r of rows) await DB.put('econ_log', r);
  await DB.put('settings', { key: 'xanRed', value: 2 });
  await DB.put('settings', { key: 'backup.watermarks', value: {} });
  await DB.put('settings', { key: 'apiKey', value: 'secret' });
  await DB.put('finance_daily', { date: '2024-06-15', ts: 0, source: 'collect', raw: { dailyIncome: 1 } });
  await DB.put('finance_daily', { date: '2025-06-15', ts: 0, source: 'collect', raw: { dailyIncome: 2 } });
});

describe('备份导出 · 分年 / 分月流式（F2）', () => {
  it('econ_log 按 ts 索引按月分片（shardByMonth）：边界行各归各月，不串月、不丢行', async () => {
    const shards = await collect(logs);
    expect(shards.map((s) => s.shardKey)).toEqual(['2023-06', '2023-12', '2024-06', '2024-12', '2025-01', '2025-12']);
    expect(shards.map((s) => s.rows.length)).toEqual([1, 1, 1, 1, 1, 1]);
    const first = shards[0].meta;
    expect(first.type).toBe('year');         // meta 结构沿用 year（year 字段取分片键前 4 位）
    expect(first.year).toBe(2023);
    expect(first.from).toBe('2023-06');      // logs 的 dateKey 是 YYYY-MM
    expect(first.to).toBe('2023-06');
  });

  it('date 键域（finance_daily）同样按年分片', async () => {
    const shards = await collect(finance);
    expect(shards.map((s) => s.shardKey)).toEqual(['2024', '2025']);
    expect(shards.every((s) => s.rows.length === 1)).toBe(true);
  });

  it('单文件域（settings）：一个 all 分片，敏感键与 backup.* 被过滤', async () => {
    const shards = await collect(settings);
    expect(shards).toHaveLength(1);
    expect(shards[0].shardKey).toBe('all');
    const keys = shards[0].rows.map((r) => String(r.key));
    expect(keys).toContain('xanRed');
    expect(keys).not.toContain('apiKey');
    expect(keys).not.toContain('backup.watermarks');
  });

  it('每个分片都能走 makeShardPlan → validateBackupFile（文件头自描述成立）', async () => {
    const shards = await collect(logs);
    const plan = makeShardPlan(logs, shards[0], autoPath(logs, shards[0].shardKey), '0.9.11', 1_700_000_000_000);
    expect(plan.filename).toBe('TornWorkbench/auto/logs/2023-06.json');
    const v = validateBackupFile(JSON.parse(plan.json));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.file.domain).toBe('logs');
      expect(v.file.shard.count).toBe(1);
      expect(v.file.rows).toHaveLength(1);
    }
  });

  it('水位线：首轮全写；同数据二轮零写入；只改一个月的行 → 只有受影响的月份判变', async () => {
    const watermarks: Watermarks = {};
    const first: Shard[] = [];
    await forEachDomainShard(logs, (shard) => {
      first.push(shard);
      watermarks[logs.id] = { ...(watermarks[logs.id] ?? {}), [shard.shardKey]: { count: shard.rows.length, hash: rowsHash(shard.rows) } };
      return Promise.resolve();
    });
    expect(first).toHaveLength(6);

    const changed = (shard: Shard): boolean => shardChanged(watermarks[logs.id]?.[shard.shardKey], shard.rows);
    expect((await collect(logs)).filter(changed)).toHaveLength(0);

    // 901_003 从 2024-06 挪到 2024-07：新月分片判变。旧月（2024-06）变空 → forEachDomainShard 不产出空分片、
    // 无从判变——日志行只增不改（官方日志不可变），实际不会出现月份变空，这里只为锁住「跨月挪行」的语义
    await DB.put('econ_log', { id: 901_003, ts: tsOf(2024, 7, 1), title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 999 } });
    const after = await collect(logs);
    expect(after.filter(changed).map((s) => s.shardKey)).toEqual(['2024-07']);
  });
});
