// 合规：URL 白名单扫描（移植自旧 tests/run-tests.js；扫描目标改为新架构 lib/ + entrypoints/ + views/ + components/）
// 规则：源码中仅允许 api.torn.com（官方只读请求）、ffscouter.com（BS 估算/FF 数据源，
//       第三方公开 API，用户明确决策采用并在 docs/帮派战目标看板/需求文档.md 记录）
//       与 www.torn.com（profiles.php / page.php?sid=attack 展示链接，用户手点非请求）、
//       factiontags.torn.com（Torn 官方帮派徽章图片 CDN，<img> 展示资源）
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_HOSTS = new Set(['api.torn.com', 'ffscouter.com']);
// www.torn.com 前缀整体放行：展示链接（profiles/attack，用户手点非请求）+ tabs.query 匹配模式
// （https://www.torn.com/*，chat.ts 定位 torn.com 标签页）——均为游戏站自身，非第三方
const ALLOWED_LINKS = /^https:\/\/(www\.torn\.com\/|factiontags\.torn\.com\/)/;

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
