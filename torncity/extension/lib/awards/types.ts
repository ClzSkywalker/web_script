// 荣誉奖项域 · 类型定义（docs/荣誉奖项/技术文档.md §4.1）
// 数据口径依据需求文档 §2.2/§2.3/§3.3：user 端逐类别响应（状态/时间/进度，权威）∪
// 打包目录（稀有度/流通量/描述）∪ 翻译词典（中文）→ AwardView。

export type AwardKind = 'honor' | 'medal';

/** user 端 cat=all 清单行（需求 §2.2：只有 id + timestamp，解锁时间的唯一来源） */
export interface RawRosterEntry {
  id: number;
  ts: number;
}

/** user 端逐类别 detailed 响应归一化。honor 有 is_tracked；medal 无该字段（恒 null） */
export interface AwardDetail {
  id: number;
  unlocked: boolean;
  ts: number | null;
  tracked: boolean | null;
  prog: { current: number; target: number } | null;
}

/** 打包目录条目（public/data/awards/*.json，D7：构建期快照随扩展分发，运行时零请求） */
export interface CatalogEntry {
  id: number;
  name: string;
  desc: string;
  cat: string;
  /** 官方枚举原文（Extremely Rare…Very Common/Unknown；经 translate.RAR_ZH 映射中文与排序等级） */
  rarity: string;
  /** 全服解锁人数；type.id=1 的默认荣誉条无此字段 */
  circ: number | null;
  /** 荣誉当前佩戴人数（仅 honor 有值） */
  equipped: number | null;
  /** 犯罪口径（仅犯罪类："v1" | "v2"） */
  crimesV: 'v1' | 'v2' | null;
}

export interface CatalogFile {
  v: number;
  generatedAt: string;
  items: CatalogEntry[];
}

/** 词典条目（public/data/awards/zh.json，D4：id 主键，构建期人工校对落库） */
export interface DictEntry {
  n: string;        // 中文名
  d?: string;       // 中文达成条件
  s: string;        // 来源（torn-cn / g8hh / manual），校对与溯源用
}
export type AwardsDict = Record<string, DictEntry>;

/** 三态（需求 §6.1 分组：已解锁 / 解锁中 / 未解锁·无进度） */
export type AwardState = 'unlocked' | 'inprog' | 'noprog';

/** 翻译来源（覆盖率统计与展示回退用） */
export type ZhSource = 'dict' | 'regex' | 'en';

/** 合并后的视图模型（需求 §3.3 合并口径） */
export interface AwardView {
  id: number;
  kind: AwardKind;
  cat: string;
  nameZh: string;
  nameEn: string;
  nameSource: ZhSource;
  descZh: string;
  descEn: string;
  descSource: ZhSource;
  /** 1=极其稀有 … 7=非常常见，0=未知（组内排序用） */
  rarityLv: number;
  rarityZh: string;
  circ: number | null;
  equipped: number | null;
  crimesV: string | null;
  state: AwardState;
  ts: number | null;
  prog: { current: number; target: number } | null;
  /** 0-100 取整；settled 时恒为 100 */
  pct: number | null;
  /** current ≥ target 但未解锁：官方结算延迟边界（需求 §7.3） */
  settled: boolean;
}

/** 页面筛选（状态/稀有度多选 + 搜索词；类别不在筛选里——它是按钮条导航，见需求 D8） */
export interface AwardFilters {
  states: Set<AwardState>;
  rarities: Set<number>;
  q: string;
}

/** 类别区块（「全部」视图纵向排列；单类别视图只有一块） */
export interface CategoryBlock {
  cat: string;
  catZh: string;
  /** 目录中该类别总条数（标题行 n/m 的分母） */
  total: number;
  /** 已解锁数 */
  unlocked: number;
  groups: { state: AwardState; items: AwardView[] }[];
}
