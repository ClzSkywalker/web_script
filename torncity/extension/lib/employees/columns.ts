// 26 列定义 + 表头释义 + 单元格渲染（自旧 employees.js COLS 移植；行为逐行等价）
// 变更：render/sort 由 (row) 闭包页面态 S 改为 (row, ctx) 显式上下文（CellCtx），供 DataTable.vue 以 v-html 呈现。
// 所有插值均经 esc/kfmt/fmtInt 转义（与旧版同一 XSS 纪律）。
import { esc, fmtInt, fmtMoney, kfmt, fmtTimeSecMs, fmtClockAuto } from '../utils/format';
import type { EmpColumn } from './types';
import type { XanRec } from './xan';
import type { CellCtx, EmpRow } from './types';
import { STAT_TITLES } from './rows';

export const PAGE_SIZE = 25;
export const DELTA_KEYS = new Set(['man', 'int', 'end', 'total', 'wage']);

/** 红旗规则（勾选框 ? 与底部图例共用） */
export const RED_FLAG_TIP = '带红旗 = 满足任一条：① 参（拟合度）&lt;100%，属性不满足当前岗位需求 ② 药瘾分量 ≤-10（Xan 等成瘾扣分） ③ 效能「不活跃」惩罚为负 ④ 风险等级=高（岗位天数&lt;10 +1、≥2天未登录 +2 / ≥1天 +1、不活跃惩罚 +1，累计 ≥3 分）';

/** MAN/INT/END 单元格：显示「我的属性/岗位需求」（与详情页口径一致），按 1.2× 需求比着色 */
export function statCell(row: EmpRow, stat: 'MAN' | 'INT' | 'END'): string {
  const p = row.p;
  const v = row.stats[stat] ?? 0;
  if (!p) return fmtInt(v);
  const req = p.primary === stat ? p.req : p.secondary === stat ? p.req2 : 0;
  const ratio = req ? (1.2 * v) / req : 0;
  const cls = !req ? '' : ratio < 1 ? 'c-red' : ratio < 2 ? 'c-yellow' : 'c-green';
  const txt = req ? `${kfmt(v)}/${kfmt(req)}` : fmtInt(v);
  const reqText = req ? `，分母 = 岗位需求 ${fmtInt(req)}` : '，本岗位无此属性需求';
  return `<span class="${cls}" title="${STAT_TITLES[stat]}：分子 = 我的属性 ${fmtInt(v)}${reqText}（按 1.2× 需求比着色）">${txt}</span>`;
}

/** Xan/日 单元格：>红阈值 红、>黄阈值 黄、其余绿（需求 §7） */
export function renderXanCell(rec: XanRec | undefined | null, ctx: CellCtx): string {
  if (!rec) {
    return ctx.xanLoading
      ? '<span class="dim" title="Xan 数据后台补拉中：每人 1 次 API 请求，1000ms 串行">⏳</span>'
      : '<span class="dim" title="暂无 Xan 数据">—</span>';
  }
  if (rec.perDay == null) return '<span class="dim" title="账号天数缺失，无法计算日均">—</span>';
  const d = rec.perDay;
  const cls = d > ctx.xanRed ? 'c-red' : d > ctx.xanYellow ? 'c-yellow' : 'c-green';
  const cached = fmtTimeSecMs(rec.ts);
  return `<span class="${cls}" title="累计 ${fmtInt(rec.xantaken)} 颗 / 账号 ${fmtInt(rec.age)} 天 = ${d.toFixed(2)} 颗/日（缓存于 ${cached}，每日自动刷新）">${d.toFixed(2)}</span>`;
}

/** 跨天前差值小字：绿 + / 红 − / ±0 灰；跨天前快照无此人显示 —（§8.8） */
export function renderDelta(r: EmpRow, key: string, ctx: CellCtx): string {
  const y = ctx.yEmp?.get(r.id);
  if (!y) return '<span class="y-delta" title="跨天前快照中无此人（跨天后才入职）">—</span>';
  const yv = key === 'man' ? Number(y.manual_labor) || 0
    : key === 'int' ? Number(y.intelligence) || 0
    : key === 'end' ? Number(y.endurance) || 0
    : key === 'total' ? Number(y.effectiveness?.total) || 0
    : Number(y.wage) || 0;
  const cur = (key === 'man' ? r.stats.MAN : key === 'int' ? r.stats.INT : key === 'end' ? r.stats.END
    : key === 'total' ? r.total : r.wage) ?? 0;
  const d = cur - yv;
  if (!d) return '<span class="y-delta dim">±0</span>';
  const abs = Math.abs(d);
  const txt = abs >= 10000 ? kfmt(abs) : fmtInt(abs);
  return `<span class="y-delta ${d > 0 ? 'c-green' : 'c-red'}" title="跨天前 ${fmtInt(yv)} → 现在 ${fmtInt(cur)}">${d > 0 ? '+' : '−'}${txt}</span>`;
}

