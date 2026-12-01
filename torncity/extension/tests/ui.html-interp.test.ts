// 模板插值规约：脚本里拼出来的 HTML 片段**必须**走 v-html 或元素绑定，不能写进 `{{ }}`。
// 这条测试守的是真事故（2026-12-01）：昨日对比卡的涨跌文案由 computed 返回
// `<span class="c-red">−13</span>` 这样的字符串，模板里却用 `{{ deltaTxt }}` 插值，
// 结果页面上直接印出裸 HTML 文本。这批代码从旧的 innerHTML 渲染函数移植而来，移植时丢了转义边界。
// 规约：返回值里带标签的标识符只能绑到 v-html / :class / :style 上。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['views', 'components'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.vue')) out.push(p);
  }
  return out;
}

const FILES = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d)));

/** 声明块里出现「字符串中的标签」的标识符；按行跟括号深度，只覆盖它自己那一段 */
function htmlProducers(src: string): string[] {
  const start = src.indexOf('<script');
  if (start < 0) return [];
  const lines = src.slice(start).split('\n');
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const decl = lines[i].match(/^\s*(?:const|let|function)\s+([A-Za-z_$][\w$]*)/);
    if (!decl) continue;
    let depth = 0;
    let hasTag = false;
    let j = i;
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (/['"`][^'"`]*<\w+[\s>/]/.test(line)) hasTag = true;
      for (const ch of line) {
        if ('([{'.includes(ch)) depth++;
        else if (')]}'.includes(ch)) depth--;
      }
      if (depth <= 0) break;
    }
    if (hasTag) names.push(decl[1]);
    i = j;
  }
  return names;
}

describe('Vue 模板插值规约', () => {
  it('不把拼好的 HTML 字符串塞进 {{ }}（会显示成裸标签）', () => {
    const bad: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(file, 'utf8');
      const names = htmlProducers(src);
      if (!names.length) continue;
      const tplEnd = src.indexOf('<script');
      const tpl = tplEnd > 0 ? src.slice(0, tplEnd) : src;
      for (const m of tpl.matchAll(/\{\{([^}]*)\}\}/g)) {
        const expr = m[1];
        for (const name of names) {
          if (new RegExp(`\\b${name}\\b`).test(expr)) {
            bad.push(`${relative(ROOT, file)} → {{${expr.trim()}}} 插值了 HTML 片段 ${name}`);
          }
        }
      }
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('检测本身有效（事故原样命中，纯文本不误报）', () => {
    const sample = [
      '<template><i>{{ deltaTxt }} · {{ plain }}</i></template><script setup lang="ts">',
      "const plain = computed(() => capacity.value != null ? '1/2' : '1/?');",
      'const deltaTxt = computed(() => {',
      '  const v = st.diff?.totalDelta ?? 0;',
      '  const cls = v > 0 ? `+${v}` : `-${v}`;',
      '  return v > 0 ? `<span class="c-green">${cls}</span>` : \'<span class="dim">±0</span>\';',
      '});',
      '</script>',
    ].join('\n');
    expect(htmlProducers(sample)).toEqual(['deltaTxt']);
  });
});
