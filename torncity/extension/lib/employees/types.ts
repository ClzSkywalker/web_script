// 员工域类型（lib/employees 层内部契约）
import type { CompanyAdapter, PositionDef } from './company/adapter';
import type { EmployeeDiff } from './snapshot';
import type { Stats } from './effectiveness';
import type { XanRec } from './xan';
import type { TableCol } from '../ui/tableShell';

/** v1 company_employees 原始员工（本应用消费到的字段） */
export interface RawEmployee {
  id: number;
  name?: string;
  position?: string | null;
  manual_labor?: number;
  intelligence?: number;
  endurance?: number;
  days_in_company?: number;
  wage?: number;
  last_action?: { timestamp?: number; relative?: string } | null;
  status?: { state?: string; description?: string } | null;
  effectiveness?: Record<string, unknown> | null;
  [k: string]: unknown;
}

/** 一次 v1 请求拉全的公司数据（+ 可选 v2 补容量） */
export interface CompanyData {
  profile: Record<string, any>;
  detailed: Record<string, any>;
  employees: RawEmployee[];
  news: Record<string, { news?: string; timestamp?: number } | undefined>;
  typeId: number;
  fetchedAt: number;
}

/** 岗位定义包：归一化 map + 适配器（岗位一律平等，不含任何「谁不许动」的集合） */
export interface PosBundle {
  map: Record<string, PositionDef>;
  adapter: CompanyAdapter | null;
}

export interface StaffingInfo {
  targets: Record<string, number>;
  source: 'custom' | 'preset' | 'preset-default';
  capacity: number | null;
  key: string;
}

/** 员工展示行（makeRow 产物；列渲染/排序/CSV 的统一数据源） */
export interface EmpRow {
  id: number;
  name: string;
  position: string;
  posOrder: number;
  posNote: string;
  special: string | null;
  stats: Stats;
  p: PositionDef | null;
  ratio: number | null;
  pred: number | null;
  cf: number | null;
  comp: Record<string, unknown>;
  wsEff: number;
  settled: number;
  book: number;
  merits: number;
  dirEdu: number;
  mgmt: number;
  wrongGender: number;
  addiction: number;
  inactivity: number;
  total: number;
  days: number;
  /** Recruit 期（入职 < 72h）：不能训练、不能用特效；调岗照常参与 */
  recruit: boolean;
  wage: number;
  /** 效能/百万日薪 */
  epm: number | null;
  lastTs: number;
  lastSec: number;
  lastRel: string;
  state: string;
  stateDesc: string;
  riskScore: number;
  riskBits: string[];
  riskLevel: '高' | '中' | '低';
  trainTs: number;
  trainRel: string;
  /** 红旗：药瘾 ≤-10 / 不活跃惩罚为负 / 风险=高 / 拟合 <100% */
  redFlag: boolean;
}

/** 列渲染上下文（把旧代码对页面态 S 的闭包显式化） */
export interface CellCtx {
  xan: Map<number, XanRec>;
  xanLoading: boolean;
  xanRed: number;
  xanYellow: number;
  yEmp: Map<number, RawEmployee> | null;
  diffOn: boolean;
  /** 公司全体员工的效薪比均值（无有效样本时 undefined），效薪比列着色参照 */
  avgEpm?: number;
}

/** 员工表列定义：定宽 + 排序访问器 + HTML 渲染（DataTable.vue 以 v-html 呈现，转义纪律同旧版） */
export type EmpColumn = TableCol & {
  sort?: (row: EmpRow, ctx: CellCtx) => unknown;
  render: (row: EmpRow, ctx: CellCtx) => string;
};

/**
 * 跨天前后对比卡的数据（原「昨日对比」）：diff 本体 = 跨天前 → 跨天后；
 * 跨天前 = 上一天最后一次加载，跨天后 = 当天首次加载（冻结）。时刻均为 ms。日界 = Torn 日 UTC 00:00。
 */
export type YesterdayDiff = EmployeeDiff & {
  /** 跨天前快照所属 Torn 日 */
  date: string;
  /** 跨天前快照时刻（旧快照缺 ts 时 = 该 Torn 日结束前一刻） */
  beforeTs: number | null;
  /** 跨天后快照时刻（无冻结快照时 = 当前数据抓取时刻） */
  afterTs: number | null;
  /** 跨天前 → 跨天后 跨过的日界次数（1 = 正好一个 Torn 日） */
  settleCount: number;
  /** 其中最近一次日界的时刻 */
  settledAt: number | null;
  /** 跨天后 → 现在；无可见变化时为 null */
  live: EmployeeDiff | null;
};
