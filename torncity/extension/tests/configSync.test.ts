// 配置同步 · 纯函数断言（lib/core/configSync/model.ts；需求 docs/common/配置同步-需求文档.md §10-P0）
// 末尾的「settings 键登记」扫描：源码里出现未登记的 settings 键即失败，登记了源码里已不存在的键也失败（需求 §2.1）。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync, strToU8 } from 'fflate';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getDomain, type BackupRow } from '../lib/core/backup/registry';
import {
  CONFIG_CONTAINER_VER, CONFIG_CRED_KEYS, CONFIG_DOMAIN_IDS, CONFIG_GZIP_MAX_BYTES, CONFIG_JSON_MAX_BYTES, CONFIG_PREFIX, CONFIG_SUPPORTED_VERS, CONFIG_WEBDAV_FIELDS, CONFIG_WEBDAV_VER, SETTINGS_KEYS,
  WATCH_TARGET_CONFIG_FIELDS, WATCH_TARGET_TRANSIENT_RESET, ConfigTextError, buildConfigPackage, classifySettingKey,
  cleanConfigRows, configWriteCount, decodeConfig, decodeConfigBytes, describeCredentials, encodeConfig, isSettingsKeySynced,
  isVersionNewer, planConfigImport, validateConfigPackage, webdavRowOf,
  type ConfigImportPlan, type ConfigPackage, type PlanConfigImportInput,
} from '../lib/core/configSync/model';
import { must } from './must';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const setting = (key: string, value: unknown): BackupRow => ({ key, value });
const webdavRow = { url: 'https://dav.example.com/dav/', username: 'user', password: 'PASS-PC', dir: 'TornWorkbench', enabled: true };

const pcRows = {
  settings: [
    setting('xanRed', 20), setting('xanYellow', 10), setting('training:params', { gymId: 1 }),
    setting('cred.tornKey', 'KEY-PC'), setting('cred.ffKey', ''), setting('cred.oracleToken', 'orc_TOKEN_0123456789abcdefghijklmn'),
    setting('cred.w3bKey', ''),
    setting('staffing.10.5', [1, 2]), setting('travel.planMode', 'single'),
    // 以下都不该进包
    setting('backup.watermarks', { 'company-finance': {} }), setting('watch.stats', { hits: 3 }), setting('training:focus', 'str'),
    setting('tornSite.dmBridge', true), setting('econ:lastSync', 123), setting('headhunt.conditions.shared', { a: 1 }),
    setting('headhunt.hits', [1, 2]), setting('someFutureKey', 1),
  ],
  'economy-config': [{ id: 'main', salary: 1000 }, { id: 'm1', kind: 'manual', label: '房租', amount: -500 }],
  'watch-targets': [{
    xid: 1, name: '玩家一', level: 99, note: '', enabled: true, intervalOverride: null, rules: { bounty: true }, notify: 'inherit', addedAt: 1,
    snapshot: { online: true }, lastPollAt: 5, lastSlowAt: 6, failCount: 2, lastError: 'x',
  }],
  webdav: [webdavRow],
  // 锁定物品域：格式测试只验「域在包里、顺序对」，行内容由 locked.model / locked.store 的用例覆盖
  'locked-items': [],
};
const pcPackage = buildConfigPackage({ appVersion: '0.16.1', exportedBy: 'extension', rows: pcRows, now: NOW });
const NO_CREDS = { torn: '', ff: '', oracle: '', w3b: '' };

function planOf(pkg: ConfigPackage, overrides: Partial<PlanConfigImportInput> = {}): ConfigImportPlan {
  return planConfigImport({ pkg, localRows: {}, localCredentials: NO_CREDS, strategy: 'fill', now: NOW, ...overrides });
}
function block(pkg: ConfigPackage, domain: string) {
  return must(pkg.domains.find((d) => d.domain === domain), `包里找不到域 ${domain}`);
}
function expectConfigError(fn: () => unknown, code: string, partOfMessage: string): void {
  let caught: unknown;
  try { fn(); } catch (e) { caught = e; }
  expect(caught, '应当抛出 ConfigTextError').toBeInstanceOf(ConfigTextError);
  const err = caught as ConfigTextError;
  expect(err.code).toBe(code);
  expect(err.message).toContain(partOfMessage);
}

describe('配置包格式（需求 §4.1）', () => {
  it('自描述文件头 + 一包多域；域顺序固定为 5 个配置域（economy-manual 已并入 economy-config，2026-12-09 增锁定物品），registry 域 domainVer 取自备份注册表、webdav 独立记版', () => {
    expect(pcPackage.format).toBe('torn-workbench-config');
    expect(pcPackage.containerVer).toBe(CONFIG_CONTAINER_VER);
    expect(CONFIG_SUPPORTED_VERS).toEqual([CONFIG_CONTAINER_VER]);
    expect(pcPackage.appVersion).toBe('0.16.1');
    expect(pcPackage.createdAt).toBe(NOW);
    expect(pcPackage.exportedBy).toBe('extension');
    expect(pcPackage.domains.map((d) => d.domain)).toEqual([...CONFIG_DOMAIN_IDS]);
    for (const d of pcPackage.domains) {
      expect(d.domainVer).toBe(d.domain === 'webdav' ? CONFIG_WEBDAV_VER : must(getDomain(d.domain)).version);
      expect(d.shard).toEqual({ type: 'all', count: d.rows.length });
    }
  });

  it('没给的域不带进包；逐域勾选（需求 §5.2）在应用层裁剪 rows，这里只认给到的', () => {
    const partial = buildConfigPackage({ appVersion: '0.16.1', exportedBy: 'pwa', rows: { 'economy-config': [{ id: 'main' }] }, now: NOW });
    expect(partial.domains.map((d) => d.domain)).toEqual(['economy-config']);
    expect(partial.exportedBy).toBe('pwa');
  });

  it('registry 型配置域必须已在备份注册表登记；webdav 是唯一例外（存在 chrome.storage.local，不在注册表）', () => {
    for (const id of CONFIG_DOMAIN_IDS) {
      if (id === 'webdav') { expect(getDomain(id)).toBeUndefined(); continue; }
      expect(getDomain(id), `备份注册表缺少 ${id}`).toBeDefined();
    }
  });
});

