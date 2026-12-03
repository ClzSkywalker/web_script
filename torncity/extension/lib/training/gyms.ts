// 健身房静态表（33 家）—— dots / 会费 / 单枪能量 / 类别 / note 全部来自官方 v2 `/torn/gyms`
// （public/data/catalog/gyms.json，用 `TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only gyms` 重新生成）；
// 0 = 该馆不可训练此属性。v0.9.8 起不再用第三方（冰蛙）表值——两者曾差 0.1，以官方为准。
// 会费 / 解锁条件来源：官方 wiki /wiki/Gym（2026-12-03 核对）——标准馆按 Gym EXP 解锁（训练累积），
// 专业馆按「前置馆 + 四维比例 / 药物上限」解锁，掉档会被踢出但保留会员资格
//
// ⚠ Gym EXP 的**当前值**官方 API 拿不到（v2 /user/gym 只给 gym + unlocked_gyms；personalstats 214 字段
// 无 gym exp），所以 EXP 门槛只能展示「需要多少」，无法算「还差多少」——UI 据此只标已解锁 / 未解锁
export type StatKey = 'strength' | 'defense' | 'speed' | 'dexterity';

export const STAT_KEYS: StatKey[] = ['strength', 'defense', 'speed', 'dexterity'];

export const STAT_LABELS: Record<StatKey, string> = {
  strength: '力量',
  defense: '防御',
  speed: '速度',
  dexterity: '敏捷',
};

/** Vladar 公式每属性常数（手册 §2.1；C 仅出现在随机项 rand(−C,C)，预测中省略） */
export const STAT_CONSTANTS: Record<StatKey, { A: number; B: number; C: number }> = {
  strength: { A: 1600, B: 1700, C: 700 },
  speed: { A: 1600, B: 2000, C: 1350 },
  dexterity: { A: 1800, B: 1500, C: 1000 },
  defense: { A: 2100, B: -600, C: 1500 },
};

export interface Gym {
  id: number;
  name: string;
  stage: number;
  cost: number;                       // 解锁会费（$）
  energy: number;                     // 单枪能量（5/10/25/50）
  dots: Record<StatKey, number>;      // 各属性训练系数（冰蛙表值 ÷10）
  special: boolean;                   // 专业馆（stage 4：有属性比例门槛，可失去资格）
  req: GymRequirement;                // 解锁条件（官方 wiki /wiki/Gym）
  note: string;
}

/**
 * 解锁条件（官方 wiki /wiki/Gym 2026-12-03）：
 *   exp    标准馆：累积 Gym EXP 达标后付费开会员（EXP 当前值 API 不给，只能展示门槛）
 *   auto   自动获得（Premier Fitness / 狱中 Crim's）
 *   ratio  专业馆：前置馆已解锁 + 两组属性和之比 ≥ 1.25（Balboas / Frontline）
 *   peak   专业馆：前置馆已解锁 + 该属性 ≥ 第二高属性 × 1.25（Gym 3000 / Isoyamas / Total Rebound / Elites）
 *   drugs  专业馆：前置馆已解锁 + 终身 Xanax+Ecstasy ≤ cap（The Sports Science Lab）
 *   invite 仅限邀请（Fight Club）
 */
export type GymRequirement =
  | { kind: 'exp'; exp: number }
  | { kind: 'auto' }
  | { kind: 'ratio'; prereq: number; high: StatKey[]; low: StatKey[] }
  | { kind: 'peak'; prereq: number; stat: StatKey }
  | { kind: 'drugs'; prereq: number; cap: number }
  | { kind: 'invite' };

