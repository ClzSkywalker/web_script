<template>
  <div class="page-section">
    <!-- 实时条失败 / 加载中：整区降级（§6），KPI 与收入区不受影响 -->
    <div v-if="!live" class="card ov-live-empty">
      <div class="panel-title">状态栏</div>
      <div class="dim" style="margin: 4px 0 8px">{{ error ? `实时状态加载失败：${error}` : '读取实时状态…' }}</div>
      <button v-if="error" class="btn btn-pri" :disabled="busy" @click="$emit('retry')">重试</button>
    </div>

    <div v-else class="ov-status" :class="{ 'ov-stale': stale }">
      <!-- 账号状态（D10：全页前提卡，在飞时 gym / crime 卡联动「暂停」） -->
      <div class="dk" :class="st.cls">
        <div class="hd" data-tip="全页前提卡（D10）：在飞时 gym / crime 卡自动标「暂停」；住院 / 监狱显示结束时刻；飞行中显示进度与落地倒计时"><span class="dot"></span>账号状态</div>
        <div class="ov-badge-row"><span class="badge" :class="st.badge">{{ st.label }}</span></div>
        <div v-if="st.travelPct != null" class="dash-bar ov-bar"><i :class="st.barCls" :style="{ width: st.travelPct + '%' }"></i></div>
        <div class="sub">{{ st.sub }}</div>
      </div>

      <!-- 三张 CD 卡（D15：医疗/增强剂画进度条——周期总长常量待 F2 #1 实测，未录得前退化为纯数字） -->
      <div v-for="cd in cds" :key="cd.key" class="dk" :class="cd.accent">
        <div class="hd" data-tip="D15：医疗 / 增强剂画进度条（比例 = 剩余 ÷ 周期总长，周期待 F2 实测录常量，未录得前纯数字）；药品 CD 纯数字；档位色就绪绿 / ≤15min 黄 / >15min 红"><span class="dot"></span>{{ cd.label }}</div>
        <div class="v">
          <span v-if="cd.ready" class="badge b-green">就绪</span>
          <template v-else>{{ cd.remainText }}</template>
        </div>
        <div v-if="cd.barPct != null" class="dash-bar ov-bar" :class="cd.barCls"><i :style="{ width: cd.barPct + '%' }"></i></div>
        <div class="sub">{{ cd.ready ? '可使用' : `完成 ${cd.doneAt}` }}</div>
      </div>

      <!-- 三张条卡（D11：能量 / 神经 / 心情，真实比例 + 满格时刻） -->
      <div v-for="b in bars" :key="b.key" class="dk" :class="b.accent">
        <div class="hd" data-tip="D11：能量 / 神经 / 心情，比例条为真实比例（current/max）；满格时刻来自官方 fulltime"><span class="dot"></span>{{ b.label }}</div>
        <div class="v">{{ b.cur }}<span class="of">/{{ b.max || '?' }}</span></div>
        <div class="dash-bar" :class="b.barCls"><i :style="{ width: b.pct + '%' }"></i></div>
        <div class="sub">{{ b.sub }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 状态栏（实时区）：CD 倒计时 / 比例条 / 飞行进度全部本地推演（D9 驻留不轮询），每秒 tick 由父视图下发
import { computed } from 'vue';
import { fmtTimeMs } from '../../lib/utils/format';
import type { LiveState } from '../../lib/stores/overview';

const props = defineProps<{
  live: LiveState | null;
  error: string | null;
  tick: number;
  busy: boolean;
  cdMaxSeen: Record<string, number>;
  /** 预填态：数据来自首屏快照、真实值尚未到达（降饱和显示，不冒充新数据） */
  stale?: boolean;
}>();
defineEmits<{ retry: [] }>();

const fmtSec = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  const mm = (m < 10 ? '0' : '') + m, two = (v: number) => (v < 10 ? '0' : '') + v;
  return h > 0 ? `${h}:${mm}:${two(ss)}` : `${m}:${two(ss)}`;
};
/** 毫秒时间戳 → 展示时区 HH:mm（统一走公共方法，不再自己 getHours） */
const clockOf = (tsMs: number): string => fmtTimeMs(tsMs);

const remainSec = (at: number, base: number): number => Math.max(0, base - Math.max(0, (props.tick - at) / 1000));

