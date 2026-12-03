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


const logs = must(getDomain('economy-logs'));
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

describe('备份导出 · 分年流式（F2）', () => {
  it('econ_log 按 ts 索引分年：边界行各归各年，不串年、不丢行', async () => {
    const shards = await collect(logs);
    expect(shards.map((s) => s.shardKey)).toEqual(['2023', '2024', '2025']);
    expect(shards.map((s) => s.rows.length)).toEqual([2, 2, 2]);
    const y2023 = shards[0].meta;
    expect(y2023.type).toBe('year');
    expect(y2023.year).toBe(2023);
    expect(y2023.from).toBe('2023');          // economy-logs 的 dateKey 只给年份字符串
    expect(y2023.to).toBe('2023');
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
    const plan = makeShardPlan(logs, shards[0], autoPath(logs.id, shards[0].shardKey), '0.9.11', 1_700_000_000_000);
    expect(plan.filename).toBe('TornWorkbench/auto/economy-logs/2023.json');
    const v = validateBackupFile(JSON.parse(plan.json));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.file.domain).toBe('economy-logs');
      expect(v.file.shard.count).toBe(2);
      expect(v.file.rows).toHaveLength(2);
    }
  });

  it('水位线：首轮全写；同数据二轮零写入；只改 2024 一年的行 → 只有 2024 判变', async () => {
    const watermarks: Watermarks = {};
    const first: Shard[] = [];
    await forEachDomainShard(logs, (shard) => {
      first.push(shard);
      watermarks[logs.id] = { ...(watermarks[logs.id] ?? {}), [shard.shardKey]: { count: shard.rows.length, hash: rowsHash(shard.rows) } };
      return Promise.resolve();
    });
    expect(first).toHaveLength(3);

    const changed = (shard: Shard): boolean => shardChanged(watermarks[logs.id]?.[shard.shardKey], shard.rows);
    expect((await collect(logs)).filter(changed)).toHaveLength(0);

    await DB.put('econ_log', { id: 901_003, ts: tsOf(2024, 7, 1), title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 999 } });
    const after = await collect(logs);
    expect(after.filter(changed).map((s) => s.shardKey)).toEqual(['2024']);
  });
});