// prettier-ignore
export const GYM_TABLE: Gym[] = [
  { id: 1, name: "Premier Fitness", stage: 1, cost: 10, energy: 5, dots: { strength: 2.0, speed: 2.0, defense: 2.0, dexterity: 2.0 }, special: false, req: { kind: 'auto' }, note: "" },
  { id: 2, name: "Average Joes", stage: 1, cost: 100, energy: 5, dots: { strength: 2.4, speed: 2.4, defense: 2.8, dexterity: 2.4 }, special: false, req: { kind: 'exp', exp: 200 }, note: "" },
  { id: 3, name: "Woody's Workout Club", stage: 1, cost: 250, energy: 5, dots: { strength: 2.8, speed: 3.2, defense: 3.0, dexterity: 2.8 }, special: false, req: { kind: 'exp', exp: 500 }, note: "" },
  { id: 4, name: "Beach Bods", stage: 1, cost: 500, energy: 5, dots: { strength: 3.2, speed: 3.2, defense: 3.2, dexterity: 0 }, special: false, req: { kind: 'exp', exp: 1e3 }, note: "" },
  { id: 5, name: "Silver Gym", stage: 1, cost: 1e3, energy: 5, dots: { strength: 3.4, speed: 3.6, defense: 3.4, dexterity: 3.2 }, special: false, req: { kind: 'exp', exp: 2e3 }, note: "" },
  { id: 6, name: "Pour Femme", stage: 1, cost: 2500, energy: 5, dots: { strength: 3.4, speed: 3.6, defense: 3.6, dexterity: 3.8 }, special: false, req: { kind: 'exp', exp: 2750 }, note: "" },
  { id: 7, name: "Davies Den", stage: 1, cost: 5e3, energy: 5, dots: { strength: 3.7, speed: 0, defense: 3.7, dexterity: 3.7 }, special: false, req: { kind: 'exp', exp: 3e3 }, note: "" },
  { id: 8, name: "Global Gym", stage: 1, cost: 1e4, energy: 5, dots: { strength: 4.0, speed: 4.0, defense: 4.0, dexterity: 4.0 }, special: false, req: { kind: 'exp', exp: 3500 }, note: "" },
  { id: 9, name: "Knuckle Heads", stage: 2, cost: 5e4, energy: 10, dots: { strength: 4.8, speed: 4.4, defense: 4.0, dexterity: 4.2 }, special: false, req: { kind: 'exp', exp: 4e3 }, note: "" },
  { id: 10, name: "Pioneer Fitness", stage: 2, cost: 1e5, energy: 10, dots: { strength: 4.4, speed: 4.6, defense: 4.8, dexterity: 4.4 }, special: false, req: { kind: 'exp', exp: 6e3 }, note: "" },
  { id: 11, name: "Anabolic Anomalies", stage: 2, cost: 25e4, energy: 10, dots: { strength: 5.0, speed: 4.6, defense: 5.2, dexterity: 4.6 }, special: false, req: { kind: 'exp', exp: 7e3 }, note: "" },
  { id: 12, name: "Core", stage: 2, cost: 5e5, energy: 10, dots: { strength: 5.0, speed: 5.2, defense: 5.0, dexterity: 5.0 }, special: false, req: { kind: 'exp', exp: 8e3 }, note: "" },
  { id: 13, name: "Racing Fitness", stage: 2, cost: 1e6, energy: 10, dots: { strength: 5.0, speed: 5.4, defense: 4.8, dexterity: 5.2 }, special: false, req: { kind: 'exp', exp: 11e3 }, note: "" },
  { id: 14, name: "Complete Cardio", stage: 2, cost: 2e6, energy: 10, dots: { strength: 5.5, speed: 5.8, defense: 5.5, dexterity: 5.2 }, special: false, req: { kind: 'exp', exp: 12420 }, note: "" },
  { id: 15, name: "Legs, Bums and Tums", stage: 2, cost: 3e6, energy: 10, dots: { strength: 0, speed: 5.6, defense: 5.6, dexterity: 5.8 }, special: false, req: { kind: 'exp', exp: 18e3 }, note: "" },
  { id: 16, name: "Deep Burn", stage: 2, cost: 5e6, energy: 10, dots: { strength: 6.0, speed: 6.0, defense: 6.0, dexterity: 6.0 }, special: false, req: { kind: 'exp', exp: 18100 }, note: "" },
  { id: 17, name: "Apollo Gym", stage: 3, cost: 75e5, energy: 10, dots: { strength: 6.0, speed: 6.2, defense: 6.4, dexterity: 6.2 }, special: false, req: { kind: 'exp', exp: 24140 }, note: "" },
  { id: 18, name: "Gun Shop", stage: 3, cost: 1e7, energy: 10, dots: { strength: 6.6, speed: 6.4, defense: 6.2, dexterity: 6.2 }, special: false, req: { kind: 'exp', exp: 31260 }, note: "" },
  { id: 19, name: "Force Training", stage: 3, cost: 15e6, energy: 10, dots: { strength: 6.4, speed: 6.6, defense: 6.4, dexterity: 6.8 }, special: false, req: { kind: 'exp', exp: 36610 }, note: "" },
  { id: 20, name: "Cha Cha's", stage: 3, cost: 2e7, energy: 10, dots: { strength: 6.4, speed: 6.4, defense: 6.8, dexterity: 7.0 }, special: false, req: { kind: 'exp', exp: 46640 }, note: "" },
  { id: 21, name: "Atlas", stage: 3, cost: 3e7, energy: 10, dots: { strength: 7.0, speed: 6.4, defense: 6.4, dexterity: 6.6 }, special: false, req: { kind: 'exp', exp: 56520 }, note: "" },
  { id: 22, name: "Last Round", stage: 3, cost: 5e7, energy: 10, dots: { strength: 6.8, speed: 6.6, defense: 7.0, dexterity: 6.6 }, special: false, req: { kind: 'exp', exp: 67775 }, note: "" },
  { id: 23, name: "The Edge", stage: 3, cost: 75e6, energy: 10, dots: { strength: 6.8, speed: 7.0, defense: 7.0, dexterity: 6.8 }, special: false, req: { kind: 'exp', exp: 84535 }, note: "" },
  { id: 24, name: "George's", stage: 3, cost: 1e8, energy: 10, dots: { strength: 7.3, speed: 7.3, defense: 7.3, dexterity: 7.3 }, special: false, req: { kind: 'exp', exp: 106305 }, note: "" },
  { id: 25, name: "Balboas Gym", stage: 4, cost: 5e7, energy: 25, dots: { strength: 0, speed: 0, defense: 7.5, dexterity: 7.5 }, special: true, req: { kind: 'ratio', prereq: 20, high: ['defense', 'dexterity'], low: ['strength', 'speed'] }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 26, name: "Frontline Fitness", stage: 4, cost: 5e7, energy: 25, dots: { strength: 7.5, speed: 7.5, defense: 0, dexterity: 0 }, special: true, req: { kind: 'ratio', prereq: 20, high: ['strength', 'speed'], low: ['defense', 'dexterity'] }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 27, name: "Gym 3000", stage: 4, cost: 1e8, energy: 50, dots: { strength: 8.0, speed: 0, defense: 0, dexterity: 0 }, special: true, req: { kind: 'peak', prereq: 24, stat: 'strength' }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 28, name: "Mr. Isoyamas", stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 0, defense: 8.0, dexterity: 0 }, special: true, req: { kind: 'peak', prereq: 24, stat: 'defense' }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 29, name: "Total Rebound", stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 8.0, defense: 0, dexterity: 0 }, special: true, req: { kind: 'peak', prereq: 24, stat: 'speed' }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 30, name: "Elites", stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 0, defense: 0, dexterity: 8.0 }, special: true, req: { kind: 'peak', prereq: 24, stat: 'dexterity' }, note: "Requirements must be maintained to preserve access to this gym" },
  { id: 31, name: "The Sports Science Lab", stage: 4, cost: 5e8, energy: 25, dots: { strength: 9.0, speed: 9.0, defense: 9.0, dexterity: 9.0 }, special: true, req: { kind: 'drugs', prereq: 22, cap: 150 }, note: "The use of drugs may result in the loss of membership without refunds" },
  { id: 32, name: "Fight Club", stage: 4, cost: 2147483647, energy: 10, dots: { strength: 10.0, speed: 10.0, defense: 10.0, dexterity: 10.0 }, special: true, req: { kind: 'invite' }, note: "Membership by invite only" },
  { id: 33, name: "The Jail Gym", stage: 0, cost: 0, energy: 5, dots: { strength: 3.4, speed: 3.4, defense: 4.6, dexterity: 0 }, special: false, req: { kind: 'auto' }, note: "" },
];

