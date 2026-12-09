// 备份编排（lib/core/backup/io.ts · runManualBackup / runAutoBackup）：fake-indexeddb 跑真实的读库与 settings 读写。
// 由来（2026-12-05）：PWA 里点「完整备份」报「downloads API 不可用（权限缺失或非扩展环境）」——当年完整备份
// 必做本地落盘，而 PWA 是普通网页，没有 chrome.downloads。
// 2026-12-09 起的形态：自动备份 = 仅云端（未配置 WebDAV 直接不跑，零本地文件）；「完整备份」手动触发，
// 已启用网盘 → 只落云端 manual/<轮次>，未启用 → 落本地 manual/<轮次>（唯一归档层）。
// 环境模型分两种形态：
//   PWA   —— 没有 chrome 全局，WebDAV 配置在 localStorage
//   扩展  —— chrome.storage.local + chrome.downloads（下载只记录调用，不落盘）
// WebDAV 用一个按真实语义工作的内存服务器经 getPatcher().patch('fetch') 注入（注入点同 tests/webdav.test.ts）。
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPatcher } from 'webdav';
import { DB, getSetting, setSetting } from '../lib/core/db';
import { listConflicts, manualBackupToast, maybeAutoBackup, resolveConflicts, runAutoBackup, runManualBackup } from '../lib/core/backup/io';
import { uiClosed, uiOpened } from '../lib/core/backup/uiGate';
import { cloudCutoff, getDomain, rowHash } from '../lib/core/backup/registry';
import { WebdavClient } from '../lib/core/backup/webdav';
import { must } from './must';

