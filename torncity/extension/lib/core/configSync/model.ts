// 配置同步 · 纯函数（Node 可测，禁 DOM/chrome/network）—— 需求 docs/common/配置同步-需求文档.md §2 / §4 / §5
// 把 5 个配置域打成一个可搬运的包（粘贴 / 文件 / 链接三条通道共用一种格式），并在导入前算出「将写入什么」。
// 编解码用 fflate（纯 JS），不依赖 CompressionStream：iOS 16.4 以下与 vitest 的 node 环境都不保证有（需求 §4.1）。
// 与备份模块的分工：备份 = 全量数据（防丢），配置同步 = 少量配置（跨设备起步）；两者共用域注册表，不另建一套序列化。
// 有环境副作用的编排（读库、剪贴板、落盘）在 core/configSync/io.ts 与 app/configSync.ts，这里只算不做。
import { gzipSync, gunzipSync, strFromU8, strToU8 } from 'fflate';
import { getDomain, type BackupRow } from '../backup/registry';

export const CONFIG_FORMAT = 'torn-workbench-config';
/** 本机写出的容器版本 */
export const CONFIG_CONTAINER_VER = 1;
/** 本机支持的容器版本集合（需求 §5.1：包的版本不在这里 → 拒绝导入；将来升版时与备份模块一样加迁移） */
export const CONFIG_SUPPORTED_VERS: readonly number[] = [CONFIG_CONTAINER_VER];
export const CONFIG_PREFIX = 'TCMCFG1.';
/** 粘贴通道的体积上限（编码后）：超过就不给「复制」，引导走文件通道（需求 §4.2） */
export const CONFIG_PASTE_LIMIT_BYTES = 30 * 1024;
/** 包的导出时间距今超过这个值，预览顶部提示「导出于 N 天前」（需求 §5.4） */
export const CONFIG_STALE_MS = 24 * 3600 * 1000;

/** 参与同步的配置域（需求 §2.1）；域 id 与备份注册表一致，本模块不新增域定义。
 *  economy-manual 已并入 economy-config（2026-12-06，DB v12），老包里的 economy-manual 块在
 *  validateConfigPackage 里别名成 economy-config 导入。
 *  'webdav' 是唯一的例外：WebDAV 云备份配置存在 chrome.storage.local（不在备份注册表里），
 *  用户 2026-12-06 定：导出并复制要含 WebDAV 配置——设置页里的配置一个不留。 */
export const CONFIG_DOMAIN_IDS = ['settings', 'economy-config', 'watch-targets', 'locked-items', 'webdav'] as const;
export type ConfigDomainId = (typeof CONFIG_DOMAIN_IDS)[number];
/** webdav 域块的版本（独立于备份注册表） */
export const CONFIG_WEBDAV_VER = 1;
/** webdav 域块的行字段：与 lib/core/backup/webdav.ts 的 WebdavConfig 一致 */
export const CONFIG_WEBDAV_FIELDS = ['url', 'username', 'password', 'dir', 'enabled'] as const;

export type ConfigExportedBy = 'extension' | 'pwa';
export type ImportStrategy = 'fill' | 'overwrite';
/** 覆盖模式默认只动 settings 域：覆盖会把整域回滚到对端状态，范围必须由用户圈定（需求 §5.2） */
export const DEFAULT_OVERWRITE_DOMAINS: readonly string[] = ['settings'];

/** 域的显示名（界面勾选与预览用）；与备份注册表同一份文案。'credentials' 不是域——是导入结果里「凭据写回失败」那一行；
 *  'webdav' 不在备份注册表里，标签单独给。 */
export function configDomainLabel(domainId: string): string {
  if (domainId === 'credentials') return '凭据';
  if (domainId === 'webdav') return 'WebDAV 云备份';
  return getDomain(domainId)?.label ?? domainId;
}

// ── settings 键分类（需求 §2.1） ──

/** sync = 进配置包；local = 留在本机（运行状态、扩展专属开关、界面记忆） */
export type SettingsSyncClass = 'sync' | 'local';

interface SettingsKeyFamily { prefix: string; cls: SettingsSyncClass; why: string; }

