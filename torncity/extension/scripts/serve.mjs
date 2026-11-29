// 本地预览服务器：把 .output/chrome-mv3 当静态站点跑（免装扩展即可浏览器测试）
// 用法：node scripts/serve.mjs [目录] [端口]   默认 .output/chrome-mv3 8123
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(process.cwd(), '.output', 'chrome-mv3');
const port = Number(process.argv[3]) || 8123;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (!p || p === '.') p = 'popup.html';
    const file = join(root, p);
    if (!file.startsWith(root)) throw new Error('forbidden');
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] || 'application/octet-stream',
      // WXT dev 模式资源带 HMR 参数；这里禁缓存保证改完刷新即生效
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`预览服务器已启动: http://127.0.0.1:${port}/popup.html#/employees  (根目录: ${root})`);
});
