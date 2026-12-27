// 普照助手 · 成员名单来源（公司 / 帮派）与自身身份：官方只读 API + 5 分钟内存缓存（技术文档 §5）
// 调用面（公开 key 可读，按 §8 实测校准路径与字段）：
//   公司：GET /v2/company/{id}/employees + /company/{id}/profile（名称） = 2 次请求
//   帮派：GET /v2/faction/{id}/members + /faction/{id}/basic（名称 / Tag） = 2 次请求
//   自身：v1 user?selections=basic（自身 UID / 名字）、v2 /user/faction、v1 company?selections=profile
// 缓存只在内存（不落库、不持久化），5 分钟 TTL；失败不缓存；同 key 并发请求合并；「重新读取」force 绕过并覆盖。
import { API, ApiError } from '../core/api';

export type MemberKind = 'company' | 'faction';

export interface MemberRow {
  uid: string;
  name: string;
  /** 职位 · 在职天数（公司）/ 职位 · Lv N（帮派） */
  extra: string;
}

export interface MemberList {
  id: string;
  name: string;
  tag: string;
  members: MemberRow[];
  fetchedAt: number;
}

export type MemberFetchResult =
  | { ok: true; data: MemberList; cached: boolean }
  | { ok: false; error: string };

export interface SelfInfo {
  uid: string | null;
  name: string;
  companyId: string | null;
  companyName: string;
  factionId: string | null;
  factionName: string;
  factionTag: string;
}

export interface MemberServiceDeps {
  v2: (path: string) => Promise<Record<string, unknown>>;
  v1: (category: 'company' | 'user', selections: string) => Promise<Record<string, unknown>>;
  now: () => number;
}

export const MEMBER_CACHE_TTL_MS = 5 * 60 * 1000;
export const SELF_CACHE_TTL_MS = 10 * 60 * 1000;

const EMPTY_SELF: SelfInfo = {
  uid: null, name: '', companyId: null, companyName: '', factionId: null, factionName: '', factionTag: '',
};

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
function intId(v: unknown): string | null {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
}
/** 响应里的列表：数组原样；对象（旧 v1 风格以 id 为 key）取 values；其它 → [] */
function asRows(v: unknown): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.map(obj).filter((r): r is Record<string, unknown> => !!r);
  const o = obj(v);
  if (!o) return [];
  return Object.values(o).map(obj).filter((r): r is Record<string, unknown> => !!r);
}

/** 公司成员归一化（字段 id/name/position/days_in_company；position 可能为 { id, name } 或字符串） */
export function normalizeCompanyMembers(json: Record<string, unknown> | null | undefined): MemberRow[] {
  if (!json) return [];
  const prof = obj(json.profile);
  const raw = asRows(json.employees ?? prof?.employees);
  const out: MemberRow[] = [];
  for (const r of raw) {
    const uid = intId(r.id ?? r.user_id ?? r.player_id);
    if (!uid) continue;
    const pos = obj(r.position);
    const posName = pos ? str(pos.name) : str(r.position);
    const days = Number(r.days_in_company);
    const extra = [posName, Number.isFinite(days) && days >= 0 ? `${Math.round(days)} 天` : ''].filter(Boolean).join(' · ');
    out.push({ uid, name: str(r.name), extra });
  }
  return out;
}

/** 帮派成员归一化（字段 id/name/position/level；members 数组或顶层数组） */
export function normalizeFactionMembers(json: Record<string, unknown> | null | undefined): MemberRow[] {
  if (!json) return [];
  const raw = asRows(json.members ?? json);
  const out: MemberRow[] = [];
  for (const r of raw) {
    const uid = intId(r.id ?? r.user_id ?? r.player_id);
    if (!uid) continue;
    const pos = str(r.position);
    const lv = Number(r.level);
    const extra = [pos, Number.isFinite(lv) && lv > 0 ? `Lv ${Math.round(lv)}` : ''].filter(Boolean).join(' · ');
    out.push({ uid, name: str(r.name), extra });
  }
  return out;
}

/** 失败文案（按 ApiError.kind；具体错误码文案随 §8 实测补齐；不把原始英文 / 技术串直接塞给用户） */
export function memberErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.kind === 'NO_KEY') return '未配置 API key：先在设置页填 key 才能读取成员';
    if (e.kind === 'BAD_KEY') return 'API key 无效：到设置页更新 key';
    if (e.kind === 'NO_ACCESS') return '当前 key 权限不足，读不到该名单';
    if (e.kind === 'RATE') return '官方 API 限速，稍后再试';
    if (e.kind === 'NETWORK') return '网络错误：连不上 api.torn.com，稍后再试';
    if (e.kind === 'HTTP') return '官方接口暂时异常，稍后再试';
    return e.message || '读取失败';
  }
  return '读取失败，请稍后再试';
}

