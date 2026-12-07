// PWA 构建的纯函数层（scripts/pwa-model.ts）：入口页改写、Web 清单、预缓存过滤、注册脚本。
// 入口页改写直接拿源文件 entrypoints/popup/index.html 当输入：它一变，这里立刻红，不会等到 PWA 构建时才发现。
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  PWA_ICONS,
  PWA_THEME_COLOR,
  REGISTER_SCRIPT,
  buildWebManifest,
  isPrecacheCandidate,
  patchPopupHtml,
  precacheGlobPattern,
} from '../scripts/pwa-model';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceHtml = readFileSync(join(ROOT, 'entrypoints/popup/index.html'), 'utf8');

function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]).filter((tag) => !/\bsrc\s*=/.test(tag));
}

describe('PWA：入口页改写', () => {
  const patched = patchPopupHtml(sourceHtml);

  it('补齐 PWA 必需的标签，且都在 <head> 内', () => {
    expect(patched).toContain('<meta name="viewport" content="width=device-width, initial-scale=1');
    expect(patched).toContain(`<meta name="theme-color" content="${PWA_THEME_COLOR}">`);
    expect(patched).toContain('<meta name="mobile-web-app-capable" content="yes">');
    expect(patched).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    // 站点图标要指向产物里已有的文件（public/icon/128.png）：不声明的话浏览器会自动请求 /favicon.ico 而 404
    expect(patched).toContain('<link rel="icon" href="/icon/128.png"');
    expect(existsSync(join(ROOT, 'public/icon/128.png'))).toBe(true);
    expect(patched).toContain('<script src="/pwa-register.js"></script>');
    const head = patched.slice(0, patched.indexOf('</head>'));
    for (const tag of ['name="viewport"', 'rel="manifest"', 'rel="icon"', 'src="/pwa-register.js"']) {
      expect(head, `${tag} 不在 <head> 里`).toContain(tag);
    }
  });

  it('移除弹窗尺寸钳制脚本及其说明注释（PWA 没有弹窗）', () => {
    expect(patched).not.toContain('popup-boot');
    expect(patched).not.toContain('尺寸钳制');
  });

  it('源页已带 viewport meta 时不再注入（2026-12-06 起源页自带，产物恰好 1 个）', () => {
    const count = (patched.match(/name="viewport"/g) ?? []).length;
    expect(count, 'viewport meta 应恰好 1 个').toBe(1);
  });

  it('只删钳制脚本那一段：首帧占位的注释与样式原样保留', () => {
    expect(patched).toContain('<!-- 首帧占位');
    expect(patched).toContain('#boot {');
    expect(patched).toContain('<div id="app"><div id="boot">正在加载工作台…</div></div>');
  });

  it('改写后仍没有内联脚本（沿用扩展页 CSP 规约，PWA 产物也能原样套同一规则）', () => {
    expect(inlineScripts(patched)).toEqual([]);
  });

  it('前面的注释不会连累后面的标签：只删紧挨钳制脚本的那个注释', () => {
    const crafted = [
      '<head>',
      '<!-- 说明 A -->',
      '<meta name="x" content="1">',
      '<!-- 说明 B -->',
      '<script src="/popup-boot.js"></script>',
      '</head>',
    ].join('\n');
    const out = patchPopupHtml(crafted);
    expect(out).toContain('<!-- 说明 A -->');
    expect(out).toContain('<meta name="x" content="1">');
    expect(out).not.toContain('说明 B');
    expect(out).not.toContain('popup-boot');
  });

  it('钳制脚本紧跟着没有注释时也认（Vite 压缩掉注释的情况）', () => {
    const out = patchPopupHtml('<head><script src="/popup-boot.js"></script><title>t</title></head>');
    expect(out).not.toContain('popup-boot');
    expect(out).toContain('<title>t</title>');
    expect(out).toContain('rel="manifest"');
  });

  it('入口页结构变了就抛错：找不到钳制脚本 / 找不到 </head>', () => {
    expect(() => patchPopupHtml('<head><title>t</title></head>')).toThrow(/找不到弹窗尺寸钳制脚本/);
    expect(() => patchPopupHtml('<script src="/popup-boot.js"></script><title>t</title>')).toThrow(/找不到 <\/head>/);
  });
});

