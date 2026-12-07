// 荣誉奖项域 · 翻译查询（纯函数层：查词典 → 正则模板 → 英文兜底，需求 §5.3 三层）
// 固定词条（类型/类别/稀有度/状态，§5.4）内建在此，不进词典快照。
// 模板句式与数字词映射参考社区汉化词典（Torn CN / g8hh）的公开口径重新实现，逐条见
// docs/reference/第三方脚本来源.md 登记（看过口径、自己写）。
import type { AwardsDict, AwardKind, ZhSource } from './types';

export interface ZhHit {
  zh: string;
  source: ZhSource;
}

/** 稀有度：官方枚举原文 → 中文 + 排序等级（1 最稀有 … 7 最普及，0 未知） */
export const RAR_ZH: Record<string, { zh: string; lv: number }> = {
  'Extremely Rare': { zh: '极其稀有', lv: 1 },
  'Very Rare': { zh: '非常稀有', lv: 2 },
  Rare: { zh: '稀有', lv: 3 },
  Limited: { zh: '有限', lv: 4 },
  Uncommon: { zh: '不常见', lv: 5 },
  Common: { zh: '常见', lv: 6 },
  'Very Common': { zh: '非常常见', lv: 7 },
};

export function rarityInfo(en: string): { zh: string; lv: number } {
  return RAR_ZH[en] ?? { zh: '未知', lv: 0 };
}

/** 官方类别 → 中文。注意两套枚举并存（F2 修正，见 model.ts DISPLAY_CATS 注释）：
 *  honor/medal 各自需同时覆盖「展示类别」（目录枚举）与「拉取类别」（user 端点枚举）。 */
export const CAT_ZH: Record<AwardKind, Record<string, string>> = {
  honor: {
    all: '全部', latest: '最新', attacking: '攻击', camo: '迷彩', weapons: '武器',
    education: '教育', crimes: '犯罪', drugs: '药物', jail: '监禁', hospital: '医疗',
    travel: '旅行', gym: '健身', level: '等级', competitions: '竞赛', money: '金钱',
    items: '物品', commitment: '承诺', casino: '赌场', missions: '任务', misc: '杂项',
    default: '其他',
  },
  medal: {
    all: '全部', latest: '最新', general: '常规', attacking: '攻击', crimes: '犯罪',
    commitment: '承诺', rank: '段位', level: '等级', networth: '净资产',
    // 目录枚举（展示用，来自 /v2/torn/medals）：combat/crime/miscellaneous
    combat: '攻击', crime: '犯罪', miscellaneous: '杂项',
  },
};

export function catZh(kind: AwardKind, cat: string): string {
  return CAT_ZH[kind][cat] ?? cat;
}

export const STATE_ZH: Record<string, string> = {
  unlocked: '已解锁',
  inprog: '解锁中',
  noprog: '未解锁 · 无进度',
};

/** 无进度卡片/详情的说明文案（需求 §6.2：不造数据，区分"没有进度"与"进度为 0"） */
export const NO_PROGRESS_CARD = '官方未提供该奖项的进度数据';
export function noProgressDetail(kind: AwardKind): string {
  const trackedNote = kind === 'honor' ? '（该荣誉官方不追踪进度）' : '';
  return `官方未提供该奖项的进度数据${trackedNote}；不代表无法获得——部分奖项由游戏内事件/剧情解锁。`;
}

// ── 英文数字词 → 数值（模板捕获组里的 "Fifty"/"1,000"/"Twenty Five" 统一转阿拉伯数字） ──
const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1_000_000,
};

/** "Twenty Five" → 25；"1,000" → 1000；无法解析返回 null */
export function numWordsToNumber(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/,/g, '');
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t));
  const words = t.split(/[\s-]+/).filter(Boolean);
  if (!words.length || words.some((w) => !(w in NUM_WORDS))) return null;
  // 简单累加语义（覆盖到 million 级足够：hundred/thousand/million 与前面系数相乘）
  let total = 0, current = 0;
  for (const w of words) {
    const v = NUM_WORDS[w] ?? 0;
    if (v === 100) current = (current || 1) * 100;
    else if (v === 1000 || v === 1_000_000) { total += (current || 1) * v; current = 0; }
    else current += v;
  }
  return total + current || null;
}

const fmtCapture = (raw: string): string => {
  const n = numWordsToNumber(raw);
  return n == null ? raw : n.toLocaleString('en-US');
};