describe('settings 键过滤（需求 §2.1）', () => {
  it('导出只带登记为同步的键：运行状态、备份自身状态、扩展专属开关、界面记忆、未登记键一律不进包', () => {
    const keys = block(pcPackage, 'settings').rows.map((r) => r.key);
    expect(keys).toEqual(['xanRed', 'xanYellow', 'training:params', 'cred.tornKey', 'cred.ffKey', 'cred.oracleToken', 'cred.w3bKey', 'staffing.10.5', 'travel.planMode']);
  });

  it('键分类：逐个登记的键 + 键族（staffing / travel / cred 同步，backup / headhunt 不同步），未登记为 null', () => {
    expect(classifySettingKey('xanRed')).toBe('sync');
    expect(classifySettingKey('watch.stats')).toBe('local');
    expect(classifySettingKey('staffing.39.10')).toBe('sync');
    expect(classifySettingKey('travel.overrides')).toBe('sync');
    expect(classifySettingKey('cred.tornKey')).toBe('sync');
    expect(classifySettingKey('backup.autoEnabled')).toBe('local');
    expect(classifySettingKey('headhunt.conditions.company')).toBe('local');
    expect(classifySettingKey('whatever.new')).toBeNull();
    expect(isSettingsKeySynced('headhunt.hits')).toBe(false);
  });

  it('不带凭据（D10 给通道 C 用）：只去掉 cred.*，其余不动', () => {
    const rows = cleanConfigRows('settings', pcRows.settings, { includeCredentials: false });
    expect(rows.some((r) => String(r.key).startsWith('cred.'))).toBe(false);
    expect(rows.map((r) => r.key)).toEqual(['xanRed', 'xanYellow', 'training:params', 'staffing.10.5', 'travel.planMode']);
  });

  it('凭据键与 lib/app/credentialsBackup.ts 的镜像键逐字一致', () => {
    expect(CONFIG_CRED_KEYS).toEqual({ torn: 'cred.tornKey', ff: 'cred.ffKey', oracle: 'cred.oracleToken', w3b: 'cred.w3bKey' });
  });
});

describe('监视目标行（需求 §4.1）', () => {
  it('导出只留配置字段：对端的快照 / 轮询时间 / 失败计数不进包', () => {
    const [row] = block(pcPackage, 'watch-targets').rows;
    expect(Object.keys(must(row)).sort()).toEqual([...WATCH_TARGET_CONFIG_FIELDS].sort());
    expect(row.snapshot).toBeUndefined();
  });

  it('落库前补上复位后的瞬态字段：包里混进运行态（手改 / 旧版本导出）也被清成「首拍只作基线」的形态', () => {
    const dirty = [{ xid: 7, name: 'x', enabled: true, snapshot: { online: true }, lastPollAt: 9, failCount: 4, lastError: 'boom' }];
    const [row] = cleanConfigRows('watch-targets', dirty, { forImport: true });
    const transients = Object.fromEntries(Object.keys(WATCH_TARGET_TRANSIENT_RESET).map((field) => [field, row[field]]));
    expect(transients).toEqual({ ...WATCH_TARGET_TRANSIENT_RESET });
    // 不带 forImport（= 进包）时同样把运行态剔掉
    expect(Object.keys(must(cleanConfigRows('watch-targets', dirty)[0])).sort()).toEqual(['enabled', 'name', 'xid']);
  });
});

