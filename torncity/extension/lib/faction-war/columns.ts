// 列定义与单元格渲染（输出受控 HTML，插值全部经 esc/fmtShort/fmtInt —— XSS 纪律同 lib/employees/columns.ts）
// 操作列：私聊为 data-chat 委托按钮（TargetsTable 事件委托 → store.chat），打 = 跳转链接（用户手点非请求）。
// 不分页：全量行交给 .tbl-wrap 内部滚动（需求 v1.1 用户要求）。
import { esc, fmtInt, fmtShort, ago, fmtTimeMs, fmtClockAuto } from '../utils/format';
import type { TableCol } from '../ui/tableShell';
import { hospRemainingSec } from './rows';
import { CONFIG } from '../core/config';
import { LOCATION_LABEL, type FactionMemberRow } from './types';
import { REGION_LABEL, regionOfRow, statusText } from './region';

export interface TargetCtx { now: number }
export interface TargetColumn extends TableCol {
  render: (r: FactionMemberRow, ctx: TargetCtx) => string;
}

const ONLINE_BADGE: Record<string, string> = {
  Online: '<span class="badge b-green">在线</span>',
  Idle: '<span class="badge b-yellow">闲置</span>',
  Offline: '<span class="badge b-gray">离线</span>',
};

/** 秒 → "2h05m / 5m30s" */
function dur(sec: number): string {
  if (sec <= 0) return '0s';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

const TOWN_BADGE = `<span class="badge b-blue" title="在 Torn 城内（含城内医院/监狱）">${LOCATION_LABEL.town}</span>`;

/**
 * 位置徽标：飞行中官方不给落地时间，与已落地的海外分开摆；海外含海外住院（官方把海外医院也标成
 * state=Hospital，按状态文本判海外）。在飞 / 海外的悬停带上识别出的地区——与地区过滤同源
 * （regionOfRow），认不出国名时如实说明（这类成员归在地区分布单独的「认不出国家」一枚里，可点选），并附上官方原文便于排查。
 */
function locBadge(r: FactionMemberRow): string {
  if (r.location !== 'flying' && r.location !== 'abroad') return TOWN_BADGE;
  const region = regionOfRow(r);
  const where = region == null
    ? `认不出国家（归在地区分布的「认不出国家」里，可点选）；官方文本：${esc(statusText(r.statusDesc, r.details).trim())}`
    : region === 'Torn' ? 'Torn（飞回城内）' : REGION_LABEL[region];
  const tip = r.location === 'flying' ? `在飞机上（status.state = Traveling）；官方不给落地时间；飞往：${where}` : `已在海外：${where}`;
  return `<span class="badge b-purple" title="${tip}">${LOCATION_LABEL[r.location]}</span>`;
}

/** 状态单元格：位置徽标 + 状态描述（住院附剩余时间；早期出院标记 ⏩） */
function statusCell(r: FactionMemberRow, ctx: TargetCtx): string {
  const loc = locBadge(r);
  const rem = hospRemainingSec(r, ctx.now);
  let body = esc(r.statusDesc || r.state || '—');
  if (rem != null) {
    // rem = 0：名册快照里的出院时刻已过，但成员状态要等下一次刷新——如实标注，不假装还在院
    body = rem > 0
      ? `住院 剩<b>${esc(dur(rem))}</b>${r.earlyDischarge ? ' <span class="c-blue" title="可早期出院">⏩</span>' : ''}`
      : '<span class="dim">住院已到出院时间（待刷新）</span>';
  } else if (r.state === 'Okay') {
    body = esc(r.details || '正常');
  }
  return `${loc} ${body}`;
}

function dischargeCell(r: FactionMemberRow, ctx: TargetCtx): string {
  if (!r.hospitalUntil) return '<span class="dim">—</span>';
  const rem = r.hospitalUntil - ctx.now / 1000;
  if (rem <= 0) return '<span class="c-green">已出院</span>';
  const abs = fmtTimeMs(r.hospitalUntil * 1000);
  return `<span title="出院时刻 ${esc(abs)}">${esc(dur(rem))}</span>`;
}

function bsCell(r: FactionMemberRow): string {
  if (r.bs == null) return '<span class="badge b-gray" title="未阅兵或 ffscouter 未收录该玩家">未收录</span>';
  const stale = r.ffUpdatedAt != null && Date.now() - r.ffUpdatedAt > CONFIG.FF_STALE_MS;
  const updated = r.ffUpdatedAt ? ` · 更新于 ${fmtClockAuto(r.ffUpdatedAt)}` : '';
  // 单位随量级走：≥1e9 → b、≥1e6 → m（Torn 紧凑口径）；完整值保留在悬停里
  return `<span class="${stale ? 'dim' : ''}" title="${esc(fmtInt(r.bs))}（${esc(r.bsHuman ?? '')}估算）${updated}${stale ? '（超 14 天，建议重扫）' : ''}">${fmtShort(r.bs)}</span>`;
}

function ffCell(r: FactionMemberRow): string {
  if (r.ff == null) return '<span class="dim">—</span>';
  // FF 官方上限 3（满 FF = 尊重收益上限）；着色按尊重收益直觉：高 FF 绿、低 FF 红
  const cls = r.ff >= 2.9 ? 'c-green' : r.ff >= 2 ? 'c-yellow' : 'c-red';
  return `<span class="${cls}" title="FF Scouter 估算（按你的 BS 由服务端计算）；FF≥3 = 尊重收益上限">${r.ff.toFixed(2)}</span>`;
}

function actionsCell(r: FactionMemberRow): string {
  const chat = `<a class="tgt-chat" data-chat="${r.xid}" data-name="${esc(r.name)}" title="打开 DM：默认新标签开资料页并复制用户名；开启「原生私聊调起」后直接弹聊天窗（单次手点触发）">私聊</a>`;
  const atk = `<a class="user-link" href="https://www.torn.com/page.php?sid=attack&user2ID=${r.xid}" target="_blank" rel="noopener" title="跳转攻击页（不自动攻击）">打</a>`;
  return `${chat} ${atk}`;
}

export const COLS: TargetColumn[] = [
  // 移动档分型（规范 §6，2026-12-06）：目标看板是「记录型」表——手机上由 targets.css 的
  // .tbl-stack Grid 排版接管（名字整行 → 在线+Lv → 状态整行 → 出院+最后行动 → BS+FF → 操作按钮行），
  // stay 列 = 名字/在线/操作（身份与动作），其余下沉为标签值对
  { key: 'online', label: '在线', w: 64, group: 'basic', sticky: true, m: 'stay', render: (r) => ONLINE_BADGE[r.online] ?? `<span class="badge b-gray">${esc(r.online || '—')}</span>` },
  { key: 'level', label: 'Lv', w: 52, group: 'basic', cls: 'num', m: 'popin', render: (r) => fmtInt(r.level) },
  { key: 'name', label: '名字', w: 158, group: 'basic', m: 'stay', render: (r) => `<a class="user-link" href="https://www.torn.com/profiles.php?XID=${r.xid}" target="_blank" rel="noopener">${esc(r.name)}</a><span class="dim" style="margin-left:4px">[${r.xid}]</span>` },
  { key: 'state', label: '状态', w: 168, group: 'act', m: 'popin', render: statusCell },
  { key: 'hospitalUntil', label: '出院', w: 84, group: 'act', cls: 'num', m: 'popin', render: dischargeCell },
  { key: 'lastActionTs', label: '最后行动', w: 84, group: 'act', cls: 'num', m: 'popin', render: (r) => esc(ago(r.lastActionTs)) },
  { key: 'bs', label: 'BS 估算', w: 92, group: 'ext', cls: 'num', m: 'popin', render: (r) => bsCell(r) },
  { key: 'ff', label: 'FF', w: 64, group: 'ext', cls: 'num', m: 'popin', render: (r) => ffCell(r) },
  { key: 'act', label: '操作', w: 104, group: 'ext', m: 'stay', render: actionsCell },
];

/** 表头 ? 释义（key → 文案） */
export const TIPS: Record<string, string> = {
  online: 'Torn 在线状态：Online 在线 / Idle 闲置 / Offline 离线（v2 last_action.status）',
  level: '成员等级（等级差影响官方 Fair Fight，此处 FF 以 ffscouter 按 BS 估算为准）',
  state: '位置三态（城内=含城内医院/监狱 / 飞行中=在飞机上 / 海外=已在国外，含海外医院）与状态详情；住院时显示剩余时间',
  hospitalUntil: '出院时间倒计时（按 status.until）；排序时空值靠后',
  lastActionTs: '最后行动距现在的时间',
  bs: 'ffscouter BS 估算值（众包数据）；超 14 天灰色提示重扫；未收录成员不参与 BS/FF 过滤',
  ff: 'FF Scouter 估算的 Fair Fight（按你的 BS 服务端计算，上限 3）：≥3 = 尊重收益上限；<2 = 弱目标',
  act: '私聊 = 打开 DM（默认开资料页 + 复制用户名；设置页开启「原生私聊调起」后直接弹聊天窗）；打 = 跳转攻击页',
};
