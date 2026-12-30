<template>
  <div class="page-section">
    <!-- 实时条失败 / 加载中：整区降级（§6），KPI 与收入区不受影响 -->
    <div v-if="!live" class="card ov-live-empty">
      <div class="panel-title">状态栏</div>
      <div class="dim" style="margin: 4px 0 8px">{{ error ? `实时状态加载失败：${error}` : '读取实时状态…' }}</div>
      <button v-if="error" class="btn btn-pri" :disabled="busy" @click="$emit('retry')">重试</button>
    </div>

    <div v-else class="ov-status" :class="{ 'ov-stale': stale }">
      <!-- 账号状态（D10：全页前提卡；2026-12-30 起飞行目的地/进度条/剩余并入 KPI 区飞花净利卡） -->
      <div class="dk" :class="st.cls">
        <div class="hd" data-tip="全页前提卡（D10）：显示当前状态（正常 / 住院 / 监狱 / 飞行 / 国外）；住院 / 监狱显示结束时刻；飞行中只留落地时刻，目的地与进度条见飞花净利卡"><span class="dot"></span>账号状态</div>
        <div class="ov-badge-row"><span class="badge" :class="st.badge">{{ st.label }}</span></div>
        <div class="sub">{{ st.sub }}</div>
      </div>

      <!-- 三张 CD 卡（D15：医疗/增强剂画进度条——周期总长常量待 F2 #1 实测，未录得前退化为纯数字）。
           2026-12-30：卡片可点跳转 Torn 对应页；药品 CD 并入「吃药」卡数据 -->
      <div v-for="cd in cds" :key="cd.key" class="dk" :class="[cd.accent, cd.url ? 'clk' : '']" :title="cd.title" :role="cd.url ? 'link' : undefined" :tabindex="cd.url ? 0 : undefined" @click="onJump(cd.url)" @keydown.enter="onJump(cd.url)">
        <div class="hd" data-tip="进度条比例 = 剩余 ÷ 分母：药品 24h / 增强剂 48h（官方上限，用户 2026-12-30 提供）恒定可画；医疗上限随药品种类变化，按本周期观测峰值学习（剩余回升即重置）；档位色就绪绿 / ≤15min 黄 / >15min 红"><span class="dot"></span>{{ cd.label }}</div>
        <div class="v">
          <span v-if="cd.ready" class="badge b-green">就绪</span>
          <template v-else>{{ cd.remainText }}</template>
        </div>
        <div v-if="cd.barPct != null" class="dash-bar ov-bar" :class="cd.barCls"><i :style="{ width: cd.barPct + '%' }"></i></div>
        <div class="sub">{{ cd.ready ? '可使用' : `完成 ${cd.doneAt}` }}</div>
        <!-- 2026-12-30 用户裁定：并入的「吃药」统计用醒目微列（原小字副标不显眼） -->
        <div v-if="cd.drugsMini" class="gym-mini ov-mini3">
          <div><span>今日吃药</span><b>{{ cd.drugsMini.total }}</b></div>
          <div><span>xan</span><b>{{ cd.drugsMini.xan }}</b></div>
          <div><span>ext</span><b>{{ cd.drugsMini.ext }}</b></div>
        </div>
      </div>

      <!-- 三张条卡（D11：能量 / nerve / 心情，真实比例 + 满格时刻）。
           2026-12-30 用户裁定：能量可点去锻炼；nerve 卡并入 crime 收入 / nerve 消耗（原 KPI 区两卡），
           两者用醒目微列展示，标题按用户口径叫 nerve，可点去犯罪页 -->
      <div v-for="b in bars" :key="b.key" class="dk" :class="[b.accent, b.url ? 'clk' : '']" :title="b.title" :role="b.url ? 'link' : undefined" :tabindex="b.url ? 0 : undefined" @click="onJump(b.url)" @keydown.enter="onJump(b.url)">
        <div class="hd" :data-tip="b.tip || null"><span class="dot"></span>{{ b.label }}</div>
        <div class="v">{{ b.cur }}<span class="of">/{{ b.max || '?' }}</span></div>
        <div class="dash-bar" :class="b.barCls"><i :style="{ width: b.pct + '%' }"></i></div>
        <div class="sub">{{ b.sub }}</div>
        <div v-if="b.mini" class="gym-mini" :class="b.mini.cols === 2 ? 'ov-mini2' : 'ov-mini1'">
          <div v-for="(cell, ci) in b.mini.cells" :key="ci" :title="cell.tip"><span>{{ cell.label }}</span><b>{{ cell.value }}</b></div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 状态栏（实时区）：CD 倒计时 / 比例条 / 飞行进度全部本地推演（D9 驻留不轮询），每秒 tick 由父视图下发。
