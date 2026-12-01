// 生成 public/data/catalog/*.json：物品 / 股票 / 城市商店的固定基本信息（id、名字、图片、买卖价、奖金等）。
// 数据源为官方只读接口，各一次请求：
//   /v2/torn/items       1509 种物品
//   /v2/torn/stocks      35 支股票
//   /v2/torn/cityshops   14 家城市商店
// 用法：
//   TORN_API_KEY=xxx node scripts/gen-catalog.mjs             # 从官方接口重新生成
//   node scripts/gen-catalog.mjs --cache <dir>                # 离线：读 dir 下缓存的 items/stocks/cityshops.json
// 口径：只写"基本不变"的字段。会变的字段（物品 market_price/circulation、股票 market.*、商店 items[].stock.current）
//       一律不落盘，运行时走缓存层（core/cache.ts）按 TTL 取实时值。
// 安全：先在内存里生成并自校验，通过后才逐文件原子写入（.tmp → rename），校验失败不触碰磁盘。
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT_DIR = join(process.cwd(), 'public', 'data', 'catalog');
const IMAGE_RULE = (id) => `https://www.torn.com/images/items/${id}/large.png`;
const IMAGE_RULE_TEXT = 'https://www.torn.com/images/items/{id}/large.png';

const args = process.argv.slice(2);
const cacheIdx = args.indexOf('--cache');
const CACHE_DIR = cacheIdx >= 0 ? args[cacheIdx + 1] : null;
const KEY = process.env.TORN_API_KEY;

const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fromApi(path) {
  if (!KEY) fail('缺少 TORN_API_KEY：用法 TORN_API_KEY=xxx node scripts/gen-catalog.mjs（或 --cache <dir> 离线生成）');
  const res = await fetch(`https://api.torn.com/v2${path}?key=${KEY}`);
  const json = await res.json();
  if (json.error) fail(`${path}: ${JSON.stringify(json.error)}`);
  return json;
}

function fromCache(name) {
  if (!CACHE_DIR) fail(`缺少 --cache 目录`);
  const path = join(CACHE_DIR, name);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return fail(`读缓存失败 ${path}: ${e.message}`);
  }
}

// ---- 取原始载荷 -------------------------------------------------------------

const rawItems = CACHE_DIR ? fromCache('items.json') : await fromApi('/torn/items');
const rawStocks = CACHE_DIR ? fromCache('stocks.json') : await fromApi('/torn/stocks');
if (!CACHE_DIR) await sleep(700);
const rawShops = CACHE_DIR ? fromCache('cityshops.json') : await fromApi('/torn/cityshops');

// 官方 v2 三个接口的载荷形态不一致：items 是 id→对象 的映射，stocks/cityshops 在具名数组里。
const itemList = Array.isArray(rawItems) ? rawItems : rawItems.items ?? Object.values(rawItems);
const stockList = rawStocks.stocks ?? rawStocks;
const shopList = rawShops.cityshops ?? rawShops;

// ---- 映射为固定信息 ---------------------------------------------------------

const nowIso = new Date().toISOString();
const imageOverrides = {};

const items = {};
for (const it of itemList) {
  if (!it || !Number.isFinite(it.id) || !it.name) fail(`物品条目缺少 id/name：${JSON.stringify(it).slice(0, 120)}`);
  const expected = IMAGE_RULE(it.id);
  if (it.image && it.image !== expected) imageOverrides[it.id] = it.image;
  items[it.id] = {
    name: it.name,
    type: it.type ?? null,
    subType: it.sub_type ?? null,
    category: it.details?.category ?? null,
    effect: it.effect ?? null,
    requirement: it.requirement ?? null,
    tradable: it.is_tradable !== false,
    buyPrice: it.value?.buy_price ?? null,
    sellPrice: it.value?.sell_price ?? null,
  };
}