// ── 内存 WebDAV 服务器 ───────────────────────────────────────────────────────
// 与真实服务器一致的两条语义，是这个文件要盯住的东西：
//   · PUT 不建父目录：父集合不存在回 409（webdav 库的 putFileContents 只发一个 PUT）
//   · MKCOL 只在父集合存在时成功，对已存在的集合回 405
// PROPFIND 一律回「自身 + 直接子项」的 multistatus（Depth 0 的 stat 只读自身那条）。
interface DavServer {
  log: { method: string; path: string }[];
  files(): string[];
  mkcols(): string[];
  content(path: string): string | undefined;   // 读云端文件内容（轻量同步用例模拟对端写入）
  failAllWith: number | null;              // 置为状态码 → 所有请求都回它（模拟认证失败 / 网络层之外的故障）
  seedDir(path: string): void;             // 预置一个已存在的目录（模拟旧布局残留）
  remove(path: string): void;              // 删掉一个文件/目录（模拟用户在网盘上手动删除）
}
function fakeDav(): DavServer {
  const base = '/dav';
  const dirs = new Set<string>(['']);      // 相对 base 的路径；'' = 根
  const files = new Map<string, string>();
  const created: string[] = [];            // 被 MKCOL 建出来的集合
  const server: DavServer = {
    log: [], files: () => [...files.keys()].sort(), mkcols: () => [...created],
    content: (p) => files.get(p),
    failAllWith: null,
    seedDir: (p) => dirs.add(p),
    remove: (p) => { files.delete(p); dirs.delete(p); },
  };
  const norm = (u: string) => decodeURIComponent(new URL(u).pathname.slice(base.length)).replace(/\/+$/, '');
  // P3 轻量同步：文件带 lastmod/etag（PUT 即变更），syncTwoWay 靠它做增量拉取检测
  const lastMod = new Map<string, string>();
  let clock = 0;
  const tick = () => new Date(Date.UTC(2026, 11, 7, 12, 0, ++clock)).toUTCString();
  const href = (p: string, isDir: boolean) => `<D:response><D:href>${base}${p}${isDir ? '/' : ''}</D:href>`
    + '<D:propstat><D:prop><D:resourcetype>' + (isDir ? '<D:collection/>' : '') + '</D:resourcetype>'
    + (isDir ? '' : `<D:getlastmodified>${lastMod.get(p) ?? 'Mon, 01 Jan 2024 00:00:00 GMT'}</D:getlastmodified>`
      + `<D:getcontentlength>${(files.get(p) ?? '').length}</D:getcontentlength>`
      + `<D:getetag>"lm-${lastMod.get(p) ?? '0'}"</D:getetag>`)
    + '</D:prop>'
    + '<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>';
  const isUnder = (child: string, parent: string) => child.startsWith(`${parent}/`);
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/'));

  getPatcher().patch('fetch', (...args: unknown[]) => {
    const path = norm(String(args[0]));
    const init = args[1] as { method?: string; body?: string } | undefined;
    const method = init?.method ?? 'GET';
    server.log.push({ method, path });
    if (server.failAllWith !== null) return Promise.resolve(new Response('', { status: server.failAllWith }));

    if (method === 'PROPFIND') {
      if (!dirs.has(path) && !files.has(path)) return Promise.resolve(new Response('', { status: 404 }));
      const children = dirs.has(path)
        ? [...dirs].filter((d) => d !== path && isUnder(d, path) && !d.slice(path.length + 1).includes('/'))
          .map((d) => href(d, true))
        : [];
      const fileChildren = dirs.has(path)
        ? [...files.keys()].filter((f) => parentOf(f) === path).map((f) => href(f, false))
        : [];
      const body = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${href(path, dirs.has(path))}${children.join('')}${fileChildren.join('')}</D:multistatus>`;
      return Promise.resolve(new Response(body, { status: 207 }));
    }
    if (method === 'MKCOL') {
      if (dirs.has(path)) return Promise.resolve(new Response('', { status: 405 }));
      if (!dirs.has(parentOf(path))) return Promise.resolve(new Response('', { status: 409 }));
      dirs.add(path);
      created.push(path);
      return Promise.resolve(new Response('', { status: 201 }));
    }
    if (method === 'PUT') {
      if (!dirs.has(parentOf(path))) return Promise.resolve(new Response('', { status: 409 }));
      const created = !files.has(path);
      files.set(path, init?.body ?? '');
      lastMod.set(path, tick());
      // 204 是 null-body 状态：body 非 null 时 undici 的 Response 构造会抛 TypeError（吞成 NETWORK 误报）
      return Promise.resolve(new Response(null, { status: created ? 201 : 204 }));
    }
    if (method === 'GET') {
      if (!files.has(path)) return Promise.resolve(new Response('', { status: 404 }));
      return Promise.resolve(new Response(files.get(path) ?? '', { status: 200 }));
    }
    if (method === 'DELETE') {
      if (dirs.has(path)) {
        for (const d of [...dirs]) if (d === path || isUnder(d, path)) dirs.delete(d);
        for (const f of [...files.keys()]) if (isUnder(f, path)) files.delete(f);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (files.delete(path)) { lastMod.delete(path); return Promise.resolve(new Response(null, { status: 204 })); }
      return Promise.resolve(new Response('', { status: 404 }));
    }
    return Promise.resolve(new Response('', { status: 405 }));
  });
  return server;
}

// ── 两种宿主形态 ────────────────────────────────────────────────────────────
const WD = { url: 'https://dav.example.com/dav/', username: 'u', password: 'p', dir: 'TornWorkbench', enabled: true };

/** PWA：没有可用的扩展 API，WebDAV 配置走 localStorage 回退。
 *  网页里 Chrome / Edge 其实也暴露一个精简的 chrome 对象（没有 storage / downloads，runtime.id 为空），
 *  不是 undefined——按真实形态建模，免得「判 chrome 是否存在」这种错误写法蒙混过关。 */
function asPwa(cfg: typeof WD | null = WD) {
  const map = new Map<string, string>();
  if (cfg) map.set('tw.webdav', JSON.stringify(cfg));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  });
  vi.stubGlobal('chrome', { runtime: {} });
}

/** 扩展：chrome.storage.local（配置）+ chrome.downloads（只记录调用） */
function asExtension(cfg: typeof WD | null = WD) {
  const store: Record<string, unknown> = cfg ? { webdavConfig: cfg } : {};
  const downloads: { filename: string; conflictAction: string; url: string }[] = [];
  let failAt = -1;                         // 第 N 次（从 0 数）下载抛错
  const dl = {
    download: (o: { url: string; filename: string; conflictAction: string; saveAs: boolean }) => {
      if (downloads.length === failAt) return Promise.reject(new Error('模拟下载失败'));
      downloads.push({ filename: o.filename, conflictAction: o.conflictAction, url: o.url });
      return Promise.resolve(1000 + downloads.length);
    },
    removeFile: () => Promise.resolve(),
    erase: () => Promise.resolve(),
  };
  vi.stubGlobal('chrome', {
    runtime: { id: 'test-ext', getManifest: () => ({ version: '0.0.0' }) },
    storage: { local: {
      get: (k: string) => Promise.resolve({ [k]: store[k] }),
      set: (items: Record<string, unknown>) => { Object.assign(store, items); return Promise.resolve(); },
    } },
    downloads: dl,
  });
  vi.stubGlobal('localStorage', undefined);
  return { downloads, failNextDownloadAt: (n: number) => { failAt = n; } };
}

const roundDir = (stamp: string) => `/TornWorkbench/manual/${stamp}`;

beforeAll(async () => {
  await DB.init();
  // 两个年份的经营数据（按年分片 → manual/<轮次>/company-finance/{2024,2025}.json）+ 一条设置。
  // 注：faction_targets / training_daily 是已移除备份域的 store——数据在库里但永不产生备份文件（2026-12-06 裁定）
  await DB.put('finance_daily', { date: '2024-06-15', ts: Date.UTC(2024, 5, 15) / 1000, source: 'collect', raw: {} });
  await DB.put('finance_daily', { date: '2025-06-15', ts: Date.UTC(2025, 5, 15) / 1000, source: 'collect', raw: {} });
  await DB.put('settings', { key: 'xanRed', value: 2 });
  await DB.put('training_daily', { date: '2026-12-01', ts: Date.UTC(2026, 11, 1) / 1000, strength: 1, defense: 1, speed: 1, dexterity: 1, happyCur: 100, happyMax: 100, energyMax: 10, xantaken: 0, donator: 0, gymId: 1 });
  await DB.put('faction_targets', { factionId: 1, factionName: 'FAKE', membersScannedAt: 1, ffScannedAt: 1, members: [] });
});

afterEach(() => {
  const patcher = getPatcher();
  if (patcher.isPatched('fetch')) patcher.restore('fetch');
  vi.unstubAllGlobals();
});

afterAll(() => {
  const patcher = getPatcher();
  if (patcher.isPatched('fetch')) patcher.restore('fetch');
  DB.db?.close();
});

describe('runManualBackup · 完整备份云端优先、本地按能力降级', () => {
  it('PWA + WebDAV 启用：不抛错，整轮上传云端（回归：此前第一个分片就抛 downloads API 不可用）', async () => {
    asPwa(); const dav = fakeDav();
    const r = must(await runManualBackup());
    const round = roundDir(r.stamp);
    expect(r.cloudError).toBeUndefined();
    expect(dav.files()).toEqual([
      `${round}/company/employee-notes.json`, `${round}/company/finance-2024.json`, `${round}/company/finance-2025.json`,
      `${round}/deals-items.json`, `${round}/economy-config.json`, `${round}/settings.json`, `${round}/watch-targets.json`,
      `${round}/locked-items.json`,
    ].sort());
    // 已移除备份域的 store（faction_targets / training_daily）数据再在库里也不产生备份文件
    expect(dav.files().some((f) => f.includes('faction-targets') || f.includes('training-snapshots'))).toBe(false);
    // 布局 v2：公司三域收进 company/ 组（短名）；按年文件在组内平铺
    expect(dav.mkcols()).toContain(`${round}/company`);
    expect((await getSetting<number>('backup.lastManualAt')) ?? 0).toBeGreaterThan(0);
  });

  it('PWA + 未启用 WebDAV：本地跳过、没有云端副本，不记「上次完整备份」', async () => {
    asPwa(null);
    await setSetting('backup.lastManualAt', 123);
    const r = await runManualBackup();
    expect(r).toMatchObject({ files: 0, localSkipped: true });
    expect(r.cloudFiles).toBeUndefined();
    expect(r.cloudError).toBeUndefined();
    expect(await getSetting<number>('backup.lastManualAt')).toBe(123);
  });

  it('扩展 + WebDAV 启用：只落云端，本地段跳过（回归：SW data: URL 落盘丢文件名，「下载(N).json」噪音）', async () => {
    const ext = asExtension(); fakeDav();
    const r = await runManualBackup();
    // 云端：相对 WebDAV 根的路径；本地：云备份模式下完整备份不再写下载目录
    expect(r).toMatchObject({ files: 0, localSkipped: true, localSkipReason: 'cloud', cloudFiles: 8 });
    expect(ext.downloads).toEqual([]);                    // 一个下载都不该有
    expect(r.localError).toBeUndefined();
    expect(r.cloudError).toBeUndefined();
    expect((await getSetting<number>('backup.lastManualAt')) ?? 0).toBeGreaterThan(0);
  });

  it('扩展 + 未启用 WebDAV：本地段是唯一归档层，照常落盘登记轮次', async () => {
    const ext = asExtension(null);
    const r = await runManualBackup();
    expect(r.cloudFiles).toBeUndefined();                 // 没有云端副本
    expect(r).toMatchObject({ files: 8 });                // 移除备份域后：公司三文件 + deals-items + economy-config + settings + watch-targets + locked-items
    expect(r.localSkipped).toBeUndefined();
    expect(r.localError).toBeUndefined();
    expect(ext.downloads.map((d) => d.filename).sort()).toEqual([
      `TornWorkbench/manual/${r.stamp}/company/employee-notes.json`, `TornWorkbench/manual/${r.stamp}/company/finance-2024.json`,
      `TornWorkbench/manual/${r.stamp}/company/finance-2025.json`, `TornWorkbench/manual/${r.stamp}/deals-items.json`, `TornWorkbench/manual/${r.stamp}/economy-config.json`,
      `TornWorkbench/manual/${r.stamp}/settings.json`, `TornWorkbench/manual/${r.stamp}/watch-targets.json`,
      `TornWorkbench/manual/${r.stamp}/locked-items.json`,
    ].sort());
    const last = (await getSetting<{ stamp: string; fileIds: number[] }[]>('backup.manualRounds'))?.at(-1);
    expect(last?.stamp).toBe(r.stamp);
    expect(last?.fileIds).toHaveLength(8);
  });

  it('云端认证失败：没有云端副本，错误带回来（云模式下本地段本就跳过，不算失败）', async () => {
    asExtension(); const dav = fakeDav();
    dav.failAllWith = 401;
    const r = await runManualBackup();
    expect(r.files).toBe(0);
    expect(r.localSkipped).toBe(true);
    expect(r.cloudFiles).toBeUndefined();
    expect(r.cloudError).toContain('认证失败');
  });

  it('纯本地模式下载中途失败：错误带回来，已写出的文件照常登记进滚窗', async () => {
    const ext = asExtension(null);
    ext.failNextDownloadAt(2);                            // 第 3 个分片起下载失败
    const r = await runManualBackup();
    expect(r.files).toBe(2);
    expect(r.localError).toContain('模拟下载失败');
    const last = (await getSetting<{ stamp: string; fileIds: number[] }[]>('backup.manualRounds'))?.at(-1);
    expect(last?.stamp).toBe(r.stamp);
    expect(last?.fileIds).toHaveLength(2);
  });
});

describe('runAutoBackup · 未启用 WebDAV（2026-12-09 用户决策：自动备份 = 云端备份，未配置即不跑）', () => {
  it('PWA 未配置 → 直接跳过：零云端、零本地，且 lastError 保持原样（没配网盘是正常状态不是错误；回归：此前本地落盘误报「数据无变化，备份已是最新」）', async () => {
    asPwa(null);
    await setSetting('backup.lastError', '旧错误应保持原样');
    const r = await runAutoBackup();
    expect(r).toMatchObject({ wroteFiles: 0, localSkipped: true, localSkipReason: 'no-webdav' });
    expect(r.cloud).toBeUndefined();
    expect(await getSetting<string>('backup.lastError')).toBe('旧错误应保持原样');
  });

  it('扩展端同样如此：自动备份不发一个 chrome.downloads.download（回归：装好扩展点开弹窗连落 10 个文件）', async () => {
    const ext = asExtension(null);
    const r = await runAutoBackup();
    expect(r).toMatchObject({ wroteFiles: 0, localSkipped: true, localSkipReason: 'no-webdav' });
    expect(ext.downloads).toEqual([]);
  });
});

describe('布局迁移 v1 → v5（2026-12-06：公司分组 + economy-manual 合并 + economy-snapshots/faction-targets/training-snapshots 移除 + economy-logs 改名 logs 按月分片）', () => {
  it('首轮清水位线全量重写新路径，云端旧路径（公司两目录 + economy-manual.json + 移除域）被清理', async () => {
    asPwa(); const dav = fakeDav();
    // 预置 v1 状态（前面用例可能已把 layoutVer 推到 5）与 v1 水位线（不清的话水位线命中 → 零写入，新路径永远写不出来）
    await setSetting('backup.layoutVer', 1);
    await setSetting('backup.watermarks', { 'company-finance': { 2024: { count: 1, hash: 'x' } } });
    await setSetting('backup.cloud.watermarks', { 'company-finance': { 2024: { count: 1, hash: 'x' } } });
    dav.seedDir('/TornWorkbench/auto/company-finance');
    dav.seedDir('/TornWorkbench/auto/employee-snapshots');
    dav.seedDir('/TornWorkbench/auto/economy-logs');
    dav.seedDir('/TornWorkbench/auto/training-snapshots');
    const r = await runAutoBackup();
    expect(r.cloud?.error).toBeUndefined();
    expect((await getSetting<number>('backup.layoutVer')) ?? 0).toBe(5);
    // 新路径：company/ 组短名文件已落
    expect(dav.files()).toContain('/TornWorkbench/auto/company/finance-2024.json');
    expect(dav.files()).toContain('/TornWorkbench/auto/company/finance-2025.json');
    expect(dav.files()).toContain('/TornWorkbench/auto/company/employee-notes.json');
    // 旧路径：确认新文件存在后已删除（economy-manual.json / economy-snapshots.json / faction-targets.json 本就不存在，404 静默）
    expect(dav.files().some((f) => f.includes('company-finance') || f.includes('employee-snapshots') || f.includes('economy-manual') || f.includes('economy-snapshots') || f.includes('economy-logs') || f.includes('training-snapshots') || f.includes('faction-targets'))).toBe(false);
  });

  it('布局已是 v5：不清水位线，二次运行零写入（无变化不重传）', async () => {
    asPwa(); fakeDav();
    await setSetting('backup.layoutVer', 5);
    await setSetting('backup.watermarks', {});
    await setSetting('backup.cloud.watermarks', {});
    const first = await runAutoBackup();
    expect(first.cloud?.error).toBeUndefined();
    const uploaded = first.cloud?.uploaded ?? 0;
    expect(uploaded).toBeGreaterThan(0);       // 首轮（v2 水位线为空）照常全量
    const second = await runAutoBackup();
    expect(second.cloud?.uploaded ?? -1).toBe(0);   // 水位线命中 → 零上传
  });

  it('远端缺失自愈：云端文件被手动删掉后，内容未变的分片也会补传（回归：用户删空 auto 只剩 1 个文件）', async () => {
    asPwa(); const dav = fakeDav();
    await setSetting('backup.layoutVer', 5);
    await setSetting('backup.watermarks', {});
    await setSetting('backup.cloud.watermarks', {});
    await runAutoBackup();                                  // 第一轮：全量上传，水位线记满
    const settingsPath = '/TornWorkbench/auto/settings.json';
    expect(dav.files()).toContain(settingsPath);
    dav.remove(settingsPath);                               // 模拟用户在网盘手动删除（内容并没有变）
    const second = await runAutoBackup();
    expect(second.cloud?.error).toBeUndefined();
    expect(second.cloud?.uploaded ?? 0).toBeGreaterThan(0); // 水位线说「无变化」，但云端缺了 → 强制补传
    expect(dav.files()).toContain(settingsPath);
  });
});

describe('云端保留窗口 · logs 只保留最近 3 个月（2026-12-06 用户裁定：业务用不到更早的日志，网盘不无限增长）', () => {
  it('超窗月份不上传；云端已存的旧月份文件删除；水位线对应条目清掉；窗口内月份照常；手动轮次同规则', async () => {
    asPwa(); const dav = fakeDav();
    const logs = must(getDomain('logs'));
    const cutoff = must(cloudCutoff(logs), 'logs 配置了 cloudMonths: 3');
    const [cy, cm] = cutoff.split('-').map(Number);
    const oldMonth = new Date(Date.UTC(cy, cm - 1 - 6, 1)).toISOString().slice(0, 7);   // 窗口外 6 个月
    const recent = new Date().toISOString().slice(0, 7);                                // 当月（必在窗口内）
    const [ry, rm] = recent.split('-').map(Number);
    await setSetting('backup.layoutVer', 5);
    await setSetting('backup.watermarks', {});
    await setSetting('backup.cloud.watermarks', { logs: { [oldMonth]: { count: 1, hash: 'x' } } });   // 旧版本留下的超窗水位线
    // 库里两个月的日志（当月 + 窗口内的 cutoff 月）+ 云端一份旧月份残留（模拟本特性上线前传上去的）
    await DB.put('econ_log', { id: 1, ts: Date.UTC(ry, rm - 1, 10) / 1000, title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 1 } });
    await DB.put('econ_log', { id: 3, ts: Date.UTC(cy, cm - 1, 10) / 1000, title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 3 } });
    await DB.put('econ_log', { id: 2, ts: Date.UTC(cy, cm - 7, 10) / 1000, title: 'Bazaar sell', category: 'Bazaars', data: { cost_total: 2 } });
    const seed = new WebdavClient(WD);
    await seed.ensureDir(['auto', 'logs']);
    await seed.putFile(['auto', 'logs', `${oldMonth}.json`], '{"stale":true}');
    expect(dav.files()).toContain(`/TornWorkbench/auto/logs/${oldMonth}.json`);

    const r = await runAutoBackup();
    expect(r.cloud?.error).toBeUndefined();
    // 窗口内：照常上传；超窗：不上传，云端残留被删，水位线条目清掉
    expect(dav.files()).toContain(`/TornWorkbench/auto/logs/${recent}.json`);
    expect(dav.files().some((f) => f.startsWith(`/TornWorkbench/auto/logs/${oldMonth}`))).toBe(false);
    const cloudWm = (await getSetting<Record<string, Record<string, unknown>>>('backup.cloud.watermarks'))?.logs ?? {};
    expect(Object.keys(cloudWm)).not.toContain(oldMonth);
    // 完整备份（云端镜像）同规则：manual 轮次里只有窗口内的月份
    const m = await runManualBackup();
    expect(m.cloudError).toBeUndefined();
    expect(dav.files()).toContain(`/TornWorkbench/manual/${m.stamp}/logs/${recent}.json`);
    expect(dav.files().some((f) => f.startsWith(`/TornWorkbench/manual/${m.stamp}/logs/${oldMonth}`))).toBe(false);
  });
});

describe('manualBackupToast · 结果 → 提示', () => {
  const stamp = '20261205-120000';
  it('PWA 只有云端：说明本地为什么没有', () => {
    expect(manualBackupToast({ stamp, files: 0, localSkipped: true, localSkipReason: 'cloud', cloudFiles: 6 })).toEqual({
      text: '完整备份完成：本地已跳过（云备份模式下完整备份只落云端）；云端 manual/20261205-120000/（6 个文件）',
      level: 'success',
    });
    expect(manualBackupToast({ stamp, files: 0, localSkipped: true, localSkipReason: 'no-downloads', cloudFiles: 6 })).toEqual({
      text: '完整备份完成：本地已跳过（当前环境不支持写入下载目录）；云端 manual/20261205-120000/（6 个文件）',
      level: 'success',
    });
  });
  it('PWA 没有云端可用：是错误，不是成功', () => {
    const none = manualBackupToast({ stamp, files: 0, localSkipped: true });
    expect(none.level).toBe('error');
    expect(none.text).toContain('请先启用云同步');
    const failed = manualBackupToast({ stamp, files: 0, localSkipped: true, cloudError: '网络请求失败' });
    expect(failed.level).toBe('error');
    expect(failed.text).toContain('云同步失败：网络请求失败');
  });
  it('扩展两边都有 / 只有一边 / 一边失败', () => {
    const both = manualBackupToast({ stamp, files: 8, cloudFiles: 8 });
    expect(both).toEqual({
      text: '完整备份完成：本地 TornWorkbench/manual/20261205-120000/（8 个文件）；云端 manual/20261205-120000/（8 个文件）',
      level: 'success',
    });
    const localOnly = manualBackupToast({ stamp, files: 8 });
    expect(localOnly).toEqual({ text: '完整备份完成：本地 TornWorkbench/manual/20261205-120000/（8 个文件）', level: 'success' });
    expect(manualBackupToast({ stamp, files: 8, cloudError: '认证失败（账号或应用密码错误）' })).toMatchObject({ level: 'warning' });
    expect(manualBackupToast({ stamp, files: 2, localError: '模拟下载失败', cloudFiles: 8 })).toMatchObject({ level: 'warning' });
    expect(manualBackupToast({ stamp, files: 2, localError: '模拟下载失败', cloudFiles: undefined, cloudError: 'boom' })).toMatchObject({ level: 'error' });
  });
});

// ── 轻量同步（P3，需求 §8.1）：增量拉取 / 行级合并 / 删除传播 / 冲突裁决 ──
describe('轻量同步 · auto 通道双向化（P3）', () => {
  const NOTES_PATH = '/TornWorkbench/auto/company/employee-notes.json';

  async function resetSyncState(): Promise<void> {
    await setSetting('backup.layoutVer', 5);
    await setSetting('backup.watermarks', {});
    await setSetting('backup.cloud.watermarks', {});
    await setSetting('backup.cloud.baseline', {});
    await setSetting('backup.cloud.etags', {});
    await setSetting('backup.cloud.conflicts', []);
    await setSetting('backup.conflictArchive', []);
  }

  type Row = Record<string, unknown>;
  /** 模拟对端改写云端分片文件（PUT 即变更 etag/lastmod，触发本机下轮增量拉取） */
  async function remoteRewrite(rows: Row[]): Promise<void> {
    const seed = new WebdavClient(WD);
    await seed.putFile(['auto', 'company', 'employee-notes.json'], JSON.stringify({
      format: 'torn-workbench-backup', containerVer: 1, appVersion: '0.0.0', createdAt: 0,
      domain: 'employee-notes', domainVer: 1, shard: { type: 'all', count: rows.length }, rows,
    }));
  }
  const cloudRows = (dav: ReturnType<typeof fakeDav>): { player_id: number; text: string }[] => {
    const o = JSON.parse(must(dav.content(NOTES_PATH), '云端应有 notes 分片')) as { rows: { player_id: number; text: string }[] };
    return o.rows;
  };

  it('对端独有行拉取合并：A 上传 → 对端并入自己的行上传 → A 拉回并集（不回滚、不丢行）', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 1, text: 'A 独有备注', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    expect(dav.files()).toContain(NOTES_PATH);
    await remoteRewrite([...cloudRows(dav), { player_id: 2, text: 'B 独有备注', updated: Date.UTC(2026, 11, 2) }]);
    const r2 = await runAutoBackup();                      // 增量拉取（etag 变）→ B 的行并入 → 上传并集
    expect(r2.cloud?.error).toBeUndefined();
    expect(r2.conflicts).toBe(0);
    expect((await DB.get<{ text: string }>('employee_notes', 1))?.text).toBe('A 独有备注');
    expect((await DB.get<{ text: string }>('employee_notes', 2))?.text).toBe('B 独有备注');
    const merged = cloudRows(dav);
    expect(merged.some((r) => r.player_id === 1)).toBe(true);
    expect(merged.some((r) => r.player_id === 2)).toBe(true);
  });

  it('deals-items 同长度改值跨设备同步（回归：非基线域时 25→30 被同长度跳过，永不落机）', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('deals_items', {
      itemId: 206, profileId: 'A', notify: 'inherit', ovOn: true,
      ov: { showAmt: 500, showPct: 3, notifyAmt: 1_000, notifyPct: 8, qtyMin: 0 },
      ignoredSellers: [], addedAt: 1,
    });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();

    const dealsPath = '/TornWorkbench/auto/deals-items.json';
    const file = JSON.parse(must(dav.content(dealsPath), '云端应有 deals-items 分片')) as {
      format: string; containerVer: number; appVersion: string; createdAt: number;
      domain: string; domainVer: number; shard: { type: string; count: number }; rows: Record<string, unknown>[];
    };
    const remoteRows = file.rows.map((r) => (r.itemId === 206
      ? { ...r, ov: { ...(r.ov as Record<string, unknown>), notifyAmt: 2_000 } }
      : r));
    // 1000 → 2000 位数相同：旧逻辑靠文件大小判「没变」会跳过 GET，正是这次回归点
    expect(JSON.stringify(remoteRows)).toHaveLength(JSON.stringify(file.rows).length);
    const seed = new WebdavClient(WD);
    await seed.putFile(['auto', 'deals-items.json'], JSON.stringify({ ...file, rows: remoteRows }));

    const r2 = await runAutoBackup();
    expect(r2.cloud?.error).toBeUndefined();
    expect(r2.conflicts).toBe(0);
    const after = await DB.get<{ ov?: { notifyAmt?: number } }>('deals_items', 206);
    expect(after?.ov?.notifyAmt).toBe(2_000);
  });

  it('真冲突挂起与裁决：双边改同一行 → 不入库不上传；裁决回填 + 落选归档 + 补传', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 3, text: '初版', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    await remoteRewrite(cloudRows(dav).map((r) => (r.player_id === 3 ? { ...r, text: '云端版', updated: Date.UTC(2026, 11, 3) } : r)));
    await DB.put('employee_notes', { player_id: 3, text: '本机新版', updated: Date.UTC(2026, 11, 2) });   // 本机也改（≠ 基线）
    const r2 = await runAutoBackup();
    expect(r2.conflicts).toBe(1);
    expect((await DB.get<{ text: string }>('employee_notes', 3))?.text).toBe('本机新版');  // 挂起：本机不被覆盖
    expect(cloudRows(dav).find((r) => r.player_id === 3)?.text).toBe('云端版');             // 挂起：分片不上传
    const queue = await listConflicts();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ domainId: 'employee-notes', key: '3', rawKey: 3, shardPath: 'auto/company/employee-notes.json' });
    const res = await resolveConflicts([{ id: queue[0].id, pick: 'cloud' }]);
    expect(res.remaining).toBe(0);
    expect((await DB.get<{ text: string }>('employee_notes', 3))?.text).toBe('云端版');     // 采用云端：写回本机
    const archive = (await getSetting<{ side: string; row: { text: string } }[]>('backup.conflictArchive')) ?? [];
    expect(archive).toHaveLength(1);
    expect(archive[0]).toMatchObject({ side: 'local' });                                    // 落选的本机版归档
    expect(archive[0].row.text).toBe('本机新版');
    const r3 = await runAutoBackup();                                                       // 补传：基线已对齐，无新冲突
    expect(r3.conflicts).toBe(0);
    expect(cloudRows(dav).find((r) => r.player_id === 3)?.text).toBe('云端版');
    expect(await listConflicts()).toHaveLength(0);
  });

  it('删除传播：基线有 & 云端缺行 → 本机同步删除并上传（基线行清单充当墓碑）', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 4, text: '保留', updated: Date.UTC(2026, 11, 1) });
    await DB.put('employee_notes', { player_id: 5, text: '待删', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    await remoteRewrite(cloudRows(dav).filter((r) => r.player_id !== 5));                   // 对端删了 player 5
    const r2 = await runAutoBackup();
    expect(r2.cloud?.error).toBeUndefined();
    expect(r2.conflicts).toBe(0);
    expect(await DB.get('employee_notes', 5)).toBeUndefined();                              // 本机同步删除
    expect(await DB.get('employee_notes', 4)).not.toBeUndefined();
    expect(cloudRows(dav).some((r) => r.player_id === 5)).toBe(false);                      // 上传后云端维持删除
  });

  it('基线缺失首轮退化：同键值不同 → 信任云端；本机独有行保留；不产生冲突', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 6, text: '本机旧值', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    await setSetting('backup.cloud.baseline', {});          // 模拟基线丢失（重装/首次升级到 P3）
    await remoteRewrite(cloudRows(dav).map((r) => (r.player_id === 6 ? { ...r, text: '云端值' } : r)));
    await DB.put('employee_notes', { player_id: 7, text: '本机新增', updated: Date.UTC(2026, 11, 2) });
    const r2 = await runAutoBackup();
    expect(r2.conflicts).toBe(0);
    expect((await DB.get<{ text: string }>('employee_notes', 6))?.text).toBe('云端值');     // 信任云端
    expect(await DB.get('employee_notes', 7)).not.toBeUndefined();                          // 本机独有保留
  });

  it('增量检测：云端没变 → 采集大文件零 GET；对端动过 → 只 GET 变化的文件', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 8, text: '基线', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    const before = dav.log.length;
    const r2 = await runAutoBackup();
    expect(r2.cloud?.error).toBeUndefined();
    expect(r2.cloud?.uploaded ?? 0).toBe(0);
    // 无变化轮次：采集大文件（finance/logs）零 GET（用户域小文件 GET 回来是零合并，带宽可忽略）
    const gets = dav.log.slice(before).filter((e) => e.method === 'GET' && /\/auto\/(company\/finance-|logs\/)/.test(e.path));
    expect(gets).toHaveLength(0);
    expect(dav.log.slice(before).some((e) => e.method === 'PROPFIND' && e.path === '/TornWorkbench/auto')).toBe(true);
    // 第 3 轮仍零 GET：未拉取的文件戳要回填 K_ETAGS（此前漏回填 → 戳隔轮丢失 → 采集大文件隔轮全量重拉）
    const before3 = dav.log.length;
    await runAutoBackup();
    const gets3 = dav.log.slice(before3).filter((e) => e.method === 'GET' && /\/auto\//.test(e.path));
    expect(gets3).toHaveLength(0);
    await remoteRewrite([...cloudRows(dav), { player_id: 9, text: '对端新增', updated: 1 }]);
    const before2 = dav.log.length;
    await runAutoBackup();
    expect(dav.log.slice(before2).some((e) => e.method === 'GET' && e.path.endsWith('employee-notes.json'))).toBe(true);
    expect(await DB.get('employee_notes', 9)).not.toBeUndefined();
  });

  it('本机删除传播：本机删行 → 下轮同步不复活，且删除上传把云端行删掉', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 11, text: '将删', updated: Date.UTC(2026, 11, 1) });
    await DB.put('employee_notes', { player_id: 12, text: '保留', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    await DB.remove('employee_notes', 11);                 // 本机删除（拉取段先于上传段，此前会被云端行复活）
    const r2 = await runAutoBackup();
    expect(r2.cloud?.error).toBeUndefined();
    expect(r2.conflicts).toBe(0);
    expect(await DB.get('employee_notes', 11)).toBeUndefined();        // 不复活
    expect(cloudRows(dav).some((r) => r.player_id === 11)).toBe(false); // 删除传播到云端
    expect(cloudRows(dav).some((r) => r.player_id === 12)).toBe(true);  // 其余行不受影响
    const r3 = await runAutoBackup();                      // 第 3 轮收敛：无冲突无反复
    expect(r3.conflicts).toBe(0);
    expect(await DB.get('employee_notes', 11)).toBeUndefined();
  });

  it('删除 vs 修改真冲突：本机删行 & 对端改该行 → 挂起（本机无行快照）；两种裁决语义', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 13, text: '初版', updated: Date.UTC(2026, 11, 1) });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    // ── 场景 A：pick=cloud → 云端新值回填本机 ──
    await remoteRewrite(cloudRows(dav).map((r) => (r.player_id === 13 ? { ...r, text: '对端改', updated: Date.UTC(2026, 11, 3) } : r)));
    await DB.remove('employee_notes', 13);                 // 本机删除
    const r2 = await runAutoBackup();
    expect(r2.conflicts).toBe(1);
    expect(await DB.get('employee_notes', 13)).toBeUndefined();         // 挂起：不写回不复活
    const queue = await listConflicts();
    expect(queue).toHaveLength(1);
    expect(queue[0].local).toBeUndefined();                // 本机无行快照（删 vs 改）
    expect((queue[0].remote as { text: string }).text).toBe('对端改');
    await resolveConflicts([{ id: queue[0].id, pick: 'cloud' }]);
    expect((await DB.get<{ text: string }>('employee_notes', 13))?.text).toBe('对端改');
    // ── 场景 B：本机再删 + 对端再改 → pick=local → 删除生效：保持删除，上传把云端行删掉 ──
    await remoteRewrite([{ player_id: 13, text: '对端又改', updated: Date.UTC(2026, 11, 4) }]);
    await DB.remove('employee_notes', 13);
    const r3 = await runAutoBackup();
    expect(r3.conflicts).toBe(1);
    const queue2 = await listConflicts();
    expect(queue2).toHaveLength(1);
    await resolveConflicts([{ id: queue2[0].id, pick: 'local' }]);
    expect(await DB.get('employee_notes', 13)).toBeUndefined();         // 保持删除
    const r4 = await runAutoBackup();                      // 补传：拉取不复活，上传删云端
    expect(r4.conflicts).toBe(0);
    expect(await DB.get('employee_notes', 13)).toBeUndefined();
    expect(cloudRows(dav).some((r) => r.player_id === 13)).toBe(false); // 云端行已删
  });

  it('基线/hash 工具：rowHash 区分内容；裁决策后基线对齐到胜出行', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await DB.put('employee_notes', { player_id: 10, text: '两边改成同值', updated: 1 });
    const r1 = await runAutoBackup();
    expect(r1.cloud?.error).toBeUndefined();
    // 对端把该行改成「相同内容」→ 3-way 判一致，不产生冲突
    const cloud = JSON.parse(must(dav.content(NOTES_PATH))) as { rows: { player_id: number; text: string; updated: number }[] };
    cloud.rows[0].text = '两边改成同值';                    // 内容相同（updated 也相同）
    await remoteRewrite(cloud.rows);
    const r2 = await runAutoBackup();
    expect(r2.conflicts).toBe(0);
    const baseline = (await getSetting<Record<string, Record<string, string>>>('backup.cloud.baseline'))?.['employee-notes'] ?? {};
    expect(baseline['10']).toBe(rowHash({ player_id: 10, text: '两边改成同值', updated: 1 }));
    expect(await listConflicts()).toHaveLength(0);
  });

  it('meta.json：同步成功后写入远端（信息性设备标记）', async () => {
    asPwa(); const dav = fakeDav();
    await resetSyncState();
    await runAutoBackup();
    expect(dav.files()).toContain('/TornWorkbench/meta.json');
    const meta = JSON.parse(must(dav.content('/TornWorkbench/meta.json'))) as { format: string; deviceId: string };
    expect(meta.format).toBe('torn-workbench-backup-meta');
    expect(typeof meta.deviceId).toBe('string');
    expect(meta.deviceId.length).toBeGreaterThan(0);
  });
});

// 2026-12-09 v0.17.8：自动备份改为「仅云端」——未配置 WebDAV 直接不跑（上方 describe），本地自动落盘
// 分支连同「空分片不落盘」回归一起删除（手动段本来就全量写）。这里保留三条仍然成立的行为。
describe('自动备份云端一轮 · 单飞 · 手动落盘弹窗门控', () => {
  /** 清库后只留一行经营数据 + 一行设置 */
  async function freshLocalDb() {
    await DB.clearAll();
    await setSetting('backup.layoutVer', 5);
    await setSetting('backup.autoEnabled', true);
    await setSetting('backup.lastAutoAt', 0);
    await DB.put('settings', { key: 'xanRed', value: 2 });
    await DB.put('finance_daily', { date: '2025-06-15', ts: Date.UTC(2025, 5, 15) / 1000, source: 'collect', raw: {} });
  }

  it('自动备份走云端：WebDAV 已配置 → 分片上传网盘，下载目录零文件', async () => {
    const ext = asExtension(WD);
    const dav = fakeDav();
    await freshLocalDb();
    const r = await runAutoBackup();
    expect(r.cloud?.error).toBeUndefined();
    expect(dav.files().length).toBeGreaterThan(0);
    expect(ext.downloads).toEqual([]);
  });

  it('两个触发点同时到达：Web Lock 串行化，后到的那轮被 24h 节流挡掉，云端只传一轮', async () => {
    const ext = asExtension(WD);
    const dav = fakeDav();
    await freshLocalDb();
    const lockNames: string[] = [];
    // 按锁名各自成链（真实 Web Locks 语义）：syncTwoWay 持 tci:backup-run 期间会嵌套请求 tci:webdav-state
    // （setWebdavState），单条全局链会把嵌套锁排到自身之后 → 死锁。
    const chains = new Map<string, Promise<unknown>>();
    vi.stubGlobal('navigator', {
      locks: {
        request: <T>(name: string, cb: () => Promise<T>) => {
          lockNames.push(name);
          const prev = chains.get(name) ?? Promise.resolve();
          const p = prev.then(() => cb());
          chains.set(name, p.then(() => undefined, () => undefined));
          return p;
        },
      },
    });
    const [a, b] = await Promise.all([maybeAutoBackup('page'), maybeAutoBackup('page')]);
    expect([a, b].filter((r) => r !== null)).toHaveLength(1);   // 只有一轮真跑
    expect(lockNames.filter((n) => n === 'tci:backup-run')).toEqual(['tci:backup-run', 'tci:backup-run']);
    expect(dav.files().length).toBeGreaterThan(0);              // 真跑的那轮正常上传
    expect(ext.downloads).toEqual([]);                          // 自动备份不发本地下载
  });

  it('手动完整备份落盘前等 action popup 关闭：门控在 saveFile 这一层（自动备份不写本地，不再过门控），SW 内部直调点也拦得住', async () => {
    const ext = asExtension(null);
    await freshLocalDb();
    uiOpened();
    try {
      const p = runManualBackup();
      await new Promise((r) => setTimeout(r, 30));
      expect(ext.downloads).toEqual([]);                  // 弹窗还开着：一个下载都不发
      uiClosed();
      const r = await p;
      expect(r.localError).toBeUndefined();
      expect(r.files).toBeGreaterThan(0);                 // 关掉后照常落盘（manual 时间戳轮次）
      expect(ext.downloads.length).toBeGreaterThan(0);
    } finally {
      uiClosed();                                         // 兜底归零，不污染后面的用例
    }
  });
});
