// 目的地（地区）表与地区解析（纯函数，Node 可测；公共层共享原语）
// 官方 12 个目的地 = Torn + 11 个海外国家。被 faction-war（帮派战看板）与 bounty（悬赏看板）共用，
// 因此下沉到公共层：域之间禁止互相 import（eslint 分层边界 B），共享原语只能放 lib/core|utils|ui。
//
// 官方状态文本的写法（v2 /faction/{id}/members 与 v1 user/{id}?selections=profile 的
// status.description / status.details；样例与来源见 docs/帮派战目标看板/技术文档.md §8.7）：
//   Abroad     「In Mexico」
//   Traveling  「Traveling from Mexico to Torn」——from 是出发地，to 后面才是目的地
//   Hospital    城内「In hospital for 16 mins」；海外「In a Mexican hospital for 11 mins」
//              （国名不用本名，用形容词：Chinese / Emirati / Caymanian…）
// details 是住院原因 / 肇事者（「Hospitalized by <玩家名>」「Attacked by <玩家名>」「Overdosed on Xanax」…），
// 玩家名不可控，所以认国家只认上面的固定句式。

/** 目的地（键 = 官方英文名；海外部分顺序同游戏旅行页，航程由近到远） */
export const REGIONS = [
  'Torn', 'Mexico', 'Cayman Islands', 'Hawaii', 'Japan', 'China', 'Argentina', 'Switzerland', 'Canada', 'United Kingdom', 'UAE', 'South Africa',
] as const;
export type Region = (typeof REGIONS)[number];

/** 地区显示名（分布条胶囊 / 徽标悬停共用） */
export const REGION_LABEL: Record<Region, string> = {
  Torn: '城内（Torn）', Mexico: '墨西哥', 'Cayman Islands': '开曼群岛', Hawaii: '夏威夷', Japan: '日本', China: '中国',
  Argentina: '阿根廷', Switzerland: '瑞士', Canada: '加拿大', 'United Kingdom': '英国', UAE: '阿联酋', 'South Africa': '南非',
};

/** 状态文本里可能出现的写法 → 目的地（含常用简称） */
const SPELLINGS: Record<string, Region> = {
  'United Arab Emirates': 'UAE', 'Cayman Islands': 'Cayman Islands', 'United Kingdom': 'United Kingdom',
  'South Africa': 'South Africa', Switzerland: 'Switzerland', Argentina: 'Argentina', Canada: 'Canada',
  Mexico: 'Mexico', Hawaii: 'Hawaii', Japan: 'Japan', China: 'China', Torn: 'Torn',
  Cayman: 'Cayman Islands', UK: 'United Kingdom', UAE: 'UAE',
};

/** 海外医院文本里的国名形容词（11 国全部取自官方实测文本）：In a Mexican hospital / In an Emirati hospital */
const ADJECTIVES: Record<string, Region> = {
  Mexican: 'Mexico', Caymanian: 'Cayman Islands', Hawaiian: 'Hawaii', Japanese: 'Japan', Chinese: 'China',
  Argentinian: 'Argentina', Swiss: 'Switzerland', Canadian: 'Canada', British: 'United Kingdom', Emirati: 'UAE',
  'South African': 'South Africa',
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 长写法排前面：「Cayman Islands」要先于简称「Cayman」命中 */
const alternation = (names: string[]) => [...names].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
const NAMES = alternation(Object.keys(SPELLINGS));
const ADJS = alternation(Object.keys(ADJECTIVES));

/** 按小写键查表（正则不分大小写，官方改了大小写也认得出） */
const lowerKeys = (t: Record<string, Region>) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k.toLowerCase(), v]));
const BY_NAME: Record<string, Region> = lowerKeys(SPELLINGS);
const BY_ADJ: Record<string, Region> = lowerKeys(ADJECTIVES);

/** Abroad：文本里的目的地名（In Cayman Islands），出现谁就是谁 */
const ANY_NAME = new RegExp(`\\b(${NAMES})\\b`, 'gi');
/** 在飞的目的地槽位：to <目的地名>（Traveling from X to Y / Traveling to Y / Returning to Torn from X） */
const TO_NAME = new RegExp(`\\bto\\s+(?:the\\s+)?(${NAMES})\\b`, 'i');
/** 在飞的出发地槽位：from <出发地名> */
const FROM_NAME = new RegExp(`\\bfrom\\s+(?:the\\s+)?(${NAMES})\\b`, 'gi');
/** 海外医院（官方写法）：In a/an <国名形容词> hospital */
const ADJECTIVE_HOSPITAL = new RegExp(`\\bin\\s+(?:(?:an?|the)\\s+)?(${ADJS})\\s+hospital\\b`, 'i');
/**
 * 海外医院（防御性句式，官方目前不这么写）：国名前必须是 in（Hospitalized in Mexico）、或后面紧跟
 * hospital（Mexico hospital）。details 的句式是「Hospitalized by <玩家名>」，攻击者恰好叫 Mexico 不算海外。
 */