/** Crimes 2.0 / v1 犯罪子类 → 中文（模板 "Commit (.+) (.+) offenses" 的第二捕获组） */
const CRIME_TYPE_ZH: Record<string, string> = {
  vandalism: '破坏', theft: '盗窃', counterfeiting: '伪造', fraud: '欺诈',
  'illicit service': '非法服务', 'illicit services': '非法服务', cybercrime: '网络犯罪',
  extortion: '敲诈', 'illegal production': '非法生产', disposal: '处理',
  'search for cash': '搜刮现金', burglary: '入室盗窃', stealing: '盗窃',
  pickpocketing: '扒窃', shoplifting: ' shoplifting', prostitution: '卖淫',
  graffiti: '涂鸦', slacking: '偷懒', 'drug dealing': '毒品交易',
  pickpocket: '扒窃', 'shop lifting': ' shoplifting',
};

/** 武器类 → 中文（模板 "Achieve (.+) finishing hits with (.+)"） */
const WEAPON_ZH: Record<string, string> = {
  rifles: '步枪', smgs: '冲锋枪', shotguns: '霰弹枪', pistols: '手枪',
  'clubbing weapons': '钝器', 'slashing weapons': '砍击武器', 'piercing weapons': '穿刺武器',
  'heavy artillery': '重炮', 'machine guns': '机枪', 'mechanical weapons': '机械武器',
  'temporary weapons': '临时武器', fists: '拳头', kick: '踢击', 'rifle': '步枪',
};

type Template = { re: RegExp; tpl: (caps: string[]) => string };

/** 达成条件句式模板（正则命中即出中文；捕获组统一经 fmtCapture 转数字）
 *  口径参考 Torn CN 词典动态句式模板（见文件头），未命中走英文兜底 */
