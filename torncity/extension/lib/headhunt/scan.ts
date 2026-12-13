// 挖人域 · 扫描编排（技术文档 §6）
// 形态：一次性 async 循环（不是 setInterval）—— await 已经包含限速，停止条件在每个人/每页前检查。
// 依赖注入：所有 I/O 走 deps，单测可用假实现跑完整流程。
import { sleep } from '../utils/async';
import { needsJob, needsProfile, parseIdQuery, passCustom, passSysLocal } from './filters';
import { lastActiveMinutes, sortCompanyCandidates, tenureDays } from './model';
import { Pool, type PoolPatch } from './pool';
import { SEARCH_PAGE, type ProfileStats } from './api';
import type {
  Candidate, CompanyFilter, CompanyRef, CustomFilter, Employee, IconRef, JobInfo, PoolRow, ResultRow,
  ScanLimits, ScanStats, SearchUser, Source, StopReason, SysFilter,
} from './types';

const PER_PERSON_MS = 1200;

export interface ScanInput {
  source: Source;
  sys: SysFilter;
  custom: CustomFilter;
  company: CompanyFilter;
  limits: ScanLimits;
  /** 公司档：候选公司列表（已按星级筛过） */
  companies: CompanyRef[];
  /** 我司员工 id（排除用） */
  mine: number[];
  /** 历史已挖到 id（排除用） */
  history: number[];
  /** 本轮现取的发信记录（playerId → 最后发信时刻 ms）；D18：不落库、不留水位线 */
  contacted?: Map<number, number>;
}

export interface ScanDeps {
  /** maxAgeMs：活跃条件依赖名单里的 last_action 时，名单必须是这个窗口内取的 */
  fetchEmployees(companyId: number, maxAgeMs?: number): Promise<{ data: Employee[]; requests: number; at?: number }>;
  fetchHof(playerId: number): Promise<{ data: { ws: number | null; at: number }; requests: number }>;
  fetchJob(playerId: number): Promise<{ data: JobInfo; requests: number }>;
  fetchProfile(playerId: number): Promise<{ data: ProfileStats; requests: number }>;
  fetchIcons(playerId: number): Promise<{ data: IconRef[]; requests: number }>;
  /** offset 只在「带名字的搜索」上有意义（官方：有 name 用 offset 翻页，无 name 用 cursor） */
  search(sys: SysFilter, cursor: string | null, offset?: number): Promise<{
    data: { users: SearchUser[]; total: number | null; nextCursor: string | null };
    requests: number;
  }>;
  pool: Pick<typeof Pool, 'get' | 'upsert' | 'setStat' | 'wsFresh' | 'listFresh'>;
}

export interface ScanProgress {
  phase: 'enumerating' | 'verifying' | 'done';
  requests: number;
  hits: number;
  verified: number;
  scannedCompanies: number;
  totalCompanies: number;
  totalPlayers: number;
  elapsedMs: number;
  current: string;
  stopReason?: StopReason;
}

export interface ScanHooks {
  onProgress?(p: ScanProgress): void;
  /** 每命中一人就回调一次：结果表边扫边出，不用等整轮跑完 */
  onHit?(row: ResultRow): void;
  isPaused?(): boolean;
  isCancelled?(): boolean;
}

export interface ScanOutcome {
  results: ResultRow[];
  stats: ScanStats;
  error?: Error;
}

export const defaultDeps: ScanDeps = {
  fetchEmployees: async (id, maxAgeMs) => {
    const { fetchCompanyEmployees } = await import('./api');
    return fetchCompanyEmployees(id, maxAgeMs);
  },
  fetchHof: async (id) => {
    const { fetchHof } = await import('./api');
    return fetchHof(id);
  },
  fetchJob: async (id) => {
    const { fetchJob } = await import('./api');
    return fetchJob(id);
  },
  fetchProfile: async (id) => {
    const { fetchProfileStats } = await import('./api');
    return fetchProfileStats(id);
  },
  fetchIcons: async (id) => {
    const { fetchIcons } = await import('./api');
    return fetchIcons(id);
  },
  // offset 必须透传：带名字的搜索官方不发 cursor，只能靠 offset 往后翻
  search: async (sys, cursor, offset = 0) => {
    const { searchUsers } = await import('./api');
    return searchUsers(sys, cursor, offset);
  },
  pool: Pool,
};

