// PWA 局域网伺服：把 PWA 构建产物当 HTTPS 站点跑，供手机在局域网内安装、取走离线缓存。
// 用法：node scripts/serve-pwa.mjs [--http] [--port 8443] [--cert-port 8080] [--dir .output/chrome-mv3-pwa]
//   默认 https + 监听所有网卡，证书取 .certs/（scripts/gen-cert.ps1 生成）。
//   --http 只用于本机验证：Service Worker 要求安全上下文（https:// 或 http://127.0.0.1），
//            所以 --http 下强制只监听 127.0.0.1，手机走明文是装不上的；该模式不开证书下载通道。
//   证书下载通道（https 模式下自动开启）：手机在信任根证书之前访问不了本机的 https，所以根证书
//     只能经明文 HTTP 给出去——一个独立监听，只有说明页和公开的根证书 ca.cer 两个东西，
//     .certs/ 下的私钥与口令永远不经它提供。说明页 = 根证书安装步骤 + 一条「装到桌面被带到应用信息页」的排查指引
//     （安卓版 Edge + 小米澎湃 OS 真机，2026-12-05）。地址 http://<电脑局域网 IP>:<cert-port>/ 启动时会打印。
// 缓存策略：sw.js / 清单 / popup.html / 注册脚本一律 no-cache（更新靠它们）；
//   chunks/、assets/ 下带哈希的文件 immutable；其余 no-cache。带 ETag，未变化的文件回 304。
// 设计与手机端步骤见 docs/common/PWA-技术文档.md §4。
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
// 取 --xxx 后面的值；后面跟的是另一个选项或没有值时用默认值
const value = (name, fallback) => {
  const next = args[args.indexOf(name) + 1];
  return args.includes(name) && next !== undefined && !next.startsWith('--') ? next : fallback;
};
const http = args.includes('--http');
const port = Number(value('--port', '8443'));
const certPort = Number(value('--cert-port', '8080'));
const root = resolve(value('--dir', '.output/chrome-mv3-pwa'));
const certDir = resolve('.certs');
/** 根证书（公开信息，可以分发）——证书下载通道唯一允许给出的 .certs/ 文件 */
const CA_CERT = join(certDir, 'ca.cer');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** Vite 产物里的哈希文件（chunks/popup-PXWtveRB.js、assets/popup-lXkMntut.css）：内容变则文件名变，可以永久缓存 */
const HASHED_FILE = /^(?:chunks|assets)\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const cacheControl = (rel) => (HASHED_FILE.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache');

async function serve(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0]);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (pathname === '/') {
    res.writeHead(302, { Location: '/popup.html', 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  const rel = pathname.slice(1);
  // 只发产物目录里的普通文件：拒绝 ..、绝对路径、NTFS 备用数据流（冒号）与反斜杠
  if (!rel || rel.includes('\\') || rel.includes(':') || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let info;
  try {
    info = await stat(join(root, rel));
    if (!info.isFile()) throw new Error('not a file');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const file = join(root, rel);
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': cacheControl(rel),
    ETag: etag,
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': info.size });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// ── 证书下载通道 ──
const CERT_PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

/** 证书下载通道的说明页。应用地址沿用手机访问本页时用的同一个主机名（它一定在证书的 SAN 里） */
function certPage(hostHeader, httpsPort, fallbackHost) {
  // Host 头来自请求方：只接受主机名里会出现的字符，杜绝把它原样拼进 HTML；不合法就退回第一个局域网地址
  const host = /^[A-Za-z0-9.\-:\[\]]+$/.test(hostHeader || '') ? hostHeader : fallbackHost;
  const appUrl = `https://${host.replace(/:\d+$/, '')}:${httpsPort}/`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Torn 工作台 · 安装根证书</title>
<style>
  body { margin: 0; padding: 24px 18px 40px; background: #121417; color: #d7dbe0; font: 15px/1.7 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .dim { color: #8a8f98; margin: 0 0 18px; }
  h2 { font-size: 16px; margin: 26px 0 0; }
  .note { margin: 0; }
  .btn { display: block; box-sizing: border-box; padding: 14px 16px; margin: 12px 0; border-radius: 8px; background: #e94560; color: #fff; text-decoration: none; text-align: center; font-weight: 600; }
  .btn.secondary { background: #2e3339; font-weight: 400; }
  ol { padding-left: 22px; margin: 0; }
  li { margin: 8px 0; }
  small { color: #8a8f98; }
</style>
</head>
<body>
<h1>安装根证书（只需一次）</h1>
<p class="dim">这台电脑用自己签发的证书提供加密连接。手机信任它之后，才能把「Torn 工作台」装成可离线使用的应用。</p>
<ol>
  <li>点下面的红色按钮，下载根证书。</li>
  <li>点开下载好的文件（下拉通知栏，或浏览器菜单里的「下载内容」）。系统弹出安装提示就按提示确认。
      没有提示的话，到 设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书，在「下载」文件夹里选它。
      不同品牌的手机，菜单名字略有差别。</li>
  <li>系统提示「网络通信可能被监控」属正常——安装任何用户根证书都会有这一句。</li>
  <li>装好后，点下面的「打开 Torn 工作台」。</li>
</ol>
<a class="btn" href="/ca.cer" download="ca.cer">下载根证书（ca.cer）</a>
<a class="btn secondary" href="/ca.crt" download="ca.crt">上一步里选不到文件时，换这个（内容相同，扩展名是 .crt）</a>
<a class="btn secondary" href="${appUrl}">打开 Torn 工作台</a>
<h2>装到桌面时被带到了浏览器的「应用信息」页？</h2>
<p class="note">那是手机系统没允许浏览器创建桌面快捷方式（小米、红米等默认如此），不是工作台的问题。长按桌面上的浏览器图标 → 应用信息 → 权限管理 → 桌面快捷方式 → 始终允许，再回到工作台重新点「安装到桌面」。</p>
<p><small>这个页面只在你自己的局域网里提供，分发的只有公开的根证书（不含私钥）。请在家里的 Wi-Fi 下操作，不要在公共网络里安装。</small></p>
</body>
</html>
`;
}

async function serveCertChannel(req, res, httpsPort, fallbackHost) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  // 路径不解码、不归一化，必须逐字等于下面三个之一：所以没有任何办法借这条通道取到 .certs/ 里的其它文件
  const path = (req.url || '/').split('?')[0].split('#')[0];
  const send = (status, headers, body) => {
    res.writeHead(status, { ...CERT_PAGE_HEADERS, ...headers, ...(body ? { 'Content-Length': body.length } : {}) });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (path === '/') {
    send(200, { 'Content-Type': 'text/html; charset=utf-8' }, Buffer.from(certPage(req.headers.host, httpsPort, fallbackHost)));
    return;
  }
  if (path === '/ca.cer' || path === '/ca.crt') {
    let body;
    try {
      body = await readFile(CA_CERT);
    } catch {
      send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, Buffer.from('找不到 .certs/ca.cer：先运行 scripts/gen-cert.ps1'));
      return;
    }
    send(200, {
      'Content-Type': 'application/x-x509-ca-cert',
      'Content-Disposition': `attachment; filename="${path.slice(1)}"`,
    }, body);
    return;
  }
  send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, Buffer.from('404 Not Found'));
}

const lanAddresses = () => Object.values(networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

async function main() {
  for (const [name, p] of [['--port', port], ['--cert-port', certPort]]) {
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      console.error(`${name} 的值不是合法端口`);
      process.exit(1);
    }
  }
  const lan = lanAddresses();
  const urlFor = (scheme, p) => (lan.length ? lan : ['<电脑局域网IP>']).map((ip) => `${scheme}://${ip}:${p}/`);

  let server;
  if (http) {
    server = createHttpServer(serve);
  } else {
    let pfx;
    let passphrase;
    try {
      pfx = await readFile(join(certDir, 'server.pfx'));
      passphrase = (await readFile(join(certDir, 'server-passphrase.txt'), 'utf8')).trim();
    } catch {
      console.error(`找不到证书：${certDir}\\server.pfx / server-passphrase.txt。\n` +
        '先运行  powershell -ExecutionPolicy Bypass -File scripts\\gen-cert.ps1  （见 docs/common/PWA-技术文档.md §4.4）');
      process.exit(1);
    }
    server = createHttpsServer({ pfx, passphrase }, serve);

    // 证书下载通道：独立监听，起不来只影响「手机自助拿证书」这一条路，不影响 PWA 伺服本身
    const channel = createHttpServer((req, res) => {
      serveCertChannel(req, res, port, lan.length ? `${lan[0]}:${certPort}` : `127.0.0.1:${certPort}`)
        .catch(() => res.destroy());
    });
    channel.on('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        console.error(`证书下载通道没有启动：端口 ${certPort} 已被占用。换一个端口用 --cert-port <端口>，` +
          '或者手动把 .certs/ca.cer 传到手机。');
      } else {
        console.error('证书下载通道启动失败：', e.message);
      }
    });
    channel.listen(certPort, '0.0.0.0');
  }

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`端口 ${port} 已被占用：换一个（--port），或先关掉上一次没退出的伺服。`);
    else console.error('伺服启动失败：', e.message);
    process.exit(1);
  });
  server.listen(port, http ? '127.0.0.1' : '0.0.0.0', () => {
    const scheme = http ? 'http' : 'https';
    console.log(`PWA 伺服已启动（${scheme.toUpperCase()}）  产物：${root}`);
    if (http) {
      console.log(`  本机验证：${scheme}://127.0.0.1:${port}/`);
    } else {
      for (const url of urlFor('http', certPort)) console.log(`  手机装根证书（首次）：${url}`);
      for (const url of urlFor('https', port)) console.log(`  手机打开：${url}`);
      console.log('  手机需与电脑连同一个局域网。Ctrl+C 停止。');
    }
  });
}

main().catch((e) => {
  console.error('伺服启动失败：', e.message);
  process.exit(1);
});
