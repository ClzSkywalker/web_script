#!/usr/bin/env node
// 行业分析 · 静态资料生成器（技术文档 §3.2）
// 产出 public/data/catalog/company-types.json：39 类公司的启动成本 / 默认人数 / 岗位 / 特殊能力。
//
// 两种数据源：
//   --api        官方 GET /torn?selections=companies（需 TORN_API_KEY；一次请求覆盖 39 类的
//                cost / employees / positions / specials / stock，是正式来源）
//   --from-wiki  离线兜底：解析 tornado 公司 wiki 快照（_analysis/wiki-company.txt + wiki-specials.txt）
//                只能给成本 / 默认人数 / 特殊能力，岗位表为空 → 运行时 F7 显示"待补全"
//
// 用法：
//   TORN_API_KEY=xxx node scripts/gen-industry-catalog.mjs --api
//   node scripts/gen-industry-catalog.mjs --from-wiki
//
// 安全：全部校验通过才原子写入（.tmp → rename）；任何一步失败直接退出且不碰磁盘。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'public/data/catalog/company-types.json');
const WIKI_COMPANY = join(ROOT, '../_analysis/wiki-company.txt');
const WIKI_SPECIALS = join(ROOT, '../_analysis/wiki-specials.txt');
const I18N = join(HERE, 'company-i18n.json');          // 英文原文 → 中文（人工维护，可选但强烈建议）

/** 官方公司类型：id ↔ 英文名（typeId 17 不存在，官方共 39 类） */
const TYPE_NAMES = {
  1: 'Hair Salon', 2: 'Law Firm', 3: 'Flower Shop', 4: 'Car Dealership', 5: 'Clothing Store',
  6: 'Gun Shop', 7: 'Game Shop', 8: 'Candle Shop', 9: 'Toy Shop', 10: 'Adult Novelties',
  11: 'Cyber Cafe', 12: 'Grocery Store', 13: 'Theater', 14: 'Sweet Shop', 15: 'Cruise Line',
  16: 'Television Network', 18: 'Zoo', 19: 'Firework Stand', 20: 'Property Broker',
  21: 'Furniture Store', 22: 'Gas Station', 23: 'Music Store', 24: 'Nightclub', 25: 'Pub',
  26: 'Gents Strip Club', 27: 'Restaurant', 28: 'Oil Rig', 29: 'Fitness Center',
  30: 'Mechanic Shop', 31: 'Amusement Park', 32: 'Lingerie Store', 33: 'Meat Warehouse',
  34: 'Farm', 35: 'Software Corporation', 36: 'Ladies Strip Club', 37: 'Private Security Firm',
  38: 'Mining Corporation', 39: 'Detective Agency', 40: 'Logistics Management',
};

/** 展示用中文名（官方无此字段，本地补充；缺失时前端只用英文名） */
const NAMES_CN = {
  1: '理发店', 2: '律师事务所', 3: '花店', 4: '汽车经销', 5: '服装店', 6: '枪店', 7: '游戏店',
  8: '蜡烛店', 9: '玩具店', 10: '成人用品', 11: '网吧', 12: '杂货店', 13: '剧院', 14: '甜品店',
  15: '邮轮', 16: '电视网', 18: '动物园', 19: '烟花摊', 20: '房产经纪', 21: '家具店', 22: '加油站',
  23: '唱片店', 24: '夜店', 25: '酒吧', 26: '男脱衣舞俱乐部', 27: '餐厅', 28: '钻井平台',
  29: '健身中心', 30: '修车店', 31: '游乐园', 32: '内衣店', 33: '肉类仓库', 34: '农场',
  35: '软件公司', 36: '女脱衣舞俱乐部', 37: '私人安保', 38: '矿业公司', 39: '侦探所', 40: '物流管理',
};

const STAT_KEYS = ['manual_labor', 'intelligence', 'endurance'];
const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

function loadI18n() {
  try {
    const raw = JSON.parse(readFileSync(I18N, 'utf8'));
    const pos = new Map(Object.entries(raw.positions ?? {}).map(([k, v]) => [norm(k), v]));
    const sp = new Map(Object.entries(raw.specials ?? {}).map(([k, v]) => [norm(k), v]));
    return { pos, sp };
  } catch {
    console.warn('! 未找到 scripts/company-i18n.json：本次生成不含中文（UI 回退英文）');
    return null;
  }
}

const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const byName = new Map(Object.entries(TYPE_NAMES).map(([id, name]) => [name.toLowerCase(), Number(id)]));

