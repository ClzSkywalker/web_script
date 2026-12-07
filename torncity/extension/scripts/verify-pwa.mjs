// PWA 构建产物校验：构建后跑一次，全部对上才以 0 退出（npm run build:pwa 已包含）。
// 用法：node scripts/verify-pwa.mjs [产物目录]   默认 .output/chrome-mv3-pwa
//   1. 预缓存覆盖：产物里每个应缓存的文件都在 sw.js 的预缓存清单里，清单里也没有多余项
//   2. 入口页：PWA 标签齐全、不再引用 popup-boot.js、没有内联脚本，引用的文件都在
//   3. Web 清单：可安装性字段齐全，引用的图标文件都在
//   4. 注册脚本与源码一致；sw.js 里带着导航回退与「新版本立即接管」
// sw.js 是压缩过的（标识符已混淆），预缓存清单按「数组元素全是 {url, revision} 对象」这个形状提取，
// 不依赖函数名。需要 Node 24（直接 import .ts，与本项目开发环境一致）。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  PWA_ENTRY_HTML,
  PWA_ICONS,
  PWA_MANIFEST_FILE,
  PWA_REGISTER_FILE,
  PWA_SW_FILE,
  REGISTER_SCRIPT,
  isPrecacheCandidate,
} from './pwa-model.ts';

const root = resolve(process.argv[2] || '.output/chrome-mv3-pwa');
const problems = [];
const fail = (msg) => problems.push(msg);

function walk(dir, base = '') {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push(rel);
  }
  return out;
}

