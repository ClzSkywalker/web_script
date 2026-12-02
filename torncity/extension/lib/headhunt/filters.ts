// 挖人域 · 条件层（纯函数，零 I/O）——技术文档 §5
// 两件事：把系统条件下推成 /user/search 的 filters 串；把自定义条件做成本地谓词。
import type { ActiveWindow, CustomFilter, IconRef, JobInfo, SysFilter } from './types';

/** lastAction* 七档 → 官方过滤名（§5.8.1） */
export const ACTIVE_FILTER: Record<Exclude<ActiveWindow, 'any'>, string> = {
  now: 'lastActionNow',
  recent: 'lastActionRecent',
  hour: 'lastActionHourAgo',
  day: 'lastActionDayAgo',
  week: 'lastActionWeekAgo',
  month: 'lastActionMonthAgo',
};

/**
 * 官方 /user/search 的「旗标」组：公司关系、帮派关系、婚姻、旅行/住院/监狱，
 * **一次请求只能带一个**（实测任意两个组合都是 code 4 Wrong fields）。
 * 性别、lastAction*、level/daysOld/offences 这些不占名额。
 */
export const STATE_FLAG = {
  travel: { yes: 'traveling', no: 'notTraveling', state: 'Traveling', label: '旅行' },
  hospital: { yes: 'inHospital', no: 'notInHospital', state: 'Hospital', label: '住院' },
  jail: { yes: 'inJail', no: 'notInJail', state: 'Jail', label: '监狱' },
} as const;

export type StateKey = keyof typeof STATE_FLAG;
export type FlagKey = 'company' | 'faction' | 'married' | StateKey | 'none';

/**
 * 选出唯一要下推的旗标。依据是「本地判有多贵」而不是只图窄：
 * 旅行只能靠 profile 的 status 判（1 请求/人），所以有旅行条件就下推它；
 * 其余（公司/帮派/婚姻/住院/监狱）都能从搜索结果自带的 icons / faction_id 免费判。
 */
export function chooseFlag(sys: SysFilter): FlagKey {
  if (sys.travel !== 'any') return 'travel';
  for (const k of ['jail', 'hospital'] as StateKey[]) if (sys[k] === 'yes') return k;
  if (sys.company !== 'any') return 'company';
  if (sys.married !== 'any') return 'married';
  if (sys.faction !== 'any') return 'faction';
  for (const k of ['jail', 'hospital'] as StateKey[]) if (sys[k] === 'no') return k;
  return 'none';
}

function hasIcon(icons: IconRef[] | null | undefined, re: RegExp): boolean {
  return (icons ?? []).some((i) => re.test(String(i.title ?? '')));
}

/**
 * 没下推的系统条件在本地判（0 请求）：
 * 公司关系看 `Company` / `Job` 图标，婚姻看 `Married`，帮派看 `faction_id`，
 * 住院看 `Hospital(...)`，监狱看 `Jail(...)` / `Federal jail(...)`。
 * 依据全部来自官方搜索结果本身，不猜：字段缺失按「判不了」处理。
 */
export function passSysLocal(
  c: { icons?: IconRef[] | null; factionId?: number | null },
  sys: SysFilter,
): boolean {
  const flag = chooseFlag(sys);

  if (flag !== 'company' && sys.company !== 'any') {
    const inCompany = hasIcon(c.icons, /company/i);
    const systemJob = hasIcon(c.icons, /^job\b/i);
    if (sys.company === 'in' && !inCompany) return false;
    if (sys.company === 'not' && inCompany) return false;
    if (sys.company === 'none' && (inCompany || systemJob)) return false;
    if (sys.company === 'job' && !systemJob) return false;
  }
  if (flag !== 'married' && sys.married !== 'any') {
    const married = hasIcon(c.icons, /married/i);
    if (sys.married === 'yes' && !married) return false;
    if (sys.married === 'no' && married) return false;
  }
  if (flag !== 'faction' && sys.faction !== 'any') {
    const fid = Number(c.factionId ?? 0) || 0;
    if (sys.faction === 'in' && fid <= 0) return false;
    if (sys.faction === 'out' && fid > 0) return false;
    if (sys.faction === 'ids' && !sys.factionIds.includes(fid)) return false;
  }
  if (flag !== 'hospital' && sys.hospital !== 'any') {
    const hosp = hasIcon(c.icons, /hospital/i);
    if (sys.hospital === 'yes' && !hosp) return false;
    if (sys.hospital === 'no' && hosp) return false;
  }
  if (flag !== 'jail' && sys.jail !== 'any') {
    const jailed = hasIcon(c.icons, /jail/i);
    if (sys.jail === 'yes' && !jailed) return false;
    if (sys.jail === 'no' && jailed) return false;
  }
  return true;
}