describe('编码 / 解码（需求 §4.2 / §4.3）', () => {
  it('粘贴通道：gzip(JSON) → base64url → TCMCFG1. 前缀，纯 ASCII，往返无损（含中文）', () => {
    const text = encodeConfig(pcPackage);
    expect(text.startsWith(CONFIG_PREFIX)).toBe(true);
    expect(/^[\x21-\x7e]+$/.test(text)).toBe(true);
    expect(decodeConfig(text)).toEqual(pcPackage);
    expect(text).not.toContain('玩家一');            // 压缩 + 编码后不是明文
    expect(text.length).toBeLessThan(JSON.stringify(pcPackage).length);
  });

  it('粘贴通道容错：裸 JSON、不带前缀的 base64url、中间混入换行与空白都能解', () => {
    const json = JSON.stringify(pcPackage);
    expect(decodeConfig(json)).toEqual(pcPackage);
    expect(decodeConfig(`  ${json}\n`)).toEqual(pcPackage);
    const body = encodeConfig(pcPackage).slice(CONFIG_PREFIX.length);
    expect(decodeConfig(body)).toEqual(pcPackage);
    expect(decodeConfig(`${CONFIG_PREFIX}${body.slice(0, 40)}\n${body.slice(40)}`)).toEqual(pcPackage);
  });

  it('文件通道：以首字节判定 gzip（1f 8b）还是 UTF-8 的 JSON', () => {
    expect(decodeConfigBytes(gzipSync(strToU8(JSON.stringify(pcPackage))))).toEqual(pcPackage);
    expect(decodeConfigBytes(strToU8(JSON.stringify(pcPackage)))).toEqual(pcPackage);
  });

  it('不是配置文本 / 内容损坏 / 版本较新 / 结构不对：各给一个明确的错误码与文案', () => {
    expectConfigError(() => decodeConfig('hello world'), 'not-config', '不是配置文本');
    expectConfigError(() => decodeConfig('不是配置'), 'not-config', '不是配置文本');
    expectConfigError(() => decodeConfig('{"format":"torn-workbench-backup"}'), 'not-config', '不是本工具的配置包');
    expectConfigError(() => decodeConfig('{"format":'), 'corrupt', 'JSON');
    // 被聊天软件截断：gzip 解不开
    const truncated = encodeConfig(pcPackage).slice(0, 60);
    expectConfigError(() => decodeConfig(truncated), 'corrupt', '截断');
    const newer = JSON.stringify({ ...pcPackage, containerVer: 99 });
    expectConfigError(() => decodeConfig(newer), 'unsupported', '更新的版本');
    expectConfigError(() => decodeConfig(JSON.stringify({ ...pcPackage, domains: 'x' })), 'invalid', 'domains');
    expectConfigError(() => validateConfigPackage(null), 'invalid', 'JSON 对象');
    expectConfigError(() => validateConfigPackage({ format: 'torn-workbench-config', containerVer: 1, domains: [{ domain: 1 }] }), 'invalid', '非法的域');
  });

  it('解出来的包里：不是对象的行被丢弃，exportedBy 只认两个值', () => {
    const pkg = validateConfigPackage({
      format: 'torn-workbench-config', containerVer: 1, appVersion: 1, createdAt: '5', exportedBy: 'whoever',
      domains: [{ domain: 'settings', domainVer: 1, rows: [null, 3, { key: 'xanRed', value: 1 }] }],
    });
    expect(pkg.appVersion).toBe('1');
    expect(pkg.createdAt).toBe(5);
    expect(pkg.exportedBy).toBe('extension');
    expect(block(pkg, 'settings').rows).toEqual([{ key: 'xanRed', value: 1 }]);
  });
});

describe('版本比较（需求 §5.1）', () => {
  it('按数字段逐段比，不按字符串比；dev / 解析不出的不参与比较', () => {
    expect(isVersionNewer('0.17.0', '0.16.1')).toBe(true);
    expect(isVersionNewer('0.16.10', '0.16.9')).toBe(true);
    expect(isVersionNewer('1.0', '0.99.99')).toBe(true);
    expect(isVersionNewer('0.16.1', '0.16.1')).toBe(false);
    expect(isVersionNewer('0.16.0', '0.16.1')).toBe(false);
    expect(isVersionNewer('0.16', '0.16.0')).toBe(false);
    expect(isVersionNewer('dev', '0.16.1')).toBe(false);
    expect(isVersionNewer('0.99.0', 'dev')).toBe(false);
  });
});

describe('导入计划 · 补缺（需求 §5.3）', () => {
  it('空设备：全部写入；凭据按「新增」处理并带出要写回的值；包里的空凭据跳过；WebDAV 配置同批写入', () => {
    const plan = planOf(pcPackage);
    expect(plan.strategy).toBe('fill');
    expect(plan.total).toEqual({ applied: 11, overwritten: 0, skipped: 2, unknown: 0, notSelected: 0 });
    expect(configWriteCount(plan)).toBe(11);
    expect(plan.credentials).toEqual({ torn: 'new', ff: 'none', oracle: 'new', w3b: 'none' });
    expect(plan.credentialWrites).toEqual({ torn: 'KEY-PC', oracle: 'orc_TOKEN_0123456789abcdefghijklmn' });
    expect(describeCredentials(plan.credentials)).toBe('Torn API key（新增）、飞花 token（新增）（FF Scouter key 无、weav3r key 无）');
    const webdav = must(plan.domains.find((d) => d.domain === 'webdav'));
    expect(webdav.status).toBe('ok');
    expect(webdav.applied).toBe(1);
    expect(webdav.toWrite).toEqual([webdavRow]);
    expect(plan.notices).toEqual([]);
    expect(plan.fromNewerApp).toBe(false);
    expect(plan.stale).toBe(false);
  });

  it('本机已有的键一律不动（哪怕值不同）；相同的值计为跳过，不重复写', () => {
    const plan = planOf(pcPackage, { localRows: { settings: [setting('xanRed', 99), setting('xanYellow', 10)] } });
    const settings = must(plan.domains.find((d) => d.domain === 'settings'));
    expect(settings.applied).toBe(5);          // training:params、tornKey、oracleToken、staffing、planMode
    expect(settings.skipped).toBe(4);          // xanRed（已有且不同）、xanYellow（相同）、ffKey（空）、w3bKey（空）
    expect(settings.toWrite.map((r) => r.key)).toEqual(['training:params', 'cred.tornKey', 'cred.oracleToken', 'staffing.10.5', 'travel.planMode']);
    expect(settings.changes).toEqual([]);
  });

  it('空凭据不清空本机已有值（§2.2）：包里 ffKey 为空、本机有独立 FF key → 跳过；与本机相同的凭据记为「same」', () => {
    const plan = planOf(pcPackage, { localCredentials: { torn: 'KEY-PC', ff: 'FF-MINE', oracle: '', w3b: '' } });
    expect(plan.credentials).toEqual({ torn: 'same', ff: 'none', oracle: 'new', w3b: 'none' });
    expect(plan.credentialWrites).toEqual({ oracle: 'orc_TOKEN_0123456789abcdefghijklmn' });
  });

  it('本机已有不同的 key：凭据随包走（用户 2026-12-06 定），补缺也换成本包的，不提醒、不算跳过', () => {
    const plan = planOf(pcPackage, { localCredentials: { torn: 'KEY-MINE', ff: '', oracle: '', w3b: '' } });
    expect(plan.credentials.torn).toBe('change');
    expect(plan.credentials.oracle).toBe('new');
    expect(plan.credentialWrites).toEqual({ torn: 'KEY-PC', oracle: 'orc_TOKEN_0123456789abcdefghijklmn' });
    const settings = must(plan.domains.find((d) => d.domain === 'settings'));
    expect(settings.overwritten).toBe(1);      // cred.tornKey 被换成本包的
    expect(plan.notices).toEqual([]);
  });

  it('镜像写出的空串行不等于「本机已有」：以凭据存储的现值为准，本机没有就补', () => {
    const plan = planOf(pcPackage, { localRows: { settings: [setting('cred.tornKey', ''), setting('cred.oracleToken', '')] } });
    expect(plan.credentials.torn).toBe('new');
    expect(plan.credentials.oracle).toBe('new');
  });

  it('包里混进不同步键（手改 / 旧版本导出）不落库，计为跳过', () => {
    const handMade: ConfigPackage = {
      ...pcPackage,
      domains: pcPackage.domains.map((d) => (d.domain === 'settings'
        ? { ...d, rows: [...d.rows, setting('tornSite.dmBridge', true), setting('backup.lastError', 'x'), { key: '', value: 1 }] }
        : d)),
    };
    const settings = must(planOf(handMade).domains.find((d) => d.domain === 'settings'));
    expect(settings.toWrite.some((r) => ['tornSite.dmBridge', 'backup.lastError', ''].includes(String(r.key)))).toBe(false);
    expect(settings.skipped).toBe(5);          // 空的 ffKey/w3bKey + 3 条被整理掉的行
  });
});

