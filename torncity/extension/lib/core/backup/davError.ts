// WebDAV URL 工具与错误类型（纯函数，零依赖；可被 Node 单测导入）。
// 与 webdav.ts（协议适配层）分离的原因：webdavConfig.ts（popup 侧权限申请）只需要 URL 校验，
// 若从 webdav.ts 导入会把整个协议库拖进 popup chunk。
export type DavErrorKind = 'CONFIG' | 'AUTH' | 'NETWORK' | 'HTTP';

export class DavError extends Error {
  kind: DavErrorKind;
  status?: number;
  constructor(kind: DavErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'DavError';
    this.kind = kind;
    this.status = status;
  }
}

export function normalizeBaseUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, '');
  if (!/^http(s)?:\/\//i.test(u)) throw new DavError('CONFIG', 'URL 需以 http(s):// 开头');
  return u;
}

/** 提取 origin（optional host 权限按 origin 申请） */
export function parseOrigin(url: string): string {
  const m = /^http(s)?:\/\/[^/]+/i.exec(normalizeBaseUrl(url));
  if (!m) throw new DavError('CONFIG', 'URL 非法');
  return m[0];
}
