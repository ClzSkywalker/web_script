// 页面 / 扩展页剪贴板写入（用户手势内调用）：navigator.clipboard 优先，失败回退临时 textarea。
// 内容脚本浮窗（M3）与配置页共用；只写不读、不发请求。
export async function copyToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* 权限 / 非安全上下文 → 回退 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
