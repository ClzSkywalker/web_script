// 监视域 · 文案与格式化（纯函数）
import type { WatchEvent, WatchRules } from './types';
import { DIM_LABEL, valueLabel, watchedOf, type Dim } from './states';

export function money(v: number): string {
  if (!v) return '$0';
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}k`;
  return `$${v}`;
}

/** 倒计时口径 m:ss / h:mm:ss；to-clock 由界面 1s 渲染节拍自己减，不发请求 */
export function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${m}:${String(ss).padStart(2, '0')}`;
}

export function fmtAgo(ms: number, nowMs: number = Date.now()): string {
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)} 小时前`;
  return `${Math.floor(sec / 86_400)} 天前`;
}

/** 统一文案（需求 §7）。金额用紧凑口径，时点单独加在 UI 的副行里 */
export function eventText(e: WatchEvent, name: string): string {
  const d = e.data ?? {};
  const detail = typeof d.detail === 'string' && d.detail ? `（${d.detail}）` : '';
  switch (e.type) {
    case 'hit.bounty':
      return d.value === 'none'
        ? `${name} 没有悬赏了`
        : `${name} 有悬赏了${d.count ? `（${d.count} 条，合计 ${money(Number(d.total ?? 0))}）` : ''}`;
    case 'hit.state':
      if (d.value === 'hospital') return `${name} 住院了`;
      if (d.value === 'jail') return `${name} 进监狱了`;
      return `${name} 状态恢复 OK`;
    case 'hit.loc':
      if (d.value === 'flying') return `${name} 起飞了${detail}`;
      if (d.value === 'abroad') return `${name} 到海外了${detail}`;
      return `${name} 回到 Torn`;
    case 'hit.online': return d.value === 'online' ? `${name} 上线了` : `${name} 下线了`;
    case 'hit.bazaar': return d.value === 'open' ? `${name} 摆摊开门` : `${name} 收摊了`;
    case 'sys.recovered': return `${name} 数据恢复`;
    default: return `${name} ${e.type}`;
  }
}

/** 批量通知正文：只列前 3 个名字，再补总数（此前少一个分隔符，拼成「A、B、C5 条变化」） */
export function batchText(names: string[], count: number): string {
  const head = names.slice(0, 3).join('、');
  return count > 1 ? `${head} 等 ${count} 条变化` : `${head} 有变化`;
}

/** 数据时点副标题：悬赏/摆摊都是服务端快照，必须标出来（需求「诚实性」原则） */
export function eventSourceNote(e: WatchEvent): string | null {
  const ts = Number((e.data ?? {}).ts ?? 0);
  if (!ts) return null;
  if (e.type === 'hit.bounty') return `悬赏数据来自 ${new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false })}（官方缓存 5–10 分钟）`;
  if (e.type === 'hit.bazaar') return `摊位数据实时（${new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false })}）`;
  return null;
}

/** 列表一列只放得下维度名；精确到值看悬停与抽屉 */
export function summaryOfRules(r: WatchRules): string {
  const w = watchedOf(r);
  const parts = (Object.keys(w) as Dim[]).filter((d) => w[d].length).map((d) => DIM_LABEL[d]);
  return parts.length ? parts.join(' · ') : '未选监视项';
}

/** 悬停/页脚用：`状态（住院/OK）· 位置（Torn）` */
export function detailOfRules(r: WatchRules): string {
  const w = watchedOf(r);
  const parts = (Object.keys(w) as Dim[])
    .filter((d) => w[d].length)
    .map((d) => `${DIM_LABEL[d]}（${w[d].map((v) => valueLabel(d, v)).join('/')}）`);
  return parts.length ? parts.join(' · ') : '未选监视项';
}
