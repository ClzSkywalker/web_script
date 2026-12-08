// 配置同步 · 全流程（lib/app/configSync.ts + core/configSync/io.ts）：fake-indexeddb 跑真实的读库与单事务写库，
// 凭据存储 / 剪贴板 / 落盘换成假的。锁住：导出前先重镜像凭据、导入后凭据经正规入口写回、不同步键与运行态不进包、
// 单域失败不拖累其他域（需求 docs/common/配置同步-需求文档.md §2.2 / §5.5 / §9-3）。
import 'fake-indexeddb/auto';
import { gzipSync, strToU8 } from 'fflate';
import { reactive } from 'vue';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';
import { CRED_KEYS } from '../lib/app/credentialsBackup';
import type { BackupRow } from '../lib/core/backup/registry';
import { createConfigSync, defaultConfigSyncPorts, type ConfigSyncPorts } from '../lib/app/configSync';
import { writeDomainRows } from '../lib/core/configSync/io';
import {
  CONFIG_CRED_KEYS, CONFIG_CRED_NAMES, ConfigTextError, decodeConfig,
  type ConfigCredentialName, type ConfigExportedBy, type ImportStrategy,
} from '../lib/core/configSync/model';
import { must } from './must';

type Creds = Record<ConfigCredentialName, string>;
const ORACLE = 'orc_TOKEN_0123456789abcdefghijklmn';
const WEBDAV = { url: 'https://dav.example.com/dav/', username: 'user', password: 'PASS-PC', dir: 'TornWorkbench', enabled: true };
// 夹具导出时间必须「相对当前」而非固定值：planImport 不传 now 时按真实时钟判陈旧
// （包龄 >24h 会多出「此包导出于 N 天前」提示，CONFIG_STALE_MS）——固定时间戳的包龄随真实
// 时间增长，24h 阈值一过断言就炸（2026-12-06 20:00 实炸：NOW 定在 12-05 20:00，恰跨 24h）。
// 取 1h 前：恒低于阈值、单次运行内数值恒定，roundtrip 断言（createdAt === NOW）不受影响。
const NOW = Date.now() - 3_600_000;

/** 一台「设备」：真实 IndexedDB + 假的凭据存储 / WebDAV 配置存储 / 剪贴板 / 落盘 */
function fakeDevice(appVersion: string) {
  const creds: Creds = { torn: '', ff: '', oracle: '', w3b: '' };
  let webdav: BackupRow | null = null;
  const copied: string[] = [];
  const saved: string[] = [];
  const exportedBy: ConfigExportedBy = appVersion === 'dev' ? 'pwa' : 'extension';
  const ports: ConfigSyncPorts = {
    ...defaultConfigSyncPorts(),
    host: () => ({ appVersion, exportedBy }),
    readCredentials: () => Promise.resolve({ ...creds }),
    // 与真实 mirrorCredentials 同语义：把当前凭据写进 settings 表，没有的写空串
    mirrorCredentials: async () => {
      for (const name of CONFIG_CRED_NAMES) await DB.put('settings', { key: CONFIG_CRED_KEYS[name], value: creds[name] });
    },
    writeCredentials: (writes) => {
      for (const name of CONFIG_CRED_NAMES) {
        const value = writes[name];
        if (value !== undefined) creds[name] = value;
      }
      return Promise.resolve();
    },
    readWebdav: () => Promise.resolve(webdav ? { ...webdav } : null),
    writeWebdav: (row) => {
      webdav = { ...row };
      return Promise.resolve();
    },
    copyText: (text) => { copied.push(text); return Promise.resolve(true); },
    saveFile: (json) => { saved.push(json); return Promise.resolve(); },
  };
  return { creds, webdav: () => webdav, setWebdav: (row: BackupRow | null) => { webdav = row ? { ...row } : null; }, copied, saved, sync: createConfigSync(ports) };
}

/** 电脑上的数据：阈值、参数、凭据镜像、编制目标、飞花偏好、经济收益配置、一个带运行态的监视目标，外加几条不该同步的键 */
async function seedPc(): Promise<void> {
  await DB.putMany('settings', [
    { key: 'xanRed', value: 20 }, { key: 'xanYellow', value: 10 }, { key: 'training:params', value: { gymId: 1 } },
    { key: 'cred.tornKey', value: 'STALE-KEY' }, { key: 'cred.ffKey', value: '' }, { key: 'cred.oracleToken', value: '' },
    { key: 'cred.w3bKey', value: '' },
    { key: 'staffing.10.5', value: [1, 2] }, { key: 'travel.planMode', value: 'single' },
    { key: 'backup.watermarks', value: { 'company-finance': {} } }, { key: 'watch.stats', value: { hits: 3 } },
    { key: 'training:focus', value: 'str' }, { key: 'tornSite.dmBridge', value: true }, { key: 'headhunt.hits', value: [1] },
  ]);
  await DB.put('econ_config', { id: 'main', kind: 'config', salary: 1000 });
  await DB.put('econ_config', { id: 'm1', kind: 'manual', label: '房租', amount: -500 });
  await DB.put('watch_target', {
    xid: 1, name: '玩家一', level: 99, note: '', enabled: true, intervalOverride: null, rules: { bounty: true }, notify: 'inherit', addedAt: 1,
    snapshot: { online: true }, lastPollAt: 5, lastSlowAt: 6, failCount: 2, lastError: 'x',
  });
}

