#!/usr/bin/env node
// 界面实机核对工具（给 AI 调试任意业务页面用）：无头 Chrome 加载真实构建产物（未打包扩展），在隔离环境里
// 种数据、伪造接口响应、驱动页面、读 DOM / 截图 / 收集报错。单测只管纯函数，这里看的是「成品里到底渲染成什么样」。
// 详解与示例：docs/common/界面实机核对工具.md
//
// 隔离（所以可以放心配假 key）
//   · 独立临时配置目录，不碰用户真实浏览器里的扩展数据
//   · 页面发出的每个 http/https 请求在浏览器内部就被截住：命中伪造规则的返回假数据，其余的直接判失败（记为 blocked）；
//     另禁用代理与域名解析，兜住扩展后台自己发的请求。不依赖系统的代理设置，带假 key 的请求也出不去
//   · 产物只写进 --out（仓库内必须是仓库根下的 tmp/<YYYY-MM-DD>-<slug>/ 或其子目录，见根目录 AGENTS.md；
//     这个目录是本工具新建的，会按约定补一份 .session 索引，purpose 留给你改）
// 依赖：Node ≥ 22.18（内置 WebSocket 说 CDP；直接 import 纯逻辑层 ui-check-model.ts 靠 Node 自带的类型擦除，
//   22.6–22.17 要加 --experimental-strip-types），不依赖 puppeteer；一个还支持 --load-extension 的 Chrome
//   （官方 Chrome / Edge 137 起移除了这个开关）。默认取 Puppeteer 缓存目录里最新的：npx puppeteer browsers install chrome@131.0.6778.204
//   也可用 --chrome <路径> 或环境变量 UI_CHECK_CHROME 指定
//
// 用法一 · 一步一步调（<out> = 本次会话的临时目录；launch 放后台常驻，其余每条命令做一步）
//   node scripts/ui-check.mjs launch --out <out> [--ext .output/chrome-mv3] [--viewport 1440x900]
//   node scripts/ui-check.mjs seed   --out <out> --file -        # 数据从标准输入读（-），也可给文件路径
//   node scripts/ui-check.mjs goto   --out <out> targets          # 打开路由（整页重启应用；--soft 只切路由）
//   node scripts/ui-check.mjs dom    --out <out> --selector ".tbl-wrap tbody tr"
//   node scripts/ui-check.mjs shot   --out <out> --name after
//   node scripts/ui-check.mjs console --out <out>                 # 报错 / 被拦的请求 / 已伪造的请求
//   node scripts/ui-check.mjs stop   --out <out>
//
// 用法二 · 一次跑完（场景文件 = 数据 + 接口 + 步骤 + 预期；退出码 0 全过 / 1 有预期不符 / 2 出错，场景文件本身读不出来也算 2）
//   node scripts/ui-check.mjs run --out <out> --file scenario.mjs
//
// 命令（都要 --out <dir>；某一步没做成退出码 1，launch 被占用 / 连不上常驻进程 3，seed 里有真凭据的形态 2）
//   launch    启动浏览器并常驻   [--ext 产物目录=默认 .output/chrome-mv3] [--chrome 路径] [--viewport 宽x高=1440x900]
//                                 [--layout full|popup=full] [--route 路由=dashboard] [--seed 文件] [--mocks 文件]
//   status    实例信息    wait 等待 [--ms 毫秒] [--until 选择器]    stop 关闭浏览器并删除临时配置
//   goto      打开路由或网址     <route|url> [--layout] [--wait 毫秒=1500] [--until 选择器] [--soft]
//   reload    整页重载           [--wait] [--until]
//   seed      写入数据           --file <json|mjs>|-      写入 = 整表替换；idbMerge 里的表改为合并
//   stores    列出数据库的表与行数（种数据前先看一眼）
//   dump      导出某张表的行     --store <表> [--limit 3]
//   mock      设置伪造规则       --file <json|mjs>|-      规则外的请求发不出去（blocked）
//   eval      页面里执行 JS      <js> | --file <js>   （可 await；结果须能 JSON 化）
//   click / type / select        click <css|text=文字> · type <css> <文字> · select <css> <value>（click 可按文字找：text=按地区分组）
//   dom       读元素             [--selector css=body] [--attr title,value] [--limit 50] [--html] [--json]
//   shot      截图               [--name 名] [--selector css] [--full]
//   console   报错与请求记录     [--clear] [--kinds exception,blocked,mocked|all] [--json]（不带 --kinds = 只看报错与请求）
//   run       跑场景文件         --file <json|mjs>
//
// seed 文件
//   { "idb": { "表名": [ {行}, … ] },            // IndexedDB；表名见 lib/core/db.ts，行结构见各模块的 types
//     "idbMerge": ["settings"],                  // 可选：这些表只追加/覆盖，不清空
//     "storageLocal": { "apiKey": "FAKE" },      // chrome.storage.local。注意：没有 key 时应用启动会强制跳设置页
//     "storageClear": false, "localStorage": {} }
//   凭据只能种假值（根目录 AGENTS.md）。Torn key 给 FAKE 就行，应用不校验它的形态；token 反而要够长——
//   应用靠 orc_ + 20 位这个形态认 token，假 token 也得长这样，带 FAKE / TEST / DEMO 等占位词的才算假（如 orc_FAKE_0123456789abcdefghijklmn）。
//   形态像真值的在写入前被拒绝并指出位置（规则见 scripts/ui-check-model.ts）
// mock 文件（数组，按顺序取第一条命中）
//   [ { "pattern": "https://api.torn.com/v2/faction/*/members*", "status": 200, "body": { "members": [] } },
//     { "pattern": "…", "file": "响应.json" },                   // 路径相对本 mock 文件
//     { "pattern": "…", "bodyJs": "(url) => ({ id: url.searchParams.get('id') })" },
//     { "pattern": "…", "status": 500, "bodyText": "boom", "delay": 1000 } ]
//   pattern 里 * 匹配任意字符、? 匹配单个字符，对完整网址匹配；可选 "method"、"headers"
// 场景文件
//   { "ext": "../.output/chrome-mv3", "seed": {…}, "mocks": […], "steps": [ … ], "expect": [ … ] }    // 另可写 "route" "layout" "viewport"
//   steps 每项一个动作（名字与命令同名，参数写成对象或直接写值；wait / until / layout / soft 是修饰项），name 保存结果：
//     { "goto": "targets", "wait": 2500 }    { "select": { "selector": "select.x", "value": "Mexico" } }
//     { "eval": { "name": "names", "js": "[...document.querySelectorAll('tbody tr')].map(r => r.innerText)" } }
//     { "shot": "mexico" }    { "console": { "name": "errors", "kinds": ["exception"] } }    { "wait": 500 }
//   expect 用 ref 取保存的结果：{ "ref": "names", "equals": […] } | { "contains": "…" } | { "matches": "正则" } | { "empty": true }
//   结果写 <out>/ui-check-result.json，截图写 <out>/<name>.png
//
// 三种数据文件（seed / mock / 场景）除了 .json 也可以写 .mjs：取默认导出（可以是函数）。写死的时间戳过一会儿就过期
//   （「住院剩余 11 分钟」「最近 7 天」这类界面），要相对当前时间的数据就在模块里现算：
//   const now = Math.floor(Date.now() / 1000); export default { idb: { … }, storageLocal: { … } }
//   模块是被当作代码执行的：只加载自己写的文件
//
// console --kinds nav：页面是怎么跳的。「为什么停在了别的页面」看这里
//   导航参数 → …/popup.html?mode=full#/targets   工具让浏览器打开的地址
//   整页 → …/popup.html?mode=full                浏览器加载了新文档（这个事件不带 # 后面的路由，属正常）
//   页内 → …/popup.html?mode=full#/company-dashboard  应用自己改了路由（路由重定向、无 key 跳设置页、点了菜单…）
// 记录类别（kinds）：exception 未捕获异常 · log 浏览器报的错/警告 · console 页面自己的输出（可写级别 console.error）·
//   blocked 被请求闸拦下的请求 · mocked 被伪造规则接住的请求 · daemon 工具自己的异常 · nav 导航
//
// 不覆盖：扩展后台（service worker）自己发的请求不会被伪造（只会被拦下）、需要点授权弹窗的流程（如 ffscouter 阅兵）、
//        torn.com 站点侧的内容脚本。
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { realSecretsIn } from './ui-check-model.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = join(SCRIPT_DIR, '..');
const REPO_ROOT = join(EXT_ROOT, '..', '..');
const STATE_FILE = 'ui-check.state.json';
const RESULT_FILE = 'ui-check-result.json';
const PROFILE_DIR = 'ui-check-profile';                 // 实际目录名带进程号：ui-check-profile-<pid>
const DEFAULT_DB = 'torn-company-helper';
const JSON_TYPE = 'application/json; charset=utf-8';
/** console 命令默认看的事件：报错与请求。页面的普通 console 输出和导航记录要看就 --kinds console / nav / all */
const DEFAULT_KINDS = 'exception,log,console.error,console.warn,blocked,mocked,daemon';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (msg, code = 2) => { console.error(msg); process.exit(code); };
const trunc = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** 记日志前给网址打码：查询串里的 key / token 一律换成 ***（seed 时手滑写了真 key，也不会落进结果文件） */
const maskSecrets = (s) => String(s).replace(/([?&#](?:key|api_?key|token|access_token|secret|password)=)[^&\s'"<>]+/gi, '$1***');
/** 页面里抛出的错误带堆栈（<anonymous>:19:22 这种行号对使用者没有意义），只留第一行的错误信息 */
const firstLine = (s) => String(s ?? '').split('\n')[0];
const hhmmss = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const globToRe = (glob) => new RegExp(`^${glob.split('*').map((part) => part.split('?').map(escapeRe).join('.')).join('.*')}$`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** pid 还在、且可执行文件就是 name（如 'chrome'）：state 里记的 pid 隔了一阵可能已被别的程序复用，动它之前先核对 */
function aliveNamed(pid, name) {
  if (!pid || !alive(pid)) return false;
  const win = process.platform === 'win32';
  try {
    const r = spawnSync(win ? 'tasklist' : 'ps', win ? ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'] : ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return (r.stdout ?? '').toLowerCase().includes(win ? `${name}.exe` : name);
  } catch { return true; }
}
const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});
const killTree = (pid) => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
};
/** 只删 out 目录里面的路径（防止 state 文件被改坏后误删别处） */
const rmInside = (dir, base) => { if (dir && (dir.startsWith(`${base}\\`) || dir.startsWith(`${base}/`))) rmSync(dir, { recursive: true, force: true }); };
/** 浏览器刚退出时它的配置文件还会被占用一小会儿（Windows 上删早了报 EPERM）：带重试地删，最终失败只返回 false */
async function rmInsideRetry(dir, base, tries = 12, delayMs = 300) {
  for (let i = 0; i < tries; i++) {
    try { rmInside(dir, base); return true; } catch { /* 还被占用，等一下再试 */ }
    await sleep(delayMs);
  }
  return false;
}

// 帮助 = 本文件顶部那段注释，只维护一份（取到第一行非注释为止）
const HELP = (() => {
  const lines = [];
  for (const line of readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  return lines.join('\n');
})();

// ── 页面内运行的函数：整段序列化后注入页面，所以不能引用本文件的任何变量（只能用 H.xxx 互相调用）──
const RUNTIME = (name, args) => {
  const H = {
    url: () => location.href,
    ready: () => document.readyState,
    exists: (sel) => !!document.querySelector(sel),
    describe: (el, max = 200) => {
      const o = { tag: el.tagName.toLowerCase() };
      if (el.id) o.id = el.id;
      const cls = typeof el.className === 'string' ? el.className.trim() : '';
      if (cls) o.class = cls;
      const text = (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text) o.text = text.slice(0, max);
      for (const a of ['title', 'href']) { const v = el.getAttribute(a); if (v) o[a] = v.slice(0, 200); }
      if (el.value != null && el.value !== '') o.value = String(el.value).slice(0, 200);
      return o;
    },
    /** click 'text=文字'：取包含这段文字的最内层可见元素，再往上找最近的 label / button / a / summary（点开关、点带图标的按钮都靠它） */
    byText: (text) => {
      const want = String(text).trim();
      if (!want) throw new Error('text= 后面要有文字');
      const textOf = (el) => (el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type) ? el.value : (el.innerText ?? el.textContent ?? ''));
      let best = null;
      for (const el of document.querySelectorAll('body *')) {
        if (el.children.length > 300 || !textOf(el).includes(want) || el.getClientRects().length === 0) continue;
        if (!best || textOf(el).length < textOf(best).length) best = el;
      }
      if (!best) throw new Error(`找不到包含「${want}」的可见元素`);
      const control = best.closest('label, button, a, summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], input, select');
      return control ?? best;
    },
    click: (sel) => {
      const el = String(sel).startsWith('text=') ? H.byText(String(sel).slice(5)) : document.querySelector(sel);
      if (!el) throw new Error(`找不到元素：${sel}`);
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.click();
      return H.describe(el);
    },
    type: (sel, text) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`找不到元素：${sel}`);
      el.focus();
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return H.describe(el);
    },
    select: (sel, value) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`找不到元素：${sel}`);
      el.value = value;
      if (el.value !== String(value)) throw new Error(`下拉里没有选项「${value}」，现有：${[...el.options].map((o) => o.value).join(' / ')}`);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return H.describe(el);
    },
    dom: (sel, attrs, limit, wantHtml, max) => {
      const list = [...document.querySelectorAll(sel)];
      if (wantHtml) return { total: list.length, html: (list[0]?.outerHTML ?? '').slice(0, 20000) };
      const items = list.slice(0, limit).map((el) => {
        const o = H.describe(el, max);
        for (const a of attrs) { const v = el.getAttribute(a); if (v != null) o[a] = v.slice(0, 300); }
        return o;
      });
      return { total: list.length, items };
    },
    rect: (sel) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`找不到元素：${sel}`);
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    },
    openDb: async (dbName) => new Promise((res, rej) => { const r = indexedDB.open(dbName); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
    seed: async (seed, dbName) => {
      const done = {};
      const idb = seed.idb ?? {};
      if (Object.keys(idb).length) {
        const db = await H.openDb(dbName);
        const names = [...db.objectStoreNames];
        const want = Object.keys(idb);
        const missing = want.filter((s) => !names.includes(s));
        if (missing.length) { db.close(); throw new Error(`数据表不存在：${missing.join('、')}（现有：${names.join('、')}）`); }
        const merge = new Set(seed.idbMerge ?? []);
        await new Promise((res, rej) => {
          const tx = db.transaction(want, 'readwrite');
          tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
          for (const s of want) {
            const os = tx.objectStore(s);
            if (!merge.has(s)) os.clear();
            for (const row of idb[s]) os.put(row);
            done[s] = `${idb[s].length} 行（${merge.has(s) ? '合并' : '整表替换'}）`;
          }
        });
        db.close();
      }
      if (seed.storageClear) await new Promise((res, rej) => chrome.storage.local.clear(() => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res())));
      if (seed.storageLocal && Object.keys(seed.storageLocal).length) {
        await new Promise((res, rej) => chrome.storage.local.set(seed.storageLocal, () => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res())));
        done.storageLocal = Object.keys(seed.storageLocal).join(', ');
      }
      for (const [k, v] of Object.entries(seed.localStorage ?? {})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
      return done;
    },
    stores: async (dbName) => {
      const dbs = (await indexedDB.databases()).map((d) => d.name);
      if (!dbs.includes(dbName)) return { databases: dbs, error: `库不存在：${dbName}（应用还没启动过）` };
      const db = await H.openDb(dbName);
      const names = [...db.objectStoreNames];
      const out = { name: db.name, version: db.version, stores: {} };
      await new Promise((res, rej) => {
        const tx = db.transaction(names, 'readonly');
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
        for (const n of names) { const req = tx.objectStore(n).count(); req.onsuccess = () => { out.stores[n] = req.result; }; }
      });
      db.close();
      return out;
    },
    dump: async (store, limit, dbName) => {
      const db = await H.openDb(dbName);
      if (!db.objectStoreNames.contains(store)) { const names = [...db.objectStoreNames]; db.close(); throw new Error(`数据表不存在：${store}（现有：${names.join('、')}）`); }
      const got = await new Promise((res, rej) => {
        const os = db.transaction(store, 'readonly').objectStore(store);
        const req = os.getAll();
        req.onsuccess = () => res({ keyPath: os.keyPath, all: req.result });
        req.onerror = () => rej(req.error);
      });
      db.close();
      return { store, keyPath: got.keyPath, total: got.all.length, rows: got.all.slice(0, limit) };
    },
  };
  return H[name](...args);
};

