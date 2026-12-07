// 荣誉奖项 · 中文词典合并脚本（D4：从社区汉化用户脚本源码提取词条 → 与目录 name/desc
// 精确匹配 → 生成 id 主键词典 public/data/awards/zh.json + 覆盖率报告）。
// 用法（先把两个词典底稿用户脚本源码下载为本地文件）：
//   node scripts/merge-awards-zh.mjs <torn-cn.user.js> [g8hh.user.js ...]
// 词源（greasyfork，源码公开可取）：
//   - Torn City 全面汉化 (Torn CN)（Euovo）  https://greasyfork.org/scripts/592859
//   - Torn 简中汉化脚本（Mimikami / g8hh）   https://greasyfork.org/scripts/545900
// 提取规则：脚本源码里 "英文原文": "中文译文" 形态的键值对（value 含中文才收）——
// 误抓的无关配置对会被后续「按目录 name/desc 精确匹配」自然过滤。
// 运行时兜底链（lib/awards/translate.ts）：id 命中 → 正则模板 → 英文；本脚本只产出第一层。
// 更新流程：词典更新（作者发版/人工校对修正）→ 重跑本脚本 → git diff 审查 → 随版本提交。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = resolve(ROOT, 'public/data/awards');

const sources = process.argv.slice(2);
if (!sources.length) {
  console.error('用法：node scripts/merge-awards-zh.mjs <user-script-1.js> [user-script-2.js ...]');
  process.exit(1);
}

// ── 读目录（必须先跑 gen-awards-catalog.mjs） ──
const readCatalog = (name) => {
  const p = join(DIR, name);
  if (!existsSync(p)) {
    console.error(`缺少 ${p} —— 先运行 node scripts/gen-awards-catalog.mjs --key <key>`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, 'utf8')).items;
};
const honors = readCatalog('honors.json');
const medals = readCatalog('medals.json');
const all = [
  ...honors.map((t) => ({ kind: 'honor', kindZh: '荣誉', ...t })),
  ...medals.map((t) => ({ kind: 'medal', kindZh: '奖章', ...t })),
];

// ── 从源码提取词条 ──
// 归一化：词典 key 带页面换行（\n，两行显示），API description 是单行——两边都压成
// 「\n→空格、多空格合一」再比较，否则条件层永远对不上（首轮实测覆盖率 3.3% 的根因）。
const norm = (s) => s
  .replace(/\\n/g, '\n')
  .replace(/\n+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const KV = /["']((?:[^"'\\\n]|\\.)+)["']\s*:\s*["']((?:[^"'\\]|\\.)+)["']/g;
const hasZh = (s) => /[\u4e00-\u9fff]/.test(s);
const isAsciiText = (s) => /^[\x20-\x7e\n]+$/.test(s);

/** source 名：文件名去扩展（torn-cn / g8hh…） */
const source = (p) => basename(p).replace(/\.user\.js$|\.js$/i, '').toLowerCase().slice(0, 24) || 'manual';

const tables = sources.map((p) => {
  const src = readFileSync(p, 'utf8');
  const map = new Map();   // 归一化英文 → 中文
  for (const m of src.matchAll(KV)) {
    const k = norm(m[1]);
    const v = m[2];
    if (!hasZh(v)) continue;                 // 只收中文译文
    if (k.length < 2 || k.length > 400) continue;
    if (!isAsciiText(k)) continue;           // key 必须是纯英文文本
    if (!map.has(k)) map.set(k, v);
  }
  console.error(`词源 ${basename(p)}：提取 ${map.size} 对词条`);
  return { name: source(p), map };
});

// ── 匹配目录 → id 主键词典 ──
const dict = {};
let nameHit = 0, descHit = 0;
const missName = [], missDesc = [];
const tryMatch = (textEn) => {
  const variants = [textEn, textEn.replace(/\n+/g, ' ').trim(), textEn.replace(/\s+/g, ' ')];
  for (const { name, map } of tables) {
    for (const v of variants) {
      const zh = map.get(v) ?? map.get(v.replace(/\n+/g, '\n'));
      if (zh) return { zh, name };
    }
  }
  return null;
};

for (const t of all) {
  const entry = { n: '', s: '' };
  const nm = tryMatch(t.name);
  if (nm) { entry.n = nm.zh; entry.s = nm.name; nameHit++; }
  else missName.push(`${t.kindZh}#${t.id} ${t.name}`);
  if (t.desc) {
    const dm = tryMatch(t.desc);
    if (dm) { entry.d = dm.zh; if (!entry.s) entry.s = dm.name; descHit++; }
    else missDesc.push(`${t.kindZh}#${t.id} ${t.name}`);
  }
  // 键 = kind:id 复合键：荣誉与奖章是两套独立 id 空间，纯 id 会串名（2026-12-07 修复）
  if (entry.n) dict[`${t.kind}:${t.id}`] = entry;
}

// ── 人工翻译层（最高优先级）：scripts/data/awards-zh-hand.json，覆盖社区词典同名键 ──
// 该文件由人工维护（键 kind:id，n=名称 d=条件），是名称层全覆盖的来源；官方新增奖项时补翻此文件。
const HAND = resolve(ROOT, 'scripts/data/awards-zh-hand.json');
let handCount = 0;
if (existsSync(HAND)) {
  const hand = JSON.parse(readFileSync(HAND, 'utf8'));
  for (const [k, v] of Object.entries(hand)) {
    if (!dict[k]) { if (v.n) nameHit++; if (v.d) descHit++; }
    dict[k] = { n: v.n ?? '', d: v.d ?? '', s: v.s || 'hand' };
    handCount++;
  }
  console.error(`人工翻译层：${handCount} 条（最高优先级，覆盖社区词典）`);
}

// ── 写 zh.json（每条一行，diff 友好） ──
const body = `{\n${Object.keys(dict).sort((a, b) => Number(a) - Number(b)).map((id) => `  ${JSON.stringify(id)}: ${JSON.stringify(dict[id])}`).join(',\n')}\n}\n`;
writeFileSync(join(DIR, 'zh.json'), body, 'utf8');

// ── 覆盖率报告 ──
const pct = (hit, total) => total ? (hit / total * 100).toFixed(1) + '%' : 'n/a';
console.error(`\n覆盖率：名称 ${nameHit}/${all.length}（${pct(nameHit, all.length)}）· 条件 ${descHit}/${all.filter((t) => t.desc).length}（${pct(descHit, all.filter((t) => t.desc).length)}）`);
console.error(`未命中名称 ${missName.length} 条（前 30）：`);
for (const s of missName.slice(0, 30)) console.error('  - ' + s);
console.error(`未命中条件 ${missDesc.length} 条（前 20）：`);
for (const s of missDesc.slice(0, 20)) console.error('  - ' + s);
console.error('\n注意：模板层（lib/awards/translate.ts）会在运行时兜底规则句式，报告里的未命中不等于最终英文残留；');
console.error('未命中清单需人工校对补翻后重跑（条目加进词源文件或直接编辑 zh.json 并把 s 标为 manual）。');
console.error(`写出 ${join(DIR, 'zh.json')}（${Object.keys(dict).length} 条）`);