/** 电脑导出一次（凭据已重镜像 + 已配 WebDAV 云备份），返回粘贴文本与文件内容 */
async function exportFromPc(): Promise<{ text: string; json: string }> {
  await DB.init();
  await DB.clearAll();
  await seedPc();
  const pc = fakeDevice('0.16.1');
  pc.creds.torn = 'KEY-PC';
  pc.creds.oracle = ORACLE;
  pc.setWebdav(WEBDAV);                         // 用户 2026-12-06 定：导出并复制要含 WebDAV 配置
  const r = await pc.sync.exportConfig({ now: NOW });
  return { text: r.text, json: r.json };
}

/** 换成「手机」：清库，预置一点本机数据（已有阈值、镜像写出的空 key 行、一个本机独有的监视目标） */
async function becomePhone(): Promise<ReturnType<typeof fakeDevice>> {
  await DB.clearAll();
  await DB.putMany('settings', [{ key: 'xanRed', value: 99 }, { key: 'cred.tornKey', value: '' }, { key: 'phoneOnly', value: 'keep-me' }]);
  await DB.put('watch_target', { xid: 2, name: '本机独有', enabled: true, snapshot: null, lastPollAt: 0, lastSlowAt: 0, failCount: 0, lastError: null });
  return fakeDevice('dev');
}

beforeEach(async () => {
  await DB.init();
  await DB.clearAll();
});

describe('导出（电脑扩展）', () => {
  it('导出前先重镜像凭据：settings 里的旧 key 被当前值顶掉后才进包', async () => {
    const { text } = await exportFromPc();
    const settings = must(decodeConfig(text).domains.find((d) => d.domain === 'settings'));
    expect(settings.rows.find((row) => row.key === 'cred.tornKey')).toEqual({ key: 'cred.tornKey', value: 'KEY-PC' });
    expect(settings.rows.find((row) => row.key === 'cred.oracleToken')).toEqual({ key: 'cred.oracleToken', value: ORACLE });
    expect(settings.rows.find((row) => row.key === 'cred.ffKey')).toEqual({ key: 'cred.ffKey', value: '' });
  });

  it('不同步键与运行态不进包；粘贴文本与文件内容是同一份数据；包头带应用版本与来源', async () => {
    const { text, json } = await exportFromPc();
    const pkg = decodeConfig(text);
    expect(text.startsWith('TCMCFG1.')).toBe(true);
    expect(JSON.parse(json)).toEqual(pkg);
    expect(pkg.appVersion).toBe('0.16.1');
    expect(pkg.exportedBy).toBe('extension');
    expect(pkg.createdAt).toBe(NOW);
    const keys = must(pkg.domains.find((d) => d.domain === 'settings')).rows.map((row) => row.key);
    // getAll 按主键字典序返回，比较集合即可
    expect([...keys].sort()).toEqual(['cred.ffKey', 'cred.oracleToken', 'cred.tornKey', 'cred.w3bKey', 'staffing.10.5', 'training:params', 'travel.planMode', 'xanRed', 'xanYellow'].sort());
    const watch = must(pkg.domains.find((d) => d.domain === 'watch-targets')).rows[0];
    expect(must(watch).snapshot).toBeUndefined();
    expect(watch).not.toHaveProperty('lastPollAt');
  });

  it('不带凭据（通道 C 的口径，D10）：只去掉 cred.*；逐域勾选：没勾的域不进包', async () => {
    await DB.init();
    await DB.clearAll();
    await seedPc();
    const pc = fakeDevice('0.16.1');
    const r = await pc.sync.exportConfig({ includeCredentials: false, domains: ['settings', 'watch-targets'] });
    const pkg = decodeConfig(r.text);
    expect(pkg.domains.map((d) => d.domain)).toEqual(['settings', 'watch-targets']);
    expect(must(pkg.domains[0]).rows.some((row) => String(row.key).startsWith('cred.'))).toBe(false);
    expect(r.counts).toEqual({ settings: 5, 'watch-targets': 1 });
  });

  it('体积：超出粘贴上限（30 KB）时标记只能走文件通道', async () => {
    await DB.init();
    await DB.clearAll();
    // xorshift 伪随机：周期性/取模式的串会被 gzip 压瘪，这里要的是压不动的
    let seed = 0x9e3779b9;
    let noise = '';
    for (let i = 0; i < 60_000; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
      noise += String.fromCharCode(33 + (seed % 94));
    }
    await DB.put('settings', { key: 'travel.overrides', value: noise });
    const r = await fakeDevice('0.16.1').sync.exportConfig();
    expect(r.tooBigForPaste).toBe(true);
    expect(r.bytes).toBe(r.text.length);
    expect(r.bytes).toBeGreaterThan(30 * 1024);
  });
});