// ── Chrome DevTools Protocol 最小客户端 ──
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.error) p.rej(new Error(`CDP ${p.method} 失败：${m.error.message}`)); else p.res(m.result);
        return;
      }
      for (const h of [...(this.handlers.get(m.method) ?? [])]) {
        try { h(m.params); } catch (e) { console.error(`处理 ${m.method} 出错（已忽略）：${e?.message}`); }
      }
    };
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(`连不上调试端口：${url}`)); });
    return new Cdp(ws);
  }
  on(method, handler) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(handler); }
  /** 等某个事件出现一次（要先建好 Promise 再触发动作，否则会错过） */
  once(method, timeoutMs = 15000) {
    return new Promise((res, rej) => {
      const list = this.handlers.get(method) ?? [];
      const off = () => { const i = list.indexOf(handler); if (i >= 0) list.splice(i, 1); clearTimeout(timer); };
      const handler = () => { off(); res(); };
      const timer = setTimeout(() => { off(); rej(new Error(`等事件 ${method} 超时（${timeoutMs}ms）`)); }, timeoutMs);
      list.push(handler);
      this.handlers.set(method, list);
    });
  }
  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} 超时（${timeoutMs}ms）`)); }, timeoutMs);
      this.pending.set(id, { res, rej, method, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); this.pending.delete(id); rej(new Error(`CDP ${method} 发不出去：${e.message}`)); }
    });
  }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

// ── 浏览器代理：一个进程、一条调试连接，所有动作都在这里做 ──
class Agent {
  constructor({ extDir, chromePath, outDir, viewport }) {
    this.extDir = extDir;
    this.chromePath = chromePath;
    this.outDir = outDir;
    this.viewport = viewport;
    this.profileDir = join(outDir, `${PROFILE_DIR}-${process.pid}`);
    this.mocks = [];
    this.events = [];
    this.chrome = null;
    this.cdp = null;
    this.port = 0;
    this.extId = '';
    this.reqs = new Map();                 // requestId → { url, method }（把 loadingFailed 对回网址）
  }

  async start() {
    mkdirSync(this.profileDir, { recursive: true });
    this.port = await freePort();
    const { width, height } = this.viewport;
    this.chrome = spawn(this.chromePath, [
      '--headless=new', `--remote-debugging-port=${this.port}`, `--user-data-dir=${this.profileDir}`,
      `--disable-extensions-except=${this.extDir}`, `--load-extension=${this.extDir}`,
      // 请求闸的第二层（第一层是 Fetch 域逐个截住页面的请求，见 answer）：禁用代理 + 解析不了任何域名，
      // 兜住扩展后台自己发的、不经过页面会话的请求。必须 --no-proxy-server：系统配了代理时域名由代理解析，光有解析规则会被绕过
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${width},${height}`, 'about:blank',
    ], { stdio: 'ignore' });

    let list = [];
    for (let i = 0; i < 80; i++) {
      try { list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json(); } catch { /* 还没起来 */ }
      if (list.some((t) => t.url.startsWith('chrome-extension://'))) break;
      await sleep(250);
    }
    const ext = list.find((t) => t.url.startsWith('chrome-extension://'));
    const page = list.find((t) => t.type === 'page');
    if (!ext || !page) {
      await this.stop();
      throw new Error('扩展没有加载（20 秒内没看到扩展后台）。常见原因是这个 Chrome 不支持 --load-extension（官方 Chrome / Edge 137 起移除）：用 --chrome 指定一个支持的（如 Puppeteer 缓存里的 Chrome 131，npx puppeteer browsers install chrome@131.0.6778.204 可装）');
    }
    this.extId = new URL(ext.url).host;

    this.cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    const fmtArg = (a) => {
      if ('value' in a) return typeof a.value === 'string' ? a.value : (JSON.stringify(a.value) ?? String(a.value));
      return a.unserializableValue != null ? String(a.unserializableValue) : (a.description ?? a.type);
    };
    this.cdp.on('Runtime.consoleAPICalled', (p) => this.log({ kind: 'console', level: p.type, text: trunc(p.args.map(fmtArg).join(' '), 500) }));
    this.cdp.on('Runtime.exceptionThrown', (p) => this.log({ kind: 'exception', text: trunc(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text, 800) }));
    this.cdp.on('Log.entryAdded', (p) => {
      const e = p.entry;
      if (e.source === 'network' && /^Failed to load resource/.test(e.text)) return;   // 与 blocked 重复
      if (e.level === 'error' || e.level === 'warning') this.log({ kind: 'log', level: e.level, source: e.source, text: trunc(e.text, 500), url: e.url });
    });
    this.cdp.on('Network.requestWillBeSent', (p) => { if (/^https?:/.test(p.request.url)) this.reqs.set(p.requestId, { url: p.request.url, method: p.request.method }); });
    this.cdp.on('Network.loadingFailed', (p) => {
      const r = this.reqs.get(p.requestId);
      this.reqs.delete(p.requestId);
      if (r && !p.canceled) this.log({ kind: 'blocked', method: r.method, url: r.url, errorText: p.errorText });
    });
    this.cdp.on('Fetch.requestPaused', (p) => this.answer(p));
    // 导航记录（kind=nav）：整页跳转与页内改路由（hash 变化）。「为什么停在了别的页面」这类问题靠它回答
    this.cdp.on('Page.frameNavigated', (p) => { if (!p.frame.parentId) this.log({ kind: 'nav', text: `整页 → ${trunc(p.frame.url, 200)}` }); });
    this.cdp.on('Page.navigatedWithinDocument', (p) => this.log({ kind: 'nav', text: `页内 → ${trunc(p.url, 200)}` }));
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Log.enable');
    await this.cdp.send('Network.enable');
    await this.cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'http://*', requestStage: 'Request' }, { urlPattern: 'https://*', requestStage: 'Request' }] });
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  /**
   * 伪造接口，同时它就是请求闸：页面发出的每个 http/https 请求在浏览器内部就被截住（Fetch 域，发出之前）——
   * 命中规则的返回假数据；没命中的一律在这里判失败，绝不放行。所以不管系统有没有配代理、域名能不能解析，请求都出不去。
   */
  answer(p) {
    const { requestId, request } = p;
    const rule = this.mocks.find((m) => m.re.test(request.url) && (!m.method || m.method.toUpperCase() === request.method));
    if (!rule) {
      return this.cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        .catch((e) => this.log({ kind: 'daemon', text: `拦截失败 ${trunc(request.url, 120)}：${e.message}` }));
    }
    const run = async () => {
      if (rule.delay) await sleep(rule.delay);
      const { body, type } = mockBody(rule, request.url);
      const headers = Object.entries({ 'Content-Type': type, 'Access-Control-Allow-Origin': '*', ...(rule.headers ?? {}) }).map(([n, v]) => ({ name: n, value: String(v) }));
      await this.cdp.send('Fetch.fulfillRequest', { requestId, responseCode: rule.status ?? 200, responseHeaders: headers, body: Buffer.from(body, 'utf8').toString('base64') });
      this.log({ kind: 'mocked', method: request.method, url: request.url, status: rule.status ?? 200, rule: rule.pattern });
    };
    return run().catch((e) => this.log({ kind: 'daemon', text: `应答失败 ${trunc(request.url, 120)}：${e.message}` }));
  }

  log(e) {
    if (e.url) e.url = maskSecrets(e.url);
    if (e.text) e.text = maskSecrets(e.text);
    this.events.push({ t: new Date().toISOString(), ...e });
    if (this.events.length > 3000) this.events.splice(0, 1000);
  }

  setMocks(rules, baseDir = process.cwd()) {
    if (!Array.isArray(rules)) throw new Error('mock 规则必须是数组');
    this.mocks = rules.map((r, i) => {
      if (!r || typeof r.pattern !== 'string') throw new Error(`第 ${i + 1} 条 mock 规则缺少 pattern`);
      return { ...r, re: globToRe(r.pattern), file: r.file ? resolve(baseDir, r.file) : undefined };
    });
    return this.mocks.map((m) => m.pattern);
  }

  /** 在页面里执行 RUNTIME 的某个函数（整段注入，导航后也不用重新注入） */
  async page(name, ...args) {
    const r = await this.cdp.send('Runtime.evaluate', { expression: `(${RUNTIME})(${JSON.stringify(name)}, ${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(firstLine(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result?.value;
  }

  async evaluate(js) {
    const r = await this.cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(firstLine(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    if (r.result?.type === 'undefined') return undefined;
    return Object.hasOwn(r.result, 'value') ? r.result.value : r.result?.description;
  }

  pageUrl(route, layout = 'full') {
    return `chrome-extension://${this.extId}/popup.html${layout === 'popup' ? '' : '?mode=full'}#/${String(route).replace(/^[#/]+/, '')}`;
  }

  /** 等页面稳定：先等到地址栏变成目标页（确认已经在新文档里），再等加载完成；给了选择器就等到它出现 */
  async settle(urlPrefix, { wait = 0, until, timeout = 10000 } = {}) {
    const probes = [
      () => this.page('url').then((u) => u.startsWith(urlPrefix)),
      () => this.page('ready').then((s) => s === 'complete'),
      ...(until ? [() => this.page('exists', until).then(Boolean)] : []),
    ];
    for (const probe of probes) {
      const end = Date.now() + timeout;
      while (Date.now() < end) { if (await probe().catch(() => false)) break; await sleep(100); }   // 导航途中执行会抛，当成没就绪
    }
    if (wait) await sleep(wait);
  }

  /** 打开页面。默认整页重启应用（先去 about:blank 再回来）；soft = 只切路由（同文档，应用状态保留） */
  async navigate(target, { layout = 'full', wait = 1500, until, timeout = 10000, soft = false } = {}) {
    const url = /^(chrome-extension:|https?:|about:)/.test(target ?? '') ? target : this.pageUrl(target ?? 'company-dashboard', layout);
    const prefix = url.startsWith('about:') ? 'about:blank' : url.split('#')[0];   // 应用启动后可能改写 # 路由（如无 key 跳设置页），所以只比 # 之前
    /** 浏览器可能不执行这次导航而直接回一个失败原因（errorText），这时后面只会莫名其妙地超时，所以当场报出来 */
    const go = async (to) => {
      const r = await this.cdp.send('Page.navigate', { url: to });
      this.log({ kind: 'nav', text: `导航参数 → ${trunc(to, 200)}${r?.errorText ? `  ✗ ${r.errorText}` : ''}` });
      if (r?.errorText) throw new Error(`浏览器没有打开 ${trunc(to, 120)}：${r.errorText}`);
      return r;
    };
    if (soft) await go(url);
    else if (url.startsWith('about:')) await go(url);
    else {
      await go('about:blank');
      await this.settle('about:blank', { timeout: 3000 });
      const loaded = this.cdp.once('Page.loadEventFired', 15000).catch(() => null);   // 先挂好再导航，否则会错过事件
      await go(url);
      await loaded;
    }
    await this.settle(prefix, { wait, until, timeout });
    const now = await this.page('url').catch(() => '');
    if (!now.startsWith(prefix)) throw new Error(`页面没有停在目标地址：等了 ${trunc(prefix, 120)}，当前是 ${trunc(now, 160) || '（读不到地址）'}`);
    if (until && !(await this.page('exists', until).catch(() => false))) throw new Error(`等待元素超时（${timeout}ms）：${until}`);
    return this.page('url');
  }

  async reload(opts = {}) {
    const loaded = this.cdp.once('Page.loadEventFired', 15000).catch(() => null);
    await this.cdp.send('Page.reload', { ignoreCache: false });
    await loaded;
    await this.settle(String(await this.page('url').catch(() => '')).split('#')[0], opts);
    if (opts.until && !(await this.page('exists', opts.until).catch(() => false))) throw new Error(`等待元素超时：${opts.until}`);
    return this.page('url');
  }

  async wait({ ms = 500, until, timeout = 10000 } = {}) {
    if (until) {
      const end = Date.now() + timeout;
      while (Date.now() < end) { if (await this.page('exists', until).catch(() => false)) break; await sleep(100); }
      if (!(await this.page('exists', until).catch(() => false))) throw new Error(`等待元素超时（${timeout}ms）：${until}`);
    }
    if (ms) await sleep(ms);
    return true;
  }

  // 三个入口（launch --seed / seed 命令 / 场景里的 seed）都经这里，凭据检查放在这里就都拦得住
  seed(data, opts = {}) { assertFakeSeed(data); return this.page('seed', data, opts.db ?? DEFAULT_DB); }
  stores(opts = {}) { return this.page('stores', opts.db ?? DEFAULT_DB); }
  dump(store, limit = 3, opts = {}) { return this.page('dump', store, Number(limit) || 3, opts.db ?? DEFAULT_DB); }
  click(selector) { return this.page('click', selector); }
  type(selector, text) { return this.page('type', selector, text); }
  select(selector, value) { return this.page('select', selector, value); }
  dom({ selector = 'body', attr = [], limit = 50, html = false } = {}) {
    return this.page('dom', selector, String(attr).split(',').map((s) => s.trim()).filter(Boolean), Number(limit) || 50, !!html, selector === 'body' ? 4000 : 200);
  }

  async screenshot({ name, selector, full } = {}) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const file = join(this.outDir, `${String(name ?? `shot-${stamp}`).replace(/[^A-Za-z0-9._-]/g, '_')}.png`);
    const params = { format: 'png' };
    if (full) params.captureBeyondViewport = true;
    if (selector) { const r = await this.page('rect', selector); params.clip = { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height, scale: 1 }; }
    const shot = await this.cdp.send('Page.captureScreenshot', params, 60000);
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    return file;
  }

  /**
   * 记录汇总：相同内容合并成一条带次数。kinds 是逗号分隔的事件类别，可以带级别（console.error）；不给 = 默认只看报错与请求，
   * 'all' = 全部。total = 筛选后的条数，logged = 缓冲区里的总条数
   */
  eventLog({ kinds, clear = false } = {}) {
    const spec = Array.isArray(kinds) ? kinds.join(',') : (typeof kinds === 'string' ? kinds : '');
    const want = new Set((spec.trim() || DEFAULT_KINDS).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    const hit = (e) => {
      if (want.has('all')) return true;
      for (const k of want) {
        const [kind, level] = k.split('.');
        if (e.kind === kind && (!level || e.level === level)) return true;
      }
      return false;
    };
    const map = new Map();
    let total = 0;
    for (const e of this.events) {
      if (!hit(e)) continue;
      total++;
      const key = JSON.stringify([e.kind, e.level ?? '', e.text ?? '', e.url ?? '', e.method ?? '', e.status ?? '', e.errorText ?? '']);
      const g = map.get(key);
      if (g) { g.count++; g.last = e.t; } else map.set(key, { ...e, count: 1, first: e.t, last: e.t });
    }
    const groups = [...map.values()].map(({ t, ...g }) => g);
    const logged = this.events.length;
    if (clear) this.events = [];
    return { total, groups, logged };
  }

  async status() {
    return { pid: process.pid, chromePid: this.chrome?.pid, port: this.port, extId: this.extId, extDir: this.extDir, url: await this.page('url'), mocks: this.mocks.length, events: this.events.length };
  }

  /** 关浏览器并删临时配置。等进程真的退了再删（否则文件还被占用）；清理失败不抛，只返回 false */
  async stop() {
    this.cdp?.close();
    this.cdp = null;
    const chrome = this.chrome;
    this.chrome = null;
    if (chrome) {
      killTree(chrome.pid);
      for (let i = 0; i < 20 && alive(chrome.pid); i++) await sleep(250);
    }
    return rmInsideRetry(this.profileDir, this.outDir);
  }
}

function mockBody(rule, url) {
  if (rule.file != null) return { body: readFileSync(rule.file, 'utf8'), type: /\.json$/i.test(rule.file) ? JSON_TYPE : 'text/plain; charset=utf-8' };
  if (rule.bodyJs) {
    const fn = vm.runInNewContext(`(${rule.bodyJs})`, Object.create(null), { timeout: 1000 });
    return { body: JSON.stringify(fn(new URL(url))), type: JSON_TYPE };
  }
  if (Object.hasOwn(rule, 'bodyText')) return { body: String(rule.bodyText), type: 'text/plain; charset=utf-8' };
  return { body: JSON.stringify(rule.body ?? {}), type: JSON_TYPE };
}

// ── 动作分发：分步模式（经控制端口）与场景模式（进程内）共用 ──
async function dispatch(agent, cmd, a = {}) {
  switch (cmd) {
    case 'goto': return agent.navigate(a.route ?? a.url, a);
    case 'reload': return agent.reload(a);
    case 'wait': return agent.wait(a);
    case 'seed': { if (!a.data) throw new Error('seed 需要数据（--file <json>）'); return agent.seed(a.data, a); }
    case 'stores': return agent.stores(a);
    case 'dump': { if (!a.store) throw new Error('dump 需要 --store <表名>'); return agent.dump(a.store, a.limit, a); }
    case 'mock': return agent.setMocks(a.rules, a.baseDir);
    case 'eval': { if (!a.js) throw new Error('eval 需要一段 JS（直接给，或 --file <js 文件>）'); return agent.evaluate(a.js); }
    case 'click': { if (!a.selector) throw new Error('click 需要一个 css 选择器'); return agent.click(a.selector); }
    case 'type': { if (!a.selector) throw new Error('type 需要 <css> <文字>'); return agent.type(a.selector, a.text ?? ''); }
    case 'select': { if (!a.selector || a.value == null) throw new Error('select 需要 <css> <value>'); return agent.select(a.selector, a.value); }
    case 'dom': return agent.dom(a);
    case 'shot': return agent.screenshot(a);
    case 'console': return agent.eventLog(a);
    case 'clear': agent.events = []; return true;
    case 'status': return agent.status();
    default: throw new Error(`未知命令：${cmd}（--help 看命令一览）`);
  }
}

// ── 环境：Chrome、产物目录、输出目录 ──
function parseViewport(spec) {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(spec ?? '1440x900'));
  if (!m) die(`--viewport 格式应为 宽x高，如 1440x900（收到：${spec}）`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function findChrome(explicit) {
  const want = explicit ?? process.env.UI_CHECK_CHROME;
  if (want) { if (!existsSync(want)) die(`找不到 Chrome：${want}`); return resolve(want); }
  const exe = process.platform === 'win32' ? 'chrome.exe' : 'chrome';
  const root = join(homedir(), '.cache', 'puppeteer', 'chrome');
  const versionKey = (d) => (d.match(/\d+/g) ?? []).map((n) => Number(n).toString().padStart(8, '0')).join(',');
  const found = [];
  const versions = existsSync(root) ? readdirSync(root).sort((a, b) => versionKey(b).localeCompare(versionKey(a))) : [];
  for (const v of versions) for (const sub of readdirSync(join(root, v))) { const p = join(root, v, sub, exe); if (existsSync(p)) found.push(p); }
  if (!found.length) die(`没找到可用的 Chrome（找过 ${root}）。这个工具需要还支持 --load-extension 的 Chrome：官方 Chrome / Edge 137 起移除了这个开关。\n  装一个可用版本（不会加进项目依赖）：npx puppeteer browsers install chrome@131.0.6778.204\n  或者用 --chrome <路径> / 环境变量 UI_CHECK_CHROME 指定`);
  return found[0];
}

/** --out 在仓库内必须是仓库根下的 tmp/<YYYY-MM-DD>-<slug>/（或其子目录）——根目录 AGENTS.md「临时产物目录」 */
function assertOutDir(out) {
  const rel = relative(REPO_ROOT, out);
  const insideRepo = rel && !rel.startsWith('..') && !isAbsolute(rel);
  // 锚定开头：仓库里别处冒出来的 tmp/（比如 torncity/tmp/）属于「临时拼出的中间层级」，同样不许
  if (insideRepo && !/^tmp[\\/]\d{4}-\d{2}-\d{2}-[a-z0-9-]{2,32}([\\/]|$)/.test(rel)) {
    die(`--out 在仓库内必须是仓库根下的 tmp/<YYYY-MM-DD>-<slug>/ 或其子目录（收到：${rel}）。见根目录 AGENTS.md「临时产物目录」`);
  }
}

/** 测的是构建结果：源码比产物新就提醒一句（只提醒，不拦） */
function warnIfStale(extDir) {
  const rel = relative(join(EXT_ROOT, '.output'), extDir);
  if (!rel || rel.startsWith('..')) return;                 // 不是本仓库的构建产物（比如别处的目录），不管
  let builtAt;
  try { builtAt = statSync(join(extDir, 'manifest.json')).mtimeMs; } catch { die(`产物目录里没有 manifest.json：${extDir}（先 npm run build）`); }
  let newest = { m: 0, path: '' };
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(ts|vue|css|html)$/.test(ent.name)) { const m = statSync(p).mtimeMs; if (m > newest.m) newest = { m, path: p }; }
    }
  };
  for (const d of ['entrypoints', 'lib', 'views', 'components']) if (existsSync(join(EXT_ROOT, d))) walk(join(EXT_ROOT, d));
  const clock = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
  if (newest.m > builtAt) console.error(`⚠ 产物可能过期：${relative(EXT_ROOT, newest.path)}（${clock(newest.m)}）比 ${relative(EXT_ROOT, extDir)}（${clock(builtAt)}）新。这里测的是构建结果，先 npm run build`);
}