const TEMPLATES: Template[] = [
  { re: /^Reach level\s+(.+)$/i, tpl: ([n]) => `达到 ${fmtCapture(n)} 级` },
  { re: /^Live in Torn for\s+(.+?)\s+years?$/i, tpl: ([n]) => `在 Torn 生活 ${fmtCapture(n)} 年` },
  { re: /^Win\s+(.+?)\s+attacks?$/i, tpl: ([n]) => `赢得 ${fmtCapture(n)} 次攻击` },
  { re: /^Successfully defend against\s+(.+?)\s+attacks?$/i, tpl: ([n]) => `成功防御 ${fmtCapture(n)} 次攻击` },
  { re: /^Commit (?:a total of )?\s*(.+?)\s+criminal offenses$/i, tpl: ([n]) => `总共犯下 ${fmtCapture(n)} 次犯罪行为` },
  { re: /^Commit\s+(.+?)\s+(.+?)\s+offenses$/i, tpl: ([n, kind]) => {
      const zh = CRIME_TYPE_ZH[kind.trim().toLowerCase()];
      return zh ? `犯下 ${fmtCapture(n)} 次${zh}行为` : '';
    } },
  { re: /^Bust\s+(.+?)\s+people from the Torn City jail$/i, tpl: ([n]) => `从 Torn 城监狱劫狱 ${fmtCapture(n)} 人` },
  { re: /^Use\s+(.+?)\s+medical items$/i, tpl: ([n]) => `使用 ${fmtCapture(n)} 个医疗物品` },
  { re: /^Travel abroad\s+(.+?)\s+times?$/i, tpl: ([n]) => `出国旅行 ${fmtCapture(n)} 次` },
  { re: /^Acquire a kill streak of\s+(.+)$/i, tpl: ([n]) => `获得 ${fmtCapture(n)} 连杀` },
  { re: /^Achieve\s+(.+?)\s+critical hits?$/i, tpl: ([n]) => `达成 ${fmtCapture(n)} 次暴击` },
  { re: /^Collect\s+(.+?)\s+bounties?$/i, tpl: ([n]) => `完成 ${fmtCapture(n)} 个悬赏` },
  { re: /^Earn\s+(.+?)\s+respect for your faction$/i, tpl: ([n]) => {
      const more = /\bor more\b/i.test(n) ? '以上' : '';
      return `为你的帮派赚取 ${fmtCapture(n.replace(/\s*or more\b/i, ''))} 点${more}面子`;
    } },
  { re: /^Fire\s+(.+?)\s+rounds?$/i, tpl: ([n]) => `射击 ${fmtCapture(n)} 发子弹` },
  { re: /^Find\s+(.+?)\s+items in the city$/i, tpl: ([n]) => `在城市中找到 ${fmtCapture(n)} 件物品` },
  { re: /^Serve\s+(.+?)\s+days in a single faction$/i, tpl: ([n]) => `在一个帮派服役 ${fmtCapture(n)} 天` },
  { re: /^Be a donator for\s+(.+?)\s+days?$/i, tpl: ([n]) => `成为捐赠者 ${fmtCapture(n)} 天` },
  { re: /^Train\s+(.+?)\s+times?$/i, tpl: ([n]) => `训练 ${fmtCapture(n)} 次` },
  { re: /^Successfully escape from\s+(.+?)\s+foes?$/i, tpl: ([n]) => `成功逃脱 ${fmtCapture(n)} 次` },
  { re: /^Have\s+(.+?)\s+enemies escape from you during an attack$/i, tpl: ([n]) => `在攻击中让 ${fmtCapture(n)} 个敌人逃脱` },
  { re: /^Gain\s+(.+?)\s+strength$/i, tpl: ([n]) => `获得 ${fmtCapture(n)} 点力量` },
  { re: /^Gain\s+(.+?)\s+speed$/i, tpl: ([n]) => `获得 ${fmtCapture(n)} 点速度` },
  { re: /^Gain\s+(.+?)\s+dexterity$/i, tpl: ([n]) => `获得 ${fmtCapture(n)} 点敏捷` },
  { re: /^Gain\s+(.+?)\s+defense$/i, tpl: ([n]) => `获得 ${fmtCapture(n)} 点防御` },
  { re: /^Attain\s+(.+?)\s+total stats$/i, tpl: ([n]) => `达到 ${fmtCapture(n)} 总属性` },
  { re: /^Achieve\s+(.+?)\s+finishing hits with\s+(.+)$/i, tpl: ([n, w]) => {
      const zh = WEAPON_ZH[w.trim().toLowerCase()];
      return zh ? `用${zh}达成 ${fmtCapture(n)} 次终结命中` : '';
    } },
  { re: /^Use\s+(.+?)\s+rounds of special ammunition$/i, tpl: ([n]) => `使用 ${fmtCapture(n)} 发特殊弹药` },
  { re: /^Have a recorded networth value of\s+(.+?)\s+for at least\s+(.+?)\s+days$/i,
    tpl: ([v, days]) => `至少 ${fmtCapture(days)} 天内记录的净资产达到 ${fmtCapture(v)}` },
  { re: /^Assist in\s+(.+?)\s+attacks?$/i, tpl: ([n]) => `在 ${fmtCapture(n)} 次攻击中助攻` },
  { re: /^Make\s+(.+?)\s+hits in a single chain$/i, tpl: ([n]) => `在一次连击中出手 ${fmtCapture(n)} 次` },
  { re: /^Participate in a\s+(.+?)\s+length chain$/i, tpl: ([n]) => `参与一个 ${fmtCapture(n)} 长度的连击` },
];

/** 模板层：英文条件 → 中文（未命中返回 null，调用方落英文兜底） */
export function applyTemplates(textEn: string): string | null {
  const text = textEn.replace(/\n+/g, ' ').trim();
  for (const t of TEMPLATES) {
    const m = t.re.exec(text);
    if (!m) continue;
    const out = t.tpl(m.slice(1));
    if (out) return out;
  }
  return null;
}

/** 名称查询：kind:id 复合键命中 → 英文兜底（名称不用模板：奖项名是专有名词，模板翻译不可靠）。
 *  键必须带 kind——荣誉与奖章是两套独立 id 空间（如 honor:8=Loan Shark、medal:8=Above Average 段位），
 *  纯 id 键会串名（2026-12-07 修复）。 */
export function lookupName(dict: AwardsDict, kind: AwardKind, id: number, nameEn: string): ZhHit {
  const hit = dict[`${kind}:${id}`];
  if (hit?.n) return { zh: hit.n, source: 'dict' };
  return { zh: nameEn, source: 'en' };
}

/** 条件查询：kind:id 复合键命中 → 模板命中 → 英文兜底（§5.3） */
export function lookupDesc(dict: AwardsDict, kind: AwardKind, id: number, descEn: string): ZhHit {
  const hit = dict[`${kind}:${id}`];
  if (hit?.d) return { zh: hit.d, source: 'dict' };
  const tpl = applyTemplates(descEn);
  if (tpl) return { zh: tpl, source: 'regex' };
  return { zh: descEn, source: 'en' };
}