describe('导入计划 · 覆盖（需求 §5.2 / §5.3）', () => {
  const phoneRows = {
    settings: [setting('xanRed', 99), setting('xanYellow', 10), setting('phoneOnly', 'keep-me'), setting('cred.tornKey', 'KEY-PHONE')],
    'economy-config': [{ id: 'main', salary: 1 }],
    'watch-targets': [
      { xid: 1, name: '旧名字', enabled: false, snapshot: null, lastPollAt: 0, lastSlowAt: 0, failCount: 0, lastError: null },
      { xid: 2, name: '本机独有', enabled: true },
    ],
  };
  const phoneCreds = { torn: 'KEY-PHONE', ff: '', oracle: '', w3b: '' };
  const overwrite = (overrides: Partial<PlanConfigImportInput> = {}) =>
    planOf(pcPackage, { strategy: 'overwrite', localRows: phoneRows, localCredentials: phoneCreds, ...overrides });

  it('默认只覆盖 settings：其余域（含 WebDAV）整域不碰（计为未勾选）', () => {
    const plan = overwrite();
    const settings = must(plan.domains.find((d) => d.domain === 'settings'));
    expect(settings.status).toBe('ok');
    expect(settings.overwritten).toBe(2);      // xanRed 99→20、cred.tornKey 换成 PC 的
    expect(settings.applied).toBe(4);          // training:params、oracleToken、staffing、planMode
    expect(settings.skipped).toBe(3);          // xanYellow 相同、ffKey/w3bKey 空
    expect(plan.total).toEqual({ applied: 4, overwritten: 2, skipped: 3, unknown: 0, notSelected: 4 });   // econ-config 2 + watch 1 + webdav 1
    for (const id of ['economy-config', 'watch-targets', 'webdav']) {
      expect(must(plan.domains.find((d) => d.domain === id)).status).toBe('not-selected');
    }
    expect(plan.credentials).toEqual({ torn: 'change', ff: 'none', oracle: 'new', w3b: 'none' });
    expect(describeCredentials(plan.credentials)).toBe('Torn API key（将变更）、飞花 token（新增）（FF Scouter key 无、weav3r key 无）');
  });

  it('逐键差异表：旧值 → 新值；凭据只标将变更、不显示值；本机独有的行不出现在计划里（不整表清空）', () => {
    const settings = must(overwrite().domains.find((d) => d.domain === 'settings'));
    // 顺序跟包里的行序：xanRed、xanYellow、training:params、cred.tornKey、cred.ffKey、cred.oracleToken、staffing、travel
    expect(settings.changes.map((c) => [c.kind, c.key, c.secret])).toEqual([
      ['change', 'xanRed', false], ['add', 'training:params', false], ['change', 'cred.tornKey', true],
      ['add', 'cred.oracleToken', true], ['add', 'staffing.10.5', false], ['add', 'travel.planMode', false],
    ]);
    expect(settings.changes[0]?.before).toBe('99');
    expect(settings.changes[0]?.after).toBe('20');
    expect(JSON.stringify(settings.changes)).not.toContain('KEY-');     // 凭据值不出现在预览数据里
    expect(settings.toWrite.map((r) => r.key)).not.toContain('phoneOnly');
  });

  it('勾选全部域：监视目标按 xid 覆盖并复位瞬态字段、列出变更字段；本机独有的目标保留；WebDAV 配置按凭据口径覆盖（差异只标字段不显值）', () => {
    const plan = overwrite({ selectedDomains: [...CONFIG_DOMAIN_IDS], localWebdav: { url: 'https://dav.old.example/dav/', username: 'old', password: 'OLD', dir: 'TornWorkbench', enabled: false } });
    const watch = must(plan.domains.find((d) => d.domain === 'watch-targets'));
    expect(watch.overwritten).toBe(1);
    expect(must(watch.toWrite[0]).snapshot).toBeNull();
    expect(watch.toWrite.map((r) => r.xid)).toEqual([1]);
    expect(watch.changes[0]).toMatchObject({
      kind: 'change', key: '1', secret: false,
      fields: ['name', 'level', 'note', 'enabled', 'intervalOverride', 'rules', 'notify', 'addedAt'],
    });
    const econ = must(plan.domains.find((d) => d.domain === 'economy-config'));
    expect(econ.changes[0]).toMatchObject({ kind: 'change', key: 'main', fields: ['salary'] });
    expect(econ.changes[0]?.before).toBe('{"id":"main","salary":1}');
    expect(econ.changes[0]?.after).toBe('{"id":"main","salary":1000}');
    const webdav = must(plan.domains.find((d) => d.domain === 'webdav'));
    expect(webdav.overwritten).toBe(1);
    expect(webdav.changes[0]).toMatchObject({ kind: 'change', key: 'webdav', secret: true });
    expect(JSON.stringify(webdav.changes)).not.toContain('PASS-PC');   // WebDAV 密码不进预览数据
    expect(webdav.changes[0]?.fields).toEqual(['url', 'username', 'password', 'enabled']);
  });

  it('覆盖模式下与包相同的值不重复写', () => {
    const same = pcRows.settings.filter((r) => ['xanRed', 'xanYellow'].includes(String(r.key)));
    const settings = must(overwrite({ localRows: { settings: same }, localCredentials: NO_CREDS }).domains.find((d) => d.domain === 'settings'));
    expect(settings.overwritten).toBe(0);
    expect(settings.skipped).toBe(4);          // xanRed、xanYellow 相同 + ffKey/w3bKey 空
  });
});

