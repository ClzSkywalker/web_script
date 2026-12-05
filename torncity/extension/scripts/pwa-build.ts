// PWA 构建编排（有文件读写）：挂在 WXT 的 build:done 钩子上，只在 `wxt build --mode pwa` 时干活。
// 为什么不直接用 vite-plugin-pwa 的 Vite 插件——WXT 的构建顺序是：
//   逐组跑 Vite 构建 → 把 HTML 从 entrypoints/<name>/index.html 搬到产物根 → 复制 public/ → 写扩展清单 → build:done
// Vite 插件在第一步内部就生成 Service Worker，那时 public/ 下的文件（固定信息表、图标）还没进产物、
// HTML 也还没搬家，预缓存清单会对不上：离线能开页面，但数据表全缺。
// build:done 在全部步骤之后触发，产物已是最终形态。
// （vite-plugin-pwa 2.0 也不转出底层生成器、其入口在纯 Node 下无法导入，所以直接依赖 workbox-build——
//   它就是 vite-plugin-pwa 背后生成 Service Worker 的那个库。）
// 纯逻辑在 scripts/pwa-model.ts；构建与验证步骤见 docs/common/PWA-技术文档.md §4、§10。
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildOutput, Wxt } from 'wxt';
import {
  PWA_ENTRY_HTML,
  PWA_ICON_DIR,
  PWA_ICONS,
  PWA_MANIFEST_FILE,
  PWA_REGISTER_FILE,
  PWA_SW_FILE,
  PRECACHE_EXCLUDED_FILES,
  REGISTER_SCRIPT,
  buildWebManifest,
  patchPopupHtml,
  precacheGlobPattern,
} from './pwa-model';

/** 单个文件超过这个大小就不缓存（Workbox 默认 2 MiB；本项目最大的产物文件约 537 KB，留足余量） */
const MAX_PRECACHE_FILE_BYTES = 4 * 1024 * 1024;

/**
 * WXT 的 build:done 钩子（在 wxt.config.ts 里挂上）。产物定稿后：
 *   1. 图标：pwa/icons/ → 产物 icon/
 *   2. Web 清单 manifest.webmanifest + Service Worker 注册脚本 pwa-register.js
 *   3. 入口页改写（scripts/pwa-model.ts 的 patchPopupHtml）
 *   4. 对最终形态的产物生成 sw.js（Workbox 预缓存清单）
 * 应用名与描述取自刚生成的扩展清单，和扩展保持同源。
 */
export async function pwaBuildDone(wxt: Wxt, output: Readonly<BuildOutput>): Promise<void> {
  const { mode, root, outDir } = wxt.config;
  if (mode !== 'pwa') return; // 扩展构建：不产生任何 PWA 文件

  const { logger } = wxt;
  const entryHtmlPath = join(outDir, PWA_ENTRY_HTML);
  let entryHtml: string;
  try {
    entryHtml = await readFile(entryHtmlPath, 'utf8');
  } catch {
    throw new Error(`PWA 构建要求产物里有入口页 ${PWA_ENTRY_HTML}：构建命令需带 -e popup（未找到 ${entryHtmlPath}）`);
  }

  // 1. 图标（public/icon/ 里的扩展图标已被 WXT 复制过来，这里补 PWA 专用尺寸）
  const iconDir = join(outDir, PWA_ICON_DIR);
  await mkdir(iconDir, { recursive: true });
  for (const icon of PWA_ICONS) {
    await copyFile(join(root, 'pwa', 'icons', icon.file), join(iconDir, icon.file));
  }

  // 2. Web 清单与注册脚本
  const manifest = buildWebManifest({ name: output.manifest.name, description: output.manifest.description });
  await writeFile(join(outDir, PWA_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(outDir, PWA_REGISTER_FILE), REGISTER_SCRIPT);

  // 3. 入口页改写
  await writeFile(entryHtmlPath, patchPopupHtml(entryHtml));

  // 4. Service Worker。runtimeCaching 留空：只管应用壳，发往 API 的请求一律直连，不经 Service Worker
  const { generateSW } = await import('workbox-build');
  const result = await generateSW({
    globDirectory: outDir,
    globPatterns: [precacheGlobPattern()],
    globIgnores: [...PRECACHE_EXCLUDED_FILES],
    maximumFileSizeToCacheInBytes: MAX_PRECACHE_FILE_BYTES,
    navigateFallback: `/${PWA_ENTRY_HTML}`,
    runtimeCaching: [],
    skipWaiting: true,
    clientsClaim: true,
    cleanupOutdatedCaches: true,
    // Workbox 默认会为 sw.js 额外生成 source map（160 KB，只有 20 KB 的脚本用不上）
    sourcemap: false,
    inlineWorkboxRuntime: true,
    swDest: join(outDir, PWA_SW_FILE),
  });
  logger.success(`PWA：已生成 ${PWA_SW_FILE}，预缓存 ${result.count} 个文件（${(result.size / 1024).toFixed(0)} KB）`);
  for (const warning of result.warnings) logger.warn(`PWA（workbox）：${warning}`);
}
