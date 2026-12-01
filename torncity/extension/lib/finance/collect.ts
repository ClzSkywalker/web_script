// 经营数据采集 I/O（需求 docs/经营数据/需求文档.md §3/§4）
// 1 次 v1 请求（profile,employees,stock,detailed,news，与冰蛙宝鉴同款组合）→ 闸门 → 原始字段入库。
// 三通道共用：background 闹钟/启动补采（无 DOM 环境可用）与页面手动采集；toast 反馈由 store 层负责。
import { API } from '../core/api';
import { DB } from '../core/db';
import { collectGate, type FinanceRaw, type FinanceRecord, type StockItemRaw } from './model';
import { numOr0 } from '../utils/num';

export interface CollectResult {
  status: 'collected' | 'exists' | 'gate-blocked' | 'error';
  date: string | null;
  message: string;
}

type AnyObj = Record<string, any>;

/** 从 v1 混合响应构造原始字段（纯函数，可单测；字段名经 F1 实测确认，需求 §12；宽容数值化防缺省） */
export function buildRaw(j: AnyObj): FinanceRaw {
  const c = j.company || {};
  const det = j.company_detailed || {};
  const emps = j.company_employees || {};
  const st = j.company_stock || {};

  const stockItems: StockItemRaw[] = Object.entries(st).map(([name, s]) => {
    const it = (s || {}) as AnyObj;
    return {
      name,
      cost: numOr0(it.cost),
      rrp: numOr0(it.rrp),
      price: numOr0(it.price),
      inStock: numOr0(it.in_stock),
      onOrder: numOr0(it.on_order),
      soldAmount: numOr0(it.sold_amount),
      soldWorth: numOr0(it.sold_worth),
    };
  });

  let wages = 0, eff = 0, hired = 0;
  for (const e of Object.values(emps)) {
    const emp = (e || {}) as AnyObj;
    hired++;
    wages += numOr0(emp.wage);
    eff += numOr0((emp.effectiveness || {})?.total);
  }

  return {
    dailyIncome: numOr0(c.daily_income),
    advertisingBudget: numOr0(det.advertising_budget),
    wagesSum: wages,
    effectivenessSum: eff,
    customers: numOr0(c.daily_customers),
    employeesHired: hired,
    stockItems,
  };
}

/** news 对象 → 闸门输入（纯函数，可单测；text 保留原文，闸门内部剥标签识别日报） */
export function newsItems(j: AnyObj): { text: string; ts: number }[] {
  const news = j.news || {};
  return Object.values(news).map((n) => {
    const it = (n || {}) as AnyObj;
    return { text: String(it.news ?? ''), ts: numOr0(it.timestamp) };
  });
}

/**
 * 采集一次（先到先得；闸门拦截结算前/重复/过期采集，需求 §4）。
 * 失败不抛异常（返回 error 状态），供闹钟通道静默、页面通道提示。
 */
export async function collectFinance(): Promise<CollectResult> {
  try {
    await DB.init();
    const j = await API.company('profile,employees,stock,detailed,news');

    const existing = await DB.getAll<FinanceRecord>('finance_daily');
    const gate = collectGate(newsItems(j), Date.now(), existing.map((r) => r.date));
    if (!gate.ok || !gate.date) {
      const msg = gate.reason === 'exists'
        ? `${gate.date} 已有记录（每日至多一条，先到先得）`
        : gate.reason === 'stale'
          ? '最新日报不在可采集窗口内（日报生成后约 26 小时内有效）'
          : '公司新闻中未见日报条目，今日尚未结算（约 18:03 TCT 后可采集）';
      return {
        status: gate.reason === 'exists' ? 'exists' : 'gate-blocked',
        date: gate.date,
        message: msg,
      };
    }

    const raw = buildRaw(j);
    const dup = await DB.get<FinanceRecord>('finance_daily', gate.date); // 并发通道兜底再查一次
    if (dup) return { status: 'exists', date: gate.date, message: `${gate.date} 已有记录` };

    await DB.put('finance_daily', { date: gate.date, ts: Date.now(), source: 'collect', raw });
    return { status: 'collected', date: gate.date, message: `${gate.date} 经营数据已采集` };
  } catch (e) {
    return { status: 'error', date: null, message: (e as Error)?.message || '采集失败' };
  }
}
