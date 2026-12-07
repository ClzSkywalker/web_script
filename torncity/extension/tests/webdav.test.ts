// WebDAV 适配层断言（webdav.ts；协议实现委托 webdav 库 v5，本文件验证约定收敛与错误归一）
// 注入方式：getPatcher().patch('fetch')（库官方扩展点）——Node 构建走 node-fetch（非全局 fetch），
// vi.stubGlobal 拦截不到；patch 后所有库请求路由到 mock 的 (url, init) => Response。
// 请求序列知识（来自库源码）：recursive createDirectory 逐级 stat，首个 404 后置 creating=true，
// 后续层级直接 MKCOL（不再 stat）；MKCOL URL 带 Collection 尾斜杠。
import { describe, it, expect, afterEach } from 'vitest';
import { getPatcher } from 'webdav';
import { DavError, normalizeBaseUrl, parseOrigin } from '../lib/core/backup/davError';
import { WebdavClient } from '../lib/core/backup/webdav';

const cfg = { url: 'https://dav.example.com/dav/', username: 'u', password: 'p', dir: 'TornWorkbench', enabled: true };

describe('URL 工具', () => {
  it('normalizeBaseUrl：去尾斜杠；非 http(s) 抛 CONFIG', () => {
    expect(normalizeBaseUrl(' https://a.com/dav/ ')).toBe('https://a.com/dav');
    expect(() => normalizeBaseUrl('ftp://a.com')).toThrow(DavError);
    expect(() => normalizeBaseUrl('a.com')).toThrow(DavError);
  });

  it('parseOrigin：提取协议+主机（optional host 权限按 origin 申请）', () => {
    expect(parseOrigin('https://dav.example.com/dav/')).toBe('https://dav.example.com');
    expect(parseOrigin('http://192.168.1.2:5005/home/')).toBe('http://192.168.1.2:5005');
  });
});

