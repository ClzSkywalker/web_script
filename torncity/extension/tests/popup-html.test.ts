// 扩展页 CSP 规约：MV3 默认 content_security_policy = script-src 'self'，**内联脚本一律被拦截**。
// 这条测试守的是真事故（2026-11-30）：popup.html 的尺寸钳制写成内联 <script> → 被 CSP 拦掉 →
// action popup 窗口在首帧按空文档定尺寸 → 点图标弹出一个纯白窗口。
// 规约：popup.html 里所有脚本必须带 src（外部文件）；尺寸钳制逻辑放在 public/popup-boot.js。
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'entrypoints/popup/index.html'), 'utf8');

describe('扩展页 CSP 规约', () => {
  it('popup.html 不含内联脚本（CSP 会拦掉，导致首帧无内容 → 白窗口）', () => {
    const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    const inline = scripts.filter((tag) => !/\bsrc\s*=/.test(tag));
    expect(inline, `发现内联 <script>：${inline.join(' ')}`).toEqual([]);
  });

  it('尺寸钳制脚本以外部文件形式存在且被引用', () => {
    expect(html).toContain('src="/popup-boot.js"');
    expect(existsSync(join(ROOT, 'public/popup-boot.js'))).toBe(true);
  });

  it('首帧有静态占位（脚本慢时窗口也不会被锁成 0×0）', () => {
    expect(html).toMatch(/<div id="app">\s*<div id="boot">/);
  });

  it('带 viewport meta（移动端契约 §3：手机 fork 浏览器里没有它，整套 ≤719px 适配不生效）', () => {
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"');
  });
});
