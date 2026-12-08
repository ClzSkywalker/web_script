// 配置同步 · 应用层用例（唯一允许同时碰各个域的位置，同 credentialsBackup.ts）—— 需求 docs/common/配置同步-需求文档.md §3 / §5
// 两件事只有这一层能做：
//   1) 导出前先把凭据重新镜像进 settings——mirrorCredentials 只在应用启动和飞花 token 变更时刷新，直接读会拿到旧 key（§2.2）；
//   2) 导入后把凭据强制写回各自的正规入口——主 key / FF key / 飞花 token 都带模块级缓存，只写 settings 行不会生效。
// 规则在 core/configSync/model.ts，读写库 / 剪贴板 / 落盘在 core/configSync/io.ts。
// 环境相关的动作收在 ConfigSyncPorts，tests/configSync.io.test.ts 用假的跑全流程。
import { mirrorCredentials } from './credentialsBackup';
import { API } from '../core/api';
import { storageGetKey } from '../core/keyStorage';
import { storageGetFFKey, storageSetFFKey } from '../faction-war';
import { Oracle } from '../travel';
import { w3bKeyStore } from '../deals';
import { getWebdavConfig, saveWebdavConfig } from '../core/backup/webdavConfig';
import type { BackupRow } from '../core/backup/registry';
import {
  CONFIG_CRED_NAMES, CONFIG_DOMAIN_IDS, CONFIG_PASTE_LIMIT_BYTES, buildConfigPackage, decodeConfig, encodeConfig,
  planConfigImport,
  type ConfigCredentialName, type ConfigDomainId, type ConfigExportedBy, type ConfigImportPlan, type ConfigPackage,
  type ImportStrategy,
} from '../core/configSync/model';
import {
  configHost, copyText, readConfigFile, readDomainRows, saveConfigFile, writeDomainRows,
} from '../core/configSync/io';

export interface ConfigExportResult {
  /** 粘贴通道用的文本（TCMCFG1.…） */
  text: string;
  /** 文件通道用的内容（明文 JSON，带缩进便于自查） */
  json: string;
  /** 编码后的字节数（文本是纯 ASCII，即字符数） */
  bytes: number;
  /** 超出粘贴通道上限：只给文件通道（需求 §4.2） */
  tooBigForPaste: boolean;
  /** 各域的行数（界面提示用） */
  counts: Record<string, number>;
}

export interface ConfigApplyResult {
  /** 实际落库的行数（补缺 + 覆盖，扣除失败域） */
  written: number;
  failed: { domain: string; error: string }[];
  /** 已写回凭据存储的凭据 */
  credentials: ConfigCredentialName[];
  /** 已写回 WebDAV 云备份配置（换设备后首次使用要点一次「保存并测试」重新授权） */
  webdav: boolean;
  /** 有任何写入 → 需要整页重载（各 store 与模块级缓存不会自己刷新，需求 §5.5） */
  reloadNeeded: boolean;
}

export interface ConfigImportOptions {
  strategy: ImportStrategy;
  /** 仅覆盖模式生效；缺省只动 settings */
  selectedDomains?: readonly string[];
}

/** 环境相关的动作；生产用 defaultConfigSyncPorts()，单测换成假的 */
export interface ConfigSyncPorts {
  host(): { appVersion: string; exportedBy: ConfigExportedBy };
  readRows(): Promise<Partial<Record<string, BackupRow[]>>>;
  writeRows(domainId: string, rows: readonly BackupRow[]): Promise<void>;
  /** 本机当前凭据（空串 = 没有） */
  readCredentials(): Promise<Record<ConfigCredentialName, string>>;
  mirrorCredentials(): Promise<void>;
  writeCredentials(writes: Readonly<Partial<Record<ConfigCredentialName, string>>>): Promise<void>;
  /** 本机 WebDAV 云备份配置（null = 未配置）；存在 chrome.storage.local，不在 IndexedDB 的任何域里 */
  readWebdav(): Promise<BackupRow | null>;
  writeWebdav(row: BackupRow): Promise<void>;
  copyText(text: string): Promise<boolean>;
  saveFile(json: string): Promise<void>;
}

export function defaultConfigSyncPorts(): ConfigSyncPorts {
  return {
    host: configHost,
    readRows: () => readDomainRows(CONFIG_DOMAIN_IDS),
    writeRows: (domainId, rows) => writeDomainRows(domainId, rows),
    async readCredentials() {
      return {
        torn: (await storageGetKey()) || '',
        ff: (await storageGetFFKey()) || '',
        oracle: (await Oracle.getToken()) || '',
        w3b: (await w3bKeyStore.get()) || '',
      };
    },
    mirrorCredentials,
    async writeCredentials(writes) {
      if (writes.torn !== undefined) await API.setKey(writes.torn);
      if (writes.ff !== undefined) await storageSetFFKey(writes.ff);
      if (writes.oracle !== undefined) await Oracle.setToken(writes.oracle);
      if (writes.w3b !== undefined) await w3bKeyStore.set(writes.w3b);
    },
    async readWebdav() {
      const cfg = await getWebdavConfig();
      return cfg ? { ...cfg } : null;
    },
    async writeWebdav(row) {
      await saveWebdavConfig({
        url: String(row.url ?? ''),
        username: String(row.username ?? ''),
        password: String(row.password ?? ''),
        dir: String(row.dir ?? '') || 'TornWorkbench',
        enabled: row.enabled === true,
      });
    },
    copyText,
    saveFile: (json) => saveConfigFile(json),
  };
}

