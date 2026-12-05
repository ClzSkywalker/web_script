// 纯函数层名单对账（代码审核 2026-12-05 A5）
// 文件头写着「纯函数」的 lib 文件，必须在 eslint.config.mjs 的 PURE_LAYER_FILES 里——
// 那道「禁 DOM / 存储 / 网络」的护栏只保护名单内的文件，而名单靠人记，审核时发现漂了近 30 个。
// 做法同 compliance 扫描：读 eslint 配置原文，不 import 它（配置是 eslint 专用的 flat config 数组）。
// 只扫 lib/app 与 lib/stores 以外的目录：这两层按定义就是编排 / 视图状态，注释里提到「纯函数」是在说别人。
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** 这两层永远是编排 / 视图状态，不算纯函数层 */
const NEVER_PURE = ['lib/app', 'lib/stores'];

/** 从 eslint.config.mjs 里取出 PURE_LAYER_FILES 的 glob（只认单引号字符串） */
function pureLayerGlobs(): string[] {
  const cfg = readFileSync(join(ROOT, 'eslint.config.mjs'), 'utf8');
  const block = /const PURE_LAYER_FILES = \[([\s\S]*?)\];/.exec(cfg);
  if (!block) throw new Error('eslint.config.mjs 里找不到 PURE_LAYER_FILES，名单可能被改名或改了写法');
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** 只支持名单里用到的写法：字面量、`*` / `?` 通配、`{a,b}` 枚举（先处理通配，再展开枚举，免得把 `(?:` 里的 ? 也换掉） */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
    .replace(/\{([^}]+)\}/g, (_m, alt: string) => `(?:${alt.replace(/,/g, '|')})`);
  return new RegExp(`^${body}$`);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

describe('纯函数层名单（eslint PURE_LAYER_FILES）', () => {
  const globs = pureLayerGlobs();
  const regexes = globs.map(globToRegExp);
  const files = walk(join(ROOT, 'lib'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => relative(ROOT, f).split('\\').join('/'))
    .filter((f) => !NEVER_PURE.some((dir) => f.startsWith(dir + '/')));
  const listed = files.filter((f) => regexes.some((r) => r.test(f)));

  /** 文件头（前 6 行）写到「纯函数」的文件 */
  const selfDeclared = files.filter((f) => /纯函数/.test(readFileSync(join(ROOT, f), 'utf8').split(/\r?\n/).slice(0, 6).join('\n')));

  it('名单每一条都真的匹配到文件（删文件后忘了删名单，这里会红）', () => {
    expect(globs.filter((glob) => !files.some((f) => globToRegExp(glob).test(f)))).toEqual([]);
  });

  it('自称纯函数的文件都在名单里：不在 = 没有「禁 DOM / 存储 / 网络」的护栏', () => {
    expect(listed.length).toBeGreaterThan(0);
    expect(selfDeclared.filter((f) => !listed.includes(f))).toEqual([]);
  });
});