const num = (v: number | null | undefined): number | null =>
  v == null || !Number.isFinite(v) ? null : Math.round(v);

function pushRange(out: string[], field: 'level' | 'daysOld' | 'offences', min: number | null, max: number | null): void {
  const lo = num(min);
  const hi = num(max);
  if (lo != null) out.push(`${field}:>=:${lo}`);
  if (hi != null) out.push(`${field}:<=:${hi}`);
}

/**
 * 系统条件 → filters 数组（官方逗号分隔，动态项形如 `level:>=:20`）
 * 注意：`company` 的 none/job 两种语义在 API 里都只能写成 notInCompany，
 * 精确区分要靠 job 二次判定（§5.4），这里只负责能表达的部分。
 */
export function buildFilters(sys: SysFilter): string[] {
  const f: string[] = [];

  // 旗标组一次只能带一个，其余走 passSysLocal / passStatus 本地判
  const flag = chooseFlag(sys);
  if (flag === 'company') {
    f.push(sys.company === 'in' ? 'inCompany' : 'notInCompany');   // not/none/job 在 API 里只有这一个表达
  } else if (flag === 'married') {
    f.push(sys.married === 'yes' ? 'married' : 'notMarried');
  } else if (flag === 'faction') {
    if (sys.faction === 'in') f.push('inFaction');
    else if (sys.faction === 'out') f.push('notInFaction');
    else if (sys.faction === 'ids' && sys.factionIds.length) f.push(`factions:${sys.factionIds.join(';')}`);
  } else if (flag === 'travel' || flag === 'hospital' || flag === 'jail') {
    f.push(sys[flag] === 'yes' ? STATE_FLAG[flag].yes : STATE_FLAG[flag].no);
  }

  if (sys.gender !== 'any') f.push(sys.gender);
  if (sys.active !== 'any') f.push(ACTIVE_FILTER[sys.active]);

  pushRange(f, 'level', sys.levelMin, sys.levelMax);
  pushRange(f, 'daysOld', sys.ageMin, sys.ageMax);
  pushRange(f, 'offences', sys.offencesMin, sys.offencesMax);
  return f;
}

/**
 * 「指定 UID」输入框 → ID 列表（§5.8.3）。
 * 只认数字串：非数字一律当分隔符（逗号 / 空格 / 换行 / 中文逗号都能粘），去重保序。
 * 不做「像不像 ID」的猜测——这个框就是给 ID 用的，猜错会查错人。
 */