/** 键族：动态键（如 staffing.<类型>.<容量>）无法逐个登记，按前缀归类 */
const SETTINGS_KEY_FAMILIES: readonly SettingsKeyFamily[] = [
  { prefix: 'backup.', cls: 'local', why: '备份模块自身状态（水位线 / 轮次 / 上次备份时间）与设备级偏好' },
  { prefix: 'headhunt.', cls: 'local', why: '扫描运行状态与挖人条件：留在本机，不跨设备搬（用户 2026-12-05 定）' },
  { prefix: 'staffing.', cls: 'sync', why: '编制目标' },
  { prefix: 'travel.', cls: 'sync', why: '飞花偏好' },
  { prefix: 'cred.', cls: 'sync', why: '凭据镜像（cred.tornKey / cred.ffKey / cred.oracleToken / cred.w3bKey）' },
];

/**
 * 逐个登记的 settings 键。这张表就是「同步 / 不同步」的唯一口径：
 * tests/configSync.test.ts 会扫描源码里所有 settings 键——出现未登记的键即失败，登记了源码里已不存在的键也失败。
 */
export const SETTINGS_KEYS: Readonly<Record<string, SettingsSyncClass>> = {
  xanRed: 'sync',
  xanYellow: 'sync',
  displayTimezone: 'sync',              // 展示时区（IANA 名）：用户偏好，跨设备同步；只影响展示，不改归属日

  'watch.settings': 'sync',
  'watch.stats': 'local',                    // 侧栏徽标用的命中计数，每拍由本机重算
  'alarm.settings': 'sync',                  // 提醒闹钟设置（提前量/声音/自动停止；docs/common/提醒闹钟模块-调研与方案.md §5）
  'deals.settings': 'sync',                  // 扫货配置（docs/weav3r/需求文档-扫货.md F4/F5；随 settings 域走）
  'deals.stats': 'local',                    // 扫货状态行数据（配额/轮次/灯态）：每轮由本机重算
  'deals.runState': 'local',                 // 扫货运行态（暂停/启动）：本机操作，不跨设备搬（2026-12-19 D24）
  'bounty.config': 'sync',                   // 悬赏看板：过滤条件 + 预设（用户资产，跨设备同步；docs/悬赏/需求文档.md）
  'stocks.config': 'sync',                   // 股票：门槛 / 估值参数 / 预算 / 上次选股（用户资产，跨设备同步；docs/股票/技术文档.md §7.2）
  'training:params': 'sync',
  'training:focus': 'local',                 // 训练页当前聚焦的属性：界面记忆（需求 v0.4 补记）
  'training:lastGymId': 'local',
  'overview:cdCycle': 'local',               // 总仪表盘 CD 进度条的本周期观测峰值（D15 v0.23.22，max+last）：每台设备各观测各的
  'loghub:pokeAt': 'local',                  // 日志公共模块 poke 节流戳（D2）：本机导航节奏，不跨设备搬
  'loghub:pokePages': 'local',               // poke 日累计页数软预算计数：本机配额口径
  'factionWar.autoRefresh': 'sync',
  'factionWar.lastFactionId': 'local',
  'factionWar.topbarOpen': 'local',          // 手机档顶栏工具区展开（方案 A 摘要条折叠）：本机屏幅相关的 UI 偏好
  'tornSite.dmBridge': 'local',              // 依赖扩展内容脚本，PWA 没有这个能力
  'econ:coverage': 'sync',
  'econ:lastSync': 'local',                  // 只写不读的时间戳
  'industry.myTypeId': 'sync',
  'locked.trash': 'local',                   // 锁定物品回收站（手动删除后可恢复）：设备级操作产物，不跨设备搬
  'locked.lastScanAt': 'local',              // 最近一次「校验完成」的全量库存扫描时刻：本机观测状态，不跨设备搬
  'locked.legacyDone': 'local',              // 旧脚本 localStorage 数据只在本机导入一次：设备级迁移标记
};

/** 键的归类；未登记返回 null（导出时不带，扫描测试会报出来） */
export function classifySettingKey(key: string): SettingsSyncClass | null {
  const exact = SETTINGS_KEYS[key];
  if (exact) return exact;
  const family = SETTINGS_KEY_FAMILIES.find((f) => key.startsWith(f.prefix));
  return family ? family.cls : null;
}

export function isSettingsKeySynced(key: string): boolean {
  return classifySettingKey(key) === 'sync';
}

// ── 凭据（需求 §2.2） ──

/** settings 表里的凭据镜像键；与 lib/app/credentialsBackup.ts 的 CRED_KEYS 同值（tests/configSync.io.test.ts 对账） */
export const CONFIG_CRED_KEYS = { torn: 'cred.tornKey', ff: 'cred.ffKey', oracle: 'cred.oracleToken', w3b: 'cred.w3bKey' } as const;
export type ConfigCredentialName = keyof typeof CONFIG_CRED_KEYS;
export const CONFIG_CRED_NAMES: readonly ConfigCredentialName[] = ['torn', 'ff', 'oracle', 'w3b'];
export const CONFIG_CRED_LABELS: Readonly<Record<ConfigCredentialName, string>> = {
  torn: 'Torn API key', ff: 'FF Scouter key', oracle: '飞花 token', w3b: 'weav3r key',
};