export function createConfigSync(ports: ConfigSyncPorts = defaultConfigSyncPorts()) {
  /**
   * 导出：重镜像凭据 → 读 4 个域 + WebDAV 配置 → 打包。一次产出两种形态，粘贴通道与文件通道用的是同一份数据（需求 §4.3）。
   * domains 缺省全选（需求 §5.2）。
   */
  async function exportConfig(options: { domains?: readonly ConfigDomainId[]; includeCredentials?: boolean; now?: number } = {}): Promise<ConfigExportResult> {
    const picked = new Set<ConfigDomainId>(options.domains ?? CONFIG_DOMAIN_IDS);
    await ports.mirrorCredentials();
    const host = ports.host();
    const all = await ports.readRows();
    if (picked.has('webdav')) {
      const wd = await ports.readWebdav();
      if (wd) all.webdav = [wd];
    }
    const rows: Partial<Record<ConfigDomainId, BackupRow[]>> = {};
    for (const id of picked) {
      const source = all[id];
      if (source) rows[id] = source;
    }
    const pkg = buildConfigPackage({ appVersion: host.appVersion, exportedBy: host.exportedBy, rows, includeCredentials: options.includeCredentials, now: options.now });
    const text = encodeConfig(pkg);
    const counts: Record<string, number> = {};
    for (const block of pkg.domains) counts[block.domain] = block.rows.length;
    return { text, json: JSON.stringify(pkg, null, 2), bytes: text.length, tooBigForPaste: text.length > CONFIG_PASTE_LIMIT_BYTES, counts };
  }

  /** 解码是同步的；plan 本身异步（要读本机数据）。错误统一走 Promise：调用方只写 await 一种形态 */
  function planImport(text: string, options: ConfigImportOptions): Promise<ConfigImportPlan> {
    try {
      return plan(decodeConfig(text), options);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  async function planImportFile(file: Blob, options: ConfigImportOptions): Promise<ConfigImportPlan> {
    return plan(await readConfigFile(file), options);
  }

  /** 逐域单事务落库；单域失败不影响其他域（与备份恢复同口径）。settings 域没写成功就不写回凭据，避免两边不一致 */
  async function apply(plan: ConfigImportPlan): Promise<ConfigApplyResult> {
    const failed: ConfigApplyResult['failed'] = [];
    let written = 0;
    let settingsFailed = false;
    let webdavWritten = false;
    for (const domain of plan.domains) {
      if (domain.status !== 'ok' || !domain.toWrite.length) continue;
      try {
        if (domain.domain === 'webdav') {
          await ports.writeWebdav(domain.toWrite[0]);
          webdavWritten = true;
        } else {
          await ports.writeRows(domain.domain, domain.toWrite);
        }
        written += domain.toWrite.length;
      } catch (e) {
        failed.push({ domain: domain.domain, error: (e as Error)?.message || String(e) });
        if (domain.domain === 'settings') settingsFailed = true;
      }
    }
    const credentials = settingsFailed
      ? []
      : CONFIG_CRED_NAMES.filter((name) => plan.credentialWrites[name] !== undefined);
    // 凭据写回失败不能抛到外面了事：各域这时已经落库，导入是「部分成功」——把失败单独列出来，界面才看得见。
    // 逐凭据单独写、单独报错：w3b 写失败不该把已写入的 torn/oracle 也报成失败。
    const credentialsApplied: ConfigCredentialName[] = [];
    const credentialFailures: string[] = [];
    if (credentials.length) {
      for (const name of credentials) {
        try {
          await ports.writeCredentials({ [name]: plan.credentialWrites[name] });
          credentialsApplied.push(name);
        } catch (e) {
          credentialFailures.push(`${name}: ${(e as Error)?.message || String(e)}`);
        }
      }
      if (credentialFailures.length) {
        failed.push({ domain: 'credentials', error: credentialFailures.join('；') });
      }
    }
    // 动过凭据存储就要重载（哪怕失败了）：三把凭据里可能已经写进去一部分，模块级缓存不会自己刷新
    return { written, failed, credentials: credentialsApplied, webdav: webdavWritten, reloadNeeded: written > 0 || credentials.length > 0 };
  }

  async function plan(pkg: ConfigPackage, options: ConfigImportOptions): Promise<ConfigImportPlan> {
    const [localRows, localCredentials, localWebdav] = await Promise.all([ports.readRows(), ports.readCredentials(), ports.readWebdav()]);
    return planConfigImport({
      pkg,
      localRows,
      localCredentials,
      localWebdav,
      strategy: options.strategy,
      selectedDomains: options.selectedDomains,
      localAppVersion: ports.host().appVersion,
    });
  }

  return {
    exportConfig,
    planImport,
    planImportFile,
    apply,
    copyText: (text: string) => ports.copyText(text),
    saveFile: (json: string) => ports.saveFile(json),
  };
}

export type ConfigSyncService = ReturnType<typeof createConfigSync>;
