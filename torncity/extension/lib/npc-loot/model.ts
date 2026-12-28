// NPC Loot 域 · 解析 / 派生 / 提示（纯函数：零 DOM / 存储 / 网络；docs/npc-loot/技术文档.md §4）
import { NPC_META } from './catalog';
import { formatCountdown, formatElapsed, fmtLocalTime, lifePct, nextRoutineSlot, routineSlots } from './format';
import {
  LOOT_OFFSETS_MIN, NEAR_WINDOW_SEC, POLL_ATTACK_MS, POLL_BACKOFF_MS, POLL_IDLE_MS, POLL_NEAR_MS, POLL_OFFICIAL_MS,
  TARGET_LEVEL,
  type ActionHint, type BuildViewInput, type ClearWarning, type LootLevel, type LootPhase, type LzptLoot, type LzptNpc,
  type NpcLootView, type NpcRow, type OfficialNpc, type OfficialRow, type OrderChip, type PollContext,
} from './types';

export class LzptParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LzptParseError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function finiteNum(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** LZPT /loot 响应解析：缺字段 / 类型错直接抛 LzptParseError（不把坏数据写进视图） */
export function parseLzptLoot(json: unknown): LzptLoot {
  if (!isRecord(json)) throw new LzptParseError('LZPT 响应不是对象');
  const t = json.time;
  if (!isRecord(t)) throw new LzptParseError('LZPT 缺少 time');
  const current = finiteNum(t.current);
  const clear = finiteNum(t.clear);
  if (current == null) throw new LzptParseError('LZPT time.current 无效');
  if (typeof t.attack !== 'boolean') throw new LzptParseError('LZPT time.attack 无效');
  if (clear == null || clear < 0) throw new LzptParseError('LZPT time.clear 无效');
  const reason = typeof t.reason === 'string' && t.reason.trim() ? t.reason.trim() : undefined;
  const time = { clear: Math.floor(clear), current: Math.floor(current), attack: t.attack, ...(reason ? { reason } : {}) };

  const rawNpcs = json.npcs;
  if (!isRecord(rawNpcs)) throw new LzptParseError('LZPT 缺少 npcs');
  const npcs: Record<number, LzptNpc> = {};
  for (const [key, val] of Object.entries(rawNpcs)) {
    const id = Number(key);
    if (!Number.isInteger(id) || id <= 0) throw new LzptParseError(`LZPT npc id 无效：${key}`);
    if (!isRecord(val)) throw new LzptParseError(`LZPT npc ${key} 无效`);
    const name = typeof val.name === 'string' ? val.name.trim() : '';
    const hospOut = finiteNum(val.hosp_out);
    if (!name) throw new LzptParseError(`LZPT npc ${key} 缺少 name`);
    if (hospOut == null) throw new LzptParseError(`LZPT npc ${key} 缺少 hosp_out`);
    const life = val.life;
    if (!isRecord(life)) throw new LzptParseError(`LZPT npc ${key} 缺少 life`);
    const lifeCurrent = finiteNum(life.current);
    const lifeMax = finiteNum(life.max);
    if (lifeCurrent == null || lifeMax == null || lifeMax <= 0) throw new LzptParseError(`LZPT npc ${key} life 无效`);
    let next: boolean;
    if (typeof val.next === 'boolean') next = val.next;
    else if (typeof val.clear === 'boolean') next = val.clear; // 旧字段兼容（已弃用）
    else throw new LzptParseError(`LZPT npc ${key} 缺少 next`);
    npcs[id] = { id, name, hospOut: Math.floor(hospOut), next, lifeCurrent, lifeMax };
  }

  const rawOrder = json.order;
  if (!Array.isArray(rawOrder)) throw new LzptParseError('LZPT 缺少 order');
  const seen = new Set<number>();
  const order: number[] = [];
  for (const v of rawOrder) {
    const id = Number(v);
    if (!Number.isInteger(id) || !(id in npcs) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  if (!order.length) throw new LzptParseError('LZPT order 无有效 NPC');
  return { time, npcs, order };
}

/** 官方 /v2/user/{id}/basic 解析：结构不对 / id 不匹配 → null */
export function parseOfficialBasic(json: unknown, id: number): OfficialNpc | null {
  if (!isRecord(json) || !isRecord(json.profile)) return null;
  const p = json.profile;
  if (Number(p.id) !== id) return null;
  const st = p.status;
  if (!isRecord(st)) return null;
  const state = typeof st.state === 'string' ? st.state : '';
  if (!state) return null;
  let until: number | null = null;
  if (st.until != null) {
    const n = finiteNum(st.until);
    if (n == null) return null;
    until = Math.floor(n);
  }
  const details = typeof st.details === 'string' ? st.details : null;
  const description = typeof st.description === 'string' ? st.description : '';
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : (NPC_META[id]?.name ?? `NPC ${id}`);
  return { id, name, state, details, description, until };
}

export function computeOffsetMs(serverCurrentSec: number, clientReceivedMs: number): number {
  return Math.round(serverCurrentSec * 1000 - clientReceivedMs);
}

export function serverNowSec(clientNowMs: number, offsetMs: number): number {
  return Math.floor((clientNowMs + offsetMs) / 1000);
}

export function levelAtElapsedMin(elapsedMin: number): LootLevel {
  if (elapsedMin < LOOT_OFFSETS_MIN[2]) return 1;
  if (elapsedMin < LOOT_OFFSETS_MIN[3]) return 2;
  if (elapsedMin < LOOT_OFFSETS_MIN[4]) return 3;
  if (elapsedMin < LOOT_OFFSETS_MIN[5]) return 4;
  return 5;
}

export function levelAtTs(hospOut: number, ts: number): LootLevel {
  return levelAtElapsedMin((ts - hospOut) / 60);
}

export function countdownToLevelSec(hospOut: number, level: LootLevel, nowSec: number): number {
  return Math.max(0, hospOut + LOOT_OFFSETS_MIN[level] * 60 - nowSec);
}

function buildActionHint(phase: LootPhase, clearRemainSec: number | null, reason: string | null, nowSec: number): ActionHint {
  if (phase === 'attack') {
    return { tone: 'live', label: '正在开打', text: '按本轮顺序逐只进行；现在打开目标攻击页，自己点加入。先让队友丢 temp、看干扰值上来再出手，别抢先吃反击。' };
  }
  if (phase === 'scheduled' && clearRemainSec != null) {
    if (clearRemainSec <= 180) {
      return { tone: 'go', label: '入队窗口', text: '看到已开打 / 已有 20+ 人加入后再 join；不要提前超过 5 分钟（容易先超时 / 僵持）。' };
    }
    if (clearRemainSec <= 300) {
      return { tone: 'go', label: '就位', text: '现在打开目标 NPC 的攻击页等待，先不要点加入；看到大家开始组队后再进。' };
    }
    if (clearRemainSec <= 600) {
      return { tone: 'prep', label: '准备', text: '核对本轮目标与装备 / 医疗品；约 5 分钟前打开目标攻击页等待。' };
    }
    return { tone: 'prep', label: '准备', text: `距离下一场还有 ${formatCountdown(clearRemainSec)}；可按本轮顺序先看目标状态与掉落。` };
  }
  if (phase === 'paused') {
    return { tone: 'off', label: '暂停中', text: `原因：${reason || '未知'}。排期暂停期间不用蹲点，恢复后页面会自动显示下一场；当前可正常打已达 IV 的 NPC。` };
  }
  if (phase === 'fallback') {
    return { tone: 'off', label: '降级态', text: 'LZPT 暂不可用：仅显示官方 NPC 状态，排期 / 顺序 / 血量 / 到 L4 推算暂缺。' };
  }
  const next = nextRoutineSlot(nowSec);
  return {
    tone: 'off',
    label: '未排期',
    text: `下一场尚未排期：按社区惯例估算约 ${next.localLabel}（TCT ${next.tct}，约 ${formatCountdown(next.remainSec)} 后）；已达 IV 的 NPC 见下表。`,
  };
}

type RowBase = Omit<NpcRow, 'liveCandidate' | 'hints'>;

function buildRowBase(npc: LzptNpc, orderIndex: number, phase: LootPhase, nowSec: number, clearRemainSec: number | null): RowBase {
  const inHospital = npc.hospOut > nowSec;
  const elapsedMin = inHospital ? 0 : (nowSec - npc.hospOut) / 60;
  const level: 0 | LootLevel = inHospital ? 0 : levelAtElapsedMin(elapsedMin);
  const nextLevel: LootLevel | null = level >= 1 && level < 5 ? ((level + 1) as LootLevel) : null;
  const toNextSec = nextLevel != null ? countdownToLevelSec(npc.hospOut, nextLevel, nowSec) : null;
  const l4At = npc.hospOut + LOOT_OFFSETS_MIN[TARGET_LEVEL] * 60;
  const toL4Sec = inHospital ? null : l4At - nowSec;
  const sinceL4Sec = level >= TARGET_LEVEL ? Math.max(0, nowSec - l4At) : null;
  const sinceL5Sec = level >= 5 ? Math.max(0, nowSec - (npc.hospOut + LOOT_OFFSETS_MIN[5] * 60)) : null;
  const hot = npc.next && !inHospital && level >= TARGET_LEVEL
    && (phase === 'attack' || (phase === 'scheduled' && clearRemainSec != null && clearRemainSec <= NEAR_WINDOW_SEC));
  return {
    id: npc.id,
    name: npc.name,
    seasonLabel: NPC_META[npc.id]?.season?.label ?? null,
    orderIndex,
    hospOut: npc.hospOut,
    inHospital,
    level,
    elapsedMin,
    nextLevel,
    toNextSec,
    l4At,
    toL4Sec,
    sinceL4Sec,
    sinceL5Sec,
    lifeCurrent: npc.lifeCurrent,
    lifeMax: npc.lifeMax,
    lifePct: lifePct(npc.lifeCurrent, npc.lifeMax),
    next: npc.next,
    hot,
  };
}

function buildRowHints(row: RowBase, phase: LootPhase, clearAt: number | null): { text: string; warn: boolean }[] {
  const hints: { text: string; warn: boolean }[] = [];
  if (!row.next) {
    hints.push({ text: '本轮不打', warn: false });
    return hints;
  }
  if (row.inHospital) {
    hints.push({ text: `住院中，预计 ${fmtLocalTime(row.hospOut)} 出院（届时 L1）`, warn: false });
  } else if (row.level < TARGET_LEVEL) {
    const remain = Math.max(0, row.toL4Sec ?? 0);
    hints.push({ text: `距 L4 还有 ${formatCountdown(remain)}；到 IV 后按排期 / 组团参与`, warn: false });
  } else {
    const since = row.level >= 5 ? formatElapsed(row.sinceL5Sec ?? 0) : formatElapsed(row.sinceL4Sec ?? 0);
    let text = row.level >= 5 ? `已到 L5（已过 ${since}）` : `已达 L4（已过 ${since}）`;
    if (phase === 'scheduled' && clearAt != null) text += ` · 等本轮开打（${fmtLocalTime(clearAt)}）`;
    else if (phase === 'idle' || phase === 'paused') text += ' · 等下一场排期';
    hints.push({ text, warn: false });
  }
  if (phase === 'scheduled' && clearAt != null) {
    if (row.hospOut > clearAt) {
      hints.push({ text: '开打时仍在住院', warn: true });
    } else if (row.hospOut + LOOT_OFFSETS_MIN[TARGET_LEVEL] * 60 > clearAt) {
      hints.push({ text: `开打时预计仅 L${levelAtTs(row.hospOut, clearAt)}（未到 IV）`, warn: true });
    }
  }
  return hints;
}

function buildOfficialRows(
  official: Record<number, OfficialNpc | null> | null,
  ids: number[],
  nowSec: number,
): OfficialRow[] {
  if (!official) return [];
  const out: OfficialRow[] = [];
  for (const rawId of ids) {
    const id = Math.floor(Number(rawId));
    if (!Number.isFinite(id) || id <= 0) continue;
    const meta = NPC_META[id];
    const o = official[id];
    if (!o) {
      out.push({
        id, name: meta?.name ?? `NPC ${id}`, seasonLabel: meta?.season?.label ?? null,
        available: false, state: 'unavailable', inHospital: false,
        levelText: null, defeatedBy: null, until: null, remainSec: null,
      });
      continue;
    }
    const inHospital = o.state === 'Hospital';
    const until = inHospital ? o.until : null;
    out.push({
      id,
      name: o.name || meta?.name || `NPC ${id}`,
      seasonLabel: meta?.season?.label ?? null,
      available: true,
      state: o.state,
      inHospital,
      levelText: inHospital ? null : o.details,
      defeatedBy: inHospital ? o.details : null,
      until,
      remainSec: until != null ? Math.max(0, until - nowSec) : null,
    });
  }
  return out;
}

/** 视图模型：四态（attack / scheduled / idle / paused）+ fallback 降级态；无数据返回 null */
export function buildView(input: BuildViewInput): NpcLootView | null {
  const { lzpt, official, officialIds, source, nowSec } = input;

  if (source === 'official') {
    const officialRows = buildOfficialRows(official, officialIds, nowSec);
    if (!officialRows.some((r) => r.available)) return null;
    return {
      phase: 'fallback', source: 'official', nowSec, clearAt: null, clearRemainSec: null, reason: null, clearAtLevelWarnings: [],
      rows: [], orderChips: [], liveTargetId: null, nearestL4: null, routineSlots: null, nextRoutine: null,
      hint: buildActionHint('fallback', null, null, nowSec), officialRows,
    };
  }
  if (!lzpt) return null;

  const t = lzpt.time;
  const phase: LootPhase = t.attack || (t.clear > 0 && nowSec >= t.clear)
    ? 'attack'
    : t.clear > nowSec ? 'scheduled'
      : t.reason ? 'paused' : 'idle';
  const clearAt = phase === 'scheduled' ? t.clear : null;
  const clearRemainSec = clearAt != null ? clearAt - nowSec : null;

  const base: RowBase[] = [];
  for (const id of lzpt.order) {
    const npc = lzpt.npcs[id];
    if (!npc) continue;
    base.push(buildRowBase(npc, base.length + 1, phase, nowSec, clearRemainSec));
  }
  if (!base.length) return null;

  const liveTargetId = phase === 'attack'
    ? (base.find((r) => r.next && !r.inHospital && r.lifeCurrent != null && r.lifeMax != null && r.lifeCurrent < r.lifeMax)?.id ?? null)
    : null;

  const clearAtLevelWarnings: ClearWarning[] = [];
  if (phase === 'scheduled' && clearAt != null) {
    for (const r of base) {
      if (!r.next) continue;
      if (r.hospOut > clearAt) {
        clearAtLevelWarnings.push({ id: r.id, name: r.name, kind: 'hospital' });
      } else if (r.hospOut + LOOT_OFFSETS_MIN[TARGET_LEVEL] * 60 > clearAt) {
        clearAtLevelWarnings.push({ id: r.id, name: r.name, kind: 'below-iv', level: levelAtTs(r.hospOut, clearAt) });
      }
    }
  }

  const rows: NpcRow[] = base.map((r) => ({
    ...r,
    liveCandidate: phase === 'attack' && r.id === liveTargetId,
    hints: buildRowHints(r, phase, clearAt),
  }));

  const orderChips: OrderChip[] = rows.map((r) => {
    let tone: OrderChip['tone'];
    let label: string;
    if (!r.next) { tone = 'off'; label = '不打'; }
    else if (r.inHospital) { tone = 'hosp'; label = '住院'; }
    else if (phase === 'attack' && r.id === liveTargetId) { tone = 'live'; label = '可能正在打'; }
    else if (r.hot) { tone = 'hot'; label = `L${r.level}`; }
    else if (r.level >= TARGET_LEVEL) { tone = 'ok'; label = `L${r.level}`; }
    else { tone = 'low'; label = `L${r.level}`; }
    return { id: r.id, name: r.name, tone, label };
  });

  let nearestL4: NpcLootView['nearestL4'] = null;
  if (phase === 'idle') {
    const atL4 = rows.filter((r) => r.next && !r.inHospital && r.level >= TARGET_LEVEL).map((r) => r.name);
    const nextUp = rows
      .filter((r) => r.next && !r.inHospital && r.level < TARGET_LEVEL && r.toL4Sec != null)
      .map((r) => ({ name: r.name, remainSec: Math.max(0, r.toL4Sec ?? 0) }))
      .sort((a, b) => a.remainSec - b.remainSec)[0] ?? null;
    nearestL4 = { atL4, nextUp };
  }

  return {
    phase,
    source: 'lzpt',
    nowSec,
    clearAt,
    clearRemainSec,
    reason: t.reason ?? null,
    clearAtLevelWarnings,
    rows,
    orderChips,
    liveTargetId,
    nearestL4,
    routineSlots: phase === 'idle' ? routineSlots(nowSec) : null,
    nextRoutine: phase === 'idle' ? nextRoutineSlot(nowSec) : null,
    hint: buildActionHint(phase, clearRemainSec, t.reason ?? null, nowSec),
    officialRows: null,
  };
}

/** 轮询间隔（优先级：官方降级 > 失败退避 > 开打 > 临近窗口 > 常态） */
export function nextPollDelayMs(ctx: PollContext): number {
  if (ctx.source === 'official') return POLL_OFFICIAL_MS;
  if (ctx.failCount > 0) {
    const idx = Math.min(Math.max(1, Math.floor(ctx.failCount)), POLL_BACKOFF_MS.length) - 1;
    return POLL_BACKOFF_MS[idx] ?? POLL_IDLE_MS;
  }
  if (ctx.phase === 'attack') return POLL_ATTACK_MS;
  let near = ctx.phase === 'scheduled' && ctx.clearRemainSec != null && ctx.clearRemainSec <= NEAR_WINDOW_SEC;
  if (!near) {
    for (const r of ctx.rows) {
      if (!r.next) continue;
      if (r.inHospital) {
        if (r.hospOut - ctx.nowSec <= NEAR_WINDOW_SEC) { near = true; break; }
      } else if (r.level < TARGET_LEVEL && r.toL4Sec != null && r.toL4Sec <= NEAR_WINDOW_SEC) {
        near = true;
        break;
      }
    }
  }
  return near ? POLL_NEAR_MS : POLL_IDLE_MS;
}
