// WebDAV 协议适配层（P2，需求 docs/common/备份模块-需求文档.md §8）
// 协议实现（MKCOL/PUT/GET/PROPFIND/DELETE、XML 解析、认证）委托给 webdav 库（v5，活跃维护的主流
// 实现；fetch-based，MV3 SW 兼容），本文件只做约定收敛与错误归一：
//  - 路径约定：所有 path[] 相对「远端根目录」cfg.dir，由 remotePath 统一拼前缀——
//    调用方禁止再手拼 dir（双重前缀曾致 MKCOL 409，见 io.ts 调用点注释）
//  - 错误归一：库的 HTTP 失败 = 带 status 的 Error（401 归 AUTH）；无 status = 网络/证书层
//  - 认证：AuthType.Password（Basic），与旧手写版一致；digest 服务器可切 AuthType.Auto
// 本文件可被 Node 单测导入：禁止 import '#imports'；测试经 getPatcher().patch('fetch') 注入
// （库官方扩展点——Node 构建走 node-fetch，stubGlobal fetch 拦不到）。
// 合规：源码零 URL 字面量（目标服务器由用户填写，compliance.scan.test.ts 兜底）。
import type { WebDAVClient } from 'webdav';
import { DavError, normalizeBaseUrl } from './davError';

export type { DavError, DavErrorKind } from './davError';

export interface WebdavConfig {
  url: string;          // 服务器 WebDAV 入口（含路径），由用户从网盘服务商处获取
  username: string;
  password: string;
  dir: string;          // 远端根目录名（默认 TornWorkbench）
  enabled: boolean;
}

// —— URL / 路径工具（normalizeBaseUrl/parseOrigin 在 davError.ts，纯 URL 侧与协议库解耦） ——

/** 相对段 → 库路径（/dir/... 前缀；编码由库 encodePath 逐段处理，此处勿预编码以免双重转义） */
function remotePath(cfg: WebdavConfig, ...path: string[]): string {
  const dir = cfg.dir || 'TornWorkbench';
  const rest = path.map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
  return rest ? `/${dir}/${rest}` : `/${dir}`;
}

function errStatus(e: unknown): number | undefined {
  return (e as { status?: number } | null)?.status;
}

/** 库错误 → DavError：带 status = HTTP 层（401 归 AUTH）；无 status = 网络/证书层 */
function toDavError(e: unknown, action: string): DavError {
  const status = errStatus(e);
  if (typeof status === 'number') {
    if (status === 401) return new DavError('AUTH', '认证失败（账号或应用密码错误）', 401);
    return new DavError('HTTP', `${action}失败（${status}）`, status);
  }
  return new DavError('NETWORK', '网络请求失败（检查 URL/网络/证书，扩展需已授权该网盘地址）');
}

// —— 客户端（方法签名与旧手写版一致，io.ts 零改动） ——

type WebdavModule = typeof import('webdav');
let webdavModule: Promise<WebdavModule> | null = null;

/** webdav 库按需加载：只有真的用云备份的人才下这段代码，popup 首屏不为它付体积 */
function loadWebdav(): Promise<WebdavModule> {
  webdavModule ??= import('webdav');
  return webdavModule;
}


export interface DavEntry { name: string; isDir: boolean; etag?: string; lastmod?: string; size?: number; }

export class WebdavClient {
  private client: WebDAVClient | null = null;

  constructor(private cfg: WebdavConfig) {}

  /** 首次调用时加载库并建客户端（AuthType.Password = Basic，与旧手写版一致） */
  private async dav(): Promise<WebDAVClient> {
    if (this.client) return this.client;
    const { AuthType, createClient } = await loadWebdav();
    this.client = createClient(normalizeBaseUrl(this.cfg.url), {
      username: this.cfg.username,
      password: this.cfg.password,
      authType: AuthType.Password,
    });
    return this.client;
  }

  /** 递归建目录（库 recursive：逐级 stat → 缺失才 MKCOL，根目录自身包含在内；已存在幂等） */
  async ensureDir(path: string[]): Promise<void> {
    try {
      const client = await this.dav();
      await client.createDirectory(remotePath(this.cfg, ...path), { recursive: true });
    } catch (e) {
      throw toDavError(e, '建目录');
    }
  }

  async putFile(path: string[], text: string): Promise<void> {
    try {
      const client = await this.dav();
      await client.putFileContents(remotePath(this.cfg, ...path), text, { overwrite: true });
    } catch (e) {
      throw toDavError(e, '上传');
    }
  }

  async getFile(path: string[]): Promise<string | null> {
    try {
      const client = await this.dav();
      return (await client.getFileContents(remotePath(this.cfg, ...path), { format: 'text' })) as string;
    } catch (e) {
      if (errStatus(e) === 404) return null;
      throw toDavError(e, '下载');
    }
  }

  /** Depth 1 列目录（404 = 目录不存在 → 空数组）；库名称已解码且已排除目录自身条目。
   *  etag / lastmod / size 供轻量同步做增量检测（服务器不给就缺省 → 保守拉取，registry.remoteFileChanged） */
  async listDir(path: string[]): Promise<DavEntry[]> {
    try {
      const client = await this.dav();
      const items = await client.getDirectoryContents(remotePath(this.cfg, ...path));
      return (Array.isArray(items) ? items : []).map((it) => ({
        name: it.basename,
        isDir: it.type === 'directory',
        etag: typeof it.etag === 'string' ? it.etag : undefined,
        lastmod: typeof it.lastmod === 'string' ? it.lastmod : undefined,
        size: typeof it.size === 'number' ? it.size : undefined,
      }));
    } catch (e) {
      if (errStatus(e) === 404) return [];
      throw toDavError(e, '列目录');
    }
  }

  /** DELETE 目录（RFC 4918：递归删除子级；404 视为已删除） */
  async deleteRec(path: string[]): Promise<void> {
    try {
      const client = await this.dav();
      await client.deleteFile(remotePath(this.cfg, ...path));
    } catch (e) {
      if (errStatus(e) !== 404) throw toDavError(e, '删除');
    }
  }

  /** 连接测试：stat 远端根目录；404 时创建 */
  async testConnection(): Promise<string> {
    try {
      const client = await this.dav();
      if (await client.exists(remotePath(this.cfg))) return '连接成功';
    } catch (e) {
      if (e instanceof DavError) throw e;
      throw toDavError(e, '探测');
    }
    await this.ensureDir([]);
    return '连接成功，远端目录已创建';
  }

  /** 递归列文件（Depth 1 逐层下钻；maxDepth 限制层数）。条目带 etag/lastmod/size（增量拉取用） */
  async listRecursive(path: string[], maxDepth = 3): Promise<{ path: string[]; name: string; etag?: string; lastmod?: string; size?: number }[]> {
    const files: { path: string[]; name: string; etag?: string; lastmod?: string; size?: number }[] = [];
    const walk = async (p: string[], depth: number): Promise<void> => {
      if (depth > maxDepth) return;
      for (const e of await this.listDir(p)) {
        if (e.isDir) await walk([...p, e.name], depth + 1);
        else files.push({ path: [...p, e.name], name: e.name, etag: e.etag, lastmod: e.lastmod, size: e.size });
      }
    };
    await walk(path, 1);
    return files;
  }
}