// ───────── 源 1：官方 API（v1 torn?selections=companies，全局缓存选择） ─────────
// 实测返回（2026-12-01）：
//   companies: { "<typeId>": { name, cost, default_employees,
//     positions: { "<岗位名>": { man_required,int_required,end_required,man_gain,int_gain,end_gain,special_ability,description } },
//     specials:  { "<名称>":   { effect, cost, rating_required } },
//     stock:     { "<商品名>": { cost, rrp } } } }
async function fromApi(i18n) {
  const key = process.env.TORN_API_KEY;
  if (!key) die('缺少 TORN_API_KEY（--api 模式需要官方公开 key）');
  const url = `https://api.torn.com/torn/?selections=companies&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  if (!res.ok) die(`HTTP ${res.status} ${res.statusText}`);
  const json = await res.json();
  if (json?.error) die(`Torn API 错误 ${json.error.code}: ${json.error.error}`);
  const bag = json?.companies ?? json?.company ?? null;
  if (!bag || typeof bag !== 'object') die(`无法识别的响应形态，实际键：${Object.keys(json).join(', ')}`);

  return Object.entries(bag).map(([rawId, c]) => {
    const id = Number(rawId);
    const positions = Object.entries(c.positions ?? {}).map(([pname, p]) => ({
      name: String(pname),
      description: String(p.description ?? ''),
      descriptionCN: i18n ? (i18n.pos.get(norm(p.description)) ?? '') : undefined,
      ability: String(p.special_ability ?? 'None'),
      required: pickStats({ manual_labor: p.man_required, intelligence: p.int_required, endurance: p.end_required }),
      dailyGains: pickStats({ manual_labor: p.man_gain, intelligence: p.int_gain, endurance: p.end_gain }),
    }));
    const specials = Object.entries(c.specials ?? {}).map(([sname, sp]) => ({
      rating: num(sp.rating_required),
      name: String(sname),
      cost: num(sp.cost),
      passive: num(sp.cost) === 0,
      description: String(sp.effect ?? ''),
      effectCN: i18n ? (i18n.sp.get(norm(sp.effect)) ?? '') : undefined,
    }));
    return {
      id,
      name: TYPE_NAMES[id] ?? String(c.name ?? `Type ${id}`),
      nameCN: NAMES_CN[id],
      cost: num(c.cost),
      employees: num(c.default_employees ?? c.employees),
      positions,
      specials,
    };
  });
}

function pickStats(t) {
  const out = { manual_labor: 0, intelligence: 0, endurance: 0 };
  if (!t || typeof t !== 'object') return out;
  for (const k of STAT_KEYS) out[k] = num(t[k]);
  return out;
}

// ───────── 源 2：wiki 快照（离线兜底） ─────────
function fromWiki() {
  const companyTxt = readFileSync(WIKI_COMPANY, 'utf8');
  // 正文里也有 "Companies List page" 这种引用，按"标题 + Company/Cost 表头"定位真正的表
  const flat = companyTxt.replace(/\r\n/g, '\n');
  const start = flat.indexOf('Companies List\nCompany\nCost');
  if (start < 0) die('wiki-company.txt 里找不到 Companies List 表头');

  const seg = flat.slice(start, start + 6000);
  const cells = seg.split('\n')
    .map((l) => l.replace(/^\s*\|/, '').trim())
    .filter((l) => l && !/^(Company|Cost|Size|Companies List)$/.test(l));

  const basics = new Map();
  for (let i = 0; i + 2 < cells.length; i += 3) {
    const name = cells[i];
    const cost = num(cells[i + 1]);
    const size = num(cells[i + 2]);
    if (!name || !cost || !size) break;
    basics.set(name.toLowerCase(), { cost, employees: size });
  }

  const specialTxt = readFileSync(WIKI_SPECIALS, 'utf8');
  const scells = specialTxt.split('|').map((c) => c.replace(/\s+/g, ' ').trim());
  const i0 = scells.indexOf('Adult Novelties');
  if (i0 < 0) die('wiki-specials.txt 里找不到特殊能力表起点');
  const specials = new Map();
  for (let i = i0; i + 4 < scells.length; i += 5) {
    const comp = scells[i];
    const star = num(scells[i + 1]);
    if (!star) break;
    const rows = specials.get(comp) ?? [];
    const costRaw = scells[i + 3];
    rows.push({
      rating: star,
      name: scells[i + 2],
      cost: /passive/i.test(costRaw) ? 0 : num(costRaw),
      passive: /passive/i.test(costRaw),
      description: scells[i + 4],
    });
    specials.set(comp, rows);
  }

  const types = Object.entries(TYPE_NAMES).map(([id, name]) => {
    const base = basics.get(name.toLowerCase());
    if (!base) die(`wiki Companies List 缺少 ${name}（typeId ${id}）`);
    const sp = specials.get(name) ?? [];
    return { id: Number(id), name, nameCN: NAMES_CN[Number(id)], cost: base.cost, employees: base.employees, positions: [], specials: sp };
  });
  return types;
}

// ───────── 校验 ─────────
function validateI18n(types) {
  const missPos = new Set();
  const missSp = new Set();
  for (const t of types) {
    for (const p of t.positions) if (!p.descriptionCN) missPos.add(norm(p.description));
    for (const s of t.specials) if (!s.effectCN) missSp.add(norm(s.description));
  }
  if (missPos.size || missSp.size) {
    for (const m of [...missPos].slice(0, 5)) console.error(`  ✗ 岗位缺中文: ${m.slice(0, 80)}`);
    for (const m of [...missSp].slice(0, 5)) console.error(`  ✗ 特殊能力缺中文: ${m.slice(0, 80)}`);
    die(`中文覆盖不全：岗位缺 ${missPos.size} 条 / 特殊能力缺 ${missSp.size} 条（补 scripts/company-i18n.json）`);
  }
}

function validate(types, source) {
  if (types.length !== 39) die(`类型数应为 39，实际 ${types.length}`);
  const ids = new Set();
  for (const t of types) {
    if (!Number.isInteger(t.id) || t.id <= 0) die(`非法 typeId: ${t.id}`);
    if (ids.has(t.id)) die(`typeId 重复: ${t.id}`);
    ids.add(t.id);
    if (t.id === 17) die('typeId 17 不应存在');
    if (!TYPE_NAMES[t.id]) die(`未知 typeId ${t.id}`);
    if (!(t.cost > 0)) die(`${t.name} 启动成本非法: ${t.cost}`);
    if (!(t.employees > 0)) die(`${t.name} 默认人数非法: ${t.employees}`);
    // 官方实测：多数类型 5 档，Flower Shop / Television Network / Firework Stand 为 4 档（缺一档）
    if (t.specials.length < 4 || t.specials.length > 5) die(`${t.name} 特殊能力应为 4–5 档，实际 ${t.specials.length}`);
    const stars = t.specials.map((s) => s.rating).sort((a, b) => a - b);
    if (new Set(stars).size !== stars.length) die(`${t.name} 存在重复星级: ${stars.join(',')}`);
    if (!stars.every((v) => [1, 3, 5, 7, 10].includes(v))) die(`${t.name} 星级档位异常: ${stars.join(',')}`);
    if (source === 'api' && t.positions.length < 1) die(`${t.name} 岗位表为空（API 模式要求 ≥1）`);
  }
  for (const t of types) {
    if (t.positions.length) {
      for (const p of t.positions) {
        if (!p.name) die(`${t.name} 存在无名岗位`);
        for (const k of STAT_KEYS) {
          if (!Number.isFinite(p.required[k]) || !Number.isFinite(p.dailyGains[k])) die(`${t.name}/${p.name} 工作属性非法`);
        }
      }
    }
  }
}

// ───────── 主流程 ─────────
const mode = process.argv.includes('--api') ? 'api' : process.argv.includes('--from-wiki') ? 'wiki' : null;
if (!mode) die('请指定 --api 或 --from-wiki');

const i18n = loadI18n();
const types = mode === 'api' ? await fromApi(i18n) : fromWiki();
types.sort((a, b) => a.id - b.id);
validate(types, mode === 'api' ? 'api' : 'wiki');
if (i18n && mode === 'api') validateI18n(types);

const doc = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  source: mode === 'api' ? 'GET /torn?selections=companies (v1, globally cached)' : 'wiki snapshots (torncity/_analysis)',
  types: Object.fromEntries(types.map((t) => [String(t.id), t])),
  meta: {
    count: types.length,
    excludedTypeIds: [17],
    note: mode === 'api' ? undefined : '岗位表为空（wiki 模式）：F7 显示待补全，跑 --api 生成正式数据',
  },
};

mkdirSync(dirname(OUT), { recursive: true });
const tmp = `${OUT}.tmp`;
writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
renameSync(tmp, OUT);

const withPos = types.filter((t) => t.positions.length).length;
console.log(`✓ ${OUT}`);
console.log(`  来源 ${doc.source}`);
const cnPos = types.reduce((n, t) => n + t.positions.filter((p) => p.descriptionCN).length, 0);
const cnSp = types.reduce((n, t) => n + t.specials.filter((s) => s.effectCN).length, 0);
console.log(`  ${types.length} 类 · 有岗位表的 ${withPos} 类 · 特殊能力 ${types.reduce((s, t) => s + t.specials.length, 0)} 条 · 中文 ${cnPos + cnSp} 条`);
