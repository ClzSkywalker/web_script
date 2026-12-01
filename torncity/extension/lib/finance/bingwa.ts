// 冰蛙宝鉴历史导入（需求 docs/经营数据/需求文档.md §5.1）
// 来源：冰蛙宝鉴把每日记录存在 torn.com 页面 localStorage 的 `company-history-items` 键（滚动保留 31 天），
// 结构 { "YYYY-MM-DD": { Date, Income, Wages, Ad, Profit, Effectiveness, Produced, Sold, Stock, Price, Cost, RecordTime } }，
// 字段与本模块 11 列一一对应。导入由用户手动导出/粘贴完成（扩展不读 torn.com 页面，合规 §0）。
import { DB } from '../core/db';
import { type FinanceCols, type FinanceRecord } from './model';
import { numOr0 } from '../utils/num';

export interface BingwaParseResult {
  ok: Record<string, FinanceCols>;  // 日期 → 11 列数字
  invalid: number;
  invalidDates: string[];           // 最多记录前 5 个，供 UI 展示
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 解析用户粘贴的冰蛙导出 JSON（纯函数，Node 可测） */
export function parseBingwa(text: string): BingwaParseResult {
  const out: BingwaParseResult = { ok: {}, invalid: 0, invalidDates: [] };
  const fail = (label: string) => {
    out.invalid++;
    if (out.invalidDates.length < 5) out.invalidDates.push(label);
  };

  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    fail('(整段 JSON 解析失败)');
    return out;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    fail('(不是对象结构)');
    return out;
  }

  for (const [date, v] of Object.entries(obj as Record<string, unknown>)) {
    const row = v as Record<string, unknown> | null;
    if (!row || typeof row !== 'object' || Array.isArray(row) || !DATE_RE.test(date) || !('Income' in row)) {
      fail(date);
      continue;
    }
    out.ok[date] = {
      income: numOr0(row.Income),
      wages: numOr0(row.Wages),
      ad: numOr0(row.Ad),
      cost: numOr0(row.Cost),
      profit: numOr0(row.Profit),
      effectiveness: numOr0(row.Effectiveness),
      produced: numOr0(row.Produced),
      sold: numOr0(row.Sold),
      stock: numOr0(row.Stock),
      price: numOr0(row.Price),
    };
  }
  return out;
}

export interface BingwaImportResult {
  imported: number;         // 新增天数
  overwritten: number;      // 显式覆盖的冲突天数（overwrite=true 时）
  skipped: number;          // 冲突日（overwrite=false 保留扩展记录，需求 §5.1）
  invalid: number;
  invalidDates: string[];
}

/**
 * 校验并合并入库（I/O）。默认仅填充缺失日期（冲突保留扩展记录）；
 * overwrite=true 时用导入值替换冲突日——用于修正历史脏数据（如 v1.1 归属规则错位期间采集的行）。
 */
export async function importBingwa(text: string, overwrite = false): Promise<BingwaImportResult> {
  await DB.init();
  const p = parseBingwa(text);
  const res: BingwaImportResult = { imported: 0, overwritten: 0, skipped: 0, invalid: p.invalid, invalidDates: p.invalidDates };
  for (const [date, cols] of Object.entries(p.ok)) {
    const existing = await DB.get<FinanceRecord>('finance_daily', date);
    if (existing && !overwrite) {
      res.skipped++;
      continue;
    }
    await DB.put('finance_daily', { date, ts: Date.now(), source: 'bingwa', cols } satisfies FinanceRecord);
    if (existing) res.overwritten++;
    else res.imported++;
  }
  return res;
}