/* ── 表头字段释义（? 标识，需求 §5.1）：统一「含义 / 用途」两段式，\n 在悬停提示中换行 ── */
export const COL_TIPS: Record<string, string> = {
  position: '含义：员工当前所在的岗位。⚑ = 特效岗位（岗位自带特殊效果，如 Manager / Cleaner / Secretary）\n用途：看人员结构是否合理；悬停岗位名可看职责与特效说明；配合岗位下拉筛选与编制编辑使用。分配算法按编制结构重排，特效岗同样是编制的一部分',
  days: '含义：员工在司天数；入职不足 72h 为 Recruit 期（标「新」）\n用途：Recruit 期只锁训练与 Job Specials——不能被训练、不能用特效，但**调岗照常参与**（官方未限制换岗，也不扣效能）。安定（Settled In）是另一回事：每在司满 24h +1、上限 10，按「在公司多久」算，换岗不重置',
  man: '含义：手工劳动（Manual Labor）工作属性。单元格显示「我的属性/岗位需求」，分子=我的，分母=需求\n用途：按 1.2× 需求比判断属性达标情况（不足 红 / ≥1.2× 黄 / ≥2× 绿）；属性不足会压低「属」并让「参」<100%（计红旗）→ 该训练或换岗',
  int: '含义：智力（Intelligence）工作属性。单元格显示「我的属性/岗位需求」，分子=我的，分母=需求\n用途：按 1.2× 需求比判断属性达标情况（不足 红 / ≥1.2× 黄 / ≥2× 绿）；属性不足会压低「属」并让「参」<100% → 该训练或换岗',
  end: '含义：耐力（Endurance）工作属性。单元格显示「我的属性/岗位需求」，分子=我的，分母=需求\n用途：按 1.2× 需求比判断属性达标情况（不足 红 / ≥1.2× 黄 / ≥2× 绿）；属性不足会压低「属」并让「参」<100% → 该训练或换岗',
  wsEff: '含义：官方效能的工作属性分量 = 主属性效能 + 副属性效能（各 0~45，恰好达标 = 90）。公式 FLOOR(45×stat/req) + MAX(0, 5×log2(stat/req))\n用途：属性侧的实际贡献——与「估」对比看成长空间（即「潜力」列）；训练能直接提升它',
  pred: '含义：预测属效（冰蛙「估」公式）——按 BUS2110 教育把属性按 1.2× 计算出的可达工作属性效能\n用途：与「属」相减 = 「潜力」列；潜力 >0 说明教育/加成还有成长空间，≤0 说明已吃满',
  last: '含义：最后登录距今（悬停看具体时间）\n用途：≥1 天 黄、≥2 天 红（计入离职风险分）；长期未登录的员工流失风险高，提前沟通或储备替补',
  name: '含义：玩家名（冻结列：横向滚动时保持可见）\n用途：点名字打开 Torn 档案页；点行内其余位置展开该员工的效能分解与最优岗位建议',
  settled: '含义：安定分量（0~10）——每在司满 24h +1，10 天拿满；口径是「在公司多久」，换岗不重置、不掉分\n用途：未满计入风险分；老员工的安定是隐性资产（只有离职重进才清零），轻易别开除高安定员工',
  merits: '含义：Merit 分量——公司升级「Employee Effectiveness」每级为全员 +1 效能\n用途：全公司统一的增益，人人相同；偏低（≤2 红 / ≤4 黄）说明公司升级没跟上，这是最便宜的效能提升手段',
  dirEdu: '含义：Director 教育分量——董事已完成的公司教育课程加成（如 BUS2110 让属性按 1.2× 计）\n用途：检查董事教育是否吃满；「潜力」>0 往往就是教育未生效——该课程毕业直接全员受益',
  mgmt: '含义：管理分量——Site Manager（⚑Manager 特效）为表现欠佳员工补足缺失效能，每位有效 Manager 补 25%（多个可叠加，收益递减；官方原文 Increases the effectiveness of underperforming employees）\n用途：>0 = 该员工正在吃补效；全员属性达标时 ≈0；普遍欠达标时上 Site Manager 划算',
  addiction: '含义：毒瘾分量（负值扣分）——Xan 等药品成瘾所致\n用途：≤-10 计入红旗；配合「Xan/日」列监控用量，持续恶化找员工沟通（清瘾）或考虑换人',
  inactivity: '含义：不活跃分量（负值扣分）——连续不活跃累积，回归后 10 天内归零\n用途：为负计入红旗；配合「登」列判断员工是否在流失，是留人预警信号',
  total: '含义：总效能 = 属+安+点+课+理+书+性+药+离 全部分量之和（官方 API total）——该员工当前对公司的实际效能贡献\n用途：开除/加薪/换岗的核心指标；已包含 Manager 补效（记在受益员工自己头上）；与「薪」相除即效薪比',
  wage: '含义：当前日薪——公司支付的人力成本\n用途：单独看没有好坏，与「总」相除得效薪比；加薪前先看性价比，涨薪应该涨给效薪比高的人',
  fit: '含义：综合拟合度「参」= 0.67×主属性拟合 + 0.33×副属性拟合（超出需求部分按半价计权），100% = 恰好达标\n用途：判断员工是否适合当前岗位（<100% 红=属性不足，<150% 黄）——注意它不是效能，看贡献请用「总」',
  book: '含义：读书分量——员工在读书籍的 perk 加成（如 BNTB 读满 31 天生效）\n用途：鼓励员工读书可白拿效能；为 0 无需处理，属于员工个人选择',
  gender: '含义：性别不匹配惩罚（负值）——部分岗位限定性别\n用途：为负说明人岗错配，调岗或换人可消除该项扣分',
  state: '含义：玩家当前状态：Okay 正常 · Abroad 出国 · Traveling 旅行 · Hospital 住院 · Jail 监狱\n用途：Hospital/Jail 期间无法正常工作与训练；长期 Abroad 的员工等于半流失，结合「登」考虑处理',
  xan: '含义：日均 Xan 用量 = 累计服用颗数 ÷ 账号天数（每人 1 次 API 请求，1000ms 串行，每日自动刷新）\n用途：药瘾预警：红 >2 · 黄 >1（设置页可调阈值）——与「药」分量联动，用量高早晚会拖垮效能',
  gap: '含义：潜力 = 预测属效（属性按 BUS2110 计 1.2×）− 当前实际属效；只看属性侧，与「点/安/书」无关\n用途：>0 = 教育加成吃满后还能再涨 X 点属效；≤0 = 已吃满/已封顶（常见于属性远超需求的资深员工）',
  epm: '含义：效薪比 = 总效能 ÷ 百万日薪——每百万日薪换到的效能\n用途：数值越高性价比越好：绿 ≥ 公司均值 / 黄 <均值 / 红 <80% 均值（明显偏贵）——开除与加薪决策的主要参考',
  risk: '含义：离职风险分 = 岗位天数<10 +1；≥1 天未登录 +1 / ≥2 天 +2；不活跃惩罚 +1\n用途：≥3 高 / ≥1 中（悬停看明细）；高风险员工是流失候选——提前沟通挽留或开始物色替补',
  train: '含义：上次训练距今（解析公司新闻中的训练记录；每次训练 +50 主属性 / +25 副属性）\n用途：长时间未训练 = 成长停滞，「属性不足」的员工应保持训练节奏；—表示近期无训练记录',
};

