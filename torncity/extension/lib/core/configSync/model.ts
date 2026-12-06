// 配置同步 · 纯函数（Node 可测，禁 DOM/chrome/network）—— 需求 docs/common/配置同步-需求文档.md §2 / §4 / §5
// 把 4 个配置域打成一个可搬运的包（粘贴 / 文件 / 链接三条通道共用一种格式），并在导入前算出「将写入什么」。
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
 *  validateConfigPackage 里别名成 economy-config 导入。 */
export const CONFIG_DOMAIN_IDS = ['settings', 'economy-config', 'watch-targets'] as const;
export type ConfigDomainId = (typeof CONFIG_DOMAIN_IDS)[number];

export type ConfigExportedBy = 'extension' | 'pwa';
export type ImportStrategy = 'fill' | 'overwrite';
/** 覆盖模式默认只动 settings 域：覆盖会把整域回滚到对端状态，范围必须由用户圈定（需求 §5.2） */
export const DEFAULT_OVERWRITE_DOMAINS: readonly string[] = ['settings'];

/** 域的显示名（界面勾选与预览用）；与备份注册表同一份文案。'credentials' 不是域——是导入结果里「凭据写回失败」那一行 */
export function configDomainLabel(domainId: string): string {
  return domainId === 'credentials' ? '凭据' : getDomain(domainId)?.label ?? domainId;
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
  { prefix: 'cred.', cls: 'sync', why: '凭据镜像（cred.tornKey / cred.ffKey / cred.oracleToken）' },
];

/**
 * 逐个登记的 settings 键。这张表就是「同步 / 不同步」的唯一口径：
 * tests/configSync.test.ts 会扫描源码里所有 settings 键——出现未登记的键即失败，登记了源码里已不存在的键也失败。
 */