describe('导入（手机 PWA）', () => {
  it('粘贴通道 · 补缺：本机已有的不动、缺的补上；key 与飞花 token 经正规入口写回；WebDAV 配置随包写入；监视目标的运行态复位', async () => {
    const { text } = await exportFromPc();
    const phone = await becomePhone();
    const plan = await phone.sync.planImport(text, { strategy: 'fill' });
    expect(plan.total).toEqual({ applied: 10, overwritten: 0, skipped: 3, unknown: 0, notSelected: 0 });
    expect(plan.credentials).toEqual({ torn: 'new', ff: 'none', oracle: 'new', w3b: 'none' });

    const result = await phone.sync.apply(plan);
    expect(result).toEqual({ written: 10, failed: [], credentials: ['torn', 'oracle'], webdav: true, reloadNeeded: true });
    expect(phone.creds).toEqual({ torn: 'KEY-PC', ff: '', oracle: ORACLE, w3b: '' });
    expect(phone.webdav()).toEqual(WEBDAV);
    expect(await DB.get('settings', 'xanRed')).toEqual({ key: 'xanRed', value: 99 });              // 已有的不动
    expect(await DB.get('settings', 'xanYellow')).toEqual({ key: 'xanYellow', value: 10 });
    expect(await DB.get('settings', 'cred.tornKey')).toEqual({ key: 'cred.tornKey', value: 'KEY-PC' });
    expect(await DB.get('settings', 'phoneOnly')).toEqual({ key: 'phoneOnly', value: 'keep-me' }); // 本机独有的行保留
    expect(await DB.get('settings', 'backup.watermarks')).toBeUndefined();                        // 包里没有的不会凭空出现
    expect(await DB.get('econ_config', 'main')).toEqual({ id: 'main', kind: 'config', salary: 1000 });
    expect(await DB.get('econ_config', 'm1')).toEqual({ id: 'm1', kind: 'manual', label: '房租', amount: -500 });
    expect(await DB.get('watch_target', 1)).toMatchObject({ name: '玩家一', snapshot: null, lastPollAt: 0, lastSlowAt: 0, failCount: 0, lastError: null });
    expect(await DB.get('watch_target', 2)).toMatchObject({ name: '本机独有' });                   // 不整表清空
  });

  it('文件通道：UTF-8 的 JSON 与 gzip 二进制都认，读出来与粘贴通道是同一份', async () => {
    const { text, json } = await exportFromPc();
    const phone = await becomePhone();
    const fromJson = await phone.sync.planImportFile(new Blob([json]), { strategy: 'fill' });
    const fromGzip = await phone.sync.planImportFile(new Blob([gzipSync(strToU8(json))]), { strategy: 'fill' });
    const fromText = await phone.sync.planImport(text, { strategy: 'fill' });
    expect(fromGzip.total).toEqual(fromJson.total);
    expect(fromText.total).toEqual(fromJson.total);
    expect(fromJson.appVersion).toBe('0.16.1');
  });

  it('凭据随包走（用户 2026-12-06 定）：本机已有不同的 key，补缺也换成本包的；预览不再提醒「未覆盖」', async () => {
    const { text } = await exportFromPc();
    const phone = await becomePhone();
    phone.creds.torn = 'KEY-PHONE';

    const fill = await phone.sync.planImport(text, { strategy: 'fill' });
    expect(fill.credentials.torn).toBe('change');
    expect(fill.notices).toEqual([]);
    await phone.sync.apply(fill);
    expect(phone.creds.torn).toBe('KEY-PC');

    await becomePhone();
    const phone2 = fakeDevice('dev');
    phone2.creds.torn = 'KEY-PHONE';
    const overwrite = await phone2.sync.planImport(text, { strategy: 'overwrite' });     // 默认只覆盖 settings（webdav 未勾选）
    expect(overwrite.credentials.torn).toBe('change');
    expect(overwrite.total).toEqual({ applied: 5, overwritten: 2, skipped: 2, unknown: 0, notSelected: 4 });
    const result = await phone2.sync.apply(overwrite);
    expect(result.credentials).toEqual(['torn', 'oracle']);
    expect(result.webdav).toBe(false);                                                   // 覆盖模式未勾选 webdav：不写
    expect(phone2.creds.torn).toBe('KEY-PC');
    expect(await DB.get('settings', 'xanRed')).toEqual({ key: 'xanRed', value: 20 });
    expect(await DB.get('econ_config', 'main')).toBeUndefined();                          // 未勾选的域整域不碰
    expect(phone2.webdav()).toBeNull();
  });

  it('没有需要写入的内容：不算失败，也不需要重载', async () => {
    const { text } = await exportFromPc();
    const phone = await becomePhone();
    await phone.sync.apply(await phone.sync.planImport(text, { strategy: 'fill' }));
    const again = await phone.sync.planImport(text, { strategy: 'fill' });
    expect(again.total.applied + again.total.overwritten).toBe(0);
    expect(await phone.sync.apply(again)).toEqual({ written: 0, failed: [], credentials: [], webdav: false, reloadNeeded: false });
  });

  it('settings 域写入失败：不写回凭据（两边保持一致），其他域与 WebDAV 配置照常写入，失败单独列出', async () => {
    const { text } = await exportFromPc();
    const phone = await becomePhone();
    const plan = await phone.sync.planImport(text, { strategy: 'fill' });
    const base = defaultConfigSyncPorts();
    const broken = createConfigSync({
      ...base,
      writeRows: async (domainId, rows) => {
        if (domainId === 'settings') throw new Error('模拟：settings 事务中止');
        await base.writeRows(domainId, rows);
      },
      readWebdav: () => Promise.resolve(null),
      writeWebdav: () => Promise.resolve(),
    });
    const result = await broken.apply(plan);
    expect(result.failed).toEqual([{ domain: 'settings', error: '模拟：settings 事务中止' }]);
    expect(result.credentials).toEqual([]);
    expect(result.written).toBe(4);                                                        // econ-config 2 + watch-targets 1 + webdav 1
    expect(result.webdav).toBe(true);
    expect(await DB.get('econ_config', 'main')).toEqual({ id: 'main', kind: 'config', salary: 1000 });
    expect(await DB.get('settings', 'xanYellow')).toBeUndefined();                          // 单域单事务：settings 整域没落
  });

  it('凭据写回失败：不抛到外面，失败单独列出来；已落库的域算数，并标记需要重载（可能已写进去一部分）', async () => {
    const { text } = await exportFromPc();
    const phone = await becomePhone();
    const plan = await phone.sync.planImport(text, { strategy: 'fill' });
    const base = defaultConfigSyncPorts();
    const broken = createConfigSync({
      ...base,
      writeCredentials: () => Promise.reject(new Error('模拟：凭据存储写入被拒')),
    });
    const result = await broken.apply(plan);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].domain).toBe('credentials');
    expect(result.failed[0].error).toContain('模拟：凭据存储写入被拒');
    expect(result.credentials).toEqual([]);
    expect(result.written).toBeGreaterThan(0);
    expect(result.reloadNeeded).toBe(true);
    expect(await DB.get('econ_config', 'main')).toEqual({ id: 'main', kind: 'config', salary: 1000 });      // 各域照常落库
  });

  it('不是配置文本 / 拿备份文件来导入：原样抛 ConfigTextError，由界面按文案提示', async () => {
    const phone = await becomePhone();
    const strategy: ImportStrategy = 'fill';
    await expect(phone.sync.planImport('hello world', { strategy })).rejects.toThrow(ConfigTextError);
    const backupFile = JSON.stringify({ format: 'torn-workbench-backup', containerVer: 1, domain: 'settings', domainVer: 1, shard: { type: 'all', count: 0 }, rows: [] });
    await expect(phone.sync.planImport(backupFile, { strategy })).rejects.toThrow('不是本工具的配置包');
    await expect(phone.sync.planImportFile(new Blob([strToU8('{ "format": "torn-workbench-config"')]), { strategy })).rejects.toThrow(ConfigTextError);
  });

  it('凭据镜像键与 lib/app/credentialsBackup.ts 的 CRED_KEYS 逐字一致（两处各写一份，靠这条对账）', () => {
    expect(CONFIG_CRED_KEYS).toEqual(CRED_KEYS);
  });

  it('响应式 Proxy 行落库前被净化（预览数据存在 ref 里整棵是 Proxy，structured clone 不收；真实浏览器实测踩过）', async () => {
    await DB.init();
    await DB.clearAll();
    const reactiveRows = reactive<BackupRow[]>([
      { key: 'xanRed', value: 20 },
      { key: 'training:params', value: { gymId: 1 } },
    ]);
    await writeDomainRows('settings', reactiveRows);
    const back = await DB.getAll<{ key: string; value: unknown }>('settings');
    expect([...back].sort((a, b) => (a.key < b.key ? -1 : 1))).toEqual([
      { key: 'training:params', value: { gymId: 1 } }, { key: 'xanRed', value: 20 },
    ]);
  });
});
