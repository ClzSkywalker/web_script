// 矿业公司（Mining Corporation, company_type=38）适配器 —— 纯数据
// 岗位数据来源：官方 Wiki《Mining Corporation》（torncity/extension/scripts/data/wiki-company.txt），运行时被 torn/companies API 覆盖
import type { CompanyAdapter, PositionDef, SpecialAbility } from './adapter';

type FallbackDef = Omit<PositionDef, 'name' | 'order'> & { name?: string; order?: number };
const pos = (
  primary: PositionDef['primary'], req: number,
  secondary: PositionDef['secondary'], req2: number,
  gain: Partial<Record<'MAN' | 'INT' | 'END', number>>, special: SpecialAbility | null,
): FallbackDef => ({ primary, req, secondary, req2, gain, special });

const mining: CompanyAdapter = {
  typeId: 38,
  name: 'Mining Corporation',
  nameCN: '矿业公司',

  // 容量阶梯（官方 Wiki：8 → 20 人）
  capacityLadder: [
    { employees: 8, cost: 0 },
    { employees: 10, cost: 450_000_000 },
    { employees: 12, cost: 900_000_000 },
    { employees: 14, cost: 1_350_000_000 },
    { employees: 16, cost: 1_800_000_000 },
    { employees: 18, cost: 2_250_000_000 },
    { employees: 20, cost: 2_700_000_000 },
  ],

  // 岗位兜底表
  positionsFallback: {
    'Sales Executive':    pos('INT', 83_000, 'END', 41_500, { INT: 66, END: 33 }, null),
    'Mill Operator':      pos('MAN', 75_000, 'END', 37_500, { MAN: 65, END: 33 }, null),
    'Production Foreman': pos('END', 79_000, 'MAN', 39_500, { END: 65, MAN: 33 }, null),
    'Mine Engineer':      pos('INT', 81_000, 'END', 40_500, { INT: 65, END: 33 }, null),
    'Electrician':        pos('END', 78_000, 'MAN', 39_000, { END: 65, MAN: 33 }, null),
    'Safety Inspector':   pos('INT', 95_000, 'MAN', 47_500, { INT: 67, MAN: 34 }, 'Cleaner'),
    'Site Manager':       pos('INT', 97_000, 'END', 48_750, { INT: 67, END: 34 }, 'Manager'),
    'Secretary':          pos('END', 78_000, 'INT', 39_000, { END: 65, INT: 33 }, 'Secretary'),
  },

  // 编制预设：按容量档。18 = 18/18 实测模板（verified），其余为推导值（derived）
  staffingPresets: {
    8:  { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 1, 'Sales Executive': 1, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 1 },
    10: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 1, 'Sales Executive': 2, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 2 },
    12: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 2, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 3 },
    14: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 3, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 4 },
    16: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 3, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 6 },
    18: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 3, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 8 },
    20: { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 4, 'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 9 },
  },
  presetVerified: [18],       // 有实测依据的容量档
  staffingDefaultCapacity: 18,

  // 岗位职责说明（hover 卡；职责源自 TornStats companies/38 原文，特效部分已按官方 Wiki/手册核实）
  positionNotes: {
    // 2026-12-05 订正：原写「盐为自动销售，矿业瓶颈在产能」，与本司经营数据相反——销售座属性效能只有 1 / 10 的那几天
    // 日销量腰斩、库存顶满 10,000。官方 Wiki 未给具名特效，但明确「属性越高，该岗位越有效（如获得更多客户）」，
    // 补丁记录也调整过 Sales Executive 的 power。相关性来自本司数据，因果未经官方确认。
    'Sales Executive':    '洽谈供盐订单，负责把产量变成收入（销售/客户驱动）。官方未给该岗位具名特效，但岗位产出随属性效能走：2026-12 本司销售座属性效能只有 1 / 10 时日销量腰斩、库存顶满——瓶颈不在产能（相关性，因果未经官方确认）',
    'Mill Operator':      '地上/地下铣磨设备的移动与操作，提取原料（产盐主力——社区编制冗员优先堆这里）',
    'Production Foreman': '规划监督地下开采、协调地上加工，兼顾团队状态（生产/组织支撑）',
    'Mine Engineer':      '保障采矿结构的稳定性与有效性（效率支撑）',
    'Electrician':        '落实 Mine Engineer 的方案，安装并监控电气系统（效率支撑）',
    'Safety Inspector':   '检查矿井完整性、氧气与毒气水平（⚑Cleaner 特效：提升公司环境值——环境不足最高扣 1/3 收入，效果随其效能缩放）',
    'Site Manager':       '排查机械故障、例行维护检修（⚑Manager 特效：为表现欠佳员工补足缺失效能，每位有效 Manager 补 25%，可叠加收益递减）',
    'Secretary':          '协助行政与明细报表（⚑Secretary 特效·官方原文：详细展示每个员工为公司赚取的利润；报表准确性随其效能提高，可雇多名交叉验证）',
  },

  product: { name: 'Salt (ton)', rrp: 7500 },
};

export default mining;