describe('版本校验与提醒（需求 §5.1 / §5.4）', () => {
  it('本机不认识的域整域跳过、按行计入「无法识别」，其余域照常', () => {
    const pkg: ConfigPackage = {
      ...pcPackage,
      domains: [...pcPackage.domains, { domain: 'future-domain', domainVer: 1, shard: { type: 'all', count: 2 }, rows: [{ id: 1 }, { id: 2 }] }],
    };
    const plan = planOf(pkg);
    expect(must(plan.domains.find((d) => d.domain === 'future-domain')).status).toBe('unknown');
    expect(plan.total.unknown).toBe(2);
    expect(plan.total.applied).toBe(11);
  });

  it('域版本比本机新：整域跳过', () => {
    const newer = { ...pcPackage, domains: pcPackage.domains.map((d) => (d.domain === 'watch-targets' ? { ...d, domainVer: 99 } : d)) };
    const plan = planOf(newer);
    expect(must(plan.domains.find((d) => d.domain === 'watch-targets')).status).toBe('newer');
    expect(plan.total.unknown).toBe(1);
    expect(plan.total.applied).toBe(10);
  });

  it('包来自更新的应用版本：标记 + 提醒（界面据此要求二次确认）；同版或更旧不提醒', () => {
    const newer = planOf({ ...pcPackage, appVersion: '0.17.0' }, { localAppVersion: '0.16.1' });
    expect(newer.fromNewerApp).toBe(true);
    expect(newer.notices).toEqual(['配置包来自更新的版本（v0.17.0），可能出现本机不认识的键']);
    expect(planOf(pcPackage, { localAppVersion: '0.16.1' }).fromNewerApp).toBe(false);
    expect(planOf({ ...pcPackage, appVersion: '0.15.0' }, { localAppVersion: '0.16.1' }).fromNewerApp).toBe(false);
  });

  it('包导出超过 24 小时：标记 + 提醒导出于几天前', () => {
    const plan = planOf({ ...pcPackage, createdAt: NOW - 3 * 86_400_000 - 1000 });
    expect(plan.stale).toBe(true);
    expect(plan.notices).toEqual(['此包导出于 3 天前：包越旧，覆盖时回滚掉的东西越多']);
    expect(planOf({ ...pcPackage, createdAt: NOW - 3_600_000 }).stale).toBe(false);
  });

  it('陈旧包（fill）不覆盖本机已有凭据：改值 24h+ 可能已失效，不能换坏现役 key；显式覆盖不受保护', () => {
    const stalePkg = { ...pcPackage, createdAt: NOW - 3 * 86_400_000 - 1000 };
    const fill = planOf(stalePkg, { localCredentials: { torn: 'KEY-MINE', ff: '', oracle: '', w3b: '' } });
    expect(fill.credentials.torn).toBe('same');
    expect(fill.credentialWrites.torn).toBeUndefined();
    expect(fill.total.overwritten).toBe(0);
    expect(fill.notices.some((n) => n.includes('不覆盖本机已有凭据') && n.includes('Torn API key'))).toBe(true);

    const overwrite = planOf(stalePkg, { strategy: 'overwrite', localCredentials: { torn: 'KEY-MINE', ff: '', oracle: '', w3b: '' } });
    expect(overwrite.credentials.torn).toBe('change');
    expect(overwrite.credentialWrites.torn).toBe('KEY-PC');
  });
});