async function readInput(spec) {
  if (!spec) die('缺少 --file（文件路径，或 - 表示标准输入）');
  if (spec !== '-') return readFileSync(resolve(spec), 'utf8');
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

/**
 * 读数据文件（seed / mock / 场景）。.json（或标准输入）直接解析；.mjs / .js 当模块加载，取默认导出（可以是函数）——
 * 写死的时间戳过一会儿就过期（「住院剩余 11 分钟」「最近 7 天」这类界面），要相对当前时间的数据就用模块现算：
 *   const now = Math.floor(Date.now() / 1000); export default { idb: { … }, … }
 * 模块是被当作代码执行的：只加载自己写的文件。
 */
async function loadData(spec) {
  const raw = await readInput(spec);
  const isModule = spec !== '-' && /\.(m|c)?js$/i.test(spec);
  if (!isModule) return JSON.parse(raw);
  const mod = await import(pathToFileURL(resolve(spec)).href);
  const value = mod.default ?? mod;
  return typeof value === 'function' ? value() : value;
}

/** 种进去的 key 一律是假的（根目录 AGENTS.md）：形态像真凭据就拒绝写入，错误带 code = 'SEED_REFUSED'（调用方按用法错误退出） */
function assertFakeSeed(seed) {
  const hits = realSecretsIn(seed);
  if (!hits.length) return;
  const what = { tornKey: 'Torn API key 的形态（16 位字母数字）', oracleToken: 'Torn Oracle token 的形态' };
  const e = new Error([
    'seed 里有真凭据的形态，拒绝写入：',
    ...hits.map((h) => `  ${h.where}：${what[h.kind]}`),
    '只能种假值：Torn key 用 FAKE；token 用带 FAKE / TEST / DEMO 字样的，如 orc_FAKE_0123456789abcdefghijklmn',
  ].join('\n'));
  e.code = 'SEED_REFUSED';
  throw e;
}

// ── 分步模式：launch 常驻（一个进程、一条调试连接），其余命令把请求发给它 ──
async function launch(opts, out) {
  const stateFile = join(out, STATE_FILE);
  const prev = readJson(stateFile);
  if (prev?.chromePid && alive(prev.chromePid)) {
    if (aliveNamed(prev.pid, 'node')) die(`已有实例在运行（pid ${prev.pid}）。先 node scripts/ui-check.mjs stop --out <out>`, 3);
    // 常驻进程已经不在、浏览器却还活着（常驻进程崩溃 / 被强杀）：这是 state 里记着的自己人，先收掉再启动新的
    if (aliveNamed(prev.chromePid, 'chrome')) {
      killTree(prev.chromePid);
      for (let i = 0; i < 20 && alive(prev.chromePid); i++) await sleep(250);
    }
  }
  // 上次没清干净的残骸（进程被强杀等）：浏览器已不在，配置目录可以直接丢；删不掉多半是还有实例在用它
  for (const name of readdirSync(out)) {
    if (name.startsWith(PROFILE_DIR) && !(await rmInsideRetry(join(out, name), out, 2))) console.error(`上次的临时配置目录删不掉（文件仍被占用）：${name}。如果还有别的实例在用它，请先 stop`);
  }
  rmSync(stateFile, { force: true });

  const extDir = resolve(opts.ext ?? join(EXT_ROOT, '.output', 'chrome-mv3'));
  warnIfStale(extDir);
  const agent = new Agent({ extDir, chromePath: findChrome(opts.chrome), outDir: out, viewport: parseViewport(opts.viewport) });
  try { await agent.start(); } catch (e) { await agent.stop(); die(`launch 失败：${e.message}`); }

  const ctlPort = await freePort();
  const token = randomBytes(16).toString('hex');
  let chain = Promise.resolve();                                   // 命令排队，避免两条命令交叉执行
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try { server.close(); } catch { /* 已关闭 */ }
    const cleaned = await agent.stop().catch(() => false);
    if (!cleaned) console.error(`临时配置没删掉（文件仍被占用）：${agent.profileDir}`);
    rmSync(stateFile, { force: true });
    process.exit(0);
  };
  const server = createServer((req, res) => {
    const reply = (body) => { res.writeHead(200, { 'content-type': JSON_TYPE }); res.end(JSON.stringify(body)); };
    // 必须带自定义头 + JSON：网页发不出这种跨域请求（预检过不去），所以只有本工具的命令能驱动这个浏览器
    if (req.method !== 'POST' || req.url !== '/cmd' || req.headers['x-ui-token'] !== token || !String(req.headers['content-type']).startsWith('application/json')) { res.writeHead(403).end(); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      chain = chain.then(async () => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return reply({ ok: false, error: '请求体不是 JSON' }); }
        if (msg.cmd === 'stop') { reply({ ok: true, data: true }); setTimeout(shutdown, 50); return; }
        try { reply({ ok: true, data: await dispatch(agent, msg.cmd, msg.args ?? {}) }); }
        catch (e) { reply({ ok: false, error: e.message }); }
      }).catch((e) => { try { reply({ ok: false, error: `常驻进程内部错误：${e?.message}` }); } catch { /* 已应答 */ } });
    });
  });
  await new Promise((res, rej) => { server.on('error', rej); server.listen(ctlPort, '127.0.0.1', res); });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // 首屏：让应用启动一遍，把本地数据库建出来（之后 seed 才有表可写）。伪造规则要先就位，启动期的请求才接得住
  try {
    if (opts.mocks) agent.setMocks(await loadData(opts.mocks), opts.mocks === '-' ? process.cwd() : dirname(resolve(opts.mocks)));
    await agent.navigate(opts.route ?? 'company-dashboard', { layout: opts.layout, wait: 1500 });
    if (opts.seed) await agent.seed(await loadData(opts.seed));
  } catch (e) {
    // 真凭据的形态不能只当警告：浏览器照常留着，容易被当成「种上了」
    if (e.code === 'SEED_REFUSED') { await agent.stop(); die(e.message, 2); }
    console.error(`首屏加载出错（不影响后续，但要留意）：${e.message}`);
  }
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, chromePid: agent.chrome.pid, port: agent.port, ctlPort, token, extId: agent.extId, extDir, profileDir: agent.profileDir, outDir: out, startedAt: new Date().toISOString() }, null, 2));
  console.log(`READY ${JSON.stringify({ pid: process.pid, port: agent.port, ctlPort, extId: agent.extId, extDir })}`);
  setInterval(() => { if (!agent.chrome || !alive(agent.chrome.pid)) void shutdown(); }, 2000);
}

