// 行构建/过滤/排序（自旧 employees.js 抽出的纯函数，Node 可测；行为逐行等价，剔除死字段 grade）
import { ago } from '../utils/format';
import * as Eff from '../modules/effectiveness';
import type { Stat } from '../company/types/adapter';
import type { CellCtx, CompanyData, EmpColumn, EmpRow, PosBundle, RawEmployee } from './types';

export const STAT_TITLES: Record<Stat, string> = { MAN: '手工劳动', INT: '智力', END: '耐力' };

/** 解析公司新闻中的训练时间：XID → 最近一次训练 ts */
export function parseNewsTrains(
  news: Record<string, { news?: string; timestamp?: number } | undefined> | undefined,
  employees: RawEmployee[],
): Record<string, number> {
  const idSet = new Set(employees.map((e) => String(e.id)));
  const seen: Record<string, number> = {};
  for (const n of Object.values(news || {})) {
    const txt = String(n?.news || '');
    if (!/train/i.test(txt)) continue;
    const ts = Number(n?.timestamp) || 0;
    for (const m of txt.matchAll(/XID=(\d+)/g)) {
      const id = m[1];
      if (idSet.has(id) && (!seen[id] || ts > seen[id])) seen[id] = ts;
    }
  }
  return seen;
}

export function buildRows(data: CompanyData, pos: PosBundle | null): EmpRow[] {
  const trainSeen = parseNewsTrains(data.news, data.employees);
  const adapterOrder = pos?.map
    ? new Map(Object.entries(pos.map).map(([n, p]) => [n, p.order ?? 999]))
    : new Map<string, number>();
  const hardSet = pos?.hardSet || new Set<string>();
  return data.employees.map((e) => makeRow(e, pos, trainSeen, adapterOrder, hardSet));
}

function makeRow(
  e: RawEmployee,
  pos: PosBundle | null,
  trainSeen: Record<string, number>,
  adapterOrder: Map<string, number>,
  hardSet: Set<string>,
): EmpRow {
  const stats: Record<Stat, number> = {
    MAN: Number(e.manual_labor) || 0,
    INT: Number(e.intelligence) || 0,
    END: Number(e.endurance) || 0,
  };
  const comp = (e.effectiveness || {});
  const position = String(e.position ?? '—');
  const adapter = pos?.adapter ?? null;
  const p = pos?.map?.[position] || null;
  const isHard = hardSet.has(position);

  const ratio = p ? Eff.fitRatio(stats, p) : null;
  const pred = p ? Eff.predict(stats, p) : null;
  const cf = p ? Eff.compositeFit(stats, p) : null;

  const lastTs = Number(e.last_action?.timestamp) || 0;
  const lastSec = lastTs ? Math.max(0, Date.now() / 1000 - lastTs) : Infinity;
  const addiction = Number(comp.addiction) || 0;
  const inactivity = Number(comp.inactivity) || 0;
  const days = Number(e.days_in_company) || 0;
  const wage = Number(e.wage) || 0;
  const total = Number(comp.total) || 0;

  // 风险分（需求 §5.2#25）：安定未满 +1；登录≥2天 +2 / ≥1天 +1；不活跃惩罚 +1
  let riskScore = 0;
  const riskBits: string[] = [];
  if (days < 10) { riskScore += 1; riskBits.push('安定未满'); }
  if (lastSec >= 172800) { riskScore += 2; riskBits.push('≥2 天未活跃'); }
  else if (lastSec >= 86400) { riskScore += 1; riskBits.push('≥1 天未活跃'); }
  if (inactivity < 0) { riskScore += 1; riskBits.push('不活跃惩罚'); }
  const riskLevel: EmpRow['riskLevel'] = riskScore >= 3 ? '高' : riskScore >= 1 ? '中' : '低';

  return {
    id: e.id,
    name: e.name || `ID:${e.id}`,
    position,
    isHard,
    posOrder: p?.order ?? (adapterOrder.get(position) ?? 998),
    posNote: p ? (adapter?.positionNotes?.[position] || '') : '',
    special: p?.special || null,
    stats, p,
    ratio, pred, cf,
    comp,
    wsEff: Number(comp.working_stats) || 0,
    settled: Number(comp.settled_in) || 0,
    book: Number(comp.book) || 0,
    merits: Number(comp.merits) || 0,
    dirEdu: Number(comp.director_education) || 0,
    mgmt: Number(comp.management) || 0,
    wrongGender: Number(comp.wrong_gender) || 0,
    addiction, inactivity,
    total,
    days,
    recruit: days < 3,   // 安定期（含 0 天刚入职）：不能训练、重排锁定
    wage,
    epm: wage > 0 ? (total / wage) * 1e6 : null,   // 效能/百万日薪
    lastTs, lastSec,
    lastRel: lastTs ? ago(lastTs) : (e.last_action?.relative || '—'),
    state: e.status?.state || '—',
    stateDesc: e.status?.description || '',
    riskScore, riskBits, riskLevel,
    trainTs: trainSeen[String(e.id)] || 0,
    trainRel: trainSeen[String(e.id)] ? ago(trainSeen[String(e.id)]) : '—',
    redFlag: addiction <= -10 || inactivity < 0 || riskLevel === '高' || (ratio != null && ratio < 1),
  };
}

export interface RowFilters { q: string; pos: string; red: boolean }
export interface RowSort { key: string | null; dir: 0 | 1 | 2 }

/** 过滤 + 排序（三态循环；默认：编制岗优先 → 岗位表顺序 → 参% 降序） */
export function filterSortRows(
  rows: EmpRow[],
  f: RowFilters,
  sort: RowSort,
  cols: EmpColumn[],
  ctx: CellCtx,
): EmpRow[] {
  let out = rows;
  if (f.q) {
    const q = f.q.toLowerCase();
    out = out.filter((r) => r.name.toLowerCase().includes(q) || r.position.toLowerCase().includes(q));
  }
  if (f.pos !== 'all') {
    if (f.pos === '__hard__') out = out.filter((r) => r.isHard);
    else if (f.pos === '__prod__') out = out.filter((r) => !r.isHard && !r.special);
    else out = out.filter((r) => r.position === f.pos);
  }
  if (f.red) out = out.filter((r) => r.redFlag);

  const col = cols.find((c) => c.key === sort.key);
  if (sort.dir && col?.sort) {
    const val = col.sort;
    out = [...out].sort((a, b) => {
      const va = val(a, ctx), vb = val(b, ctx);
      const cmp = typeof va === 'string' ? (va).localeCompare(vb as string) : (Number(va) || 0) - (Number(vb) || 0);
      return sort.dir === 1 ? cmp : -cmp;
    });
  } else {
    out = [...out].sort((a, b) => (a.isHard ? 0 : 1) - (b.isHard ? 0 : 1)
      || (a.posOrder - b.posOrder)
      || ((b.cf ?? -1) - (a.cf ?? -1)));
  }
  return out;
}
