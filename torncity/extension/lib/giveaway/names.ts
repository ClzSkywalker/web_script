// 普照助手 · UID → 昵称解析（官方只读 /v2/user/{id}/basic；内存缓存 + 单飞去重 + 并发上限）
// 用途：单个 ID / 批量粘贴添加目标时展示昵称（避免加错人），解析结果写入条目 name 快照。
// 口径见 docs/普照助手/需求文档.md D11 / §3.2.1 / §3.2.2；接口与预算见技术文档 §5.4。
// 缓存只在内存（不落库、不持久化）：命中 30 分钟；明确查无此人短缓存 1 分钟；网络 / 限速 / 无 key 失败不缓存（稍后可重试）。
import { API, ApiError } from '../core/api';

export const NAME_CACHE_TTL_MS = 30 * 60 * 1000;
export const NAME_MISS_TTL_MS = 60 * 1000;
/** 同时在途的昵称请求上限（其余排队；底层仍走 lib/core/api.ts 共享限速闸门） */
export const NAME_MAX_CONCURRENCY = 2;

export interface NameResult {
  uid: string;
  /** 解析到的昵称；未解析到为 null */
  name: string | null;
  /** 失败原因（中文，可直接展示）；成功时不带 */
  error?: string;
  /** true = 命中内存缓存（未发请求） */
  cached?: boolean;
}

export interface NameServiceDeps {
  v2: (path: string) => Promise<Record<string, unknown>>;
  now: () => number;
}

/** 失败文案（按 ApiError.kind 映射；不把原始英文 / 技术串直接塞给用户） */
export function nameErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.kind === 'NO_KEY') return '未配置 API key';
    if (e.kind === 'BAD_KEY') return 'API key 无效';
    if (e.kind === 'NO_ACCESS') return '当前 key 权限不足';
    if (e.kind === 'RATE') return '官方 API 限速，稍后再试';
    if (e.kind === 'NETWORK') return '网络错误：连不上 api.torn.com';
    if (e.kind === 'HTTP') return '官方接口暂时异常';
    return '查不到该 UID 的玩家';
  }
  return '解析失败，请稍后再试';
}

/** 从 /v2/user/{id}/basic 响应取昵称（兼容 profile / user / 顶层三种嵌套；取不到返回空串） */
export function extractUserName(json: Record<string, unknown> | null | undefined): string {
  if (!json || typeof json !== 'object') return '';
  const profile = json.profile;
  if (profile && typeof profile === 'object' && !Array.isArray(profile)) {
    const n = (profile as Record<string, unknown>).name;
    if (typeof n === 'string' && n.trim()) return n.trim();
  }
  const user = json.user;
  if (user && typeof user === 'object' && !Array.isArray(user)) {
    const n = (user as Record<string, unknown>).name;
    if (typeof n === 'string' && n.trim()) return n.trim();
  }
  const top = json.name;
  return typeof top === 'string' ? top.trim() : '';
}

function normalizeUid(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
}

export function createNameService(deps: NameServiceDeps) {
  const cache = new Map<string, { at: number; name: string | null; error?: string }>();
  const inflight = new Map<string, Promise<NameResult>>();
  const queue: (() => void)[] = [];
  let active = 0;

  function acquire(): Promise<void> {
    if (active < NAME_MAX_CONCURRENCY) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      queue.push(() => { active++; resolve(); });
    });
  }
  function release(): void {
    active--;
    const next = queue.shift();
    if (next) next();
  }

  async function pull(uid: string): Promise<NameResult> {
    await acquire();
    try {
      const j = await deps.v2(`/user/${uid}/basic`);
      const name = extractUserName(j);
      if (!name) {
        cache.set(uid, { at: deps.now(), name: null, error: '查不到该 UID 的昵称' });
        return { uid, name: null, error: '查不到该 UID 的昵称' };
      }
      cache.set(uid, { at: deps.now(), name });
      return { uid, name };
    } catch (e) {
      const error = nameErrorText(e);
      // 明确「查无此人 / 接口拒绝」短缓存，避免反复打同一个坏 UID；网络 / 限速 / 无 key 不缓存，稍后重试能恢复
      if (e instanceof ApiError && e.kind === 'API') cache.set(uid, { at: deps.now(), name: null, error });
      return { uid, name: null, error };
    } finally {
      release();
    }
  }

  /** 解析单个 UID（命中缓存不发请求；同 UID 并发合并；非法 UID 直接返回原因） */
  function lookup(rawUid: string): Promise<NameResult> {
    const uid = normalizeUid(rawUid);
    if (!uid) return Promise.resolve({ uid: String(rawUid ?? ''), name: null, error: 'UID 须为正整数' });
    const hit = cache.get(uid);
    if (hit) {
      const ttl = hit.name ? NAME_CACHE_TTL_MS : NAME_MISS_TTL_MS;
      if (deps.now() - hit.at < ttl) return Promise.resolve({ uid, name: hit.name, error: hit.error, cached: true });
    }
    const pending = inflight.get(uid);
    if (pending) return pending;
    const p = pull(uid).finally(() => {
      if (inflight.get(uid) === p) inflight.delete(uid);
    });
    inflight.set(uid, p);
    return p;
  }

  /** 批量解析：去重后逐个查（受并发上限约束），只返回解析成功的 uid → 昵称 */
  async function lookupMany(uids: readonly string[]): Promise<Map<string, string>> {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of uids) {
      const u = normalizeUid(raw);
      if (u && !seen.has(u)) { seen.add(u); unique.push(u); }
    }
    const out = new Map<string, string>();
    await Promise.all(unique.map(async (u) => {
      const r = await lookup(u);
      if (r.name) out.set(u, r.name);
    }));
    return out;
  }

  /** 清空内存缓存（测试用） */
  function clear(): void {
    cache.clear();
    inflight.clear();
    queue.length = 0;
  }

  return { lookup, lookupMany, clear };
}

/** 应用单例：走共享限速闸门（lib/core/api.ts） */
export const giveawayNames = createNameService({
  v2: (path) => API.v2(path),
  now: () => Date.now(),
});