async function waitState(out) {
  for (let i = 0; i < 160; i++) { const s = readJson(join(out, STATE_FILE)); if (s) return s; await sleep(250); }
  die(`40 秒内没等到浏览器就绪（${join(out, STATE_FILE)} 不存在）。launch 要放后台运行；如果它报错了请看其输出`, 3);
}

async function callDaemon(state, cmd, args, { timeoutMs = 180000, mustConnect = true } = {}) {
  try {
    const res = await fetch(`http://127.0.0.1:${state.ctlPort}/cmd`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-ui-token': state.token },
      body: JSON.stringify({ cmd, args }), signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) {
    if (!mustConnect) return null;
    die(`连不上常驻进程（${e.message}）。浏览器可能已经退出：重新 launch，或先 stop 清理`, 3);
  }
}

/**
 * 关闭实例。正常路径：通知常驻进程，由它自己收尾（它最清楚什么时候文件不再被占用），等它退出。
 * 常驻进程已经不在了（被强杀、崩溃）才走兜底：按 state 里记的 pid 杀浏览器、删配置。两条路径都不会因为清理失败而中断。
 */
async function stopFromClient(out) {
  const stateFile = join(out, STATE_FILE);
  const state = readJson(stateFile);
  if (!state) { console.log('没有运行中的实例'); return; }
  const reached = await callDaemon(state, 'stop', {}, { timeoutMs: 8000, mustConnect: false });
  if (reached) {
    for (let i = 0; i < 40 && alive(state.pid); i++) await sleep(250);        // 等常驻进程自己收尾退出
    if (!alive(state.pid)) { console.log('已关闭浏览器并删除临时配置'); return; }
    console.error('常驻进程 10 秒内没有退出，改为强制清理');
  }
  if (aliveNamed(state.chromePid, 'chrome')) {
    killTree(state.chromePid);
    for (let i = 0; i < 20 && alive(state.chromePid); i++) await sleep(250);
  }
  if (!(await rmInsideRetry(state.profileDir, out))) console.error(`临时配置没删掉（文件仍被占用），稍后可手动删除：${state.profileDir}`);
  rmSync(stateFile, { force: true });
  console.log('已关闭浏览器并删除临时配置（常驻进程已不在，走了兜底清理）');
}

// 命令行 → 动作参数
async function clientArgs(cmd, opts, pos) {
  const a = { ...opts };
  delete a.out;
  delete a.file;
  switch (cmd) {
    case 'goto': if (!pos[0]) die('goto 需要一个路由（如 targets）或完整网址'); a.route = pos[0]; break;
    case 'eval': a.js = opts.file ? await readInput(opts.file) : pos.join(' '); break;
    case 'seed': a.data = await loadData(opts.file ?? pos[0]); break;
    case 'mock': { const f = opts.file ?? pos[0]; a.rules = await loadData(f); a.baseDir = f === '-' ? process.cwd() : dirname(resolve(f)); break; }
    case 'click': a.selector = pos[0]; break;
    case 'type': a.selector = pos[0]; a.text = pos.slice(1).join(' '); break;
    case 'select': a.selector = pos[0]; a.value = pos[1]; break;
    case 'dump': a.store = opts.store ?? pos[0]; break;
    case 'wait': if (pos[0] != null) a.ms = Number(pos[0]); break;
    default: break;
  }
  return a;
}

function printConsole(data, opts) {
  if (opts.json) return console.log(JSON.stringify(data, null, 2));
  if (!data.groups.length) {
    const what = Array.isArray(opts.kinds) ? opts.kinds.join(',') : (typeof opts.kinds === 'string' ? opts.kinds : '报错与请求');
    return console.log(`（没有记录到${what}类事件；缓冲区共 ${data.logged} 条，--kinds all 看全部）`);
  }
  for (const g of data.groups) {
    const tag = (g.kind === 'console' ? `console.${g.level}` : g.kind === 'log' ? `log.${g.level}` : g.kind).padEnd(16);
    const head = g.method ? `${g.method} ` : '';
    const tail = g.kind === 'mocked' ? ` → ${g.status}（规则 ${g.rule}）` : g.errorText ? `  ${g.errorText}` : '';
    console.log(`${tag}×${String(g.count).padEnd(4)} ${trunc(`${head}${g.url ?? g.text ?? ''}`, 170)}${tail}  [${hhmmss(g.first)}${g.count > 1 ? `–${hhmmss(g.last)}` : ''}]`);
  }
}

// ── 场景模式：数据 + 接口 + 步骤 + 预期，一条命令跑完 ──
const MODIFIERS = new Set(['name', 'wait', 'until', 'layout', 'soft', 'timeout']);
const SHORT_ARG = { goto: 'route', eval: 'js', shot: 'name', click: 'selector', dump: 'store' };

/**
 * 步骤 = { 动作: 参数, 修饰项…, name? }；参数是对象就展开成动作参数，是值就放进该动作的主参数。
 * 结果名 name 可以写在步骤顶层，也可以写在参数对象里（{ "eval": { "name": "行数", "js": "…" } }）。
 * 返回 { name, data }，由调用方决定存不存。
 */
async function runStep(agent, step, baseDir) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) throw new Error(`步骤必须是对象：${JSON.stringify(step)}`);
  const keys = Object.keys(step).filter((k) => k !== 'name');
  const action = keys.length === 1 ? keys[0] : (keys.find((k) => !MODIFIERS.has(k)) ?? 'wait');
  if (!action) throw new Error(`步骤缺动作：${JSON.stringify(step)}`);
  const arg = step[action];
  const a = {};
  for (const k of keys) if (k !== action) a[k] = step[k];                      // 修饰项：wait / until / layout / soft / timeout
  // 分支体全部带花括号：分支体若是「不带 else 的 if」，下一个 else 会被解析成它的 else（悬空 else），整条链就错了
  const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (action === 'seed') { a.data = arg; }
  else if (action === 'mock' || action === 'mocks') { return { name: step.name, data: await dispatch(agent, 'mock', { rules: arg, baseDir }) }; }
  else if (isPlainObject(arg)) { for (const [k, v] of Object.entries(arg)) if (k !== 'name') a[k] = v; }
  else if (action in SHORT_ARG) { a[SHORT_ARG[action]] = arg; }
  else if (action === 'wait') { a.ms = arg; }
  return { name: step.name ?? (isPlainObject(arg) ? arg.name : undefined), data: await dispatch(agent, action, a) };
}

