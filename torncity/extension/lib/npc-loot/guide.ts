// NPC Loot 域 · 规则与参与指南（结构化常量；纯数据，零 DOM / 存储 / 网络）
// 口径与 docs/npc-loot/需求文档.md §2 同源；关键数字用常量插值，tests/npcLoot.guide.test.ts 锁要点。
// Discord 仅纯文本（不带协议头）：合规扫描白名单不放行 discord 域，指南不做可点击链接。
import { DROPS_ORDER, NPC_META } from './catalog';
import { LOOT_OFFSETS_MIN, SCHEDULE_SLOTS_TCT, TARGET_LEVEL } from './types';

export type GuideBlock =
  | { kind: 'p'; text: string }
  | { kind: 'list'; ordered?: boolean; items: string[] }
  | { kind: 'table'; head: string[]; rows: { cells: string[]; tone?: 'rare' | 'dim' }[] }
  | { kind: 'chips'; items: string[] };

export interface GuideSection {
  id: 'when' | 'levels' | 'steps' | 'tickets' | 'drops' | 'source';
  title: string;
  summary: string;
  blocks: GuideBlock[];
}

const o = LOOT_OFFSETS_MIN;
const range = (a: number, b: number): string => `${a} – ${b} 分钟`;

function dropsRows(): { cells: string[] }[] {
  return DROPS_ORDER.flatMap((id) => {
    const meta = NPC_META[id];
    if (!meta) return [];
    const label = `${meta.name}${meta.season ? `（${meta.season.label}）` : ''}`;
    return [{ cells: [label, meta.drops.common.join('、') || '—', meta.drops.rare.join('、') || '—'] }];
  });
}

