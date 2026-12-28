// 合规：URL 白名单扫描（移植自旧 tests/run-tests.js；扫描目标改为新架构 lib/ + entrypoints/ + views/ + components/）
// 规则：源码中仅允许 api.torn.com（官方只读请求）、ffscouter.com（BS 估算/FF 数据源，
//       第三方公开 API，用户明确决策采用并在 docs/帮派战目标看板/需求文档.md 记录）、
//       weav3r.dev（扫货只读其官方公开 API，docs/weav3r/需求文档-扫货.md §0.1 红线评估已过）、
//       tornsy.com（股票模块只读公开日线，docs/股票/需求文档.md §0.1 / 技术文档 §3.2）、
//       api.lzpt.io（NPC Loot 排期公开只读，无 key、CORS *，docs/npc-loot/需求文档.md §0.1 / 技术文档 §3.1）、
//       www.torn.com（profiles.php / page.php?sid=attack 展示链接，用户手点非请求）、
//       factiontags.torn.com（Torn 官方帮派徽章图片 CDN，<img> 展示资源）
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_HOSTS = new Set(['api.torn.com', 'ffscouter.com', 'torn-oracle.duckdns.org', 'weav3r.dev', 'tornsy.com', 'api.lzpt.io']);
// www.torn.com 前缀整体放行：展示链接（profiles/attack，用户手点非请求）+ tabs.query 匹配模式
// （https://www.torn.com/*，chatClient 定位 torn.com 标签页）——均为游戏站自身，非第三方
// discord.gg：weav3r 支持渠道的展示链接（设置页引导文案），非请求面——白名单精确到这一条，不放行整个域
const ALLOWED_LINKS = /^https:\/\/(www\.torn\.com\/|factiontags\.torn\.com\/|discord\.gg\/BrXXSG4Zpe)/;

function* walkFiles(dir: string, exts: string[]): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walkFiles(full, exts);
    else if (exts.some((e) => name.endsWith(e))) yield full;
  }
}

describe('合规：URL 白名单扫描', () => {
  it('源码 URL 仅允许 api.torn.com / ffscouter.com（请求）与 www.torn.com、factiontags（展示链接/匹配模式）', () => {
    const violations: string[] = [];
    const files = [
      ...walkFiles(join(ROOT, 'lib'), ['.ts']),
      ...walkFiles(join(ROOT, 'entrypoints'), ['.ts', '.vue', '.html']),
      // 视图层与组件层同纳入防线：将来有人塞第三方请求/脚本 URL 会被测试拦下
      ...walkFiles(join(ROOT, 'views'), ['.ts', '.vue']),
      ...walkFiles(join(ROOT, 'components'), ['.ts', '.vue']),
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/https?:\/\/[^\s"'`<>)]+/g)) {
        const url = m[0].replace(/[.,;]+$/, '');
        let host = 'unknown';
        try { host = new URL(url).hostname; } catch { violations.push(`解析失败: ${url}`); continue; }
        if (ALLOWED_HOSTS.has(host)) continue;
        if (ALLOWED_LINKS.test(url)) continue;
        violations.push(`${file}: ${url}`);
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});

// 白名单只管「字面量里的 host」，挡不住有人在新文件里 fetch 一个动态拼出来的 URL。
// 这条断言把「谁能发请求」限死在客户端与本地静态资源装载器上（审核 E2）。
describe('合规：请求面收口', () => {
  it('lib/ 与 entrypoints/ 里只有登记过的文件能调用 fetch', () => {
    const allowed = new Set([
      join(ROOT, 'lib/core/api.ts'),              // 官方 API 客户端
      join(ROOT, 'lib/faction-war/ffscouter.ts'), // 用户决策的第三方数据源
      join(ROOT, 'lib/core/ffscouter.ts'),        // 同上：战力/FF 客户端下沉到公共层（帮派战 + 悬赏看板共用）
      join(ROOT, 'lib/travel/api.ts'),            // 同上：飞花（Torn Oracle 只读接口，用户提供的 token）
      join(ROOT, 'lib/deals/client.ts'),          // 同上：weav3r 官方公开 API（扫货，docs/weav3r/技术文档-扫货.md §3）
      join(ROOT, 'lib/stocks/tornsy.ts'),         // 同上：Tornsy 公开日线（股票研究页，docs/股票/技术文档.md §3.2）
      join(ROOT, 'lib/npc-loot/lzpt.ts'),          // 同上：LZPT 公开排期（NPC Loot，docs/npc-loot/技术文档.md §3.1）
      join(ROOT, 'lib/catalog/loader.ts'),        // 扩展包内静态 JSON（本地资源，不是网络面）
      join(ROOT, 'lib/industry/catalog.ts'),      // 同上
      join(ROOT, 'lib/economy/logCatalogLoader.ts'), // 日志索引表（扩展包内静态 JSON）
      join(ROOT, 'lib/awards/catalog.ts'),           // 奖项目录快照（扩展包内静态 JSON，D7）
      join(ROOT, 'lib/awards/dict.ts'),              // 荣誉奖项翻译词典（扩展包内静态 JSON，D4）
    ]);
    const offenders: string[] = [];
    for (const file of [
      ...walkFiles(join(ROOT, 'lib'), ['.ts']),
      ...walkFiles(join(ROOT, 'entrypoints'), ['.ts', '.vue']),
    ]) {
      if (allowed.has(file)) continue;
      if (/\bfetch\s*\(/.test(readFileSync(file, 'utf8'))) offenders.push(file);
    }
    expect(offenders, `新增请求面必须走 core/api.ts，或显式登记到这条测试里：${offenders.join(', ')}`).toEqual([]);
  });
});

// 权限面快照：任何人往 manifest 加权限/域名都必须改这条测试 = 强制走一次合规评审（审核 E2 / C3）。
describe('合规：manifest 权限面', () => {
  it('权限列表与登记值一致（tabs 已在 v0.6.31 收窄为 www.torn.com host 权限）', () => {
    const src = readFileSync(join(ROOT, 'wxt.config.ts'), 'utf8');
    const grab = (key: string): string[] => {
      const m = new RegExp(`(?<![_a-z])${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(src);
      if (!m) throw new Error(`wxt.config.ts 里找不到 ${key}`);
      return m[1].split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    };
    // clipboardWrite + offscreen（v0.17.6）：点扫货通知跳 bazaar 时把命中物品名写进本地剪贴板；
    // SW 无 DOM，必须借 CLIPBOARD offscreen document。无网络请求、无游戏操作，只影响用户剪贴板。
    expect(grab('permissions')).toEqual(['storage', 'alarms', 'downloads', 'notifications', 'clipboardWrite', 'offscreen']);
    expect(grab('host_permissions')).toEqual(['https://api.torn.com/*', 'https://www.torn.com/*', 'https://weav3r.dev/*', 'https://tornsy.com/*', 'https://api.lzpt.io/*']);
    expect(grab('optional_host_permissions')).toEqual(['https://ffscouter.com/*', 'https://torn-oracle.duckdns.org/*', 'https://*/*', 'http://*/*']);
  });
});