function checkExpect(results, ex) {
  if (!ex || typeof ex.ref !== 'string') throw new Error(`expect 每项都要有 ref（结果名）：${JSON.stringify(ex)}`);
  if (!(ex.ref in results)) return { ref: ex.ref, pass: false, why: `没有名为 ${ex.ref} 的结果（步骤里要写 "name"）`, expect: ex };
  const v = results[ex.ref];
  let pass; let why = '';
  if ('equals' in ex) { pass = JSON.stringify(v) === JSON.stringify(ex.equals); why = `实际 ${trunc(JSON.stringify(v), 300)}`; }
  else if ('contains' in ex) { const hay = typeof v === 'string' ? v : JSON.stringify(v); pass = hay.includes(String(ex.contains)); why = `实际 ${trunc(hay, 300)}`; }
  else if ('matches' in ex) { const hay = typeof v === 'string' ? v : JSON.stringify(v); pass = new RegExp(ex.matches).test(hay); why = `实际 ${trunc(hay, 300)}`; }
  // 「空」怎么数：console / dom / dump 结果看 total（console 的 total 是筛选后的条数），其余看数组长度 / 对象键数 / 字符串长度
  else if ('empty' in ex) {
    const n = typeof v?.total === 'number' ? v.total
      : Array.isArray(v) ? v.length
        : (v && typeof v === 'object') ? Object.keys(v).length : String(v ?? '').trim().length;
    pass = ex.empty ? n === 0 : n > 0; why = `长度 ${n}`;
  }
  else throw new Error(`expect 不知道怎么比：${JSON.stringify(ex)}（支持 equals / contains / matches / empty）`);
  return { ref: ex.ref, pass, why: pass ? '' : why, expect: ex };
}

