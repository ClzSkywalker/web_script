// 经济收益模块 · 生成官方日志类型索引表（开发期运行，产物提交进仓库）
// 用法：node scripts/gen-log-catalog.mjs            → 联网抓取后重写 public/data/logCatalog.json
//      node scripts/gen-log-catalog.mjs --cache=路径 → 用已下载的 {id,title,types[]}[] JSON 生成（离线）
// 依据：官方 /torn/logcategories（229 个索引类别）+ /torn/{id}/logtypes（1174 个唯一日志类型）。
// 索引里的方向桶就是官方给的「这条日志会不会动钱 / 动物品 / 往哪流」判定，代码只按位用，不再自己猜。
import fs from 'node:fs';
import path from 'node:path';

const KEY = process.env.TORN_API_KEY;
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public/data/logCatalog.json');

const FLAGS = [
  ['moneyIn', 1, ['Money incoming', 'Money sending']],
  ['moneyOut', 2, ['Money outgoing', 'Money sending']],
  ['itemsIn', 4, ['Items incoming', 'Item sending']],
  ['itemsOut', 8, ['Items outgoing', 'Item sending']],
  ['use', 16, ['Item use']],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchCatalog() {
  if (!KEY) throw new Error('缺少 TORN_API_KEY 环境变量');
  const get = async (url) => {
    for (let i = 0; i < 3; i++) {
      const j = await (await fetch(url)).json();
      if (Array.isArray(j.logcategories) || Array.isArray(j.logtypes)) return j;
      await sleep(3000);
    }
    throw new Error('抓取失败: ' + url);
  };
  const cats = (await get(`https://api.torn.com/v2/torn/logcategories?key=${KEY}`)).logcategories;
  const out = [];
  for (const c of Object.values(cats)) {
    await sleep(650);
    const j = await get(`https://api.torn.com/v2/torn/${c.id}/logtypes?key=${KEY}`);
    out.push({ id: c.id, title: c.title, types: j.logtypes });
    process.stdout.write('.');
  }
  process.stdout.write('\n');
  return out;
}

const cacheArg = process.argv.find((a) => a.startsWith('--cache='));
const catalog = cacheArg
  ? JSON.parse(fs.readFileSync(cacheArg.slice('--cache='.length), 'utf8'))
  : await fetchCatalog();

const idTitle = new Map();
const idFlags = new Map();
const itemsBucket = new Set();
for (const c of catalog) {
  const bits = FLAGS.reduce((acc, [, bit, cats]) => (cats.includes(c.title) ? acc | bit : acc), 0);
  for (const t of c.types) {
    if (!idTitle.has(t.id)) idTitle.set(t.id, t.title);
    if (c.title === 'Items') itemsBucket.add(t.id);
    if (bits) idFlags.set(t.id, (idFlags.get(t.id) ?? 0) | bits);
  }
}
// 在「物品」总桶却不属任何方向子桶 = 纯状态类（装备 / 挂牌 / 改价）；必须等所有类别都并完再判，
// 否则同一 id 先以「Items」类别扫到就会被误标成状态
const DIRECTION_BITS = 1 | 2 | 4 | 8 | 16;
for (const id of itemsBucket) if (!(idFlags.get(id) & DIRECTION_BITS)) idFlags.set(id, (idFlags.get(id) ?? 0) | 32);
// 没进任何价值桶的类型也要收进标题表，用于统计「官方共多少种」
for (const c of catalog) for (const t of c.types) if (!idTitle.has(t.id)) idTitle.set(t.id, t.title);

// 标题在官方目录里全局唯一（1174 个 id ↔ 1174 个标题，实测无重名），所以老缓存（只存了标题、
// 没存类型 id 的行）也能按标题回查判定；无价值流动的类型记 0，与「目录里没有这个标题」区分开
const titleFlags = [...idTitle.entries()]
  .map(([id, title]) => [title, idFlags.get(id) ?? 0])
  .sort((a, b) => (a[0] < b[0] ? -1 : 1));
const ids = [...idFlags.keys()].sort((a, b) => a - b);
const lines = [];
for (let i = 0; i < ids.length; i += 6) {
  lines.push('  ' + ids.slice(i, i + 6).map((id) => `${id}:${idFlags.get(id)}`).join(', ') + ',');
}

// 输出 JSON（审核 R3）：日志索引表只在「规则表没命中、要按官方索引兜底」时才用得到，
// 42 KB 的 TS 字面量不该跟着 classify.ts 一起进首屏 chunk。与 public/data/catalog/*.json 同一套做法，
// 运行时由 lib/economy/logCatalogLoader.ts 懒加载一次、常驻内存；结构见 lib/economy/logCatalog.ts。
const doc = {
  generatedAt: new Date().toISOString().slice(0, 10),
  categories: catalog.length,
  types: idTitle.size,
  valuedTypes: ids.length,
  typeFlags: Object.fromEntries(ids.map((id) => [id, idFlags.get(id)])),
  titleFlags: Object.fromEntries(titleFlags),
};

fs.writeFileSync(OUT, JSON.stringify(doc) + '\n');
console.log(`写出 ${OUT}：类别 ${doc.categories}、类型 ${doc.types}、入表 ${doc.valuedTypes}`);