// 2026-12-30 用户裁定：卡片点击跳转 Torn 对应页（红线评估=纯导航，见 jumpTargets.ts）；
// 药品 CD 并入「吃药」数据、神经并入 crime 收入 / nerve 消耗（原 KPI 区三卡随之撤销）。
// 飞行状态推导共享在 travelStatus.ts（飞花净利卡用同一份，防两处口径漂移）。
import { computed } from 'vue';
import { fmtTimeMs, fmtShort, fmtInt, fmtCountdown } from '../../lib/utils/format';
import type { LiveState } from '../../lib/stores/overview';
import type { OverviewLocal } from '../../lib/app/overview';
import { CD_CAP_SEC } from '../../lib/app/overview';
import { TORN_URLS, openTorn } from './jumpTargets';
import { travelStatus } from './travelStatus';

const props = defineProps<{
  live: LiveState | null;
  /** 本地账本（今日口径统计）：为 null 时只显示实时条，合并进来的统计行隐藏 */
  local: OverviewLocal | null;
  error: string | null;
  tick: number;
  busy: boolean;
  cdMaxSeen: Record<string, number>;
  /** 预填态：数据来自首屏快照、真实值尚未到达（降饱和显示，不冒充新数据） */
  stale?: boolean;
}>();
defineEmits<{ retry: [] }>();

/** 卡片跳转（只导航，不代玩家操作） */
function onJump(url?: string): void {
  if (url) openTorn(url);
}

/** 毫秒时间戳 → 展示时区 HH:mm（统一走公共方法，不再自己 getHours） */
const clockOf = (tsMs: number): string => fmtTimeMs(tsMs);

const remainSec = (at: number, base: number): number => Math.max(0, base - Math.max(0, (props.tick - at) / 1000));

// ── 账号状态 ──
const st = computed(() => {
  const live = props.live;
  if (!live) return { cls: 'a-green', badge: 'b-green', label: '—', sub: '' };
  const state = live.state || 'Okay';
  const until = live.stateUntilSec ? live.stateUntilSec * 1000 : null;
  if (state === 'Traveling') {
    // 目的地 / 进度条 / 剩余倒计时并入飞花净利卡（travelStatus 共享），这里只留落地时刻
    const fly = travelStatus(live, props.tick);
    return {
      cls: 'a-blue', badge: 'b-blue',
      label: '飞行中',
      sub: fly ? `落地 ${fly.arrivalClock}` : (live.description || '飞行中'),
    };
  }
  if (state === 'Hospital') {
    return { cls: 'a-pink', badge: 'b-red', label: '住院中', sub: until ? `出院 ${clockOf(until)} 后即可用药` : (live.description || '治疗中') };
  }
  if (state === 'Jail') {
    return { cls: 'a-yellow', badge: 'b-yellow', label: '监狱中', sub: until ? `出狱 ${clockOf(until)} · 可 gym / crime` : (live.description || '服刑中') };
  }
  if (state === 'Abroad') {
    return { cls: 'a-blue', badge: 'b-blue', label: '在国外', sub: live.description || '海外滞留中' };
  }
  return { cls: 'a-green', badge: 'b-green', label: state === 'Okay' ? '正常 · Okay' : (live.description || state), sub: '无异常' };
});

// ── CD 卡（D15 F2 实测修正：周期非固定（drug 4.7h / booster 19.5h 随用量变），查表不成立——
//    进度条分母 = 本地观测 maxSeen（store 持久化，观测更新）；无观测 → barPct null 纯数字） ──
const CD_LABELS = { medical: '医疗 CD', drug: '药品 CD', booster: '增强剂 CD' } as const;

const cds = computed(() => {
  const live = props.live;
  if (!live) return [];
  // 跳转目标（jumpTargets.ts）：帮派武器库「医疗 / 消耗品」子分类 hash 待实机核对，先都落武器库整页
  const JUMP = {
    medical: { url: TORN_URLS.factionArmoury, title: '打开帮派武器库（医疗分类的精确跳转待实机核对，先到武器库整页）' },
    drug: { url: TORN_URLS.itemsDrugs, title: '打开 Torn 背包 · 药（Drugs）分类' },
    booster: { url: TORN_URLS.factionArmoury, title: '打开帮派武器库（消耗品分类的精确跳转待实机核对，先到武器库整页）' },
  } as const;
  const drugs = props.local?.drugs;
  // 药品 CD 卡并入「吃药」统计（2026-12-30 用户裁定用醒目微列标注，不再走小字副标）
  const drugMini = drugs ? { total: drugs.total, xan: drugs.xan, ext: drugs.ext } : null;
  const out = [];
  for (const key of ['medical', 'drug', 'booster'] as const) {
    const remain = remainSec(live.at, live.cds[key]);
    const ready = remain <= 0;
    // 分母（D15 v0.23.24）：药品/增强剂 = 官方上限（24h / 48h，用户 2026-12-30 提供）；医疗 = 本周期观测峰值
    const cap = CD_CAP_SEC[key];
    const denom = cap ?? (props.cdMaxSeen[key] ?? 0);
    const accent = ready ? 'a-green' : remain <= 15 * 60 ? 'a-yellow' : 'a-pink';
    out.push({
      key, label: CD_LABELS[key], accent,
      url: JUMP[key].url, title: JUMP[key].title,
      drugsMini: key === 'drug' ? drugMini : null,
      ready,
      remainText: fmtCountdown(remain),
      doneAt: clockOf(props.tick + remain * 1000),
      barPct: denom > 0 && denom > remain ? Math.min(100, Math.max(2, Math.round((remain / denom) * 100))) : null,
      barCls: ready ? 'b-green' : remain <= 15 * 60 ? 'b-yellow' : 'b-red',
    });
  }
  return out;
});