describe('PWA：Web 清单', () => {
  const manifest = buildWebManifest({
    name: 'Torn 工作台',
    description: '只读官方 API 的数据分析工具',
  });

  it('可安装性所需的字段齐全（Chrome：name + 192/512 图标 + start_url + display）', () => {
    expect(manifest.name).toBe('Torn 工作台');
    expect(manifest.short_name).toBe('Torn 工作台');
    expect(manifest.description).toBe('只读官方 API 的数据分析工具');
    expect(manifest.lang).toBe('zh-CN');
    expect(manifest.start_url).toBe('/popup.html');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(manifest.icons.every((i) => i.type === 'image/png')).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('清单是纯 JSON（能原样写进 manifest.webmanifest）', () => {
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });

  it('清单引用的图标文件在源码里都存在（pwa/icons/）', () => {
    for (const icon of PWA_ICONS) {
      expect(existsSync(join(ROOT, 'pwa', 'icons', icon.file)), `缺 pwa/icons/${icon.file}`).toBe(true);
    }
    expect(manifest.icons.map((i) => i.src)).toEqual(PWA_ICONS.map((i) => `/icon/${i.file}`));
  });
});

describe('PWA：预缓存过滤', () => {
  it('应用壳与固定信息表都进预缓存（离线时数据表、图标都要在）', () => {
    for (const p of [
      'popup.html',
      'chunks/popup-DlUBvjsz.js',
      'assets/popup-lXkMntut.css',
      'content-scripts/dm-bridge.js',
      'data/catalog/items.json',
      'icon/128.png',
      'icon/pwa-maskable-512.png',
      'manifest.webmanifest',
      'pwa-register.js',
    ]) {
      expect(isPrecacheCandidate(p), p).toBe(true);
    }
  });

  it('扩展清单、Service Worker 自身、已不再引用的钳制脚本不进预缓存', () => {
    for (const p of ['manifest.json', 'sw.js', 'popup-boot.js']) {
      expect(isPrecacheCandidate(p), p).toBe(false);
    }
  });

  it('不在扩展名表里的文件不进预缓存；路径分隔符与大小写不影响判断', () => {
    for (const p of ['README.txt', 'sw.js.map', 'manifest.json.bak', 'noext', 'x.mjs']) {
      expect(isPrecacheCandidate(p), p).toBe(false);
    }
    expect(isPrecacheCandidate('chunks\\popup-DlUBvjsz.js')).toBe(true);
    expect(isPrecacheCandidate('data/catalog/items.JSON')).toBe(true);
  });

  it('globPatterns 与扩展名表一致', () => {
    expect(precacheGlobPattern()).toBe('**/*.{js,css,html,json,svg,png,webmanifest}');
  });
});

describe('PWA：Service Worker 注册脚本', () => {
  it('语法正确、可被解析为脚本', () => {
    // vm.Script 只编译不执行：语法错误在这里抛 SyntaxError
    expect(() => new Script(REGISTER_SCRIPT, { filename: 'pwa-register.js' })).not.toThrow();
  });

  it('注册 /sw.js、主动查更新、受控页面在新版本接管后重载一次', () => {
    expect(REGISTER_SCRIPT).toContain("register('/sw.js', { scope: '/' })");
    expect(REGISTER_SCRIPT).toContain('reg.update()');
    expect(REGISTER_SCRIPT).toContain("'controllerchange'");
    expect(REGISTER_SCRIPT).toContain('location.reload()');
    // 首次安装（页面未受控）不得挂重载监听，否则装完当场白屏刷新一次
    expect(REGISTER_SCRIPT.indexOf('if (controlled) {')).toBeLessThan(REGISTER_SCRIPT.indexOf("'controllerchange'"));
  });
});