async function runScenario(opts, out) {
  if (!opts.file) die('run 需要 --file <场景文件（json 或 mjs）>');
  const file = resolve(opts.file);
    const sc = await loadData(file);
    assertFakeSeed(sc.seed);                                    // 在开浏览器之前拦；步骤里的 seed 由 Agent.seed 拦
    const baseDir = dirname(file);
  const extDir = resolve(sc.ext ?? opts.ext ?? join(EXT_ROOT, '.output', 'chrome-mv3'));
  warnIfStale(extDir);
  const agent = new Agent({ extDir, chromePath: findChrome(opts.chrome), outDir: out, viewport: parseViewport(sc.viewport ?? opts.viewport) });
  const results = {};
  const log = [];
  let error = null;
  try {
    await agent.start();
    if (sc.mocks?.length) agent.setMocks(sc.mocks, baseDir);                 // 规则先就位，启动期的请求才接得住
    // 先打开一次应用让它把本地数据库建出来（空白页里访问不了 IndexedDB），之后才种得了数据
    await agent.navigate(sc.route ?? 'company-dashboard', { layout: sc.layout, wait: 1500 });
    if (sc.seed) await agent.seed(sc.seed);
    for (const [i, step] of (sc.steps ?? []).entries()) {
      const label = `步骤 ${i + 1} ${trunc(JSON.stringify(step), 110)}`;
      try {
        const { name, data } = await runStep(agent, step, baseDir);
        if (name) results[name] = data;
        log.push({ step: i + 1, ok: true });
        console.log(`✓ ${label}`);
      } catch (e) {
        log.push({ step: i + 1, ok: false, error: e.message });
        error = `步骤 ${i + 1} 出错：${e.message}`;
        console.error(`✗ ${label}\n    ${e.message}`);
        break;
      }
    }
    const expects = error ? [] : (sc.expect ?? []).map((ex) => checkExpect(results, ex));
    const pass = !error && expects.every((e) => e.pass);
    for (const e of expects) console.log(`${e.pass ? '✓' : '✗'} 预期 ${e.ref} ${JSON.stringify(e.expect)}${e.pass ? '' : `  ${e.why}`}`);
    writeFileSync(join(out, RESULT_FILE), JSON.stringify({ pass, error, scenario: file, extDir, steps: log, results, expects }, null, 2));
    console.log(`${pass ? '全部通过' : error ? '中途出错' : '有预期不符'}：结果 ${join(out, RESULT_FILE)}`);
    process.exitCode = pass ? 0 : error ? 2 : 1;
  } finally {
    if (!(await agent.stop().catch(() => false))) console.error(`临时配置没删掉（文件仍被占用）：${agent.profileDir}`);
  }
}