/** 按 id 取馆（无效/空 → null；33 号「Jail Gym」为冰蛙读不到当前馆时的兜底含义，UI 单独处理） */
export function gymById(id: number | null | undefined): Gym | null {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return null;
  return GYM_TABLE.find((g) => g.id === n) ?? null;
}

/** 该馆对该属性的 dots（0 = 不可训练） */
export function gymDots(gym: Gym, stat: StatKey): number {
  return Number(gym.dots[stat]) || 0;
}

const comma = (n: number): string => Math.round(n).toLocaleString('en-US');

/** 仅条件本身（不含前置馆），用于「门槛：…」一栏；前置馆状态另由 evaluateGymReq 给出 */
export function gymConditionText(gym: Gym): string {
  const r = gym.req;
  switch (r.kind) {
    case 'exp': return `Gym EXP 达到 ${comma(r.exp)} 后付费开会员`;
    case 'auto': return gym.id === 33 ? '入狱时自动可用' : '新号自动加入';
    case 'ratio': return `${names(r.high)} 比 ${names(r.low)} 高 25% 以上`;
    case 'peak': return `${STAT_LABELS[r.stat]} 比第二高属性高 25% 以上`;
    case 'drugs': return `终身 Xanax + Ecstasy 合计不超过 ${r.cap} 颗`;
    case 'invite': return '仅限邀请（无公开条件）';
  }
}

