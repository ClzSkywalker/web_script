#!/usr/bin/env node
// 目录体检：把仓库里 public/data/catalog/*.json 与官方接口逐字段对一遍，只报告差异、绝不写盘。
// 用法：TORN_API_KEY=xxx node scripts/verify-catalog.mjs [--json]
//
// 查什么：
//   items.json          /v2/torn/items        条目集合（新增/下架）、名字、官方 shops 快照（各店买卖价）
//   stocks.json         /v2/torn/stocks       条目集合、缩写、分红文案与达标股数
//   cityshops.json      /v2/torn/cityshops    商店与商品价
//   company-types.json  /torn?selections=companies  成本、默认人数、岗位数、特殊能力（名/效果/所需星级）
//   gyms.json           /v2/torn/gyms         类别、会费、单枪能量、四维 dots、官方 note
//   education.json      /v2/torn/education    课程代码、名称、官方效果文案
//
// 口径：目录是「官方数据的快照」，价格类字段（物品买卖价、商店价）会随时间变，出现差异属于正常，
// 需要更新就重跑 `node scripts/gen-catalog.mjs`。本脚本只回答「要不要更新、哪里不一致」。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = process.env.TORN_API_KEY;
if (!KEY) {
  console.error('缺少 TORN_API_KEY：用法 TORN_API_KEY=xxx node scripts/verify-catalog.mjs');
  process.exit(1);
}
const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'catalog');
const readCat = (name) => JSON.parse(readFileSync(join(DIR, name), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const getV2 = async (path) => {
  const res = await fetch(`https://api.torn.com/v2${path}?key=${KEY}`);
  const json = await res.json();
  if (json.error) throw new Error(`${path}: ${JSON.stringify(json.error)}`);
  await sleep(700);
  return json;
};

const reports = [];
const push = (name, api, r) => reports.push({ file: name, api, ...r });

// ---- 物品 -------------------------------------------------------------------
{
  const live = await getV2('/torn/items');
  const list = live.items ?? Object.values(live);
  const cat = readCat('items.json');
  const mine = Object.keys(cat.items).map(Number);
  const liveIds = list.map((i) => i.id);
  const missing = liveIds.filter((id) => !cat.items[id]);
  const removed = mine.filter((id) => !liveIds.includes(id));
  let priceDiff = 0;
  let nameDiff = 0;
  let shopDiff = 0;
  // 目录存的是官方 shops 快照（buyPrice/sellPrice 由 lib/catalog/build.ts 派生，不落盘），
  // 所以逐店比对快照本身，而不是比对派生值
  const normShops = (v) => (Array.isArray(v?.shops) ? v.shops : []).map((s) => ({
    country: typeof s.country === 'string' ? s.country : null,
    shop: typeof s.shop === 'string' ? s.shop : null,
    buy: Number.isFinite(s.buy_price) ? s.buy_price : null,
    sell: Number.isFinite(s.sell_price) ? s.sell_price : null,
  }));
  const sameShops = (a, b) => a.length === b.length
    && a.every((x, i) => x.country === b[i].country && x.shop === b[i].shop && x.buy === b[i].buy && x.sell === b[i].sell);
  for (const it of list) {
    const c = cat.items[it.id];
    if (!c) continue;
    if (c.name !== it.name) nameDiff++;
    if (!Array.isArray(c.shops)) shopDiff++;                 // 旧版扁平快照：需重新生成
    else if (!sameShops(c.shops, normShops(it.value))) priceDiff++;
  }
  push('items.json', '/v2/torn/items', { committed: mine.length, live: liveIds.length, missing, removed, nameDiff, priceDiff, shopDiff });
}

// ---- 股票 -------------------------------------------------------------------
{
  const live = await getV2('/torn/stocks');
  const list = live.stocks ?? live;
  const cat = readCat('stocks.json');
  const diff = [];
  for (const s of list) {
    const c = cat.stocks[s.id];
    if (!c) { diff.push({ id: s.id, why: 'missing' }); continue; }
    if (c.acronym !== (s.acronym ?? null)) diff.push({ id: s.id, why: 'acronym', api: s.acronym, cat: c.acronym });
    if ((c.bonus?.description ?? null) !== (s.bonus?.description ?? null)) diff.push({ id: s.id, why: 'bonus', api: s.bonus?.description, cat: c.bonus?.description });
    if ((c.bonus?.requirement ?? null) !== (s.bonus?.requirement ?? null)) diff.push({ id: s.id, why: 'requirement', api: s.bonus?.requirement, cat: c.bonus?.requirement });
  }
  push('stocks.json', '/v2/torn/stocks', { committed: Object.keys(cat.stocks).length, live: list.length, diff });
}

// ---- 城市商店 ---------------------------------------------------------------
{
  const live = await getV2('/torn/cityshops');
  const list = live.cityshops ?? live;
  const cat = readCat('cityshops.json');
  const diff = [];
  for (const sh of list) {
    const c = cat.shops[sh.id];
    if (!c) { diff.push({ shop: sh.id, why: 'missing' }); continue; }
    for (const row of sh.items ?? []) {
      if (c.items[row.id] !== row.price) diff.push({ shop: sh.id, item: row.id, api: row.price, cat: c.items[row.id] });
    }
  }
  push('cityshops.json', '/v2/torn/cityshops', { committed: Object.keys(cat.shops).length, live: list.length, diffCount: diff.length, sample: diff.slice(0, 8) });
}

// ---- 公司类型（v1：v2 没有等价的「39 类静态资料」接口）------------------------
{
  const res = await fetch(`https://api.torn.com/torn/?selections=companies&key=${KEY}`);
  const json = await res.json();
  if (json.error) throw new Error(`companies: ${JSON.stringify(json.error)}`);
  await sleep(700);
  const live = json.companies ?? json;
  const cat = readCat('company-types.json');
  const diff = [];
  for (const [id, c] of Object.entries(live)) {
    const ours = cat.types[id];
    if (!ours) { diff.push({ id, why: 'missing' }); continue; }
    if (ours.cost !== c.cost) diff.push({ id, why: 'cost', api: c.cost, cat: ours.cost });
    if (ours.employees !== c.default_employees) diff.push({ id, why: 'employees', api: c.default_employees, cat: ours.employees });
    if ((ours.positions?.length ?? 0) !== Object.keys(c.positions ?? {}).length) diff.push({ id, why: 'positions', api: Object.keys(c.positions ?? {}).length, cat: ours.positions?.length });
    const oursSpec = (ours.specials ?? []).map((s) => `${s.rating}|${s.name}|${s.description}`).sort();
    const liveSpec = Object.entries(c.specials ?? {}).map(([name, v]) => `${v.rating_required}|${name}|${v.effect}`).sort();
    if (JSON.stringify(oursSpec) !== JSON.stringify(liveSpec)) diff.push({ id, why: 'specials', api: liveSpec, cat: oursSpec });
  }
  push('company-types.json', 'v1 torn?selections=companies', { committed: Object.keys(cat.types).length, live: Object.keys(live).length, diffCount: diff.length, sample: diff.slice(0, 8) });
}

// ---- 健身房 -----------------------------------------------------------------
{
  const live = await getV2('/torn/gyms');
  const list = live.gyms ?? live;
  const cat = readCat('gyms.json');
  const diff = [];
  for (const g of list) {
    const c = cat.gyms[g.id];
    if (!c) { diff.push({ id: g.id, why: 'missing' }); continue; }
    const stage = { Basic: 0, Lightweight: 1, Middleweight: 2, Heavyweight: 3, Specialist: 4 }[g.class];
    if (c.stage !== stage) diff.push({ id: g.id, why: 'class', api: g.class, cat: c.class });
    if (c.cost !== (g.cost ?? 0)) diff.push({ id: g.id, why: 'cost', api: g.cost, cat: c.cost });
    if (c.energy !== (g.energy_cost ?? 0)) diff.push({ id: g.id, why: 'energy', api: g.energy_cost, cat: c.energy });
    for (const k of ['strength', 'speed', 'defense', 'dexterity']) {
      if (c.dots[k] !== (g.modifiers?.[k] ?? 0)) diff.push({ id: g.id, why: `dots.${k}`, api: g.modifiers?.[k], cat: c.dots[k] });
    }
    if ((c.note ?? null) !== (g.note ?? null)) diff.push({ id: g.id, why: 'note', api: g.note, cat: c.note });
  }
  push('gyms.json', '/v2/torn/gyms', { committed: Object.keys(cat.gyms).length, live: list.length, diffCount: diff.length, sample: diff.slice(0, 8) });
}

// ---- 教育课程 ---------------------------------------------------------------
{
  const live = await getV2('/torn/education');
  const degrees = Object.values(live.education ?? {});
  const flat = {};
  for (const d of degrees) for (const c of d.courses ?? []) flat[c.code] = { name: c.name, effect: c.rewards?.effect ?? null };
  const cat = readCat('education.json');
  const diff = [];
  for (const [code, c] of Object.entries(flat)) {
    const ours = cat.courses[code];
    if (!ours) { diff.push({ code, why: 'missing' }); continue; }
    if (ours.name !== c.name) diff.push({ code, why: 'name', api: c.name, cat: ours.name });
    if ((ours.effect ?? null) !== c.effect) diff.push({ code, why: 'effect', api: c.effect, cat: ours.effect });
  }
  push('education.json', '/v2/torn/education', { committed: Object.keys(cat.courses).length, live: Object.keys(flat).length, diffCount: diff.length, sample: diff.slice(0, 8) });
}

// ---- 输出 -------------------------------------------------------------------
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(reports, null, 1));
} else {
  for (const r of reports) {
    // shops 快照大面积不一致（>10% 且 >20 件）= 上游大概率改版，不能当「正常调价」放行；
    // priceDiff 的普通量级仍按信息性展示（官方商店价本来就会波动）。
    const bigPriceDrift = (r.priceDiff ?? 0) > 20 && (r.priceDiff ?? 0) > Math.floor((r.live ?? 0) * 0.1);
    const stale = (r.missing?.length ?? 0) + (r.removed?.length ?? 0) + (r.diff?.length ?? r.diffCount ?? 0)
      + (r.nameDiff ?? 0) + (r.shopDiff ?? 0) + (bigPriceDrift ? r.priceDiff : 0);
    const flag = stale ? '⚠' : '✓';
    const detail = [
      `本地 ${r.committed} / 官方 ${r.live}`,
      r.missing?.length ? `新增 ${r.missing.length}（${r.missing.slice(0, 6).join(',')}${r.missing.length > 6 ? '…' : ''}）` : null,
      r.removed?.length ? `下架 ${r.removed.length}` : null,
      r.nameDiff ? `改名 ${r.nameDiff}` : null,
      r.priceDiff ? `价格变动 ${r.priceDiff}` : null,
      r.shopDiff ? `旧快照缺 shops ${r.shopDiff}` : null,
      (r.diffCount ?? r.diff?.length) ? `差异 ${r.diffCount ?? r.diff.length}` : null,
    ].filter(Boolean).join(' · ');
    console.log(`${flag} ${r.file.padEnd(20)} ${r.api.padEnd(34)} ${detail}`);
    if (bigPriceDrift) {
      console.log('    ⚠ shops 快照大面积不一致：先核对 /v2/torn/items value.shops 是否改版，再决定是否重跑 gen-catalog');
    }
    for (const d of r.sample ?? r.diff?.slice(0, 5) ?? []) console.log('    ', JSON.stringify(d));
  }
  console.log('\n价格类字段变动属正常（市场/商店会调价）；条目集合或数值不一致时重跑：node scripts/gen-catalog.mjs');
}
