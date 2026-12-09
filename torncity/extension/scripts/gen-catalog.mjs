// 生成 public/data/catalog/*.json：物品 / 股票 / 城市商店 / 健身房的固定基本信息（id、名字、图片、买卖价、dots 等）。
// 数据源为官方只读接口，各一次请求：
//   /v2/torn/items       1509 种物品
//   /v2/torn/stocks      35 支股票
//   /v2/torn/cityshops   14 家城市商店
//   /v2/torn/gyms        33 家健身房（dots 系数 / 会费 / 单枪能量 / 类别 / 官方 note）
//   /v2/torn/education   12 个学位 / 131 门课程（课程代码 / 名称 / 官方效果文案，训练加成反查名字用）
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
// --only items,gyms：只重生成指定文件（避免顺手刷新无关目录的 generatedAt）
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(',').map((x) => x.trim())) : null;
const want = (name) => !ONLY || ONLY.has(name);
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

const load = async (name, path, cachedName) => {
  if (!want(name)) return null;
  const raw = CACHE_DIR ? fromCache(cachedName ?? `${name}.json`) : await fromApi(path);
  if (!CACHE_DIR) await sleep(700);
  return raw;
};
const rawItems = await load('items', '/torn/items');
const rawStocks = await load('stocks', '/torn/stocks');
const rawShops = await load('shops', '/torn/cityshops');
const rawGyms = await load('gyms', '/torn/gyms');
const rawEdu = await load('education', '/torn/education');

// 官方 v2 三个接口的载荷形态不一致：items 是 id→对象 的映射，stocks/cityshops 在具名数组里。
const itemList = !rawItems ? [] : (Array.isArray(rawItems) ? rawItems : rawItems.items ?? Object.values(rawItems));
const stockList = !rawStocks ? [] : (rawStocks.stocks ?? rawStocks);
const shopList = !rawShops ? [] : (rawShops.cityshops ?? rawShops);
const gymList = !rawGyms ? [] : (rawGyms.gyms ?? rawGyms);
const eduDegrees = !rawEdu ? [] : Object.values(rawEdu.education ?? {});

// ---- 映射为固定信息 ---------------------------------------------------------

const nowIso = new Date().toISOString();
const imageOverrides = {};

const items = {};
let shopRowCount = 0;
let tornSellItemCount = 0;
let weaponDetailCount = 0;
let armorDetailCount = 0;

/** 官方 details → 目录 details（schema 3）。
 *  规范原文：Armor → TornItemArmorDetails，Weapon → TornItemWeaponDetails，其余类型为 null。
 *  只留「基本不变」的部分：base_stats / category / stealth / ammo / mods / coverage；
 *  details 里没有会变的字段，所以整体保留不违反「只写固定信息」的口径。 */
function detailsOf(it) {
  const d = it.details;
  if (!d || typeof d !== 'object') return null;
  const bs = d.base_stats;
  if (!bs || ![bs.damage, bs.accuracy, bs.armor].every((n) => Number.isFinite(n))) return null;
  const baseStats = { damage: bs.damage, accuracy: bs.accuracy, armor: bs.armor };
  if (it.type === 'Weapon') {
    const a = d.ammo;
    weaponDetailCount++;
    return {
      kind: 'weapon',
      baseStats,
      category: typeof d.category === 'string' ? d.category : null,
      stealth: Number.isFinite(d.stealth_level) ? d.stealth_level : null,
      ammo: a && typeof a === 'object'
        ? {
          name: typeof a.name === 'string' ? a.name : '',
          rounds: Number.isFinite(a.magazine_rounds) ? a.magazine_rounds : 0,
          rofMin: Number.isFinite(a.rate_of_fire?.minimum) ? a.rate_of_fire.minimum : 0,
          rofMax: Number.isFinite(a.rate_of_fire?.maximum) ? a.rate_of_fire.maximum : 0,
        }
        : null,
      mods: Array.isArray(d.mods) ? d.mods.filter((m) => Number.isFinite(m)) : [],
    };
  }
  if (it.type === 'Armor') {
    armorDetailCount++;
    return {
      kind: 'armor',
      baseStats,
      coverage: Array.isArray(d.coverage)
        ? d.coverage
          .filter((c) => c && typeof c.name === 'string' && Number.isFinite(c.value))
          .map((c) => ({ name: c.name, value: c.value }))
        : [],
    };
  }
  return null;
}

