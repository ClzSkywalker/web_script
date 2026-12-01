// 应用层用例：公司仪表盘 —— 跨域编排的唯一位置（DDD 应用服务 + 客户/供应商关系）
// 员工域与经营域互不 import：本文件各自取它们「已发布的读模型」（CompanyData / FinanceRecord[]），
// 在这里组装成视图模型；跨域口径翻译（防腐层）也归这里，比如把公司的仓库容量喂给经营域的库存预警。
// 依赖方向：app → 各业务域 → core/utils/ui；反向依赖由 eslint 边界规则禁止（eslint.config.mjs）。

import type { CompanyData } from '../employees';
import {
  buildInfo, buildKpis, buildStats, debuffEmployees, resolveStorageSpace, trainsWarning,
  type DashInfo, type DashKpis, type DashStats, type DebuffEmp, type TrainsWarn,
} from '../employees';
import {
  buildRows, resolveStockItems, stockWarnings, weekProfit, weekSparkline,
  type FinanceRecord, type FinanceRow, type SparkPoint, type StockSnapshot, type StockWarnResult, type WeekProfit,
} from '../finance';

/** 仪表盘视图模型：视图与子组件只依赖它，不必知道各数字来自哪个域 */
export interface DashboardView {
  rows: FinanceRow[];          // 经营记录（图表用）
  kpis: DashKpis;              // §3.1 KPI 8 卡
  info: DashInfo;              // §3.2 公司信息卡
  stats: DashStats;            // §3.3 统计概览
  trains: TrainsWarn;          // §3.4 A 训练频次预警（info.trains + kpis.rating）
  debuff: DebuffEmp[];         // §3.4 C Debuff 监控
  stockSnap: StockSnapshot;    // §4.3 库存数据源（日期/来源标注）
  stock: StockWarnResult;      // §3.4 B 库存预警（仓库容量取自公司 detailed）
  week: WeekProfit;            // §3.5 周收益
  spark: SparkPoint[];         // §3.5 7 天迷你趋势
}

/**
 * 仪表盘用例：公司快照（员工域）+ 经营记录（经营域）→ 视图模型。
 * company=null（首载/加载失败）时各指标按空数据退化，与改造前视图层 `?? null` 的兜底口径一致。
 */
export function buildDashboardView(
  company: CompanyData | null,
  records: FinanceRecord[],
  now: Date = new Date(),
): DashboardView {
  const profile = company?.profile ?? null;
  const detailed = company?.detailed ?? null;
  const employees = company?.employees ?? [];
  const rows = buildRows(records);
  const kpis = buildKpis(profile, detailed, employees);
  const info = buildInfo(profile, detailed, company?.typeId ?? 0);
  const stockSnap = resolveStockItems(records);
  return {
    rows,
    kpis,
    info,
    stats: buildStats(employees, Math.floor(now.getTime() / 1000), profile),
    trains: trainsWarning(info.trains, kpis.rating),
    debuff: debuffEmployees(employees),
    stockSnap,
    stock: stockWarnings(stockSnap.items, resolveStorageSpace(detailed)),
    week: weekProfit(rows, now),
    spark: weekSparkline(rows, now),
  };
}