/** 解锁条件的人话说明（含前置馆；不含账号数据，纯静态描述，用于悬停/整句展示） */
export function gymRequirementText(gym: Gym): string {
  const r = gym.req;
  switch (r.kind) {
    case 'exp': return `Gym EXP 达到 ${comma(r.exp)} 后付费开会员`;
    case 'auto': return gym.id === 33 ? '入狱时自动可用' : '新号自动加入';
    case 'ratio': {
      const gyms = gymById(r.prereq);
      return `需先解锁 ${gyms ? gyms.name : `#${r.prereq}`}；${r.high.map((k) => STAT_LABELS[k]).join('+')} 比 ${r.low.map((k) => STAT_LABELS[k]).join('+')} 高 25% 以上`;
    }
    case 'peak': {
      const gyms = gymById(r.prereq);
      return `需先解锁 ${gyms ? gyms.name : `#${r.prereq}`}；${STAT_LABELS[r.stat]} 比第二高属性高 25% 以上`;
    }
    case 'drugs': {
      const gyms = gymById(r.prereq);
      return `需先解锁 ${gyms ? gyms.name : `#${r.prereq}`}；终身 Xanax + Ecstasy 合计不超过 ${r.cap} 颗`;
    }
    case 'invite': return '仅限邀请（无公开条件）';
  }
}

export interface GymReqEval {
  met: boolean | null;   // true 满足 / false 不满足 / null 判不了（数据不够或本身无公开条件）
  detail: string;        // 前置馆状态 + 当前值 → 门槛（有数据时给具体差距）
}

export interface GymReqContext {
  stats: Record<StatKey, number> | null;          // 当前四维（快照；全 0 视为未知）
  drugs: { xan: number; ext: number } | null;     // 终身 Xanax / Ecstasy 累计
  unlockedIds: number[] | null;                   // v2 unlocked_gyms（null = API 没给）
}

const sumOf = (stats: Record<StatKey, number>, keys: StatKey[]): number =>
  keys.reduce((s, k) => s + (Number(stats[k]) || 0), 0);