/** 凭据导入动作（需求 §2.2，2026-12-06 修订）：same = 包与本机一致，无需写入 */
export type ConfigCredentialAction = 'none' | 'new' | 'change' | 'same';

function credentialNameOf(settingKey: string): ConfigCredentialName | null {
  return CONFIG_CRED_NAMES.find((name) => CONFIG_CRED_KEYS[name] === settingKey) ?? null;
}

// ── WebDAV 云备份配置（需求 §2.4；用户 2026-12-06 定：入包） ──

/** 把一行整理成 WebDAV 配置的固定字段形态（未知字段剔除，便于与 WebdavConfig 互转与比较） */
export function webdavRowOf(row: BackupRow): BackupRow | null {
  if (!isRecord(row)) return null;
  const out: BackupRow = {};
  for (const field of CONFIG_WEBDAV_FIELDS) {
    if (row[field] !== undefined) out[field] = row[field];
  }
  const url = typeof out.url === 'string' ? out.url.trim() : '';
  if (!url) return null;                                // url 为空 = 未配置，不进包
  out.url = url;
  return out;
}

// ── 监视目标行（需求 §4.1） ──

/** watch_target 行里属于「配置」的字段；其余都是运行态，导出时剔除 */
export const WATCH_TARGET_CONFIG_FIELDS = ['xid', 'name', 'level', 'note', 'enabled', 'intervalOverride', 'rules', 'notify', 'addedAt'] as const;
/**
 * 导入时复位的瞬态字段。监视的「首拍只作基线」依赖 snapshot 为空（lib/watch/diff.ts）：
 * 带入对端的过期快照，导入后第一拍就会拿真实状态去比对，命中规则就误报通知。
 */