const IN_COUNTRY = new RegExp(`\\bin\\s+(?:the\\s+)?(${NAMES})\\b`, 'i');
const COUNTRY_HOSPITAL = new RegExp(`\\b(${NAMES})\\s+hospital\\b`, 'i');
/**
 * 没写国名、只看得出「在海外」的住院句式 → 算海外但地区未知：
 * 「in a/an <任意词> hospital」（形容词表没收录的新写法也不会被误归城内；城内医院不带冠词，就是 In hospital for …）、
 * 「in hospital in」、abroad、overseas。
 */
const FOREIGN_HOSPITAL = /\bin\s+(?:an?|the)\s+[\w-]+(?:\s+[\w-]+)*\s+hospital\b|\bin\s+hospital\s+in\b|\babroad\b|\boverseas\b/i;

function find(table: Record<string, Region>, re: RegExp, text: string): Region | null {
  // 带 g 标志的正则会在多次 exec 间保留 lastIndex（FROM_NAME 就是 g 标志），
  // 不复位的话第二次调用会从上次位置往后找、直接漏匹配。每次查找都从头开始。
  re.lastIndex = 0;
  const m = re.exec(text);
  return m ? table[m[1].toLowerCase()] ?? null : null;
}

function allRegions(text: string): Region[] {
  return [...text.matchAll(ANY_NAME)].map((m) => BY_NAME[m[1].toLowerCase()]).filter((rg): rg is Region => rg != null);
}

/**
 * 在飞的目的地：文本描述的是这一趟行程，from 后面是出发地，to 后面才是目的地——
 * 「Traveling from Mexico to Torn」是在飞回城内，算 Torn，不能算进出发国墨西哥。
 */
function travelDestination(text: string): Region | null {
  const to = find(BY_NAME, TO_NAME, text);
  if (to) return to;
  // 认不出 to 槽位：把出发地剔掉，剩下的国名才可能是目的地
  const origins = new Set([...text.matchAll(FROM_NAME)].map((m) => BY_NAME[m[1].toLowerCase()]));
  const rest = allRegions(text).filter((rg) => !origins.has(rg));
  if (rest.length) return rest[rest.length - 1];
  return /\breturning\b/i.test(text) ? 'Torn' : null;   // 只写了返航没写目的地：回的是 Torn
}

/** 在飞的出发地（from 槽位）；非飞行 / 文本没写 → null */
export function travelOrigin(text: string): Region | null {
  return find(BY_NAME, FROM_NAME, text);
}

/**
 * 地区解析：目标「人在 / 正飞往 / 住院」所在的目的地。
 * - Traveling → to 后面的目的地名（from 后面的是出发地，不算）；没写目的地 → null（地区未知）
 * - Abroad → 文本里的目的地名；没出现 → null
 * - Hospital → 海外医院所在国（In a Mexican hospital）；只看出在海外、认不出国家 → null；其余 → Torn（城内医院）
 * - 其余状态（Okay / Jail / Fallen…）→ Torn
 */
export function regionOf(state: string, text = ''): Region | null {
  if (state === 'Traveling') return travelDestination(text);
  if (state === 'Abroad') return allRegions(text)[0] ?? null;
  if (state === 'Hospital') {
    return find(BY_ADJ, ADJECTIVE_HOSPITAL, text)
      ?? find(BY_NAME, IN_COUNTRY, text) ?? find(BY_NAME, COUNTRY_HOSPITAL, text)
      ?? (FOREIGN_HOSPITAL.test(text) ? null : 'Torn');
  }
  return 'Torn';
}

/** 解析输入 = 状态描述 + 详情拼接（两段一起扫） */
export function statusText(desc: unknown, details: unknown): string {
  return `${String(desc ?? '')} ${String(details ?? '')}`;
}

/** 地区显示名；null（海外但认不出国家）也有个名字，统计条与分组标题行直接用 */
export function regionName(region: Region | null): string {
  return region == null ? '认不出国家' : REGION_LABEL[region];
}

/** 地区筛选值里的「认不出国家」：只看 regionOf 认不出国名的那批（海外 / 在飞，文本里没有目的地） */
export const REGION_UNKNOWN = 'unknown';
/** 地区筛选值：某个目的地，或「认不出国家」；不限由调用方的 null 表达 */
export type RegionFilter = Region | typeof REGION_UNKNOWN;

/**
 * 地区桶 → 筛选值（null 也成一个可选项）：过滤与分布条的高亮 / 点选都用它比较，
 * 「认不出国家」于是和 12 个目的地一样能被单选，不用再在调用方各写一遍 null 的特判。
 */
export function regionKey(region: Region | null): RegionFilter {
  return region ?? REGION_UNKNOWN;
}