describe('导入加固（代码审核 2026-12-05）', () => {
  it('包里夹带别的已注册备份域（数据域）：整块不碰、计为无法识别——导入只认 3 个配置域（需求 §2.1 / D6）', () => {
    expect(getDomain('company-finance'), '前置：这是一个已注册的备份域，但不属于配置域').toBeTruthy();
    const pkg: ConfigPackage = {
      ...pcPackage,
      domains: [...pcPackage.domains, { domain: 'company-finance', domainVer: 2, shard: { type: 'all', count: 2 }, rows: [{ date: '2024-01-01' }, { date: '2024-01-02' }] }],
    };
    for (const strategy of ['fill', 'overwrite'] as const) {
      const plan = planOf(pkg, { strategy, selectedDomains: CONFIG_DOMAIN_IDS });
      const extra = must(plan.domains.find((d) => d.domain === 'company-finance'));
      expect(extra.status, strategy).toBe('unknown');
      expect(extra.toWrite, strategy).toEqual([]);
      expect(plan.total.unknown, strategy).toBe(2);
    }
    expect(planOf(pkg).total.applied).toBe(11);                      // 4 个配置域照常进计划
  });

  it('老包兼容：economy-manual 域块别名成 economy-config 导入（2026-12-06 合并，老包不丢手动科目）', () => {
    const legacy = {
      ...pcPackage,
      domains: pcPackage.domains.map((d) => (d.domain === 'economy-config' ? { ...d, domain: 'economy-manual', domainVer: 1 } : d)),
    };
    const pkg = validateConfigPackage(JSON.parse(JSON.stringify(legacy)));
    expect(pkg.domains.some((d) => d.domain === 'economy-manual')).toBe(false);   // 别名发生在 validate 层
    const plan = planConfigImport({ pkg, localRows: {}, localCredentials: NO_CREDS, strategy: 'fill', now: NOW });
    const econ = must(plan.domains.find((d) => d.domain === 'economy-config'));
    expect(econ.status).toBe('ok');
    expect(econ.applied).toBe(2);
  });

  it('解压炸弹：压缩输入很小、解出来是好几兆空白 → 拒绝，不进 JSON 解析（文件与粘贴两条通道）', () => {
    const bomb = gzipSync(strToU8(' '.repeat(8 * 1024 * 1024) + '{}'));
    expect(bomb.length).toBeLessThan(CONFIG_GZIP_MAX_BYTES);         // 输入没超限，拦它的只能是「解压后过大」
    expectConfigError(() => decodeConfigBytes(bomb), 'invalid', '配置内容过大');
    expectConfigError(() => decodeConfig(CONFIG_PREFIX + Buffer.from(bomb).toString('base64url')), 'invalid', '配置内容过大');
  });

  it('体积上限：gzip 输入超过 64 KB、纯 JSON 文件超过 2 MB → 解压 / 解析之前就拒绝', () => {
    const bigGzip = new Uint8Array(CONFIG_GZIP_MAX_BYTES + 1);       // 只是顶着 gzip 魔数的一大块零：根本不该去解
    bigGzip[0] = 0x1f;
    bigGzip[1] = 0x8b;
    expectConfigError(() => decodeConfigBytes(bigGzip), 'invalid', '配置内容过大');
    expectConfigError(() => decodeConfigBytes(new Uint8Array(CONFIG_JSON_MAX_BYTES + 1).fill(0x20)), 'invalid', '配置内容过大');
  });
});

describe('凭据文案（需求 §5.4）', () => {
  it('新增 / 将变更 / 与本机一致 / 包里没有，四种动作各有一句；不再出现会被读成「凭据不会导入」的「不含凭据」', () => {
    expect(describeCredentials({ torn: 'none', ff: 'none', oracle: 'none', w3b: 'none' })).toBe('包里不含凭据');
    expect(describeCredentials({ torn: 'same', ff: 'same', oracle: 'same', w3b: 'same' })).toBe('凭据与本机一致，无需写入');
    expect(describeCredentials({ torn: 'change', ff: 'new', oracle: 'none', w3b: 'none' })).toBe('Torn API key（将变更）、FF Scouter key（新增）（飞花 token 无、weav3r key 无）');
    expect(describeCredentials({ torn: 'change', ff: 'same', oracle: 'new', w3b: 'same' })).toBe('Torn API key（将变更）、FF Scouter key（与本机一致）、飞花 token（新增）、weav3r key（与本机一致）');
    // 包里没带的凭据（undefined）按「无」处理，不炸
    expect(describeCredentials({ torn: 'new', ff: 'same', oracle: 'none', w3b: 'none' })).toBe('Torn API key（新增）、FF Scouter key（与本机一致）（飞花 token 无、weav3r key 无）');
  });
});

describe('WebDAV 云备份配置（需求 §2.4；用户 2026-12-06 定：入包）', () => {
  it('导出整理：只留配置字段、url 为空的行丢弃；本机没配置 WebDAV 时不出域块；不带凭据时整域不进包', () => {
    expect(cleanConfigRows('webdav', [webdavRow, { url: '' }, { foo: 1 }])).toEqual([webdavRow]);
    expect(webdavRowOf({ ...webdavRow, junk: 'x' })).toEqual(webdavRow);
    expect(webdavRowOf({ url: '  ' })).toBeNull();
    const noWebdav = buildConfigPackage({ appVersion: '1', exportedBy: 'extension', rows: { settings: pcRows.settings }, now: NOW });
    expect(noWebdav.domains.some((d) => d.domain === 'webdav')).toBe(false);
    const stripped = buildConfigPackage({ appVersion: '1', exportedBy: 'extension', rows: pcRows, includeCredentials: false, now: NOW });
    expect(stripped.domains.some((d) => d.domain === 'webdav')).toBe(false);
    expect(Object.keys(must(block(pcPackage, 'webdav').rows[0])).sort()).toEqual([...CONFIG_WEBDAV_FIELDS].sort());
  });

  it('导入：本机没有 → 新增；与本机一致 → 跳过；不同 → 两种模式都换成本包的（凭据随包走）', () => {
    const fresh = planOf(pcPackage);
    expect(must(fresh.domains.find((d) => d.domain === 'webdav')).applied).toBe(1);

    const same = planOf(pcPackage, { localWebdav: webdavRow });
    const webdavSame = must(same.domains.find((d) => d.domain === 'webdav'));
    expect(webdavSame.applied + webdavSame.overwritten).toBe(0);
    expect(webdavSame.skipped).toBe(1);

    for (const strategy of ['fill', 'overwrite'] as const) {
      const plan = planOf(pcPackage, { strategy, selectedDomains: CONFIG_DOMAIN_IDS, localWebdav: { ...webdavRow, url: 'https://other.example/dav/' } });
      const webdav = must(plan.domains.find((d) => d.domain === 'webdav'));
      expect(webdav.overwritten, strategy).toBe(1);
      expect(webdav.toWrite[0]).toEqual(webdavRow);
    }
  });

  it('包里没有可用的 WebDAV 配置（空块 / url 为空）：不算写入', () => {
    const empty: ConfigPackage = { ...pcPackage, domains: pcPackage.domains.map((d) => (d.domain === 'webdav' ? { ...d, rows: [{ url: '' }] } : d)) };
    const plan = planOf(empty);
    const webdav = must(plan.domains.find((d) => d.domain === 'webdav'));
    expect(webdav.status).toBe('ok');
    expect(webdav.applied + webdav.overwritten).toBe(0);
    expect(webdav.skipped).toBe(1);
  });
});