export const WATCH_TARGET_TRANSIENT_RESET: Readonly<Record<string, unknown>> = {
  snapshot: null, lastPollAt: 0, lastSlowAt: 0, failCount: 0, lastError: null,
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasKey(row: Record<string, unknown>, keyPath: string): boolean {
  const key = row[keyPath];
  return key !== undefined && key !== null && key !== '';
}

/** 只取监视目标的配置字段（本机行带着运行态，比较时要先剥掉） */
function pickWatchTargetConfig(row: BackupRow): BackupRow {
  const config: BackupRow = {};
  for (const field of WATCH_TARGET_CONFIG_FIELDS) {
    if (field in row) config[field] = row[field];
  }
  return config;
}

export interface CleanConfigOptions {
  /** 凭据默认保留（D1）；导出给通道 C 时去掉（D10）。只对 settings 域有意义 */
  includeCredentials?: boolean;
  /**
   * 整理的用途。false = 进配置包：监视目标只带配置字段（瞬态字段剔除，需求 §4.1）；
   * true = 落库前：监视目标补上复位后的瞬态字段——写入是整行覆盖，不带这几项本机行会缺字段。
   */
  forImport?: boolean;
}

/** 把一个域的原始行整理成配置包 / 落库前的形态：settings 剔不同步键，watch_target 只留配置字段，
 *  webdav 只留配置字段且整行丢弃 url 为空的行（未配置） */
export function cleanConfigRows(domainId: string, rows: readonly BackupRow[], options: CleanConfigOptions = {}): BackupRow[] {
  const includeCredentials = options.includeCredentials ?? true;
  if (domainId === 'webdav') {
    if (!includeCredentials) return [];                 // WebDAV 配置含密码：按凭据口径处理（D10 通道 C 不带）
    const out: BackupRow[] = [];
    for (const row of rows) {
      const picked = webdavRowOf(row);
      if (picked) out.push(picked);
    }
    return out;
  }
  const meta = getDomain(domainId);
  if (!meta) return [];
  const out: BackupRow[] = [];
  for (const row of rows) {
    if (!isRecord(row) || !hasKey(row, meta.keyPath)) continue;           // 无主键行防御性丢弃（与备份导入同口径）
    if (domainId === 'settings') {
      const settingKey = String(row[meta.keyPath]);
      if (!isSettingsKeySynced(settingKey)) continue;
      if (!includeCredentials && settingKey.startsWith('cred.')) continue;
      out.push(row);
    } else if (domainId === 'watch-targets') {
      const config = pickWatchTargetConfig(row);
      out.push(options.forImport ? { ...config, ...WATCH_TARGET_TRANSIENT_RESET } : config);
    } else {
      out.push(row);
    }
  }
  return out;
}

// ── 配置包格式（需求 §4.1） ──

export interface ConfigDomainBlock {
  domain: string;
  domainVer: number;
  shard: { type: 'all'; count: number };
  rows: BackupRow[];
}

export interface ConfigPackage {
  format: typeof CONFIG_FORMAT;
  containerVer: number;
  appVersion: string;
  createdAt: number;
  /** 仅用于提示文案：包是从电脑扩展还是手机 PWA 导出的 */
  exportedBy: ConfigExportedBy;
  domains: ConfigDomainBlock[];
}

export interface BuildConfigInput {
  appVersion: string;
  exportedBy: ConfigExportedBy;
  /** 各配置域的原始行（IndexedDB 原样）；没给的域不带进包 */
  rows: Readonly<Partial<Record<ConfigDomainId, readonly BackupRow[]>>>;
  /** 凭据默认入包（D1）；通道 C 默认不带（D10） */
  includeCredentials?: boolean;
  now?: number;
}

export function buildConfigPackage(input: BuildConfigInput): ConfigPackage {
  const domains: ConfigDomainBlock[] = [];
  const includeCredentials = input.includeCredentials ?? true;
  for (const domainId of CONFIG_DOMAIN_IDS) {
    const source = input.rows[domainId];
    if (!source) continue;
    if (domainId === 'webdav') {
      if (!includeCredentials) continue;                // WebDAV 配置按凭据口径（§2.4）
      const rows = cleanConfigRows(domainId, source, { includeCredentials });
      if (!rows.length) continue;                       // 本机没配置 WebDAV：不出空块
      domains.push({ domain: domainId, domainVer: CONFIG_WEBDAV_VER, shard: { type: 'all', count: rows.length }, rows });
      continue;
    }
    const meta = getDomain(domainId);
    if (!meta) continue;
    const rows = cleanConfigRows(domainId, source, { includeCredentials });
    domains.push({ domain: domainId, domainVer: meta.version, shard: { type: 'all', count: rows.length }, rows });
  }
  return {
    format: CONFIG_FORMAT,
    containerVer: CONFIG_CONTAINER_VER,
    appVersion: input.appVersion,
    createdAt: input.now ?? Date.now(),
    exportedBy: input.exportedBy,
    domains,
  };
}

// ── 编解码（需求 §4.2 / §4.3） ──

export type ConfigTextErrorCode = 'not-config' | 'corrupt' | 'unsupported' | 'invalid';
export class ConfigTextError extends Error {
  constructor(message: string, readonly code: ConfigTextErrorCode) {
    super(message);
    this.name = 'ConfigTextError';
  }
}

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
/** 分段转换：String.fromCharCode(...bytes) 一次性铺开几万个参数会栈溢出 */
const B64_CHUNK = 0x8000;

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  let bin: string;
  try { bin = atob(b64); } catch { throw new ConfigTextError('不是配置文本（base64 解不开）', 'not-config'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 导入体积上限（防解压炸弹）：配置包正常只有几 KB。gzip 的最大膨胀比约 1000:1，
 *  所以先限「压缩输入」——64 KB 的 gzip 最坏也只解出 ~66 MB；再限解压后的正文。纯 JSON 文件没有膨胀问题，放宽到 2 MB。 */
export const CONFIG_GZIP_MAX_BYTES = 64 * 1024;
export const CONFIG_JSON_MAX_BYTES = 2 * 1024 * 1024;
export const CONFIG_PLAIN_MAX_BYTES = 4 * 1024 * 1024;

function tooBig(): ConfigTextError {
  return new ConfigTextError('配置内容过大，不是本工具导出的配置包', 'invalid');
}

function gunzip(bytes: Uint8Array): string {
  if (bytes.length > CONFIG_GZIP_MAX_BYTES) throw tooBig();
  let plain: Uint8Array;
  try {
    plain = gunzipSync(bytes);
  } catch {
    throw new ConfigTextError('配置内容不完整或已损坏（可能被聊天软件截断），请改用文件通道', 'corrupt');
  }
  if (plain.length > CONFIG_PLAIN_MAX_BYTES) throw tooBig();
  return strFromU8(plain);
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes.length > 1 && bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1;
}

function parsePackageJson(json: string): ConfigPackage {
  if (json.length > CONFIG_PLAIN_MAX_BYTES) throw tooBig();
  let obj: unknown;
  try { obj = JSON.parse(json); } catch { throw new ConfigTextError('配置内容不是合法的 JSON', 'corrupt'); }
  return validateConfigPackage(obj);
}

const NOT_CONFIG_TEXT = '不是配置文本（既不是 TCMCFG1. 开头，也不是 JSON）';

/** 粘贴通道的文本形态：gzip(JSON) → base64url → 前缀 TCMCFG1.（体积要塞得进一条聊天消息） */
export function encodeConfig(pkg: ConfigPackage): string {
  return CONFIG_PREFIX + bytesToBase64Url(gzipSync(strToU8(JSON.stringify(pkg))));
}

/**
 * 解码粘贴 / 手输的配置文本。三种都认：带前缀的、裸 JSON、不带前缀的 base64url（gzip）。
 * 内容不对一律抛 ConfigTextError，由界面按 message 提示。
 */
export function decodeConfig(text: string): ConfigPackage {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return parsePackageJson(trimmed);
  const prefixed = trimmed.startsWith(CONFIG_PREFIX);
  const body = (prefixed ? trimmed.slice(CONFIG_PREFIX.length) : trimmed).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw new ConfigTextError(NOT_CONFIG_TEXT, 'not-config');
  const bytes = base64UrlToBytes(body);
  // 本工具只产出 gzip 形态：带前缀却不是 gzip = 损坏；不带前缀也不是 gzip = 根本不是配置文本
  if (!isGzip(bytes)) {
    throw new ConfigTextError(prefixed ? '配置内容不完整或已损坏（可能被聊天软件截断），请改用文件通道' : NOT_CONFIG_TEXT, prefixed ? 'corrupt' : 'not-config');
  }
  return parsePackageJson(gunzip(bytes));
}

/** 解码文件通道读到的字节：以首字节判定 gzip（magic 1f 8b）还是 UTF-8 的 JSON（需求 §4.3）；两种都先卡体积上限 */
export function decodeConfigBytes(bytes: Uint8Array): ConfigPackage {
  if (isGzip(bytes)) return parsePackageJson(gunzip(bytes));
  if (bytes.length > CONFIG_JSON_MAX_BYTES) throw tooBig();
  return parsePackageJson(strFromU8(bytes));
}

export function validateConfigPackage(obj: unknown): ConfigPackage {
  const invalid = (reason: string): ConfigTextError => new ConfigTextError(`配置包格式不对：${reason}`, 'invalid');
  if (!isRecord(obj)) throw invalid('内容不是 JSON 对象');
  if (obj.format !== CONFIG_FORMAT) throw new ConfigTextError('不是本工具的配置包', 'not-config');
  const containerVer = Number(obj.containerVer);
  if (!CONFIG_SUPPORTED_VERS.includes(containerVer)) {
    throw new ConfigTextError(`配置包来自更新的版本（容器版本 ${String(obj.containerVer)}），请先更新本机的「Torn 工作台」`, 'unsupported');
  }
  if (!Array.isArray(obj.domains)) throw invalid('缺少 domains');
  const domains: ConfigDomainBlock[] = obj.domains.map((block) => {
    if (!isRecord(block) || typeof block.domain !== 'string' || !Array.isArray(block.rows)) throw invalid('domains 里有非法的域');
    return {
      // 老包兼容：economy-manual 域已并入 economy-config（2026-12-06），块别名后走同一套判重/落库
      domain: block.domain === 'economy-manual' ? 'economy-config' : block.domain,
      domainVer: Number(block.domainVer ?? 0),
      shard: { type: 'all', count: block.rows.length },
      rows: block.rows.filter(isRecord),
    };
  });
  return {
    format: CONFIG_FORMAT,
    containerVer,
    appVersion: String(obj.appVersion ?? ''),
    createdAt: Number(obj.createdAt ?? 0),
    exportedBy: obj.exportedBy === 'pwa' ? 'pwa' : 'extension',
    domains,
  };
}

// ── 版本比较（需求 §5.1） ──

/**
 * a 是否比 b 新（按数字段逐段比较）。任一段不是纯数字（开发构建的 'dev'、空串）→ 视为无法比较，返回 false。
 * 不能用 Number() 转换：'' 会被转成 0，于是「本机版本未知」变成「本机是 0.0.0」。
 */
export function isVersionNewer(a: string, b: string): boolean {
  const parts = (v: string): number[] | null => {
    const segs = v.split('.');
    return segs.length > 0 && segs.every((s) => /^\d+$/.test(s)) ? segs.map(Number) : null;
  };
  const pa = parts(a);
  const pb = parts(b);
  if (!pa || !pb) return false;
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

// ── 导入计划（需求 §5.2–§5.4） ──

export type ConfigDomainPlanStatus = 'ok' | 'unknown' | 'newer' | 'not-selected';

/** 覆盖模式的逐键差异；凭据 / WebDAV 配置只标「将变更」，不显示值 */
export interface ConfigChange {
  key: string;
  kind: 'add' | 'change';
  before: string;
  after: string;
  /** 对象行里发生变化的顶层字段（settings 行比较的是 value，没有这一项） */
  fields: string[];
  secret: boolean;
}

export interface ConfigDomainPlan {
  domain: string;
  label: string;
  status: ConfigDomainPlanStatus;
  toWrite: BackupRow[];
  applied: number;
  overwritten: number;
  skipped: number;
  /** 覆盖模式填充；补缺模式下凭据 / WebDAV 的变更也走这条（凭据随包走，2026-12-06） */
  changes: ConfigChange[];
}

export type ConfigCredentials = Readonly<Record<ConfigCredentialName, ConfigCredentialAction>>;

export interface ConfigTotals {
  applied: number;
  overwritten: number;
  skipped: number;
  /** 包里本机不认识的域，或版本比本机新的域（整域跳过，按行计） */
  unknown: number;
  /** 覆盖模式下未勾选的域（按行计） */
  notSelected: number;
}

export interface ConfigImportPlan {
  strategy: ImportStrategy;
  appVersion: string;
  exportedBy: ConfigExportedBy;
  createdAt: number;
  /** 包比本机应用版本新：预览需要二次确认（可能出现本机不认识的键） */
  fromNewerApp: boolean;
  /** 包导出距今超过 24 小时 */
  stale: boolean;
  domains: ConfigDomainPlan[];
  total: ConfigTotals;
  credentials: ConfigCredentials;
  /** 预览顶部的提醒（版本较新 / 包较旧） */
  notices: string[];
  /** 实际要写回凭据存储的值。只在内存里传给写回步骤，界面不显示 */
  credentialWrites: Readonly<Partial<Record<ConfigCredentialName, string>>>;
}

export interface PlanConfigImportInput {
  pkg: ConfigPackage;
  /** 本机现有的行（原始），按域 id；缺的域视为空 */
  localRows: Readonly<Partial<Record<string, readonly BackupRow[]>>>;
  /** 本机当前凭据；空串 = 没有 */
  localCredentials: Readonly<Record<ConfigCredentialName, string>>;
  /** 本机当前的 WebDAV 云备份配置（null = 未配置） */
  localWebdav?: BackupRow | null;
  strategy: ImportStrategy;
  /** 仅覆盖模式生效；默认只动 settings */
  selectedDomains?: readonly string[];
  localAppVersion?: string;
  now?: number;
}

function indexByKey(rows: readonly BackupRow[], keyPath: string): Map<string, BackupRow> {
  const map = new Map<string, BackupRow>();
  for (const row of rows) {
    if (isRecord(row) && hasKey(row, keyPath)) map.set(String(row[keyPath]), row);
  }
  return map;
}

function jsonOf(value: unknown): string {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}

function summarize(value: unknown): string {
  const text = jsonOf(value);
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/** 「这一行比的是什么」：settings 比 value，监视目标只比配置字段，其余域比整行 */
function comparable(domainId: string, row: BackupRow): unknown {
  if (domainId === 'settings') return row.value;
  if (domainId === 'watch-targets') return pickWatchTargetConfig(row);
  return row;
}

function changedFields(domainId: string, before: BackupRow, after: BackupRow): string[] {
  if (domainId === 'settings') return [];
  const names = domainId === 'watch-targets' ? [...WATCH_TARGET_CONFIG_FIELDS] : [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return names.filter((name) => jsonOf(before[name]) !== jsonOf(after[name]));
}

/** 实际要落库的行数（补缺 + 覆盖）；为 0 时导入是空操作 */
export function configWriteCount(plan: Pick<ConfigImportPlan, 'total'>): number {
  return plan.total.applied + plan.total.overwritten;
}

/**
 * 算出导入会写什么。补缺：本机没有的键才写；覆盖：选中域里包里有的键一律覆盖本机（整表不清空，本机独有的行保留）。
 * 与本机相同的行两种模式都不写、计为跳过。
 * 凭据与 WebDAV 配置随包走（需求 §2.2，用户 2026-12-06 定「凭据不会导入」这条规则作废）：
 * 非空值两种模式都写回——本机没有算新增，本机有但不同算变更；空串 = 缺失，任何模式都不清空本机已有值。
 */
export function planConfigImport(input: PlanConfigImportInput): ConfigImportPlan {
  const { pkg, strategy } = input;
  const selected = new Set(input.selectedDomains ?? DEFAULT_OVERWRITE_DOMAINS);
  const now = input.now ?? Date.now();
  const total: ConfigTotals = { applied: 0, overwritten: 0, skipped: 0, unknown: 0, notSelected: 0 };
  const credentials: Record<ConfigCredentialName, ConfigCredentialAction> = { torn: 'none', ff: 'none', oracle: 'none', w3b: 'none' };
  const credentialWrites: Partial<Record<ConfigCredentialName, string>> = {};
  const notices: string[] = [];

  const fromNewerApp = isVersionNewer(pkg.appVersion, input.localAppVersion ?? '');
  if (fromNewerApp) notices.push(`配置包来自更新的版本（v${pkg.appVersion}），可能出现本机不认识的键`);

  const stale = now - pkg.createdAt > CONFIG_STALE_MS;
  if (stale) notices.push(`此包导出于 ${Math.floor((now - pkg.createdAt) / 86_400_000)} 天前：包越旧，覆盖时回滚掉的东西越多`);
  const staleCredentialKept: ConfigCredentialName[] = [];

  const domains: ConfigDomainPlan[] = pkg.domains.map((block): ConfigDomainPlan => {
    // WebDAV 云备份配置（不在备份注册表里）：按凭据语义单独一条路
    if (block.domain === 'webdav') {
      const base = { domain: 'webdav', label: configDomainLabel('webdav'), toWrite: [] as BackupRow[], applied: 0, overwritten: 0, changes: [] as ConfigChange[] };
      if (strategy === 'overwrite' && !selected.has('webdav')) {
        total.notSelected += block.rows.length;
        return { ...base, status: 'not-selected', skipped: block.rows.length };
      }
      const rows = cleanConfigRows('webdav', block.rows, { forImport: true });
      const plan: ConfigDomainPlan = { ...base, status: 'ok', skipped: Math.max(0, block.rows.length - rows.length) };
      const incoming = rows[0];
      if (!incoming) return plan;                       // 包里没有可用的 WebDAV 配置（空 / url 为空）
      const mine = input.localWebdav ? webdavRowOf(input.localWebdav) : null;
      if (mine && jsonOf(mine) === jsonOf(incoming)) {
        plan.skipped++;                                 // 与本机一致
        total.skipped += plan.skipped;
        return plan;
      }
      if (mine) plan.overwritten++; else plan.applied++;
      plan.toWrite.push(incoming);
      plan.changes.push({
        key: 'webdav', kind: mine ? 'change' : 'add', before: '（不显示）', after: '（不显示）',
        fields: mine ? changedFields('webdav', mine, incoming) : [], secret: true,
      });
      total.applied += plan.applied;
      total.overwritten += plan.overwritten;
      total.skipped += plan.skipped;
      return plan;
    }

    const meta = getDomain(block.domain);
    const base = { domain: block.domain, label: meta ? meta.label : block.domain, toWrite: [] as BackupRow[], applied: 0, overwritten: 0, changes: [] as ConfigChange[] };
    // 只认 CONFIG_DOMAIN_IDS 里的配置域（需求 §2.1 / D6）：包里夹带别的已注册域（备份文件、被人动过手脚的包）整块不碰，计为无法识别
    if (!meta || !(CONFIG_DOMAIN_IDS as readonly string[]).includes(block.domain)) {
      total.unknown += block.rows.length;
      return { ...base, status: 'unknown', skipped: 0 };
    }
    if (block.domainVer > meta.version) {
      total.unknown += block.rows.length;
      return { ...base, status: 'newer', skipped: 0 };
    }
    if (strategy === 'overwrite' && !selected.has(block.domain)) {
      total.notSelected += block.rows.length;
      return { ...base, status: 'not-selected', skipped: block.rows.length };
    }

    const rows = cleanConfigRows(block.domain, block.rows, { forImport: true });
    // 被整理掉的行（不同步键、无主键行）计为跳过
    const plan: ConfigDomainPlan = { ...base, status: 'ok', skipped: Math.max(0, block.rows.length - rows.length) };
    const existing = indexByKey(input.localRows[block.domain] ?? [], meta.keyPath);

    const changeOf = (row: BackupRow, kind: 'add' | 'change', local: BackupRow | undefined, secret: boolean): ConfigChange => ({
      key: String(row[meta.keyPath]),
      kind,
      before: secret ? '（不显示）' : local ? summarize(comparable(block.domain, local)) : '（本机没有）',
      after: secret ? '（不显示）' : summarize(comparable(block.domain, row)),
      fields: local ? changedFields(block.domain, local, row) : [],
      secret,
    });

    for (const row of rows) {
      const key = String(row[meta.keyPath]);
      const local = existing.get(key);

      // 凭据：以本机凭据存储的现值为准，不以 settings 行是否存在为准（镜像会写入空串行）；
      // 非空值随包走，补缺也换成本包的（2026-12-06，原「补缺不覆盖凭据」规则作废）
      if (block.domain === 'settings') {
        const name = credentialNameOf(key);
        if (name) {
          const incoming = typeof row.value === 'string' ? row.value : '';
          const mine = input.localCredentials[name] ?? '';
          if (!incoming) {
            plan.skipped++;                                             // 空凭据 = 缺失：不清空本机已有值
          } else if (mine === incoming) {
            plan.skipped++;
            credentials[name] = 'same';
          } else if (!mine) {
            plan.applied++;
            plan.toWrite.push(row);
            credentials[name] = 'new';
            credentialWrites[name] = incoming;
            if (strategy === 'overwrite') plan.changes.push(changeOf(row, 'add', local, true));
          } else if (strategy === 'fill' && stale) {
            // 陈旧包不覆盖本机正在用的 key（review 2026-12-08）：24h+ 的旧包很可能带着已失效的 key，
            // 覆盖进去用户还没感觉到就把现役凭据换坏了；overwrite 是显式动作，不受这条保护。
            plan.skipped++;
            credentials[name] = 'same';
            staleCredentialKept.push(name);
          } else {
            plan.overwritten++;
            plan.toWrite.push(row);
            credentials[name] = 'change';
            credentialWrites[name] = incoming;
            plan.changes.push(changeOf(row, 'change', local, true));
          }
          continue;
        }
      }

      if (local && jsonOf(comparable(block.domain, local)) === jsonOf(comparable(block.domain, row))) {
        plan.skipped++;                                                 // 本机已是相同的值
      } else if (!local) {
        plan.applied++;
        plan.toWrite.push(row);
        if (strategy === 'overwrite') plan.changes.push(changeOf(row, 'add', undefined, false));
      } else if (strategy === 'fill') {
        plan.skipped++;
      } else {
        plan.overwritten++;
        plan.toWrite.push(row);
        plan.changes.push(changeOf(row, 'change', local, false));
      }
    }
    total.applied += plan.applied;
    total.overwritten += plan.overwritten;
    total.skipped += plan.skipped;
    return plan;
  });

  if (staleCredentialKept.length) {
    const labels = staleCredentialKept.map((n) => CONFIG_CRED_LABELS[n]).join('、');
    notices.push(`陈旧配置包不覆盖本机已有凭据：${labels}保持现值（要换成包里的值请用「覆盖」策略）`);
  }
  return {
    strategy,
    appVersion: pkg.appVersion,
    exportedBy: pkg.exportedBy,
    createdAt: pkg.createdAt,
    fromNewerApp,
    stale,
    domains,
    total,
    credentials,
    notices,
    credentialWrites,
  };
}

/** 凭据一行（需求 §5.4）：「Torn API key（新增）、FF Scouter key（与本机一致）、飞花 token（新增）（Xan key 无）」；
 *  包里一条可用凭据都没有时不再说「不含凭据」，直接写明是包里没有。 */
export function describeCredentials(credentials: ConfigCredentials): string {
  const items: string[] = [];
  let sameCount = 0;
  const missing: string[] = [];
  for (const name of CONFIG_CRED_NAMES) {
    const action = credentials[name];
    if (action === 'new') items.push(`${CONFIG_CRED_LABELS[name]}（新增）`);
    else if (action === 'change') items.push(`${CONFIG_CRED_LABELS[name]}（将变更）`);
    else if (action === 'same') { items.push(`${CONFIG_CRED_LABELS[name]}（与本机一致）`); sameCount++; }
    else missing.push(`${CONFIG_CRED_LABELS[name]} 无`);
  }
  if (sameCount === CONFIG_CRED_NAMES.length) return '凭据与本机一致，无需写入';
  if (!items.length) return '包里不含凭据';
  return missing.length ? `${items.join('、')}（${missing.join('、')}）` : items.join('、');
}
