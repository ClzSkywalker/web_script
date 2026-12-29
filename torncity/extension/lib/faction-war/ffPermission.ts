// ffscouter 的 optional host 权限（manifest 不再预授权该域：不用帮派战的人不该默认具备「把 key 发给第三方」的能力）
// 与 WebDAV 的权限申请同构：chrome.permissions.request 只能在用户手势里调，
// 因此调用方必须在按钮处理函数的**第一个 await 之前**调用本函数。
// 非扩展环境（localhost 预览）没有权限模型 → 直接放行，交给 fetch 自然失败。

// 授权范围常量（只申请 ffscouter 这一个域）已下沉 lib/core/ffscouter.ts 作单一真相源，此处重导出保持兼容
import { FF_ORIGIN_PATTERN } from '../core/ffscouter';

export { FF_ORIGIN_PATTERN };

interface ChromePermissionsLike {
  permissions?: {
    request(o: { origins: string[] }): Promise<boolean>;
  };
}

/**
 * 申请 ffscouter 访问权限：已授权时 request 立即返回 true（不弹窗）。
 * @returns 是否拿到权限（false = 用户拒绝或环境不支持手势授权）
 */
export async function ensureFfPermission(): Promise<boolean> {
  const perms = (globalThis as { chrome?: ChromePermissionsLike }).chrome?.permissions;
  if (!perms?.request) return true;
  try {
    return await perms.request({ origins: [FF_ORIGIN_PATTERN] });
  } catch {
    return false;
  }
}