describe('WebdavClient（patcher fetch 注入）', () => {
  const patcher = getPatcher();
  afterEach(() => { if (patcher.isPatched('fetch')) patcher.restore('fetch'); });

  interface ReqLog { methods: string[]; urls: string[]; bodies: string[]; }

  /** 按 (url, method) 出响应的通用 mock；记录全部请求（patcher 回调参数为 unknown，按 fetch 约定解构） */
  function installMock(handler: (url: string, method: string) => Response): ReqLog {
    const log: ReqLog = { methods: [], urls: [], bodies: [] };
    patcher.patch('fetch', (...args: unknown[]) => {
      const url = String(args[0]);
      const init = args[1] as { method?: string; body?: string } | undefined;
      log.methods.push(init?.method ?? '');
      log.urls.push(url);
      return handler(url, init?.method ?? '');
    });
    return log;
  }

  /** 按序出队 status 的便捷 mock；207 用 xml 充当响应体 */
  function mockStatuses(statuses: number[], xml = ''): ReqLog {
    const queue = [...statuses];
    return installMock(() => {
      const status = queue.shift() ?? 200;
      return new Response(status === 207 ? xml : '', { status });
    });
  }

  const COLLECTION_XML = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response>'
    + '<D:href>/dav/TornWorkbench/</D:href><D:propstat><D:prop>'
    + '<D:resourcetype><D:collection/></D:resourcetype>'
    + '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>';

  it('ensureDir：全新服务器 → 1 stat + 3 MKCOL（首个 404 后续直接建），含根目录自身、恰好一层 dir 前缀', async () => {
    const { methods, urls } = mockStatuses([404, 201, 201, 201]);
    const client = new WebdavClient(cfg);
    await client.ensureDir(['manual', '20261129-120000']);
    expect(methods).toEqual(['PROPFIND', 'MKCOL', 'MKCOL', 'MKCOL']);
    expect(urls).toEqual([
      'https://dav.example.com/dav/TornWorkbench',                        // stat 根
      'https://dav.example.com/dav/TornWorkbench/',                       // MKCOL 根
      'https://dav.example.com/dav/TornWorkbench/manual/',
      'https://dav.example.com/dav/TornWorkbench/manual/20261129-120000/',
    ]);
  });

  it('ensureDir：已存在的目录幂等（逐级 stat 207 → 零 MKCOL）', async () => {
    const { methods, urls } = mockStatuses([207, 207, 207], COLLECTION_XML);
    const client = new WebdavClient(cfg);
    await client.ensureDir(['manual', '20261129-120000']);
    expect(methods).toEqual(['PROPFIND', 'PROPFIND', 'PROPFIND']);
    expect(urls[0]).toBe('https://dav.example.com/dav/TornWorkbench');
  });

  it('ensureDir：401 → DavError(AUTH)；无 status（fetch 网络错）→ DavError(NETWORK)', async () => {
    mockStatuses([401]);
    const client = new WebdavClient(cfg);
    const e1 = await client.ensureDir(['manual']).catch((e) => e);
    expect(e1).toBeInstanceOf(DavError);
    expect(e1.kind).toBe('AUTH');

    installMock(() => { throw new TypeError('Failed to fetch'); });
    const e2 = await client.ensureDir(['manual']).catch((e) => e);
    expect(e2).toBeInstanceOf(DavError);
    expect(e2.kind).toBe('NETWORK');
  });

  it('ensureDir：路径段编码单次转义（回归：勿与库 encodePath 双重转义）', async () => {
    const { urls } = mockStatuses([404, 201, 201]);
    const client = new WebdavClient({ ...cfg, dir: 'my dir' });
    await client.ensureDir(['公司 数据']);
    expect(urls).toEqual([
      'https://dav.example.com/dav/my%20dir',
      'https://dav.example.com/dav/my%20dir/',
      'https://dav.example.com/dav/my%20dir/%E5%85%AC%E5%8F%B8%20%E6%95%B0%E6%8D%AE/',
    ]);
    expect(urls.some((u) => u.includes('%25'))).toBe(false);
  });

  it('putFile：路径相对远端根目录（回归：io.ts 不得再拼一层 dir）', async () => {
    const log: ReqLog = { methods: [], urls: [], bodies: [] };
    patcher.patch('fetch', (...args: unknown[]) => {
      const init = args[1] as { method?: string; body?: string } | undefined;
      log.methods.push(init?.method ?? '');
      log.urls.push(String(args[0]));
      log.bodies.push(typeof init?.body === 'string' ? init.body : '');
      return new Response('', { status: 201 });
    });
    const client = new WebdavClient(cfg);
    await client.putFile(['auto', 'company-finance', '2026.json'], '{"a":1}');
    expect(log.methods).toEqual(['PUT']);
    expect(log.urls).toEqual(['https://dav.example.com/dav/TornWorkbench/auto/company-finance/2026.json']);
    expect(log.bodies).toEqual(['{"a":1}']);
  });

  it('getFile：404 → null；200 → 文本', async () => {
    const client = new WebdavClient(cfg);

    mockStatuses([404]);
    expect(await client.getFile(['auto', 'missing.json'])).toBeNull();

    installMock(() => new Response('{"ok":1}', { status: 200 }));
    expect(await client.getFile(['auto', 'settings.json'])).toBe('{"ok":1}');
  });

  it('listDir：404 → 空数组；multistatus → name/isDir（已解码、排除目录自身）', async () => {
    const XML = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<D:multistatus xmlns:D="DAV:">',
      '  <D:response>',
      '    <D:href>/dav/TornWorkbench/auto/</D:href>',
      '    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>',
      '  </D:response>',
      '  <D:response>',
      '    <D:href>/dav/TornWorkbench/auto/settings.json</D:href>',
      '    <D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat>',
      '  </D:response>',
      '  <D:response>',
      '    <D:href>/dav/TornWorkbench/auto/company-finance/</D:href>',
      '    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>',
      '  </D:response>',
      '</D:multistatus>',
    ].join('\n');

    const client = new WebdavClient(cfg);

    mockStatuses([404]);
    expect(await client.listDir(['auto'])).toEqual([]);

    mockStatuses([207], XML);
    expect(await client.listDir(['auto'])).toEqual([
      { name: 'settings.json', isDir: false, etag: undefined, lastmod: undefined, size: 0 },
      { name: 'company-finance', isDir: true, etag: undefined, lastmod: undefined, size: 0 },
    ]);
  });

  it('deleteRec：404 视为已删除；403 → DavError(HTTP)', async () => {
    const client = new WebdavClient(cfg);

    mockStatuses([404]);
    await expect(client.deleteRec(['manual', 'old-round'])).resolves.toBeUndefined();

    mockStatuses([403]);
    const e = await client.deleteRec(['manual', 'old-round']).catch((x) => x);
    expect(e).toBeInstanceOf(DavError);
    expect(e.kind).toBe('HTTP');
    expect(e.status).toBe(403);
  });

  it('testConnection：根目录已存在（stat 207）→ 连接成功，零写入', async () => {
    const { methods, urls } = mockStatuses([207], COLLECTION_XML);
    const client = new WebdavClient(cfg);
    expect(await client.testConnection()).toBe('连接成功');
    expect(methods).toEqual(['PROPFIND']);
    expect(urls).toEqual(['https://dav.example.com/dav/TornWorkbench']);
  });

  it('testConnection：全新服务器 → stat 404 后建根目录（回归：不得探/建双重前缀路径）', async () => {
    const { methods, urls } = mockStatuses([404, 404, 201]);
    const client = new WebdavClient(cfg);
    expect(await client.testConnection()).toBe('连接成功，远端目录已创建');
    expect(methods).toEqual(['PROPFIND', 'PROPFIND', 'MKCOL']);
    expect(urls).toEqual([
      'https://dav.example.com/dav/TornWorkbench',
      'https://dav.example.com/dav/TornWorkbench',
      'https://dav.example.com/dav/TornWorkbench/',
    ]);
  });

  it('listRecursive：逐层下钻（auto → 子目录），文件收齐且目录跳过', async () => {
    const AUTO_XML = [
      '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">',
      '<D:response><D:href>/dav/TornWorkbench/auto/company-finance/</D:href>',
      '<D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>',
      '<D:response><D:href>/dav/TornWorkbench/auto/settings.json</D:href>',
      '<D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat></D:response>',
      '</D:multistatus>',
    ].join('\n');
    const SUB_XML = [
      '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">',
      '<D:response><D:href>/dav/TornWorkbench/auto/company-finance/2026.json</D:href>',
      '<D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat></D:response>',
      '</D:multistatus>',
    ].join('\n');
    const { methods } = installMock((url) => {
      if (url.endsWith('/dav/TornWorkbench/auto')) return new Response(AUTO_XML, { status: 207 });
      if (url.endsWith('/dav/TornWorkbench/auto/company-finance')) return new Response(SUB_XML, { status: 207 });
      return new Response('', { status: 404 });
    });
    const client = new WebdavClient(cfg);
    const files = await client.listRecursive(['auto'], 3);
    expect(files).toEqual([
      { path: ['auto', 'company-finance', '2026.json'], name: '2026.json', etag: undefined, lastmod: undefined, size: 0 },
      { path: ['auto', 'settings.json'], name: 'settings.json', etag: undefined, lastmod: undefined, size: 0 },
    ]);
    expect(methods.every((m) => m === 'PROPFIND')).toBe(true);
    expect(methods).toHaveLength(2);
  });
});