const names = (keys: StatKey[]): string => keys.map((k) => STAT_LABELS[k]).join('+');

const short = (n: number): string => {
  const v = Math.abs(n);
  if (v >= 1e9) return `${(n / 1e9).toFixed(2)}b`;
  if (v >= 1e6) return `${(n / 1e6).toFixed(2)}m`;
  if (v >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return `${Math.round(n)}`;
};

/**
 * 专业馆门槛实时判定（标准馆只判「已解锁 / 未解锁」——Gym EXP 当前值 API 拿不到，进度不可算）。
 * 口径取官方 wiki 原文的 25% 相对要求，用当前四维 / 药物累计算；数据不全返回 null，不猜。
 */
export function evaluateGymReq(gym: Gym, ctx: GymReqContext): GymReqEval {
  const r = gym.req;
  const unlocked = (id: number): boolean | null =>
    Array.isArray(ctx.unlockedIds) ? ctx.unlockedIds.includes(id) : null;
  const stats = ctx.stats && STAT_KEYS.some((k) => (Number(ctx.stats?.[k]) || 0) > 0) ? ctx.stats : null;

  if (r.kind === 'auto') return { met: true, detail: '' };
  if (r.kind === 'invite') return { met: null, detail: '仅限邀请，无公开条件' };
  if (r.kind === 'exp') {
    const own = unlocked(gym.id);
    if (own === true) return { met: true, detail: '已解锁' };
    if (own === false) return { met: false, detail: `未解锁：需 Gym EXP ${comma(r.exp)}（当前 EXP 官方 API 不提供）` };
    return { met: null, detail: `需 Gym EXP ${comma(r.exp)}` };
  }

  const prereqName = gymById(r.prereq)?.name ?? `#${r.prereq}`;
  const prereqMet = unlocked(r.prereq);
  const prereqTag = prereqMet === false
    ? `前置馆 ${prereqName} 未解锁`
    : prereqMet === true ? `前置馆 ${prereqName} 已解锁` : `前置馆 ${prereqName} 状态未知`;
  const blocked = prereqMet === false;   // 前置馆没过 → 结论必为不满足，具体差距不再展示

  if (r.kind === 'ratio') {
    if (!stats) return { met: blocked ? false : null, detail: prereqTag };
    const hi = sumOf(stats, r.high);
    const lo = sumOf(stats, r.low);
    const ok = hi >= lo * 1.25;
    const gap = `${names(r.high)} ${short(hi)} vs ${names(r.low)} ${short(lo)}×1.25 ${ok ? '达标' : `差 ${short(lo * 1.25 - hi)}`}`;
    return { met: blocked ? false : ok, detail: blocked ? prereqTag : `${prereqTag} · ${gap}` };
  }

  if (r.kind === 'peak') {
    if (!stats) return { met: blocked ? false : null, detail: prereqTag };
    const own = Number(stats[r.stat]) || 0;
    const others = STAT_KEYS.filter((k) => k !== r.stat).map((k) => Number(stats[k]) || 0);
    const second = Math.max(...others);
    const ok = own >= second * 1.25;
    const gap = `${STAT_LABELS[r.stat]} ${short(own)} vs 第二高 ${short(second)}×1.25 ${ok ? '达标' : `差 ${short(second * 1.25 - own)}`}`;
    return { met: blocked ? false : ok, detail: blocked ? prereqTag : `${prereqTag} · ${gap}` };
  }

  // drugs
  if (!ctx.drugs) return { met: blocked ? false : null, detail: prereqTag };
  const taken = (Number(ctx.drugs.xan) || 0) + (Number(ctx.drugs.ext) || 0);
  const ok = taken <= r.cap;
  const gap = `Xanax+Ecstasy ${comma(taken)} / ${r.cap} ${ok ? `（还剩 ${r.cap - taken} 颗额度）` : `（已超 ${taken - r.cap} 颗，无法再达标）`}`;
  return { met: blocked ? false : ok, detail: blocked ? prereqTag : `${prereqTag} · ${gap}` };
}