for (const it of itemList) {
  if (!it || !Number.isFinite(it.id) || !it.name) fail(`物品条目缺少 id/name：${JSON.stringify(it).slice(0, 120)}`);
  const expected = IMAGE_RULE(it.id);
  if (it.image && it.image !== expected) imageOverrides[it.id] = it.image;
  // 官方 sell_price/buy_price 已废弃（2027-01-01 移除，规范原文：replaced with shops array）：
  // 扁平字段对「无店收购」的物品也带幽灵价（如 Bottle of Moonshine Sell: N/A 却有 850000）。
  // 改存 value.shops[]（每店 {country, shop, buy_price=该店售价, sell_price=该店收购价}，含主城 Torn）；
  // sellPrice/buyPrice 由目录层（lib/catalog/build.ts）从 shops 派生，无店收购 → null。
  // 注意：各店价格会波动，这里是生成当天的快照（与旧 sellPrice 口径一致），周期性重跑本脚本刷新。
  const shopsOf = Array.isArray(it.value?.shops) ? it.value.shops : [];
  shopRowCount += shopsOf.length;
  if (shopsOf.some((s) => s?.country === 'Torn' && Number.isFinite(s.sell_price))) tornSellItemCount++;
  items[it.id] = {
    name: it.name,
    type: it.type ?? null,
    subType: it.sub_type ?? null,
    category: it.details?.category ?? null,
    effect: it.effect ?? null,
    requirement: it.requirement ?? null,
    tradable: it.is_tradable !== false,
    // schema 3 新增：锁定物品模块要在物品卖掉之后仍能展示「这是什么、基础数值多少」（docs/锁定物品/方案.md §4.3）
    description: typeof it.description === 'string' && it.description ? it.description : null,
    details: detailsOf(it),
    shops: shopsOf.map((s) => ({
      country: typeof s.country === 'string' ? s.country : null,
      shop: typeof s.shop === 'string' ? s.shop : null,
      buy: Number.isFinite(s.buy_price) ? s.buy_price : null,
      sell: Number.isFinite(s.sell_price) ? s.sell_price : null,
    })),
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

// 健身房：官方按 class 分档（Basic / Lightweight / Middleweight / Heavyweight / Specialist），
// modifiers 即公式里的 dots（系数，越高的馆越大）；Specialist 有属性比例/药物门槛，掉档会被踢出。
const GYM_CLASS_STAGE = { Basic: 0, Lightweight: 1, Middleweight: 2, Heavyweight: 3, Specialist: 4 };
// 邀请制馆官方下发 name="Unknown"，用社区通用名补上（note 仍是官方的 "Membership by invite only"）
const GYM_NAME_OVERRIDES = { 32: 'Fight Club' };

const gyms = {};
for (const g of gymList) {
  if (!g || !Number.isFinite(g.id) || !g.name) fail(`健身房条目缺少 id/name：${JSON.stringify(g).slice(0, 120)}`);
  const stage = GYM_CLASS_STAGE[g.class];
  if (!Number.isFinite(stage)) fail(`健身房 ${g.id} 类别未知：${g.class}`);
  const m = g.modifiers ?? {};
  gyms[g.id] = {
    name: GYM_NAME_OVERRIDES[g.id] ?? g.name,
    apiName: g.name,
    class: g.class,
    stage,
    special: g.class === 'Specialist',
    cost: g.cost ?? 0,
    energy: g.energy_cost ?? 0,
    dots: { strength: m.strength ?? 0, speed: m.speed ?? 0, defense: m.defense ?? 0, dexterity: m.dexterity ?? 0 },
    note: g.note ?? null,
  };
}

// 教育：官方按学位分组下发课程，摊平成 code → {name, effect, degree, duration, cost}；
// 训练加成的名字/效果文案直接对这张表，不再手抄 wiki
const eduCourses = {};
for (const d of eduDegrees) {
  for (const c of d.courses ?? []) {
    if (!c || !c.code || !c.name) fail(`教育课程缺少 code/name：${JSON.stringify(c).slice(0, 120)}`);
    eduCourses[c.code] = {
      name: c.name,
      degree: d.name ?? null,
      effect: c.rewards?.effect ?? null,
      durationSec: c.duration ?? null,
      cost: c.prerequisites?.cost ?? null,
    };
  }
}

// ---- 自校验（写盘前） -------------------------------------------------------

// 键集合：education 用课程代码（SPT2440）作键，其余用数字 id —— 统一按字符串口径查重
const idsOf = (map) => Object.keys(map);
for (const [label, map] of [['items', items], ['stocks', stocks], ['shops', shops], ['gyms', gyms], ['education', eduCourses]].filter(([k]) => want(k))) {
  const ids = idsOf(map);
  if (!ids.length) fail(`${label} 解析为空，拒绝写入`);
  if (new Set(ids).size !== ids.length) fail(`${label} 存在重复 id`);
}
if (want('items') && Object.keys(items).length < 1000) fail(`物品数量异常（${Object.keys(items).length}），接口可能改版`);
if (want('stocks') && Object.keys(stocks).length < 20) fail(`股票数量异常（${Object.keys(stocks).length}）`);
if (want('shops') && Object.keys(shops).length < 10) fail(`城市商店数量异常（${Object.keys(shops).length}）`);
// shops 数组存在 ≠ 数据可用：上游改版可能把所有物品都回成空数组。空表会让全表 sellPrice=null，
// 扫货配置 A 整体失效，而「只查 Array.isArray」的旧校验直接放行——这里用硬下限兜住（2026-12-08 快照：758 行 / 516 件）。
if (want('items')) {
  if (shopRowCount < 400) fail(`官方 shops 总行数异常（${shopRowCount}），疑似接口改版`);
  if (tornSellItemCount < 300) fail(`主城可回收物品数异常（${tornSellItemCount}），疑似接口改版`);
  // details 只对 Weapon/Armor 有值（规范原文）。数量为 0 = 官方把 details 去掉了或改版，
  // 这时锁定物品模块会失去「基础数值」基线——不硬失败（老缓存没有 details 也能生成），但要吵出来。
  if (weaponDetailCount === 0 && armorDetailCount === 0) {
    console.warn('! 官方 details 全空：武器/防具基础数值缺失（锁定物品模块的基线会退化为 null）。若是 --cache 老缓存，属正常。');
  }
}
if (want('gyms') && Object.keys(gyms).length !== 33) fail(`健身房数量异常（${Object.keys(gyms).length}），接口可能改版`);
for (const [id, g] of (want('gyms') ? Object.entries(gyms) : [])) {
  if (![0, 1, 2, 3, 4].includes(g.stage)) fail(`健身房 ${id} 档位非法：${g.stage}`);
  if (![5, 10, 25, 50].includes(g.energy)) fail(`健身房 ${id} 单枪能量非法：${g.energy}`);
  for (const k of ['strength', 'speed', 'defense', 'dexterity']) {
    if (!(g.dots[k] >= 0)) fail(`健身房 ${id} 的 ${k} 系数非法：${g.dots[k]}`);
  }
}
if (want('gyms') && Object.values(gyms).filter((g) => g.special).length !== 8) fail('专业馆数量不是 8，接口可能改版');
if (want('education') && eduDegrees.length < 10) fail(`学位数量异常（${eduDegrees.length}），接口可能改版`);
if (want('education') && Object.keys(eduCourses).length < 100) fail(`课程数量异常（${Object.keys(eduCourses).length}）`);
if (want('education')) {
  const gymCourses = Object.entries(eduCourses).filter(([, c]) => /gym/i.test(c.effect ?? ''));
  if (gymCourses.length !== 5) fail(`健身加成课程不是 5 门（${gymCourses.length}），训练模块的对照表需要同步`);
}
for (const [id, it] of (want('items') ? Object.entries(items) : [])) {
  if (typeof it.name !== 'string' || !it.name.trim()) fail(`物品 ${id} 名字为空`);
  if (!Array.isArray(it.shops)) fail(`物品 ${id} shops 缺失（接口可能已改版）`);
  for (const s of it.shops) {
    if (s.buy !== null && !(s.buy >= 0)) fail(`物品 ${id} 商店买入价非法：${JSON.stringify(s)}`);
    if (s.sell !== null && !(s.sell >= 0)) fail(`物品 ${id} 商店收购价非法：${JSON.stringify(s)}`);
    if (!s.country || !s.shop) fail(`物品 ${id} 商店条目缺 country/shop：${JSON.stringify(s)}`);
  }
}

// ---- 原子写入 ---------------------------------------------------------------

const files = {
  'items.json': { schema: 3, generatedAt: nowIso, count: Object.keys(items).length, items },
  'stocks.json': { schema: 1, generatedAt: nowIso, count: Object.keys(stocks).length, stocks },
  'cityshops.json': { schema: 1, generatedAt: nowIso, count: Object.keys(shops).length, shops },
  'gyms.json': { schema: 1, generatedAt: nowIso, count: Object.keys(gyms).length, gyms },
  'education.json': { schema: 1, generatedAt: nowIso, count: Object.keys(eduCourses).length, degrees: eduDegrees.length, courses: eduCourses },
  'meta.json': {
    schema: 1,
    generatedAt: nowIso,
    sources: [
      { file: 'items.json', api: '/v2/torn/items', count: Object.keys(items).length },
      { file: 'stocks.json', api: '/v2/torn/stocks', count: Object.keys(stocks).length },
      { file: 'cityshops.json', api: '/v2/torn/cityshops', count: Object.keys(shops).length },
      { file: 'gyms.json', api: '/v2/torn/gyms', count: Object.keys(gyms).length },
      { file: 'education.json', api: '/v2/torn/education', count: Object.keys(eduCourses).length },
    ],
    itemImageRule: IMAGE_RULE_TEXT,
    imageOverrides,
    excludes: 'market_price / circulation / stocks.market.* / cityshops.items[].stock.current（会变，走缓存层）；items[].details 与 description 自 schema 3 起保留（固定信息）',
  },
};

const onlyFiles = Object.fromEntries(Object.entries(files).filter(([name]) => {
  if (name === 'meta.json') return !ONLY;                 // meta 只在全量运行时重写
  return want(name.split('.')[0]);
}));

mkdirSync(OUT_DIR, { recursive: true });
let total = 0;
for (const [name, payload] of Object.entries(onlyFiles)) {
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

const parts = [
  want('items') ? `物品 ${Object.keys(items).length}` : null,
  want('stocks') ? `股票 ${Object.keys(stocks).length}` : null,
  want('shops') ? `商店 ${Object.keys(shops).length}` : null,
  want('gyms') ? `健身房 ${Object.keys(gyms).length}` : null,
  want('education') ? `课程 ${Object.keys(eduCourses).length}` : null,
].filter(Boolean);
console.log(`✓ 写入 ${OUT_DIR}：${parts.join(' / ')}，合计 ${(total / 1024).toFixed(0)} KB`);