/** 从 sw.js 源码里取出预缓存清单（数组）。压缩与未压缩两种形态都认；取不到返回 null。 */
function precacheEntries(sw) {
  // 第一条目的开头：{ 后面紧跟 url 或 revision 键，值是字符串 / null
  const first = sw.search(/\{\s*"?(?:url|revision)"?\s*:\s*(?:"|null)/);
  if (first < 0) return null;
  const start = sw.lastIndexOf('[', first);
  let depth = 0;
  let inString = false;
  for (let i = start; i >= 0 && i < sw.length; i++) {
    const c = sw[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        const body = sw.slice(start, i + 1).replace(/([,{]\s*)(url|revision)(\s*:)/g, '$1"$2"$3');
        try {
          return JSON.parse(body);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

if (!existsSync(join(root, PWA_SW_FILE))) {
  console.error(`✗ ${root} 里没有 ${PWA_SW_FILE}：这不是 PWA 构建产物（需要 wxt build --mode pwa -e popup）`);
  process.exit(1);
}

// ── 1. 预缓存覆盖 ──
const files = walk(root);
const expected = files.filter(isPrecacheCandidate).sort();
const sw = readFileSync(join(root, PWA_SW_FILE), 'utf8');
const entries = precacheEntries(sw);
if (!entries) {
  fail(`无法从 ${PWA_SW_FILE} 里解析出预缓存清单（Workbox 输出格式可能变了，见 scripts/verify-pwa.mjs 的 precacheEntries）`);
} else {
  const urls = entries.map((e) => e.url);
  const urlSet = new Set(urls);
  const missing = expected.filter((u) => !urlSet.has(u));
  const extra = urls.filter((u) => !expected.includes(u));
  const duplicated = urls.filter((u, i) => urls.indexOf(u) !== i);
  if (missing.length) fail(`应缓存但不在预缓存清单里（离线时会缺）：\n    ${missing.join('\n    ')}`);
  if (extra.length) fail(`预缓存清单里多出不认识的条目：\n    ${extra.join('\n    ')}`);
  if (duplicated.length) fail(`预缓存清单里有重复条目：\n    ${duplicated.join('\n    ')}`);
}

// ── 2. 入口页 ──
const htmlPath = join(root, PWA_ENTRY_HTML);
if (!existsSync(htmlPath)) {
  fail(`产物里没有入口页 ${PWA_ENTRY_HTML}`);
} else {
  const html = readFileSync(htmlPath, 'utf8');
  for (const tag of [
    '<meta name="viewport" content="width=device-width, initial-scale=1',
    '<meta name="theme-color" content="#121417">',
    '<meta name="mobile-web-app-capable" content="yes">',
    `<link rel="icon" href="/icon/128.png" sizes="128x128" type="image/png">`,
    `<link rel="manifest" href="/${PWA_MANIFEST_FILE}">`,
    `<script src="/${PWA_REGISTER_FILE}"></script>`,
  ]) {
    if (!html.includes(tag)) fail(`入口页缺少标签：${tag}`);
  }
  if (html.includes('popup-boot')) fail('入口页仍在引用 popup-boot.js（弹窗尺寸钳制会把页面锁成 780×600）');
  // viewport 恰好 1 个：源页（2026-12-06 起）自带 + PWA 构建检测到已有就不再注入；出现 0 个或 2 个都是接线坏了
  const viewportCount = (html.match(/name="viewport"/g) ?? []).length;
  if (viewportCount !== 1) fail(`入口页 viewport meta 应恰好 1 个，实际 ${viewportCount} 个`);
  const inline = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]).filter((tag) => !/\bsrc\s*=/.test(tag));
  if (inline.length) fail(`入口页出现内联脚本：${inline.join(' ')}`);
  for (const [, ref] of html.matchAll(/\b(?:src|href)="(\/[^"]+)"/g)) {
    if (!existsSync(join(root, ref.slice(1)))) fail(`入口页引用的文件不存在：${ref}`);
  }
}

// ── 3. Web 清单 ──
const manifestPath = join(root, PWA_MANIFEST_FILE);
if (!existsSync(manifestPath)) {
  fail(`产物里没有 ${PWA_MANIFEST_FILE}`);
} else {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.name || !manifest.short_name) fail('清单缺少 name / short_name');
  if (manifest.start_url !== `/${PWA_ENTRY_HTML}` || manifest.scope !== '/') fail(`清单的 start_url/scope 不对：${manifest.start_url} / ${manifest.scope}`);
  if (manifest.display !== 'standalone') fail(`清单的 display 应为 standalone，实际 ${manifest.display}`);
  const sizes = new Set((manifest.icons || []).map((i) => i.sizes));
  for (const need of ['192x192', '512x512']) {
    if (!sizes.has(need)) fail(`清单缺少 ${need} 图标（Chrome 安装的硬条件）`);
  }
  for (const icon of manifest.icons || []) {
    if (!existsSync(join(root, icon.src.slice(1)))) fail(`清单引用的图标不存在：${icon.src}`);
  }
  for (const icon of PWA_ICONS) {
    if (!(manifest.icons || []).some((i) => i.src === `/icon/${icon.file}`)) fail(`清单里没有 /icon/${icon.file}`);
  }
}

// ── 4. 注册脚本与 Service Worker 行为 ──
const registerPath = join(root, PWA_REGISTER_FILE);
if (!existsSync(registerPath)) {
  fail(`产物里没有 ${PWA_REGISTER_FILE}`);
} else if (readFileSync(registerPath, 'utf8') !== REGISTER_SCRIPT) {
  fail(`产物里的 ${PWA_REGISTER_FILE} 与 scripts/pwa-model.ts 的 REGISTER_SCRIPT 不一致（产物不是最新构建？）`);
}
for (const [needle, what] of [
  [`"/${PWA_ENTRY_HTML}"`, '导航回退到入口页'],
  ['skipWaiting()', '新版本立即激活（skipWaiting）'],
  ['clients.claim()', '接管已打开的页面（clientsClaim）'],
]) {
  if (!sw.includes(needle)) fail(`${PWA_SW_FILE} 里找不到 ${what}：${needle}`);
}

if (problems.length) {
  console.error(`✗ PWA 产物校验未通过（${root}）：\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
const cachedBytes = expected.reduce((sum, u) => sum + statSync(join(root, u)).size, 0);
const skipped = files.filter((u) => !isPrecacheCandidate(u));
console.log(`✓ PWA 产物校验通过：共 ${files.length} 个文件；预缓存 ${expected.length} 个（${(cachedBytes / 1024 / 1024).toFixed(2)} MB）；` +
  `不缓存 ${skipped.length} 个（${skipped.join('、')}）  目录：${root}`);