// ── 条卡（能量 / nerve / 心情） ──
/** 微列单元（label 上、粗体数值下，gym-mini 语言） */
interface BarMiniCell { label: string; value: string; tip?: string }

interface BarDef {
  key: 'energy' | 'nerve' | 'happy';
  label: string;
  accent: string;
  barCls: string;
  url?: string;
  title?: string;
  tip?: string;
  /** 卡内并入的今日统计微列（账本就绪时显示）：cols = 列数 */
  mini?: { cols: 1 | 2; cells: BarMiniCell[] };
}

const bars = computed(() => {
  const live = props.live;
  if (!live) return [];
  const local = props.local;
  const crime = local?.crime;
  const nerve = local?.nerve;
  const defs: readonly BarDef[] = [
    { key: 'energy', label: '能量', accent: 'a-blue', barCls: 'b-blue', url: TORN_URLS.gym, title: '打开 Torn 锻炼页（gym）',
      tip: '能量条 = D11 官方 bars（比例 + 满格时刻）；今日消耗 = 当日所有带 energy_used 的官方日志求和（Gym train / 攻击 / 打猎等）' },
    { key: 'nerve', label: 'nerve', accent: 'a-green', barCls: '', url: TORN_URLS.crimes, title: '打开 Torn 犯罪页',
      tip: 'nerve 条 = D11 官方 bars（比例 + 满格时刻）；crime 收入 = D14 现金收益 + 犯罪掉落物品按公共查价估值（含物折）；nerve 消耗 = D16 官方日志逐条求和' },
    { key: 'happy', label: '心情', accent: 'a-purple', barCls: 'b-purple' },
  ];
  return defs.map((d) => {
    const b = live.bars[d.key];
    const pct = b.max > 0 ? Math.min(100, Math.round((b.cur / b.max) * 100)) : 0;
    // 满时刻 = 服务器时间 + fulltime（绝对时点，不受本地时钟漂移与网络延迟影响）
    const baseSec = live.serverTimeSec > 0 ? live.serverTimeSec : Math.floor(props.tick / 1000);
    const fullSecRaw = baseSec + b.fullSec;
    // 二次处理：秒位强制为 0、分钟取最近的 5 分钟节点（Torn 能量/神经恢复只在 XX:X0/X5 打点）
    const fullSecAligned = Math.floor(fullSecRaw / 300) * 300;
    const fullMs = b.fullSec > 0 ? fullSecAligned * 1000 : null;
    // 卡内并入的今日统计微列（2026-12-30 用户裁定：醒目粗体，不用小字副标），账本未就绪时不显示
    let mini: BarDef['mini'] | null = null;
    if (d.key === 'energy' && local) {
      mini = { cols: 1, cells: [{ label: '今日消耗', value: fmtInt(local.energyUsed), tip: '当日所有带 energy_used 的官方日志逐条求和（Gym train / 攻击 / 打猎等），官方无消耗累计字段（D6）' }] };
    } else if (d.key === 'nerve' && crime && nerve) {
      mini = { cols: 2, cells: [
        { label: 'crime 收入', value: fmtShort(crime.total), tip: `crime 收入 = 现金收益 + 犯罪掉落物品按公共查价估值（D14 含物折口径）；今日 crime 耗 nerve ${nerve.crime}` },
        { label: 'nerve 消耗', value: String(nerve.total), tip: `nerve 消耗 = 官方日志逐条求和（D16）：crime ${nerve.crime} · bust ${nerve.bust}` },
      ] };
    }
    return {
      ...d,
      cur: b.cur, max: b.max, pct,
      sub: b.cur >= b.max ? '已满' : fullMs ? `${clockOf(fullMs)} 满` : '回复中',
      mini,
    };
  });
});
</script>
