// 下载股票 logo（官方 /v2/torn/stocks 的 images.logo，SVG）到 public/data/catalog/stock-logos/。
// 为什么落盘而不是热链：物品图走 `images/items/{id}/medium.png` 的 id 规则、张数上千，热链没问题；
// 股票 logo 只有 35 张、URL 由官方目录直给（不是 id 规则），落盘后离线可用、也不依赖 torn.com 图片域。
// 用法：
//   node scripts/fetch-stock-logos.mjs              # 全量重下（35 次图片 GET，间隔 150ms，不走 API 限速预算）
//   node scripts/fetch-stock-logos.mjs --check      # 只核对：本地是否存在且像 SVG，不写盘、不请求
// 口径：文件名取 logo URL 的 basename（`TSB.svg`），运行时由 lib/catalog/stockLogo.ts 用同一规则拼路径。
// 安全：先在内存里校验（HTTP 200、Content-Type 是 svg/png、正文以 `<svg` / `<?xml` 开头），通过才逐文件 .tmp → rename。
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const CATALOG = join(ROOT, 'public', 'data', 'catalog');
const OUT_DIR = join(CATALOG, 'stock-logos');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readStocks() {
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(CATALOG, 'stocks.json'), 'utf8'));
  } catch (e) {
    fail(`读 stocks.json 失败：${e.message}`);
  }
  const entries = Object.entries(raw?.stocks ?? {});
  if (entries.length < 20) fail(`股票数量异常（${entries.length}），先跑 scripts/gen-catalog.mjs`);
  return entries.map(([id, s]) => ({ id: Number(id), acronym: s?.acronym ?? null, logo: s?.logo ?? null }));
}

// Windows 设备名不能当文件名（带扩展名也不行）：官方目录里有只股叫 PRN，`PRN.svg` 在 Windows
// 上 open 到的是打印机、git 直接 index 失败。统一加下划线落盘（`PRN_.svg`），
// 运行时 lib/catalog/stockLogo.ts 按同一规则拼路径。
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const safeName = (name) => {
  const dot = name.indexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  if (!RESERVED.test(stem)) return name;
  return dot === -1 ? `${name}_` : `${stem}_${name.slice(dot)}`;
};

const fileNameOf = (url) => {
  const name = String(url).split('?')[0].split('/').pop();
  return name && /^[A-Za-z0-9._-]+$/.test(name) ? safeName(name) : null;
};

const looksLikeSvg = (text) => /^\s*(<\?xml|<svg)/i.test(text);

function check(stocks) {
  if (!existsSync(OUT_DIR)) fail(`目录不存在：${OUT_DIR}（先跑一次 node scripts/fetch-stock-logos.mjs）`);
  const bad = [];
  for (const s of stocks) {
    const name = s.logo ? fileNameOf(s.logo) : null;
    if (!name) { bad.push(`${s.acronym ?? s.id}：目录里没有 logo 地址`); continue; }
    const file = join(OUT_DIR, name);
    if (!existsSync(file)) { bad.push(`${s.acronym ?? s.id}：缺 ${name}`); continue; }
    if (name.endsWith('.svg') && !looksLikeSvg(readFileSync(file, 'utf8'))) bad.push(`${s.acronym ?? s.id}：${name} 不是 SVG`);
  }
  const extra = readdirSync(OUT_DIR).filter((n) => !stocks.some((s) => fileNameOf(s.logo ?? '') === n));
  if (bad.length) fail(`本地 logo 不齐：\n  ${bad.join('\n  ')}`);
  console.log(`✓ 股票 logo ${stocks.length}/${stocks.length} 齐全（${OUT_DIR}）`);
  if (extra.length) console.log(`! 目录里还有 ${extra.length} 个未被目录引用的文件：${extra.join(', ')}`);
}

async function download(stocks) {
  mkdirSync(OUT_DIR, { recursive: true });
  let ok = 0;
  const bad = [];
  for (const s of stocks) {
    const name = s.logo ? fileNameOf(s.logo) : null;
    if (!name) { bad.push(`${s.acronym ?? s.id}：官方目录没给 logo`); continue; }
    try {
      const res = await fetch(s.logo, { headers: { 'user-agent': UA, accept: 'image/svg+xml,image/*' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get('content-type') ?? '';
      const text = await res.text();
      if (!text) throw new Error('响应为空');
      if (name.endsWith('.svg') && !looksLikeSvg(text)) throw new Error(`正文不是 SVG（${type}）`);
      const file = join(OUT_DIR, name);
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, file);
      ok += 1;
      process.stdout.write(`\r  已下 ${ok}/${stocks.length} · ${name}            `);
    } catch (e) {
      bad.push(`${s.acronym ?? s.id}：${e.message}（${s.logo}）`);
    }
    await sleep(150);
  }
  console.log('');
  if (bad.length) fail(`有 ${bad.length} 张没下下来：\n  ${bad.join('\n  ')}`);
  check(stocks);
}

const stocks = readStocks();
if (process.argv.includes('--check')) check(stocks);
else await download(stocks);
