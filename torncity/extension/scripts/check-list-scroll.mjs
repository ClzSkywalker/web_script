#!/usr/bin/env node
// 列表滚动契约闸门（docs/common/UI布局规范.md §7）
//
// 为什么需要它：v0.18 之前 .tbl-wrap 靠 `flex: 1 1 auto` 从祖先 .page-primary 借高度，
// 祖先链断一环（.page-shell / .card / 块级父级）列表就无界；再叠加 `overscroll-behavior: contain`
// 把滚不动容器上的手势一起吞掉，就成了「列表不滚、页面也不滚」的死区。同一种错在扫货页、
// 物品价格页、行业两页、员工两张折叠卡上各犯过一次——靠人记记不住，所以写成机器检查。
//
// 三条硬规则（全部 error，退出码 1）：
//   R1  `.tbl-wrap` 不许自己声明纵向拉伸：`flex: <grow≠0> …` / `height: 100%` / `height: 100vh|dvh`
//       ——高度必须来自 max-height: var(--list-max-h)，不允许退回「靠父级供高」的旧模型
//   R2  `.tbl-wrap` / `.scroll-box` 的 max-height 只许用 token
//       ——禁止再出现 620px / 46vh / 24vh 这类逐页魔法数字
//   R3  `overscroll-behavior` 只许拆轴写，且纵向不许 contain
//       ——`contain` 简写会把纵向也锁死；纵向必须 auto，让手势总能链到 .content
//
// 用法：node scripts/check-list-scroll.mjs   （npm run check 的一环：compile → lint → check:scroll → test；npm run lint 不含它）

import { readFileSync } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SCAN_DIRS = ['entrypoints/popup/style', 'views', 'components'];
const EXT = /\.(css|vue)$/;

const LIST_SEL = /\.(tbl-wrap|scroll-box)\b/;
const errors = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(name)) out.push(p);
  }
  return out;
}

// .vue 只看 <style> 块；.css 全文
function styleText(file, src) {
  if (!file.endsWith('.vue')) return src;
  return [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

// 把样式文本切成 { selector, body } 块（够用即可：本项目 CSS 是格式化过的，无嵌套 at-rule 内花括号）
function blocks(css) {
  const out = [];
  for (const chunk of css.split('}')) {
    const i = chunk.lastIndexOf('{');
    if (i < 0) continue;
    out.push({ selector: chunk.slice(0, i).trim(), body: chunk.slice(i + 1) });
  }
  return out;
}

const decls = (body) =>
  body
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const k = d.indexOf(':');
      return k < 0 ? { prop: d, val: '' } : { prop: d.slice(0, k).trim(), val: d.slice(k + 1).trim() };
    });

for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, file).replace(/\\/g, '/');
    const css = stripComments(styleText(file, readFileSync(file, 'utf8')));
    for (const { selector, body } of blocks(css)) {
      const isList = LIST_SEL.test(selector);
      for (const { prop, val } of decls(body)) {
        const at = `${rel} → ${selector} { ${prop}: ${val} }`;

        if (isList && prop === 'flex') {
          const grow = Number((val.split(/\s+/)[0] ?? '0').replace(/^0+$/, '0'));
          if (Number.isFinite(grow) && grow > 0)
            errors.push(`R1 列表容器不许 flex 拉伸：${at}\n     改成 max-height: var(--list-max-h)`);
        }

        if (isList && prop === 'height' && /^(100%|100(vh|dvh|svh))$/.test(val))
          errors.push(`R1 列表容器不许撑满父级：${at}\n     高度来自 max-height: var(--list-max-h)，不要 height`);

        if (isList && prop === 'max-height' && !/var\(--list-max-h(-sm)?\)/.test(val))
          errors.push(`R2 列表限高只许用 token：${at}\n     用 var(--list-max-h)（主列表）或 var(--list-max-h-sm)（卡内小列表）`);

        if (prop === 'overscroll-behavior' && /\bcontain\b/.test(val))
          errors.push(`R3 overscroll-behavior 不许写简写：${at}\n     拆成 overscroll-behavior-x: contain / overscroll-behavior-y: auto`);

        // .content 是根滚动容器，没有上层可链，纵向 contain 是正当用途（防下拉刷新/回弹）
        if (prop === 'overscroll-behavior-y' && /\bcontain\b/.test(val) && !/\.content\b/.test(selector))
          errors.push(`R3 纵向 overscroll 不许 contain：${at}\n     纵向必须 auto，否则列表滚不动时页面也滚不动`);
      }
    }
  }
}

if (errors.length) {
  console.error(`列表滚动契约检查失败（${errors.length} 处）：\n`);
  for (const e of errors) console.error(`  ${e}\n`);
  console.error('契约见 docs/common/UI布局规范.md §7');
  process.exit(1);
}
console.log('列表滚动契约检查通过');