interface RowFacts {
  icons: ResultRow['icons'];
  level: number | null;
  /** 最后活跃的绝对时刻（unix 秒）与它的数据时点（ms） */
  lastActiveTs: number | null;
  lastActiveAt: number | null;
  online: string | null;
  contactedAt: number | null;
}

function rowToResult(row: PoolRow, facts: RowFacts): ResultRow {
  return {
    playerId: row.playerId,
    name: row.name,
    ws: row.ws ?? 0,
    wsAt: row.wsAt,
    icons: facts.icons,
    jobKind: row.jobKind,
    jobName: row.jobName,
    companyId: row.companyId,
    companyName: row.companyName,
    rating: row.rating,
    position: row.position,
    contactedAt: facts.contactedAt,
    tenure: row.tenureDaysAtFetch,
    level: facts.level,
    age: row.age,
    xan: row.xantaken != null && row.age ? Math.round((row.xantaken / row.age) * 100) / 100 : null,
    streak: row.activestreak,
    lastActiveTs: facts.lastActiveTs,
    lastActiveAt: facts.lastActiveAt,
    online: facts.online,
    note: '',
  };
}

/** 公司档免费层：星级已在公司层筛过，这里只判职位/任职/最后活跃 */
export function passCompanyFree(c: Candidate, f: CompanyFilter, now = Date.now()): boolean {
  if (f.positions.length && !f.positions.includes(c.position ?? '')) return false;
  if (f.tenureMin != null && (c.tenureDays ?? -1) < f.tenureMin) return false;
  if (f.tenureMax != null && (c.tenureDays ?? Number.POSITIVE_INFINITY) > f.tenureMax) return false;
  if (f.lastActiveHours != null) {
    // c.lastActive 是绝对 unix 秒（员工名单的 last_action.timestamp），不是「多久以前」
    const mins = lastActiveMinutes(c.lastActive ?? null, now);
    if (mins == null || mins > f.lastActiveHours * 60) return false;
  }
  return true;
}

