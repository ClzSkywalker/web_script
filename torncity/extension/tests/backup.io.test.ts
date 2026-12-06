// 备份编排（lib/core/backup/io.ts · runManualBackup / runAutoBackup）：fake-indexeddb 跑真实的读库与 settings 读写。
// 由来（2026-12-05）：PWA 里点「完整备份」报「downloads API 不可用（权限缺失或非扩展环境）」——完整备份把本地落盘
// 放在云端上传之前且必做，而 PWA 是普通网页，没有 chrome.downloads。
// 环境模型分两种形态：
//   PWA   —— 没有 chrome 全局，WebDAV 配置在 localStorage
//   扩展  —— chrome.storage.local + chrome.downloads（下载只记录调用，不落盘）
// WebDAV 用一个按真实语义工作的内存服务器经 getPatcher().patch('fetch') 注入（注入点同 tests/webdav.test.ts）。
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPatcher } from 'webdav';
import { DB, getSetting, setSetting } from '../lib/core/db';
import { manualBackupToast, runAutoBackup, runManualBackup } from '../lib/core/backup/io';
import { cloudCutoff, getDomain } from '../lib/core/backup/registry';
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
    log: [], files: () => [...files.keys()].sort(), mkcols: () => [...created], failAllWith: null,
    seedDir: (p) => dirs.add(p),
    remove: (p) => { files.delete(p); dirs.delete(p); },
  };
  const norm = (u: string) => decodeURIComponent(new URL(u).pathname.slice(base.length)).replace(/\/+$/, '');
  const href = (p: string, isDir: boolean) => `<D:response><D:href>${base}${p}${isDir ? '/' : ''}</D:href>`
    + '<D:propstat><D:prop><D:resourcetype>' + (isDir ? '<D:collection/>' : '') + '</D:resourcetype></D:prop>'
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
      return Promise.resolve(new Response(`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${href(path, dirs.has(path))}${children.join('')}${fileChildren.join('')}</D:multistatus>`, { status: 207 }));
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
      return Promise.resolve(new Response('', { status: created ? 201 : 204 }));
    }
    if (method === 'DELETE') {
      if (dirs.has(path)) {
        for (const d of [...dirs]) if (d === path || isUnder(d, path)) dirs.delete(d);
        for (const f of [...files.keys()]) if (isUnder(f, path)) files.delete(f);
        return Promise.resolve(new Response('', { status: 204 }));
      }
      if (files.delete(path)) return Promise.resolve(new Response('', { status: 204 }));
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
      `${round}/economy-config.json`, `${round}/settings.json`, `${round}/watch-targets.json`,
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
    expect(r).toMatchObject({ files: 0, localSkipped: true, localSkipReason: 'cloud', cloudFiles: 6 });
    expect(ext.downloads).toEqual([]);                    // 一个下载都不该有
    expect(r.localError).toBeUndefined();
    expect(r.cloudError).toBeUndefined();
    expect((await getSetting<number>('backup.lastManualAt')) ?? 0).toBeGreaterThan(0);
  });

  it('扩展 + 未启用 WebDAV：本地段是唯一归档层，照常落盘登记轮次', async () => {
    const ext = asExtension(null);
    const r = await runManualBackup();
    expect(r.cloudFiles).toBeUndefined();                 // 没有云端副本
    expect(r).toMatchObject({ files: 6 });                // 移除备份域后：公司三文件 + economy-config + settings + watch-targets
    expect(r.localSkipped).toBeUndefined();
    expect(r.localError).toBeUndefined();
    expect(ext.downloads.map((d) => d.filename).sort()).toEqual([
      `TornWorkbench/manual/${r.stamp}/company/employee-notes.json`, `TornWorkbench/manual/${r.stamp}/company/finance-2024.json`,
      `TornWorkbench/manual/${r.stamp}/company/finance-2025.json`, `TornWorkbench/manual/${r.stamp}/economy-config.json`,
      `TornWorkbench/manual/${r.stamp}/settings.json`, `TornWorkbench/manual/${r.stamp}/watch-targets.json`,
    ].sort());
    const last = (await getSetting<{ stamp: string; fileIds: number[] }[]>('backup.manualRounds'))?.at(-1);
    expect(last?.stamp).toBe(r.stamp);
    expect(last?.fileIds).toHaveLength(6);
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

describe('runAutoBackup · PWA 未启用 WebDAV', () => {
  it('没有 downloads 时不假装成功：明确返回「本地跳过」并记下原因（回归：此前误报「数据无变化，备份已是最新」）', async () => {
    asPwa(null);
    const r = await runAutoBackup();
    expect(r).toMatchObject({ wroteFiles: 0, localSkipped: true });
    expect(r.cloud).toBeUndefined();
    expect(String(await getSetting('backup.lastError'))).toContain('不支持写入下载目录');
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