/* ── 26 列定义 ──
   布局契约：每列必须声明定宽 w(px)（table-layout:fixed 下列宽恒定，窗口缩放→容器横滚而非重分配；
   超宽内容由 td 的 ellipsis 兜底）。新增列时同步给出 w。
   移动档契约（规范 §6）：每列声明 m（stay=主行 / popin=下沉标签值对 / hide=手机隐藏）——
   stay 只留 4 个决策列（岗位/名字/总/风险），popin 是「点开能看」的常用读数，hide 必须在行详情可找回
   （效能分解/岗位拟合/预测卡覆盖全部 hide 列）。新增列时同步给 m。 */
export const COLS: EmpColumn[] = [
  { key: 'position', label: '岗位', w: 140, group: 'basic', m: 'stay', sort: (r) => r.posOrder, render: (r) => {
    const flagTitle = '⚑ 特效岗：该岗位自带特殊效果（如 Site Manager 的 Manager 特效为全员补效、Secretary 的 Secretary 特效）；没有哪一类岗位被锁定，名额一律按头部共识分';
    const flag = r.special ? `<span class="flag" title="${flagTitle}">⚑</span> ` : '';
    const title = [r.posNote, r.special ? `特效: ${r.special}` : ''].filter(Boolean).join('\n');
    return `${flag}<span title="${esc(title)}">${esc(r.position)}</span>`;
  } },
  { key: 'days', label: '天', w: 60, group: 'basic', cls: 'num', m: 'popin', sort: (r) => r.days, render: (r) =>
    `<span title="${r.recruit ? 'Recruit 期（入职不足 72h）：不能被训练、不能用特效；调岗照常参与' : '在司天数'}">${r.days}${r.recruit ? ' <span class="c-blue" title="Recruit 期">新</span>' : ''}</span>` },
  { key: 'man', label: 'MAN', w: 100, group: 'ws', cls: 'num', m: 'popin', sort: (r) => r.stats.MAN, render: (r) => statCell(r, 'MAN') },
  { key: 'int', label: 'INT', w: 100, group: 'ws', cls: 'num', m: 'popin', sort: (r) => r.stats.INT, render: (r) => statCell(r, 'INT') },
  { key: 'end', label: 'END', w: 100, group: 'ws', cls: 'num', m: 'popin', sort: (r) => r.stats.END, render: (r) => statCell(r, 'END') },
  { key: 'wsEff', label: '属', w: 60, group: 'eff', cls: 'num', m: 'popin', sort: (r) => r.wsEff, render: (r) =>
    `<span title="当前岗位工作属性贡献的效能（恰好达标=90）">${fmtInt(r.wsEff)}</span>` },
  { key: 'pred', label: '估', w: 64, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.pred ?? -1, render: (r) =>
    `<span title="预测效能（按 BUS2110 +20% 估算）；与“属”的差值即成长空间">${r.pred == null ? '—' : fmtInt(r.pred)}</span>` },
  { key: 'last', label: '登', w: 52, group: 'act', m: 'popin', sort: (r) => r.lastSec, render: (r) => {
    const cls = r.lastSec >= 172800 ? 'c-red' : r.lastSec >= 86400 ? 'c-yellow' : '';
    return `<span class="${cls}" title="${r.lastTs ? fmtClockAuto(r.lastTs) : '未知'}">${esc(r.lastRel)}</span>`;
  } },
  { key: 'name', label: '名字', w: 120, group: 'basic', sticky: true, m: 'stay', sort: (r) => r.name, render: (r) =>
    `<a class="user-link" href="https://www.torn.com/profiles.php?XID=${r.id}" target="_blank" rel="noopener">${esc(r.name)}</a>` },
  { key: 'settled', label: '安', w: 44, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.settled, render: (r) =>
    `<span title="安定值：每在司满 24h +1，上限 10">${r.settled}</span>` },
  { key: 'merits', label: '点', w: 44, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.merits, render: (r) => {
    const cls = r.merits <= 2 ? 'c-red' : r.merits <= 4 ? 'c-yellow' : '';
    return `<span class="${cls}" title="公司 Merit「Employee Effectiveness」每点 +1 效能">${r.merits}</span>`;
  } },
  { key: 'dirEdu', label: '课', w: 44, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.dirEdu, render: (r) =>
    `<span title="Director 教育加成（BUS2110 +20% 等）">${r.dirEdu}</span>` },
  { key: 'mgmt', label: '理', w: 44, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.mgmt, render: (r) =>
    `<span title="Management 分量：Site Manager（⚑Manager 特效）为表现欠佳员工补足缺失效能——每位有效 Manager 补 25%（多个可叠加，收益递减）；员工属性已达标时收益≈0">${r.mgmt}</span>` },
  { key: 'addiction', label: '药', w: 48, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.addiction, render: (r) => {
    const cls = r.addiction <= -10 ? 'c-red' : r.addiction <= -5 ? 'c-yellow' : (r.addiction < 0 ? 'c-yellow' : '');
    return `<span class="${cls}" title="毒瘾惩罚（负值）">${r.addiction || 0}</span>`;
  } },
  { key: 'inactivity', label: '离', w: 48, group: 'eff', cls: 'num', m: 'hide', sort: (r) => r.inactivity, render: (r) => {
    const cls = r.inactivity < 0 ? 'c-red' : '';
    return `<span class="${cls}" title="不活跃惩罚（负值，连续不活跃 10 天内降到 0）">${r.inactivity || 0}</span>`;
  } },
  { key: 'total', label: '总', w: 64, group: 'eff', cls: 'num', m: 'stay', sort: (r) => r.total, render: (r) =>
    `<b title="总效能 = 各分量之和">${fmtInt(r.total)}</b>` },
  { key: 'wage', label: '薪', w: 88, group: 'act', cls: 'num', m: 'popin', sort: (r) => r.wage, render: (r) => fmtMoney(r.wage) },
  { key: 'fit', label: '参', w: 60, group: 'act', cls: 'num', m: 'popin', sort: (r) => r.cf ?? -1, render: (r) => {
    if (r.cf == null) return '—';
    const pct = (r.cf * 100).toFixed(0);
    const cls = r.cf < 1 ? 'c-red' : r.cf < 1.5 ? 'c-yellow' : 'c-green';
    return `<span class="${cls}" title="综合拟合度 = 0.67×主 + 0.33×副（超出需求按半价计权）">${pct}%</span>`;
  } },
  { key: 'book', label: '书', w: 44, group: 'ext', cls: 'num', m: 'hide', sort: (r) => r.book, render: (r) =>
    `<span title="读书 perk 加成（如 BNTB：31 天满效能）">${r.book || 0}</span>` },
  { key: 'gender', label: '性', w: 48, group: 'ext', cls: 'num', m: 'hide', sort: (r) => r.wrongGender, render: (r) => {
    const cls = r.wrongGender < 0 ? 'c-red' : '';
    return `<span class="${cls}" title="岗位性别不匹配惩罚">${r.wrongGender || 0}</span>`;
  } },
  { key: 'state', label: '态', w: 96, group: 'ext', m: 'popin', sort: (r) => r.state, render: (r) => {
    const map: Record<string, string> = { Okay: 'b-green', Hospital: 'b-red', Traveling: 'b-blue', Abroad: 'b-blue', Jail: 'b-yellow', Federal: 'b-yellow' };
    return `<span class="badge ${map[r.state] || 'b-gray'}" title="${esc(r.stateDesc)}">${esc(r.state)}</span>`;
  } },
  { key: 'xan', label: 'Xan/日', w: 80, group: 'ext', cls: 'num', m: 'popin', sort: (r, ctx) => ctx.xan.get(r.id)?.perDay ?? -1, render: (r, ctx) => renderXanCell(ctx.xan.get(r.id), ctx) },
  { key: 'gap', label: '潜力', w: 60, group: 'ext', cls: 'num', m: 'hide', sort: (r) => (r.pred ?? 0) - r.wsEff, render: (r) => {
    if (r.pred == null) return '—';
    const gap = r.pred - r.wsEff;
    return `<span class="${gap > 0 ? 'c-green' : 'dim'}" title="潜力 = 预测属效（属性按 1.2× 计） − 当前实际属效。${gap > 0 ? `+${gap}：教育加成吃满后还能再涨 ${gap} 点属效` : `${gap}：已吃满${gap < 0 ? '（实际效能已含教育以外的加成）' : '（教育已生效或属性已封顶）'}`}。与「点/安/书」无关，只看属性侧成长">${gap > 0 ? '+' + gap : gap}</span>`;
  } },
  { key: 'epm', label: '效薪比', w: 72, group: 'ext', cls: 'num', m: 'popin', sort: (r) => r.epm ?? -1, render: (r, ctx) => {
    if (r.epm == null) return '—';
    const avg = ctx.avgEpm;
    let cls = '';
    let cmp = '';
    if (avg != null && avg > 0) {
      const pct = Math.round(Math.abs(r.epm / avg - 1) * 100);
      cls = r.epm >= avg ? 'c-green' : r.epm < avg * 0.8 ? 'c-red' : 'c-yellow';
      cmp = ` · 公司均值 ${avg.toFixed(2)}（${r.epm >= avg ? '高于' : '低于'}均值 ${pct}%）`;
    }
    return `<span class="${cls}" title="总效能 ÷ 百万日薪。数值越高性价比越好：同样薪水换到的效能更高${cmp}。低于均值 = 偏贵，加薪/开除决策参考">${r.epm.toFixed(2)}</span>`;
  } },
  { key: 'risk', label: '风险', w: 60, group: 'ext', m: 'stay', sort: (r) => r.riskScore, render: (r) => {
    const cls = r.riskLevel === '高' ? 'b-red' : r.riskLevel === '中' ? 'b-yellow' : 'b-green';
    return `<span class="badge ${cls}" title="${esc(r.riskBits.join('；') || '无风险项')}">${r.riskLevel}</span>`;
  } },
  { key: 'train', label: '训', w: 64, group: 'ext', m: 'popin', sort: (r) => r.trainTs, render: (r) =>
    `<span title="上次训练时间（解析公司新闻）">${esc(r.trainRel)}</span>` },
];
