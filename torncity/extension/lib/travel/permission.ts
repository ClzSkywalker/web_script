// 飞花域的可选 host 权限（照 faction-war/ffPermission.ts 的同构写法）
// 为什么可选：不用飞花的人不该默认具备「把 Torn key 交给第三方跑一次」的能力；
// chrome.permissions.request 只能在用户手势里调，所以调用方必须在按钮处理函数的第一个 await 之前调本函数。
// 非扩展环境（localhost 预览）没有权限模型 → 直接放行，交给 fetch 自然失败。
import { ORACLE_ORIGIN_PATTERN } from './api';

interface ChromePermissionsLike {
  permissions?: { request(o: { origins: string[] }): Promise<boolean> };
}

/** 申请 torn-oracle.duckdns.org 的访问权限：已授权时立即返回 true（不弹窗） */
export async function ensureOraclePermission(): Promise<boolean> {
  const perms = (globalThis as { chrome?: ChromePermissionsLike }).chrome?.permissions;
  if (!perms?.request) return true;
  try {
    return await perms.request({ origins: [ORACLE_ORIGIN_PATTERN] });
  } catch {
    return false;
  }
}