export async function runScan(input: ScanInput, deps: ScanDeps, hooks: ScanHooks = {}): Promise<ScanOutcome> {
  const started = Date.now();
  const st = {
    requests: 0,
    hits: 0,
    verified: 0,
    scannedCompanies: 0,
    totalCompanies: input.source === 'company' ? input.companies.length : 0,
    totalPlayers: 0,
    phase: 'enumerating' as ScanProgress['phase'],
    current: '',
    stopReason: undefined as StopReason | undefined,
  };
  const results: ResultRow[] = [];
  const mine = new Set(input.mine);
  const seen = new Set(input.history);
  const ctx = { mine, seen };
  /** 指定 UID 直查（§5.8.3）：不发 search，逐个 /user/{id}；profile 一定要拿（名字/等级/在职/图标都在里面） */
  const idMode = parseIdQuery(input.sys.ids).length > 0;
  const jobNeeded = needsJob(input.sys, input.custom);
  const profileNeeded = needsProfile(input.custom) || idMode;
  let error: Error | undefined;
  let pageCursor: string | null = null;
  /** 带名字的搜索按 offset 翻页（官方没给名字搜索发 cursor）；无名字的搜索由 cursor 翻页 */
  let pageOffset = 0;

  const elapsed = (): number => Date.now() - started;

  const emit = (): void => {
    hooks.onProgress?.({
      phase: st.phase,
      requests: st.requests,
      hits: st.hits,
      verified: st.verified,
      scannedCompanies: st.scannedCompanies,
      totalCompanies: st.totalCompanies,
      totalPlayers: st.totalPlayers,
      elapsedMs: elapsed(),
      current: st.current,
      stopReason: st.stopReason,
    });
  };

  const stopped = (): boolean => {
    if (hooks.isCancelled?.()) { st.stopReason = 'cancelled'; return true; }
    // 指定 UID 是「就查这几个人」：列出来就是要结果，不受命中数上限截断
    if (!idMode && st.hits >= input.limits.maxResults) { st.stopReason = 'hit'; return true; }
    if (elapsed() >= input.limits.maxDurationMs) { st.stopReason = 'timeup'; return true; }
    return false;
  };

  async function waitIfPaused(): Promise<void> {
    const paused = hooks.isPaused;
    const cancelled = hooks.isCancelled;
    if (!paused) return;
    while (paused() && !cancelled?.()) await sleep(150);
  }

  /**
   * 单人的 stage 流程（§6.3）：池内命中 0 请求 → job → hof → profile。
   * 两条实测结论决定了顺序：
   * ① 屏蔽是硬排除，先 job 判出来就省掉 hof（44% 在这一步被挡）；
   * ② v1 profile 会顺带回 job / basicicons / last_action，所以「设了活跃筛选」时
   *    不需要单独打 job（每人从 3 请求降到 2）。
   * 指定 UID 直查（idMode）走最短路径：hof + profile 两枪拿全，job 与 icons 都不单独打。
   */
  async function verify(c: Candidate): Promise<void> {
    const patch: PoolPatch = { playerId: c.playerId, name: c.name };
    let level = c.level ?? null;
    // 公司档：职位/任职/归属在员工名单里就是免费的，直接写进 patch（0 请求）
    if (c.source === 'company') {
      patch.companyId = c.companyId ?? null;
      patch.companyName = c.companyName ?? null;
      patch.rating = c.rating ?? null;
      patch.position = c.position ?? null;
      patch.tenureDaysAtFetch = c.tenureDays ?? null;
      patch.jobKind = 'company';
      patch.jobName = c.companyName ?? null;
      patch.listAt = c.listAt ?? Date.now();
      if (c.lastActive != null) patch.lastActiveTs = c.lastActive;
    }

    // 搜索档：搜索结果自带完整图标，顺手写进池子（公司档以后复用，0 请求）
    if (c.source === 'search' && c.icons?.length) patch.icons = c.icons;

    let row = await deps.pool.get(c.playerId);
    if (c.source === 'company') patch.jobKind = 'company';

    const jobFromProfile = profileNeeded;          // profile 会带回 job，就不单独打
    const mustJobEarly = input.custom.banJobs.length > 0;

    // 阶段 2：job（设了屏蔽时必须尽早拿；否则只在需要区分在职形态时拿）
    if (!jobFromProfile && (mustJobEarly || jobNeeded) && (!row || !row.jobKind || !deps.pool.listFresh(row))) {
      st.current = `${c.name} · job`;
      const job = await deps.fetchJob(c.playerId);
      st.requests += job.requests;
      patch.jobKind = job.data.kind;
      patch.jobName = job.data.name;
      patch.listAt = Date.now();
      if (job.data.companyId != null) patch.companyId = job.data.companyId;
      if (job.data.position != null) patch.position = job.data.position;
      row = await deps.pool.upsert({ ...patch, name: c.name });
    } else if (c.source === 'company' && (!row || !deps.pool.listFresh(row))) {
      row = await deps.pool.upsert({ ...patch, name: c.name });
    }

    // 判出屏蔽职业 → 记 fail，省掉 hof
    if (row && input.custom.banJobs.length && row.jobKind === 'system' && row.jobName
      && input.custom.banJobs.includes(row.jobName)) {
      st.current = `${c.name} · 屏蔽(${row.jobName})`;
      await deps.pool.setStat(c.playerId, 'fail');
      return;
    }

    // 阶段 3：hof（结果表必须有实测 WS）
    if (!row || !deps.pool.wsFresh(row)) {
      st.current = `${c.name} · hof`;
      const hof = await deps.fetchHof(c.playerId);
      st.requests += hof.requests;
      if (hof.data.ws == null) return;
      patch.ws = hof.data.ws;
      patch.wsAt = hof.data.at;
      row = await deps.pool.upsert({ ...patch, name: c.name });
    }

    // 阶段 4：profile（只在设了日均 Xan / 连续活跃时；顺带 job / 图标 / 最新活跃）
    // D17：这两个条件是「判断用」，判据必须是本轮的 —— 所以不再复用池子里 24h 内的旧 profile
    if (profileNeeded) {
      st.current = `${c.name} · profile`;
      const pf = await deps.fetchProfile(c.playerId);
      st.requests += pf.requests;
      patch.age = pf.data.age;
      patch.xantaken = pf.data.xantaken;
      patch.activestreak = pf.data.activestreak;
      patch.profileAt = pf.data.at;
      patch.jobKind = pf.data.job.kind;
      patch.jobName = pf.data.job.name;
      if (pf.data.job.companyId != null) patch.companyId = pf.data.job.companyId;
      if (pf.data.job.position != null) patch.position = pf.data.job.position;
      patch.icons = pf.data.icons;
      patch.lastActiveTs = pf.data.lastActiveTs;
      // 直查档没有搜索结果可用：名字与等级也从这份 profile 里取（取不到就保留候选上的占位）
      row = await deps.pool.upsert({ ...patch, name: pf.data.name ?? row.name ?? c.name });
      level = pf.data.level ?? level;
    }

    st.verified++;
    st.current = row.name || c.name;   // 直查档拿到 profile 后就用真名显示
    const contactedNow = input.contacted?.get(c.playerId) ?? null;

    const ok = passCustom(
      {
        playerId: row.playerId,
        ws: row.ws,
        xan: row.age ? (row.xantaken ?? 0) / row.age : null,
        streak: row.activestreak,
        jobKind: row.jobKind,
        jobName: row.jobName,
        contactedAt: contactedNow,
      },
      input.custom,
      ctx,
    );
    await deps.pool.setStat(c.playerId, ok ? 'ok' : 'fail');
    if (!ok) return;

    // D17：活跃 / 连续活跃 / 图标属「判断用 + 展示用」，命中行必须是本轮的
    // —— profile 还没在本轮打过（没设 Xan / 连续活跃条件），这里补 1 枪，10 个命中就是 10 次请求
    if (!profileNeeded) {
      st.current = `${row.name || c.name} · profile`;
      try {
        const pf = await deps.fetchProfile(c.playerId);
        st.requests += pf.requests;
        patch.age = pf.data.age;
        patch.xantaken = pf.data.xantaken;
        patch.activestreak = pf.data.activestreak;
        patch.profileAt = pf.data.at;
        patch.icons = pf.data.icons;
        if (pf.data.lastActiveTs != null) patch.lastActiveTs = pf.data.lastActiveTs;
        row = await deps.pool.upsert({ ...patch, name: c.name });
      } catch { /* 活跃刷不到不影响「达标」这个结论：展示退回名单/池子里的值 */ }
    }

    const lastActiveTs = row.lastActiveTs ?? c.lastActive ?? null;
    // 活跃值的数据时点：profile 取的那一刻；没有 profile 就退回名单时刻
    const lastActiveAt = lastActiveTs == null ? null : (row.profileAt ?? (c.lastActive != null ? row.listAt : null));
    // 图标补全：命中才可能花这 1 次请求（公司档的候选压根没有图标字段），24h 缓存。
    let icons = c.icons?.length ? c.icons : (row?.icons ?? []);
    // 只在「手上一张图标都没有」时花这 1 次请求：搜索档自带的 icons 与 v2 /icons 实测同源同量
    //（需求 §10.2 F5 附注：6 个用户逐一比对，数量与标题完全一致），直查档的来自 v1 profile 的 basicicons，
    // 也是同一套；只有公司档必须补 —— 员工名单里没有任何图标字段。
    if (icons.length === 0) {
      try {
        const got = await deps.fetchIcons(c.playerId);
        st.requests += got.requests;
        if (got.data.length > icons.length) {
          icons = got.data;
          row = await deps.pool.upsert({ ...patch, name: c.name, icons: got.data });
        }
      } catch { /* 图标拿不到不算失败：这一列显示 — */ }
    }
    const hit = rowToResult(
      { ...row, tenureDaysAtFetch: c.tenureDays ?? row.tenureDaysAtFetch },
      { icons, level, lastActiveTs, lastActiveAt, online: c.online ?? null, contactedAt: contactedNow },
    );
    results.push(hit);
    st.hits++;
    hooks.onHit?.(hit);
  }

  try {
    if (input.source === 'company') {
      const companies = input.companies.slice().sort((a, b) => b.rating - a.rating);
      for (const co of companies) {
        if (stopped()) break;
        await waitIfPaused();
        st.phase = 'enumerating';
        st.current = `${co.rating}★ ${co.name}`;
        emit();
        let employees: Employee[] = [];
        let listAt = Date.now();
        try {
          // 活跃条件是「判断用」，它的依据（名单里的 last_action）必须是新的：
          // 设了活跃条件时把名单的可用年龄压到 15 分钟，超了就按公司重取（1 请求/公司）
          const got = await deps.fetchEmployees(co.id, input.company.lastActiveHours != null ? 15 * 60_000 : undefined);
          st.requests += got.requests;
          employees = got.data;
          listAt = got.at ?? Date.now();
        } catch {
          continue;                                  // 这家公司没拉到名单：跳过，不整个中止
        }
        st.scannedCompanies++;
        st.totalPlayers += co.hired || employees.length;

        const now = Date.now();
        const candidates: Candidate[] = employees.map((e) => ({
          playerId: e.id,
          name: e.name,
          source: 'company' as const,
          companyId: co.id,
          companyName: co.name,
          rating: co.rating,
          position: e.positionName,
          tenureDays: tenureDays(e.daysInCompany, listAt, now),
          lastActive: e.lastActionTs,
          listAt,
          online: e.lastStatus || null,
          inPool: false,
        })).filter((c) => !mine.has(c.playerId) && passCompanyFree(c, input.company, now));

        st.phase = 'verifying';
        for (const c of sortCompanyCandidates(candidates)) {
          if (stopped()) break;
          await waitIfPaused();
          try { await verify(c); } catch { /* 单人失败不中断整轮 */ }
          emit();
        }
      }
    } else if (idMode) {
      // 指定 UID 直查：候选人就是这几个 id，一次 search 都不发
      const ids = parseIdQuery(input.sys.ids);
      st.phase = 'verifying';
      st.totalPlayers = ids.length;
      for (const id of ids) {
        if (stopped()) break;
        await waitIfPaused();
        const c: Candidate = { playerId: id, name: `#${id}`, source: 'ids', inPool: false };
        try { await verify(c); } catch { /* 单人失败不中断整轮 */ }
        emit();
      }
      st.stopReason = st.stopReason ?? 'exhausted';
    } else {
      st.phase = 'enumerating';
      for (;;) {
        if (stopped()) break;
        await waitIfPaused();
        let page;
        try {
          page = await deps.search(input.sys, pageCursor, pageOffset);
          st.requests += page.requests;
        } catch (e) { error = e as Error; st.stopReason = 'error'; break; }

        const users = page.data.users;
        if (!users.length) { st.stopReason = 'exhausted'; break; }
        if (page.data.total != null) st.totalPlayers = page.data.total;

        st.phase = 'verifying';
        for (const u of users) {
          if (stopped()) break;
          if (mine.has(u.id)) continue;
          // 没下推的旗标（公司 / 帮派 / 婚姻 / 住院 / 监狱）在本地判，0 请求
          if (!passSysLocal({ icons: u.icons, factionId: u.factionId }, input.sys)) continue;
          await waitIfPaused();
          const c: Candidate = {
            playerId: u.id, name: u.name, source: 'search',
            level: u.level, online: u.online, factionId: u.factionId, icons: u.icons,
            lastActive: null, inPool: false,
          };
          try { await verify(c); } catch { /* 单人失败不中断整轮 */ }
          emit();
        }
        pageCursor = page.data.nextCursor;
        // 带名字的搜索没有 cursor，只能按 offset 往后接：满页（25 条）就继续，不满页即最后一页
        if (input.sys.name.trim()) {
          pageOffset += users.length;
          if (users.length < SEARCH_PAGE) { st.stopReason = 'exhausted'; break; }
          continue;
        }
        if (!pageCursor) { st.stopReason = 'exhausted'; break; }
      }
    }
  } catch (e) {
    error = e as Error;
    st.stopReason = 'error';
  }

  const stopReason: StopReason = st.stopReason ?? 'exhausted';
  const stats: ScanStats = {
    requests: st.requests,
    durationMs: elapsed(),
    stopReason,
    scannedCompanies: st.scannedCompanies,
    totalCompanies: st.totalCompanies,
    verifiedPlayers: st.verified,
    totalPlayers: st.totalPlayers,
  };
  st.phase = 'done';
  emit();
  // 结果保持发现顺序：先挖到的在前、后挖到的在后（与 onHit 的流式顺序一致）；
  // 按列排序是结果表的展示职责（表头三态），不在这里终局重排
  return { results, stats, error };
}

/** 每人请求数（预估用，§5.8.3） */
export function perPersonCost(sys: SysFilter, custom: CustomFilter): number {
  // 指定 UID 直查：hof + profile（profile 顺带 job / 图标 / 最新活跃），不发 search、不补 icons
  if (parseIdQuery(sys.ids).length) return 2;
  return 1 + (needsJob(sys, custom) ? 1 : 0) + (needsProfile(custom) ? 1 : 0);
}

/** 时长上限换算成请求数上限（只用于展示「约 N 次」，不作为独立停止条件） */
export function impliedRequestCap(maxDurationMs: number): number {
  return Math.ceil(maxDurationMs / PER_PERSON_MS);
}