export const GUIDE: GuideSection[] = [
  {
    id: 'when',
    title: '什么时候一起打',
    summary: `每天约 4 场 · ${SCHEDULE_SLOTS_TCT.join(' / ')} TCT`,
    blocks: [
      { kind: 'p', text: '由社区 Loot Rangers（Discord：discord.gg/lootrangers）组织，惯例每天约 4 场、约每 6 小时一场；实际开打常比排期早几分钟，通常在排期后约 1 分钟内清完。TCT（Torn City Time）= UTC，比北京时间慢 8 小时：06:00 / 12:00 / ~17:30 / ~23:00 TCT 即北京时间 14:00 / 20:00 / 次日 01:30 / 07:00（页面其他时间按你的展示时区显示）。' },
      { kind: 'chips', items: [...SCHEDULE_SLOTS_TCT, 'TCT（= UTC）'] },
      {
        kind: 'list',
        items: [
          '以 LZPT time.clear 为准：下一场计划开打时刻；clear=0 时看 attack（正在开打）与 reason（暂停原因，如 Halloween）。',
          'Loot Rangers 不一定提前公布下一场：LZPT time.clear = 0 且未开打时页面显示「未排期」，并按社区惯例给出下一场估算时刻与四场时段的本地时间（仅作参考，公布后自动切换为精确倒计时）。',
          'time.attack 持续 5 分钟（自 clear 起算）——这就是开打窗口。',
          'order：本轮逐只击杀的顺序（会变）；next：该 NPC 本轮是否参战；next=false 不要等它。',
          '社区里的「NPC UP」约等于「距离该 NPC 到 IV 还有约 5 分钟」。',
        ],
      },
    ],
  },
  {
    id: 'levels',
    title: 'Loot 等级时间表',
    summary: `IV = 出院 + 3 小时 30 分（常规目标）`,
    blocks: [
      { kind: 'p', text: '等级从出院时刻（hosp_out）起算，不是从被击败起算；击败后住院 100–120 分钟，等级重置为 I。' },
      {
        kind: 'table',
        head: ['等级', '距出院', '说明'],
        rows: [
          { cells: ['I', range(o[1], o[2]), '刚出院即 I'] },
          { cells: ['II', range(o[2], o[3]), `距出院 ${o[2]} 分钟升 II`] },
          { cells: ['III', range(o[3], o[4]), `距出院 ${o[3]} 分钟升 III`] },
          { cells: ['IV', range(o[4], o[5]), `常规目标（L${TARGET_LEVEL}）：稀有掉落开放，击败掉 4 件`] },
          { cells: ['V', `≥ ${o[5]} 分钟`, '满级：多 4 小时、只多 1 件，掉落池不变，通常不划算'] },
        ],
      },
    ],
  },
  {
    id: 'steps',
    title: '参与步骤与时机',
    summary: '提前约 5 分钟就位 · 1–3 分钟入队 · 太早 / 太晚都有风险',
    blocks: [
      {
        kind: 'list',
        ordered: true,
        items: [
          '就位（开打前约 5 分钟）：打开目标 NPC 的攻击页等待，先不要点 Join。',
          '入队（约 1–3 分钟前 / 看到开打）：确认已开打、已有约 20+ 人加入后再点 Join + Start。',
          '出手：先让队友丢 temp 武器、等干扰值（Distraction，上限 25）涨起来再打；低属性更应等。每回合尽量打伤害命中或丢 temp 拿票。',
          '倒下 / 逃跑 / 僵持：不影响中奖资格（有票即可）；可 med out 后重新入队。',
          '结算：掉落走事件通知，不必留在战斗里到最后；按 order 关注下一只。',
        ],
      },
      {
        kind: 'table',
        head: ['时点', '建议', '原因'],
        rows: [
          { cells: ['提前 5 分钟以上', '不要提前点加入', '攻击可能先超时 / 僵持'] },
          { cells: ['开打前 1–3 分钟 / 刚开打', '最佳入队窗口', '看到开打 / 20+ 人加入后再进'] },
          { cells: ['NPC 到 L4 后 30 秒以上', '尽快，不要拖', '血少时会被迅速击杀'] },
        ],
      },
    ],
  },
  {
    id: 'tickets',
    title: '奖励与票券规则',
    summary: '每级 1 件 · 伤害命中 / 成功 temp 各 1 张票',
    blocks: [
      {
        kind: 'list',
        items: [
          '件数：击败时等级 = 掉落件数 = 中奖人数（每级 1 件）：IV 级 4 件分给 4 名参与者；V 级 5 件。',
          '彩票制：每次造成伤害的命中 1 张票；每次成功命中的 temp 武器（伤害或降属性均可）1 张票。',
          'DOT 伤害算你的伤害；同一回合多段命中不额外给票；总伤害量不影响中奖率；未造成伤害 / 未命中的 temp 不给票。',
          '离场不影响：输了 / 逃跑 / 僵持 / 住院都不影响中奖；票在 NPC 被击败或回满血时失效。',
          '奖励以事件通知发放，不需要在击败瞬间留在战斗中。',
          '组队攻击有干扰值（Distraction，上限 25）：越高越不易被 NPC 反击；temp 武器会降 NPC 属性，但 NPC 仍会反击。',
          '季节 NPC（Scrooge / Easter Bunny）：2025 年起全部掉落可在任意等级掉落，但低等级概率大幅降低。',
        ],
      },
    ],
  },
  {
    id: 'drops',
    title: '掉落池速查',
    summary: '常驻 5 只 + 季节 NPC（稀有 = 仅 IV / V）',
    blocks: [
      {
        kind: 'table',
        head: ['NPC', '普通掉落（I–III）', '稀有（IV–V）'],
        rows: dropsRows(),
      },
      { kind: 'p', text: '稀有分级来自社区指南（2026-10-15 更新），官方仅说明「最稀有掉落不在低等级开放」；本表为社区整理，仅作参考。' },
    ],
  },
  {
    id: 'source',
    title: '数据来源与说明',
    summary: 'LZPT 社区数据 · 官方仅降级校验 · 只读不代操作',
    blocks: [
      {
        kind: 'list',
        items: [
          'LZPT（api.lzpt.io/loot）：Loot Rangers 排期、每只 NPC 的 hosp_out / next / life、order。社区维护，非官方承诺。',
          '官方 API（/v2/user/{id}/basic，Public key）：仅在 LZPT 不可用时降级显示，或由你手动校验官方状态；常态不调用，不消耗官方额度。',
          `等级推算：用 hosp_out + ${o[2]} / ${o[3]} / ${o[4]} / ${o[5]} 分钟计算；降级态改用官方状态文本（Loot level I/II…）。`,
          '时钟：倒计时以 LZPT time.current 校准本机时间；页面展示按你的时区设置，TCT（= UTC）作为副标。',
          '只读：页面只展示与跳转，不自动加入战斗、不自动攻击、不点击游戏按钮、不注入游戏页面。',
        ],
      },
    ],
  },
];