// ── 账号状态 ──
const st = computed(() => {
  const live = props.live;
  if (!live) return { cls: 'a-green', badge: 'b-green', label: '—', sub: '', travelPct: null as number | null, barCls: '' };
  const state = live.state || 'Okay';
  const until = live.stateUntilSec ? live.stateUntilSec * 1000 : null;
  const tv = live.travel;
  // 飞行进度：实测（2026-12-07）官方 travel 带 departed（出发时刻秒），落地时刻 = timestamp；
  // arrival 缺失时用 time_left 兜底（落地 ≈ 当前时刻 + time_left，进度条分母退化为无 → 只显倒计时）
  const arrivalMs = tv?.arrivalSec ? tv.arrivalSec * 1000
    : (tv?.timeLeftSec ? props.tick + tv.timeLeftSec * 1000 : null);
  const departedMs = tv?.departedSec ? tv.departedSec * 1000 : null;
  const totalMs = arrivalMs != null && departedMs != null && arrivalMs > departedMs ? arrivalMs - departedMs : null;
  const flyRemain = arrivalMs != null ? Math.max(0, Math.floor((arrivalMs - props.tick) / 1000)) : null;
  const flyPct = arrivalMs != null && totalMs ? Math.min(100, Math.max(2, Math.round((1 - (flyRemain ?? 0) * 1000 / totalMs) * 100))) : null;

  if (state === 'Traveling' && arrivalMs != null) {
    return {
      cls: 'a-blue', badge: 'b-blue',
      label: `飞行中 · ${tv?.destination || ''}`.trim(),
      sub: `落地 ${clockOf(arrivalMs)} · 还剩 ${fmtSec(flyRemain ?? 0)}`,
      travelPct: flyPct, barCls: 'b-blue',
    };
  }
  if (state === 'Hospital') {
    return { cls: 'a-pink', badge: 'b-red', label: '住院中', sub: until ? `出院 ${clockOf(until)} 后即可用药` : (live.description || '治疗中'), travelPct: null, barCls: '' };
  }
  if (state === 'Jail') {
    return { cls: 'a-yellow', badge: 'b-yellow', label: '监狱中', sub: until ? `出狱 ${clockOf(until)} · 可 gym / crime` : (live.description || '服刑中'), travelPct: null, barCls: '' };
  }
  if (state === 'Abroad') {
    return { cls: 'a-blue', badge: 'b-blue', label: '在国外', sub: live.description || '海外滞留中', travelPct: null, barCls: '' };
  }
  return { cls: 'a-green', badge: 'b-green', label: state === 'Okay' ? '正常 · Okay' : (live.description || state), sub: '无异常', travelPct: null, barCls: '' };
});

// ── CD 卡（D15 F2 实测修正：周期非固定（drug 4.7h / booster 19.5h 随用量变），查表不成立——
//    进度条分母 = 本地观测 maxSeen（store 持久化，观测更新）；无观测 → barPct null 纯数字） ──
const CD_LABELS = { medical: '医疗 CD', drug: '药品 CD', booster: '增强剂 CD' } as const;

const cds = computed(() => {
  const live = props.live;
  if (!live) return [];
  const out = [];
  for (const key of ['medical', 'drug', 'booster'] as const) {
    const remain = remainSec(live.at, live.cds[key]);
    const ready = remain <= 0;
    const maxSeen = props.cdMaxSeen[key] ?? 0;
    const accent = ready ? 'a-green' : remain <= 15 * 60 ? 'a-yellow' : 'a-pink';
    out.push({
      key, label: CD_LABELS[key], accent,
      ready,
      remainText: fmtSec(remain),
      doneAt: clockOf(props.tick + remain * 1000),
      barPct: maxSeen > remain ? Math.max(2, Math.round((remain / maxSeen) * 100)) : null,
      barCls: ready ? 'b-green' : remain <= 15 * 60 ? 'b-yellow' : 'b-red',
    });
  }
  return out;
});

// ── 条卡（能量 / 神经 / 心情） ──
const bars = computed(() => {
  const live = props.live;
  if (!live) return [];
  const defs = [
    { key: 'energy', label: '能量', accent: 'a-blue', barCls: 'b-blue' },
    { key: 'nerve', label: '神经', accent: 'a-green', barCls: '' },
    { key: 'happy', label: '心情', accent: 'a-purple', barCls: 'b-purple' },
  ] as const;
  return defs.map((d) => {
    const b = live.bars[d.key];
    const pct = b.max > 0 ? Math.min(100, Math.round((b.cur / b.max) * 100)) : 0;
    // 满时刻 = 服务器时间 + fulltime（绝对时点，不受本地时钟漂移与网络延迟影响）
    const baseSec = live.serverTimeSec > 0 ? live.serverTimeSec : Math.floor(props.tick / 1000);
    const fullSecRaw = baseSec + b.fullSec;
    // 二次处理：秒位强制为 0、分钟取最近的 5 分钟节点（Torn 能量/神经恢复只在 XX:X0/X5 打点）
    const fullSecAligned = Math.floor(fullSecRaw / 300) * 300;
    const fullMs = b.fullSec > 0 ? fullSecAligned * 1000 : null;
    return {
      ...d,
      cur: b.cur, max: b.max, pct,
      sub: b.cur >= b.max ? '已满' : fullMs ? `${clockOf(fullMs)} 满` : '回复中',
    };
  });
});
</script>
