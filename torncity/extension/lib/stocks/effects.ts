// 股票域 · 35 只股票的中文效果策划表 + 分红类型细分（纯数据 / 纯函数，无 IO）
// 来源：官方 /v2/torn/stocks 的 bonus.description（catalog/stocks.json 同源）、Torn Wiki · Stock Market、
//       docs/股票/调研报告.md §4.5。API 的 description 是简写（passive 多数没写数值），中文解释以本表为准；
//       数值只写官方/Wiki 明确给出的（TCP / TGP 的百分比 Wiki 未写 → 不编数字）。
import type { ParsedStockBonus } from '../catalog';
import type { ParsedBonus, StockKind } from './types';

export interface StockEffect {
  /** 一句话中文效果（列表 / 抽屉主文案） */
  cn: string;
  /** 补充说明（可选） */
  note?: string;
}

/** 35 只全覆盖（id → 中文效果） */
export const STOCK_EFFECTS: Record<number, StockEffect> = {
  1: { cn: '现金 $50,000,000 / 31 天' },
  2: { cn: '银行利息 +10%', note: '价值随银行存款与利率变，存款越多越值' },
  3: { cn: '高级防火墙', note: '被动加成（连续持股 7 天激活）' },
  4: { cn: '律师名片 ×1' },
  5: { cn: '现金 $12,000,000 / 31 天' },
  6: { cn: '现金 $4,000,000 / 31 天' },
  7: { cn: '医疗包 ×1' },
  8: { cn: '免费横幅广告' },
  9: { cn: '现金 $1,000,000 / 31 天' },
  10: { cn: '现金 $80,000,000 / 31 天' },
  11: { cn: '免费分类广告' },
  12: { cn: '现金 $25,000,000 / 31 天' },
  13: { cn: '公司销售加成', note: '具体幅度以游戏内为准（Wiki 未写数值）' },
  14: { cn: '病毒编码时间 −50%' },
  15: { cn: 'Feathery Hotel Coupon ×1' },
  16: { cn: 'Drug Pack ×1' },
  17: { cn: '彩票券 ×1' },
  18: { cn: 'Erotic DVD ×1' },
  19: { cn: '手雷箱 ×1' },
  20: { cn: '赛车技能 +10%' },
  21: { cn: '房屋升级 −10%' },
  22: { cn: '随机房产 ×1', note: '不在官方物品目录，需手填估值' },
  23: { cn: '公司广告加成', note: '具体幅度以游戏内为准（Wiki 未写数值）' },
  24: { cn: '六罐能量饮料 ×1' },
  25: { cn: '课程时间 −10%' },
  26: { cn: '免费教育课程' },
  27: { cn: '弹药包 ×1', note: '直接进弹药，不是物品（社区确认）；需手填估值' },
  28: { cn: '快乐 1000' },
  29: { cn: '能量 100' },
  30: { cn: '私人飞机', note: '免费飞行 + 更快航程 + 免疫侦探社延误' },
  31: { cn: '服装箱 ×1', note: '随机服装箱，不在官方物品目录；需手填估值' },
  32: { cn: '六罐酒 ×1' },
  33: { cn: '神经 50' },
  34: { cn: '任务奖励 +25%' },
  35: { cn: '点数 100' },
};

/** 需要手填估值的股票（官方物品目录里查不到对应物品） */
export const MANUAL_VALUE_STOCK_IDS: readonly number[] = [22, 27, 31];

export function effectOf(stockId: number): StockEffect | null {
  return STOCK_EFFECTS[stockId] ?? null;
}

/** 类型的中文标签（列表 / 表达式统一取这里） */
export function kindLabel(kind: StockKind): string {
  switch (kind) {
    case 'cash': return '现金';
    case 'item': return '物品';
    case 'points': return '点数';
    case 'energy': return '能量';
    case 'nerve': return '神经';
    case 'happy': return '快乐';
    default: return '被动加成';
  }
}

/**
 * 把 catalog 的四类解析再细分：bonus 里识别 `N energy` / `N nerve` / `N happiness` → 对应 kind；其余 → perk。
 * 注意：catalog.parseStockBonus 的 `kind` 取值维持原样（经济收益依赖），股票域用本函数产出 §2 的 ParsedBonus.kind。
 */
export function classifyKind(b: ParsedStockBonus): ParsedBonus {
  if (b.kind === 'cash' || b.kind === 'item' || b.kind === 'points') {
    return { kind: b.kind, amount: b.amount, itemName: b.itemName, qty: b.qty, raw: b.raw };
  }
  const m = /^(\d+)\s+(energy|nerve|happiness)$/i.exec(b.raw);
  if (m) {
    const amount = Number(m[1]);
    const word = m[2].toLowerCase();
    const kind: StockKind = word === 'energy' ? 'energy' : word === 'nerve' ? 'nerve' : 'happy';
    return { kind, amount, raw: b.raw };
  }
  return { kind: 'perk', amount: 0, raw: b.raw };
}