export function createMemberService(deps: MemberServiceDeps) {
  const cache = new Map<string, MemberList>();
  const inflight = new Map<string, Promise<MemberList>>();
  const seqs = new Map<string, number>();
  let selfCache: { at: number; info: SelfInfo } | null = null;
  let selfInflight: Promise<SelfInfo> | null = null;

  async function pull(kind: MemberKind, id: string): Promise<MemberList> {
    if (kind === 'company') {
      const [empRes, profRes] = await Promise.allSettled([
        deps.v2(`/company/${id}/employees`),
        deps.v2(`/company/${id}/profile`),
      ]);
      if (empRes.status === 'rejected') throw empRes.reason;
      const empJson = empRes.value ?? {};
      const profJson = profRes.status === 'fulfilled' ? (profRes.value ?? {}) : {};
      const prof = obj(profJson.profile) ?? profJson;
      const name = str(prof.name) || str(prof.company_name) || `公司 #${id}`;
      return { id, name, tag: '', members: normalizeCompanyMembers(empJson), fetchedAt: deps.now() };
    }
    const [memRes, basicRes] = await Promise.allSettled([
      deps.v2(`/faction/${id}/members`),
      deps.v2(`/faction/${id}/basic`),
    ]);
    if (memRes.status === 'rejected') throw memRes.reason;
    const memJson = memRes.value ?? {};
    const basicJson = basicRes.status === 'fulfilled' ? (basicRes.value ?? {}) : {};
    const basic = obj(basicJson.basic) ?? basicJson;
    const name = str(basic.name) || `帮派 #${id}`;
    const tag = str(basic.tag);
    return { id, name, tag, members: normalizeFactionMembers(memJson), fetchedAt: deps.now() };
  }

  /**
   * 读取某个公司 / 帮派的成员名单：
   *  - idInput 留空 = 我的公司 / 我的帮派（先用自身身份解析 ID；解析不到返回明确原因）
   *  - 5 分钟内同 key 命中缓存（cached: true，不发请求）；force 绕过缓存并覆盖
   */
  async function fetchMembers(kind: MemberKind, idInput: string, opts: { force?: boolean } = {}): Promise<MemberFetchResult> {
    let id = String(idInput ?? '').trim();
    if (!id) {
      const self = await loadSelf();
      const own = kind === 'company' ? self.companyId : self.factionId;
      if (!own) {
        return { ok: false, error: kind === 'company' ? '未获取到我的公司 ID，请手动填写公司 ID' : '未获取到我的帮派 ID，请手动填写帮派 ID' };
      }
      id = own;
    }
    if (!/^\d+$/.test(id) || Number(id) <= 0) return { ok: false, error: 'ID 需为数字' };
    id = String(Number(id));
    const key = `${kind}:${id}`;
    if (!opts.force) {
      const hit = cache.get(key);
      if (hit && deps.now() - hit.fetchedAt < MEMBER_CACHE_TTL_MS) return { ok: true, data: hit, cached: true };
      const pending = inflight.get(key);
      if (pending) {
        try { return { ok: true, data: await pending, cached: false }; }
        catch (e) { return { ok: false, error: memberErrorText(e) }; }
      }
    }
    const seq = (seqs.get(key) ?? 0) + 1;
    seqs.set(key, seq);
    const p = pull(kind, id).then((data) => {
      if (seqs.get(key) === seq) cache.set(key, data);   // 旧请求晚到不覆盖新结果
      return data;
    });
    inflight.set(key, p);
    try {
      const data = await p;
      return { ok: true, data, cached: false };
    } catch (e) {
      return { ok: false, error: memberErrorText(e) };
    } finally {
      if (inflight.get(key) === p) inflight.delete(key);
    }
  }

  /** 自身身份（UID / 名字 / 我的公司 / 我的帮派）：3 次只读并取，各自失败互不影响；会话内缓存 10 分钟 */
  async function loadSelf(force = false): Promise<SelfInfo> {
    if (!force && selfCache && deps.now() - selfCache.at < SELF_CACHE_TTL_MS) return selfCache.info;
    if (!force && selfInflight) return selfInflight;
    const p = (async (): Promise<SelfInfo> => {
      const [uRes, fRes, cRes] = await Promise.allSettled([
        deps.v1('user', 'basic'),
        deps.v2('/user/faction'),
        deps.v1('company', 'profile'),
      ]);
      const info: SelfInfo = { ...EMPTY_SELF };
      if (uRes.status === 'fulfilled') {
        const u = uRes.value ?? {};
        info.uid = intId(u.player_id ?? u.id ?? u.user_id);
        info.name = str(u.name);
      }
      if (fRes.status === 'fulfilled') {
        const res = fRes.value ?? {};
        const f = obj(res.faction) ?? res;
        const fid = intId(f.id ?? res.faction_id);
        if (fid) {
          info.factionId = fid;
          info.factionName = str(f.name) || str(res.faction_name);
          info.factionTag = str(f.tag) || str(res.faction_tag);
        }
      }
      if (cRes.status === 'fulfilled') {
        const res = cRes.value ?? {};
        const c = obj(res.company) ?? res;
        const cid = intId(c.id ?? c.ID ?? c.company_id);
        if (cid) {
          info.companyId = cid;
          info.companyName = str(c.name) || str(res.name) || str(res.company_name);
        }
      }
      return info;
    })();
    selfInflight = p;
    try {
      const info = await p;
      selfCache = { at: deps.now(), info };
      return info;
    } finally {
      if (selfInflight === p) selfInflight = null;
    }
  }

  /** 清空内存缓存（测试 / 设置页换 key 后可选调用） */
  function clear(): void {
    cache.clear();
    inflight.clear();
    seqs.clear();
    selfCache = null;
    selfInflight = null;
  }

  return { fetchMembers, loadSelf, clear };
}

/** 应用单例：走共享限速闸门（lib/core/api.ts） */
export const giveawayMembers = createMemberService({
  v2: (path) => API.v2(path),
  v1: (category, selections) => API.raw(category, selections),
  now: () => Date.now(),
});