// ── settings 键登记扫描（需求 §2.1：键分类必须有一张表，并且带测试） ──
// 扫描 lib/ views/ components/ entrypoints/ 里所有读写 settings 表的调用点，取出的键必须能在 classifySettingKey 里归类。
// 字符串字面量直接取；常量与箭头函数（const K = 'x' / const K = (s) => `x.${s}`）在本文件内解析；模板字面量取 ${ 之前的静态前缀。
// 键是运行时变量的调用点静态解析不出：只有下面登记过理由的文件允许，别处出现即失败。

const DYNAMIC_SITES_ALLOWED: Readonly<Record<string, string>> = {
  'lib/core/db.ts': 'getSetting / setSetting 自身：键是形参',
  'lib/stores/headhunt.ts': 'headhunt.* 的镜像回写与条件种子：键是循环变量，整族已登记为不同步',
};

const LITERAL = "('[^'\\n]*'|\"[^\"\\n]*\"|`(?:[^`\\\\]|\\\\.)*`)";
const IDENT = '[A-Za-z_$][\\w$]*';

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(ts|vue)$/.test(name)) yield full;
  }
}

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

/** 读一个实参：字符串 / 模板字面量原样返回；{ key: X 形态递归取 X；标识符与调用读到逗号或右括号为止 */
function readArg(src: string, start: number): { text: string; end: number } {
  let i = start;
  while (i < src.length && /[\s,]/.test(src[i])) i++;
  const quote = src[i];
  if (quote === "'" || quote === '"' || quote === '`') {
    const end = src.indexOf(quote, i + 1);
    return { text: src.slice(i, end + 1), end: end + 1 };
  }
  const objectKey = /^\{\s*key\s*:\s*/.exec(src.slice(i, i + 40));
  if (objectKey) return readArg(src, i + objectKey[0].length);
  let j = i;
  let depth = 0;
  while (j < src.length) {
    const c = src[j];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') {
      if (depth === 0) break;
      depth--;
    } else if ((c === ',' || c === '\n') && depth === 0) break;
    j++;
  }
  return { text: src.slice(i, j).trim(), end: j };
}

/** 跳过泛型实参（<T> / <{…}>）后停在左括号处 */
function afterGeneric(src: string, from: number): number {
  let i = from;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] === '<') {
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '<') depth++;
      else if (src[i] === '>' && src[i - 1] !== '=') {
        depth--;
        if (depth === 0) { i++; break; }
      }
    }
    while (i < src.length && /\s/.test(src[i])) i++;
  }
  return i;
}

/** 一个文件里的常量字面量：const K = 'x'、const K = (…) => `x`、const OBJ = { a: 'x' } as const（记成 OBJ.a） */
function literalsOf(src: string): Map<string, string> {
  const defs = new Map<string, string>();
  const plain = new RegExp(`const\\s+(${IDENT})\\s*=\\s*${LITERAL}\\s*[;,]`, 'g');
  const arrow = new RegExp(`const\\s+(${IDENT})\\s*=\\s*(?:\\([^)]*\\)|${IDENT})\\s*(?::\\s*[\\w.<>\\[\\] |]+)?\\s*=>\\s*${LITERAL}\\s*[;,]`, 'g');
  const objectConst = new RegExp(`const\\s+(${IDENT})\\s*=\\s*\\{([^}]*)\\}\\s*as\\s+const`, 'g');
  const member = new RegExp(`(?:^|,)\\s*(${IDENT})\\s*:\\s*${LITERAL}`, 'g');
  for (const m of src.matchAll(plain)) defs.set(m[1], m[2]);
  for (const m of src.matchAll(arrow)) defs.set(m[1], m[2]);
  for (const m of src.matchAll(objectConst)) {
    for (const p of m[2].matchAll(member)) defs.set(`${m[1]}.${p[1]}`, p[2]);
  }
  return defs;
}

/**
 * 全仓库的常量字面量，分两层：本文件的定义优先（局部变量常叫 key / k），本文件没有的才用跨文件汇总表
 * （export 出来的 DM_BRIDGE_KEY、CRED_KEYS.torn 等）。汇总表里同名不同值记为 null：无法确定是哪一个，按解析不出处理。
 */
