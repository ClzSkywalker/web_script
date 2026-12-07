// 荣誉奖项 · 目录快照生成脚本（D7：构建期一次性实拉官方 /v2/torn/honors|medals 全量，
// 精简字段后写入 public/data/awards/*.json，随扩展分发；运行时零请求）。
// 用法（需要你的 API key，Public 级即可）：
//   node scripts/gen-awards-catalog.mjs --key XXXX
//   node scripts/gen-awards-catalog.mjs --key XXXX --out ../public/data/awards   （默认同款路径）
// 更新流程：官方新增奖项 → 重跑本脚本 → git diff 审查（只应出现新增/少量变更）→ 随版本提交。
// 本脚本不在 eslint 检查范围（规则只匹配 *.ts / *.vue），改完请 `node --check`。
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public/data/awards');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
}

const key = arg('key');
if (!key) {
  console.error('用法：node scripts/gen-awards-catalog.mjs --key <你的 API key> [--out <目录>]');
  process.exit(1);
}
const outDir = resolve(ROOT, arg('out') || 'public/data/awards');

const API_BASE = 'https://api.torn.com/v2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** v2 请求（兼容顶层 / data 包裹两种响应形态） */
async function v2(path) {
  const url = `${API_BASE}${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}&comment=TornCompanyHelper`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`${path} → API 错误 ${json.error.code}: ${json.error.error}`);
  return json;
}

const pick = (json, field) =>
  (json?.[field] ?? json?.data?.[field] ?? json?.data ?? null);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** TornHonor/TornMedal → 目录条目（字段精简：见 docs/荣誉奖项/技术文档.md §2.1） */
function toItem(row, typeTitleOf) {
  const typeTitle = typeTitleOf(row);
  return {
    id: num(row.id),
    name: String(row.name ?? ''),
    desc: String(row.description ?? ''),
    cat: typeTitle,
    rarity: row.rarity ?? null,
    circ: num(row.circulation),
    equipped: num(row.equipped),
    crimesV: row.crimes_version ?? null,
  };
}

async function genOne(field, endpoint, typeTitleOf) {
  const json = await v2(endpoint);
  await sleep(300);   // 两次请求间留串行间隔（官方 100/min，两次远不到限额）
  const rows = pick(json, field);
  if (!Array.isArray(rows)) throw new Error(`${endpoint} 响应缺 ${field} 数组`);
  const items = rows
    .map((r) => toItem(r, typeTitleOf))
    .filter((t) => t.id != null)
    .sort((a, b) => a.id - b.id);
  return { v: 1, generatedAt: new Date().toISOString(), items };
}

/** v2 的 type 是 { id, title } 对象；防御 title 缺失 */
const typeOf = (row) => String(row?.type?.title ?? row?.type?.name ?? row?.category ?? 'misc');

console.error('拉取 /v2/torn/honors …');
const honors = await genOne('honors', '/torn/honors', typeOf);
console.error(`  荣誉 ${honors.items.length} 条`);
console.error('拉取 /v2/torn/medals …');
const medals = await genOne('medals', '/torn/medals', typeOf);
console.error(`  奖章 ${medals.items.length} 条`);

mkdirSync(outDir, { recursive: true });
// 每条一行（git diff 友好：新增奖项 = 新增一行）
const write = (name, data) => {
  const body = `{\n  "v": ${data.v},\n  "generatedAt": "${data.generatedAt}",\n  "items": [\n${data.items.map((t) => '    ' + JSON.stringify(t)).join(',\n')}\n  ]\n}\n`;
  const p = join(outDir, name);
  writeFileSync(p, body, 'utf8');
  console.error(`写出 ${p}（${data.items.length} 条）`);
};
write('honors.json', honors);
write('medals.json', medals);
console.error('完成。请 git diff 审查后随版本提交。');