/**
 * 仓库里的会话目录按根目录 AGENTS.md 必须有一份 .session 索引。目录是本工具新建（或里面还没有索引）时就补一份，
 * purpose 写成占位——它是给使用者改的，不是替使用者写的
 */
function ensureSession(out) {
  const rel = relative(REPO_ROOT, out);
  const insideRepo = rel && !rel.startsWith('..') && !isAbsolute(rel);
  const fresh = !existsSync(out);
  mkdirSync(out, { recursive: true });
  const file = join(out, '.session');
  if (!insideRepo || existsSync(file)) return;
  const slug = rel.split(/[\\/]/)[1] ?? rel;
  writeFileSync(file, [
    `topic: ${slug}`,
    'purpose: 界面实机核对（ui-check 工具建立这个目录时自动写入，请改成一句话说明这次要核对什么）',
    `started: ${/^(\d{4}-\d{2}-\d{2})-/.exec(slug)?.[1] ?? new Date().toISOString().slice(0, 10)}`,
    'status: active',
    'files:',
    '  - ui-check-result.json     最近一次场景结果',
    '  - PNG 截图（*.png）',
    'exceptions: []',
    '',
  ].join('\n'));
  console.error(`已按仓库约定补上会话目录索引：${join(rel, '.session')}（purpose 请自行修改）`);
}