const stocks = {};
for (const s of stockList) {
  if (!s || !Number.isFinite(s.id) || !s.name) fail(`股票条目缺少 id/name：${JSON.stringify(s).slice(0, 120)}`);
  stocks[s.id] = {
    name: s.name,
    acronym: s.acronym ?? null,
    logo: s.images?.logo ?? null,
    image: s.images?.full ?? null,
    bonus: s.bonus
      ? {
        passive: s.bonus.passive === true,
        frequency: s.bonus.frequency ?? null,
        requirement: s.bonus.requirement ?? null,
        description: s.bonus.description ?? null,
      }
      : null,
  };
}

const shops = {};
for (const sh of shopList) {
  if (!sh || !Number.isFinite(sh.id) || !sh.name) fail(`商店条目缺少 id/name：${JSON.stringify(sh).slice(0, 120)}`);
  const prices = {};
  for (const row of sh.items ?? []) {
    if (Number.isFinite(row.price)) prices[row.id] = row.price;
  }
  shops[sh.id] = { name: sh.name, items: prices };
}

// ---- 自校验（写盘前） -------------------------------------------------------

const idsOf = (map) => Object.keys(map).map(Number);
for (const [label, map] of [['items', items], ['stocks', stocks], ['shops', shops]]) {
  const ids = idsOf(map);
  if (!ids.length) fail(`${label} 解析为空，拒绝写入`);
  if (new Set(ids).size !== ids.length) fail(`${label} 存在重复 id`);
}
if (Object.keys(items).length < 1000) fail(`物品数量异常（${Object.keys(items).length}），接口可能改版`);
if (Object.keys(stocks).length < 20) fail(`股票数量异常（${Object.keys(stocks).length}）`);
if (Object.keys(shops).length < 10) fail(`城市商店数量异常（${Object.keys(shops).length}）`);
for (const [id, it] of Object.entries(items)) {
  if (typeof it.name !== 'string' || !it.name.trim()) fail(`物品 ${id} 名字为空`);
  if (it.sellPrice !== null && !(it.sellPrice >= 0)) fail(`物品 ${id} 回收价非法：${it.sellPrice}`);
  if (it.buyPrice !== null && !(it.buyPrice >= 0)) fail(`物品 ${id} 买入价非法：${it.buyPrice}`);
}

// ---- 原子写入 ---------------------------------------------------------------

const files = {
  'items.json': { schema: 1, generatedAt: nowIso, count: Object.keys(items).length, items },
  'stocks.json': { schema: 1, generatedAt: nowIso, count: Object.keys(stocks).length, stocks },
  'cityshops.json': { schema: 1, generatedAt: nowIso, count: Object.keys(shops).length, shops },
  'meta.json': {
    schema: 1,
    generatedAt: nowIso,
    sources: [
      { file: 'items.json', api: '/v2/torn/items', count: Object.keys(items).length },
      { file: 'stocks.json', api: '/v2/torn/stocks', count: Object.keys(stocks).length },
      { file: 'cityshops.json', api: '/v2/torn/cityshops', count: Object.keys(shops).length },
    ],
    itemImageRule: IMAGE_RULE_TEXT,
    imageOverrides,
    excludes: 'market_price / circulation / stocks.market.* / cityshops.items[].stock.current（会变，走缓存层）',
  },
};

mkdirSync(OUT_DIR, { recursive: true });
let total = 0;
for (const [name, payload] of Object.entries(files)) {
  const text = JSON.stringify(payload);
  const target = join(OUT_DIR, name);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, target);
  total += text.length;
  console.log(`  ${name}: ${(text.length / 1024).toFixed(0)} KB`);
}

if (Object.keys(imageOverrides).length) {
  console.log(`! ${Object.keys(imageOverrides).length} 个物品图片不符合 id 规则，已单独记录（需人工补 overrides）`);
  console.log(JSON.stringify(imageOverrides, null, 1));
}

console.log(`✓ 写入 ${OUT_DIR}：物品 ${Object.keys(items).length} / 股票 ${Object.keys(stocks).length} / 商店 ${Object.keys(shops).length}，合计 ${(total / 1024).toFixed(0)} KB`);