export const SETTINGS_KEYS: Readonly<Record<string, SettingsSyncClass>> = {
  xanRed: 'sync',
  xanYellow: 'sync',
  'watch.settings': 'sync',
  'watch.stats': 'local',                    // 侧栏徽标用的命中计数，每拍由本机重算
  'training:params': 'sync',
  'training:focus': 'local',                 // 训练页当前聚焦的属性：界面记忆（需求 v0.4 补记）
  'training:lastGymId': 'local',
  'factionWar.autoRefresh': 'sync',
  'factionWar.lastFactionId': 'local',
  'tornSite.dmBridge': 'local',              // 依赖扩展内容脚本，PWA 没有这个能力
  'econ:coverage': 'sync',
  'econ:lastSync': 'local',                  // 只写不读的时间戳
  'industry.myTypeId': 'sync',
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

/** settings 表里的三条凭据镜像键；与 lib/app/credentialsBackup.ts 的 CRED_KEYS 同值（tests/configSync.io.test.ts 对账） */
export const CONFIG_CRED_KEYS = { torn: 'cred.tornKey', ff: 'cred.ffKey', oracle: 'cred.oracleToken' } as const;
export type ConfigCredentialName = keyof typeof CONFIG_CRED_KEYS;
export const CONFIG_CRED_NAMES: readonly ConfigCredentialName[] = ['torn', 'ff', 'oracle'];
export const CONFIG_CRED_LABELS: Readonly<Record<ConfigCredentialName, string>> = {
  torn: 'Torn API key', ff: 'FF Scouter key', oracle: '飞花 token',
};

function credentialNameOf(settingKey: string): ConfigCredentialName | null {
  return CONFIG_CRED_NAMES.find((name) => CONFIG_CRED_KEYS[name] === settingKey) ?? null;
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

/** 把一个域的原始行整理成配置包 / 落库前的形态：settings 剔不同步键，watch_target 只留配置字段 */
export function cleanConfigRows(domainId: string, rows: readonly BackupRow[], options: CleanConfigOptions = {}): BackupRow[] {
  const meta = getDomain(domainId);
  if (!meta) return [];
  const includeCredentials = options.includeCredentials ?? true;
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
  for (const domainId of CONFIG_DOMAIN_IDS) {
    const meta = getDomain(domainId);
    const source = input.rows[domainId];
    if (!meta || !source) continue;
    const rows = cleanConfigRows(domainId, source, { includeCredentials: input.includeCredentials ?? true });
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

/** 覆盖模式的逐键差异；凭据只标「将变更」，不显示值 */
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
  /** 仅覆盖模式填充；补缺模式为空 */
  changes: ConfigChange[];
}

export type ConfigCredentialAction = 'none' | 'new' | 'change';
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
  /** 预览顶部的提醒（版本较新 / 包较旧 / 本机已有不同凭据未覆盖） */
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
 * 凭据单独走一条规则：空串 = 缺失，任何模式都不清空本机已有值；本机没有时两种模式都会补上（需求 §2.2）。
 */
export function planConfigImport(input: PlanConfigImportInput): ConfigImportPlan {
  const { pkg, strategy } = input;
  const selected = new Set(input.selectedDomains ?? DEFAULT_OVERWRITE_DOMAINS);
  const now = input.now ?? Date.now();
  const total: ConfigTotals = { applied: 0, overwritten: 0, skipped: 0, unknown: 0, notSelected: 0 };
  const credentials: Record<ConfigCredentialName, ConfigCredentialAction> = { torn: 'none', ff: 'none', oracle: 'none' };
  const credentialWrites: Partial<Record<ConfigCredentialName, string>> = {};
  const notices: string[] = [];

  const fromNewerApp = isVersionNewer(pkg.appVersion, input.localAppVersion ?? '');
  if (fromNewerApp) notices.push(`配置包来自更新的版本（v${pkg.appVersion}），可能出现本机不认识的键`);

  const stale = now - pkg.createdAt > CONFIG_STALE_MS;
  if (stale) notices.push(`此包导出于 ${Math.floor((now - pkg.createdAt) / 86_400_000)} 天前：包越旧，覆盖时回滚掉的东西越多`);

  const domains: ConfigDomainPlan[] = pkg.domains.map((block): ConfigDomainPlan => {
    const meta = getDomain(block.domain);
    const base = { domain: block.domain, label: meta ? meta.label : block.domain, toWrite: [] as BackupRow[], applied: 0, overwritten: 0, changes: [] as ConfigChange[] };
    // 只认 4 个配置域（需求 §2.1 / D6）：包里夹带别的已注册域（备份文件、被人动过手脚的包）整块不碰，计为无法识别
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

      // 凭据：以本机凭据存储的现值为准，不以 settings 行是否存在为准（镜像会写入空串行）
      if (block.domain === 'settings') {
        const name = credentialNameOf(key);
        if (name) {
          const incoming = typeof row.value === 'string' ? row.value : '';
          const mine = input.localCredentials[name] ?? '';
          if (!incoming) {
            plan.skipped++;                                             // 空凭据 = 缺失：不清空本机已有值
          } else if (!mine) {
            plan.applied++;
            plan.toWrite.push(row);
            credentials[name] = 'new';
            credentialWrites[name] = incoming;
            if (strategy === 'overwrite') plan.changes.push(changeOf(row, 'add', local, true));
          } else if (mine === incoming) {
            plan.skipped++;
          } else if (strategy === 'fill') {
            plan.skipped++;
            notices.push(`本机已有不同的 ${CONFIG_CRED_LABELS[name]}，未覆盖（要换成本包的，请用覆盖模式）`);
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

/** 凭据一行（需求 §5.4）：「Torn API key（新增）、FF Scouter key（将变更）（飞花 token 无）」 */
export function describeCredentials(credentials: ConfigCredentials): string {
  const parts: string[] = [];
  const missing: string[] = [];
  for (const name of CONFIG_CRED_NAMES) {
    const action = credentials[name];
    if (action === 'new') parts.push(`${CONFIG_CRED_LABELS[name]}（新增）`);
    else if (action === 'change') parts.push(`${CONFIG_CRED_LABELS[name]}（将变更）`);
    else missing.push(`${CONFIG_CRED_LABELS[name]} 无`);
  }
  if (!parts.length) return '不含凭据';
  return `${parts.join('、')}（${missing.join('、')}）`;
}