export function parseIdQuery(text: string): number[] {
  const out: number[] = [];
  // 负号后面那串不算 ID（避免把随手写的 "-5" 当成 5 号玩家），数字中间的分隔符照常拆
  for (const m of String(text ?? '').matchAll(/(?<![\d-])\d+/g)) {
    const id = Number(m[0]);
    if (Number.isInteger(id) && id > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 系统条件是否为空（全空时搜出来是几十万人，必须拦下让用户加条件，§5.8.4） */
export function isSysEmpty(sys: SysFilter): boolean {
  return buildFilters(sys).length === 0 && !sys.name.trim() && parseIdQuery(sys.ids).length === 0;
}

/** /user/search 的查询串（不含 key，key 由 API 客户端追加） */
export function buildSearchPath(sys: SysFilter, cursor: string | null, offset = 0): string {
  const qs = new URLSearchParams();
  const filters = buildFilters(sys);
  if (filters.length) qs.set('filters', filters.join(','));
  if (sys.name.trim()) qs.set('name', sys.name.trim());
  qs.set('sort', sys.sort);
  if (sys.name.trim()) qs.set('offset', String(Math.max(0, offset)));
  else if (cursor) qs.set('cursor', cursor);
  return `/user/search?${qs.toString()}`;
}

export interface CustomContext {
  /** 我司员工 id（排除用） */
  mine: Set<number>;
  /** 历史已挖到 id（排除用） */
  seen: Set<number>;
  /** 当前时刻（冷却期判定用；缺省 Date.now()） */
  now?: number;
}

/** 自定义条件的输入：池子行或候选人（缺字段一律判不过，不猜） */
/** 自定义条件的输入：池子行或候选人（缺字段一律判不过，不猜） */
export interface CustomSubject {
  playerId: number;
  ws?: number | null;
  xan?: number | null;
  streak?: number | null;
  jobKind?: JobInfo['kind'] | null;
  jobName?: string | null;
  /** 我们最后一次联系此人的时刻（ms）；null = 没记过 */
  contactedAt?: number | null;
}

export function passCustom(s: CustomSubject, f: CustomFilter, ctx: CustomContext): boolean {
  if (f.wsMin != null && (s.ws ?? -1) < f.wsMin) return false;
  if (f.wsMax != null && (s.ws ?? Number.POSITIVE_INFINITY) > f.wsMax) return false;
  if (f.xanMin != null && (s.xan ?? -1) < f.xanMin) return false;
  if (f.xanMax != null && (s.xan == null || s.xan > f.xanMax)) return false;
  // 连续活跃直接用官方读数（`personalstats.activestreak`），不再做「今天算不算」的二次处理
  if (f.streakMin != null && (s.streak ?? -1) < f.streakMin) return false;
  if (f.streakMax != null && (s.streak == null || s.streak > f.streakMax)) return false;
  if (f.banJobs.length && s.jobKind === 'system' && s.jobName && f.banJobs.includes(s.jobName)) return false;
  if (f.contactedWithinDays != null && s.contactedAt != null
      && (ctx.now ?? Date.now()) - s.contactedAt < f.contactedWithinDays * 86_400_000) return false;
  if (f.excludeMine && ctx.mine.has(s.playerId)) return false;
  if (f.excludeHistory && ctx.seen.has(s.playerId)) return false;
  return true;
}

/** job 响应 → 在职形态（§5.4）；`null` = 完全没工作 */
export function classifyJob(job: unknown): JobInfo {
  const j = job as Record<string, any> | null | undefined;
  if (!j) return { kind: 'none', name: '', companyId: null, position: null, daysInCompany: null };
  if (j.type === 'job') {
    return {
      kind: 'system',
      name: String(j.name ?? ''),
      companyId: null,
      position: j.position != null ? String(j.position) : null,
      daysInCompany: null,
    };
  }
  return {
    kind: 'company',
    name: String(j.name ?? ''),
    companyId: j.id != null ? Number(j.id) : null,
    position: j.position != null ? String(j.position) : null,
    daysInCompany: j.days_in_company != null ? Number(j.days_in_company) : null,
  };
}

/** 需要 job 请求的判定：设了屏蔽职业、或在职条件要区分系统职业/无业 */
export function needsJob(sys: SysFilter, custom: CustomFilter): boolean {
  return custom.banJobs.length > 0 || sys.company === 'none' || sys.company === 'job';
}

/** 需要 profile 请求的判定：只有设了日均 Xan / 连续活跃才查（每人省 1 请求） */
export function needsProfile(custom: CustomFilter): boolean {
  return custom.xanMin != null || custom.xanMax != null || custom.streakMin != null || custom.streakMax != null;
}

/** search 结果项 → 图标引用（未知形状直接丢弃，不做猜测） */
export function normalizeIcons(raw: unknown): IconRef[] {
  if (!Array.isArray(raw)) return [];
  const out: IconRef[] = [];
  for (const it of raw) {
    const id = Number((it as { id?: unknown })?.id);
    if (!Number.isFinite(id)) continue;
    const desc = (it as { description?: unknown })?.description;
    out.push({
      id,
      title: String((it as { title?: unknown })?.title ?? ''),
      description: desc == null ? null : String(desc),
    });
  }
  return out;
}