// ── 入口 ──
async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }
  const opts = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) { const k = a.slice(2); const next = rest[i + 1]; if (next === undefined || next.startsWith('--')) opts[k] = true; else { opts[k] = next; i++; } }
    else pos.push(a);
  }
  if (!opts.out || opts.out === true) die('缺少 --out <dir>（本次会话的临时目录，如 tmp/2026-12-05-xxx）');
  const out = resolve(String(opts.out));
  // stop 是清理命令，不受目录守卫限制：旧实例哪怕落在不该落的位置，也得关得掉
  if (cmd !== 'stop') { assertOutDir(out); ensureSession(out); }

  if (cmd === 'launch') return launch(opts, out);
  // 场景文件读不出来、格式不对属于「出错」（2），和场景跑完后的「有预期不符」（1）区分开
  if (cmd === 'run') { try { await runScenario(opts, out); } catch (e) { die(`run 失败：${e?.message ?? e}`, 2); } return; }
  if (cmd === 'stop') return stopFromClient(out);
  const args = await clientArgs(cmd, opts, pos);
  const res = await callDaemon(await waitState(out), cmd, args);
  if (!res.ok) die(`✗ ${cmd}：${res.error}`, 1);   // 这一步没做成 = 1；连不上常驻进程 = 3；launch 被占用 = 3
  if (cmd === 'console') printConsole(res.data, opts);
  else if (cmd === 'dom' && !opts.json) {
    if (res.data.html != null) console.log(res.data.html);
    else { console.log(`共 ${res.data.total} 个元素`); for (const it of res.data.items) console.log(JSON.stringify(it)); }
  } else console.log(typeof res.data === 'string' ? res.data : JSON.stringify(res.data, null, 2));
}

main().catch((e) => die(e?.message ?? String(e), e?.code === 'SEED_REFUSED' ? 2 : 1));   // 其余失败 = 1；凭据被拒是用法错误 = 2