function collectConstLiterals(sources: Map<string, string>): { global: Map<string, string | null>; perFile: Map<string, Map<string, string>> } {
  const global = new Map<string, string | null>();
  const perFile = new Map<string, Map<string, string>>();
  for (const [rel, src] of sources) {
    const local = literalsOf(src);
    perFile.set(rel, local);
    for (const [name, value] of local) {
      const prev = global.get(name);
      if (prev === undefined) global.set(name, value);
      else if (prev !== value) global.set(name, null);
    }
  }
  return { global, perFile };
}

/** 实参 → 键：字面量直接取；常量 / 对象成员（CRED_KEYS.torn）/ 返回模板的函数（K_COND(src)）查常量表 */
function resolveKey(arg: string, local: Map<string, string>, global: Map<string, string | null>): { key: string; dynamic: boolean } | null {
  const text = arg.trim();
  if (/^['"`]/.test(text)) return { key: text.slice(1, -1), dynamic: text.includes('${') };
  const call = new RegExp(`^(${IDENT})\\s*\\(`).exec(text);
  const name = call ? call[1] : text;
  if (!new RegExp(`^${IDENT}(?:\\.${IDENT})?$`).test(name)) return null;
  const def = local.has(name) ? local.get(name) : global.get(name);
  if (def === undefined || def === null) return null;
  return { key: def.slice(1, -1), dynamic: def.includes('${') };
}

function loadSources(): Map<string, string> {
  const sources = new Map<string, string>();
  for (const dir of ['lib', 'views', 'components', 'entrypoints']) {
    for (const file of walk(join(ROOT, dir))) sources.set(file.slice(ROOT.length + 1).replace(/\\/g, '/'), readFileSync(file, 'utf8'));
  }
  return sources;
}

function scanSources(sources: Map<string, string>): { unregistered: string[]; dynamic: string[]; found: Set<string> } {
  const { global, perFile } = collectConstLiterals(sources);
  const unregistered: string[] = [];
  const dynamic: string[] = [];
  const found = new Set<string>();
  for (const [rel, src] of sources) {
    const local = must(perFile.get(rel), `常量表缺少 ${rel}`);
    const sites: { line: number; arg: string }[] = [];
    for (const m of src.matchAll(/\b(?:getSetting|setSetting)\b/g)) {
      const i = afterGeneric(src, m.index + m[0].length);
      if (src[i] === '(') sites.push({ line: lineOf(src, m.index), arg: readArg(src, i + 1).text });
    }
    for (const m of src.matchAll(/\bDB\s*\.\s*(?:get|put|remove|getAll|getAllKeys|iterate|count|del)\b/g)) {
      const i = afterGeneric(src, m.index + m[0].length);
      if (src[i] !== '(') continue;
      const store = readArg(src, i + 1);
      if (!/^['"]settings['"]$/.test(store.text)) continue;
      sites.push({ line: lineOf(src, m.index), arg: readArg(src, store.end).text });
    }
    for (const site of sites) {
      const resolved = resolveKey(site.arg, local, global);
      if (!resolved) {
        if (!(rel in DYNAMIC_SITES_ALLOWED)) dynamic.push(`${rel}:${site.line} 实参 ${site.arg || '(空)'}`);
        continue;
      }
      const key = resolved.dynamic ? resolved.key.slice(0, resolved.key.indexOf('${')) : resolved.key;
      found.add(key);
      if (!classifySettingKey(key)) unregistered.push(`${rel}:${site.line} 键 ${key}`);
    }
  }
  return { unregistered, dynamic, found };
}

describe('settings 键登记扫描（需求 §2.1）', () => {
  it('源码里每个读写 settings 表的调用点，取出的键都已登记为同步 / 不同步', () => {
    const { unregistered, dynamic, found } = scanSources(loadSources());
    expect(found.size).toBeGreaterThan(10);     // 扫描本身失效（一个键都没扫到）时不许静默通过
    expect(unregistered, '出现了未登记的 settings 键：到 lib/core/configSync/model.ts 的 SETTINGS_KEYS / 键族里登记为 sync 或 local').toEqual([]);
    expect(dynamic, 'settings 键是运行时变量，扫描无法静态解析：给 DYNAMIC_SITES_ALLOWED 登记并写明理由').toEqual([]);
  });

  it('登记表里没有源码中已不存在的键（防僵尸条目）', () => {
    const { found } = scanSources(loadSources());
    const stale = Object.keys(SETTINGS_KEYS).filter((key) => !found.has(key));
    expect(stale, 'SETTINGS_KEYS 里有源码已不再读写的键').toEqual([]);
  });

  it('扫描确实抓得住（反例自测）：未登记的键、变量键各自报出文件与行号；常量 / 对象成员 / 返回模板的函数 / 泛型实参都认', () => {
    const fake = new Map([['lib/x/fake.ts', [
      "const K_NEW = 'brandNew.key';",
      'const K_TPL = (s: string) => `staffing.${s}.cap`;',
      "const K_OBJ = { a: 'xanRed' } as const;",
      'await getSetting(K_NEW, 0);',
      "await setSetting(K_TPL('10'), 1);",
      'await DB.put(\'settings\', { key: K_OBJ.a, value: 1 });',
      "await DB.get<{ key: string; value: number }>('settings', 'watch.stats');",
      'await setSetting(whatever, 1);',
      "await DB.put('finance_daily', { date: 'not-a-setting' });",
    ].join('\n')]]);
    const { unregistered, dynamic, found } = scanSources(fake);
    expect(unregistered).toEqual(['lib/x/fake.ts:4 键 brandNew.key']);
    expect(dynamic).toEqual(['lib/x/fake.ts:8 实参 whatever']);
    expect([...found].sort()).toEqual(['brandNew.key', 'staffing.', 'watch.stats', 'xanRed']);   // 非 settings 表的访问不计
  });
});
