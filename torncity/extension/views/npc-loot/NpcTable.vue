<template>
  <section class="card nl-tbl-card">
    <div class="nl-card-h">
      <span class="nl-card-t">NPC 排期</span>
      <span class="nl-card-s">{{ subtitle }}</span>
      <span class="nl-grow"></span>
      <span class="nl-legend">
        <template v-if="fallback">
          <span><i style="background:#ef4444"></i>住院中（有预计出院倒计时）</span>
          <span><i style="background:#4ade80"></i>已出院（仅官方等级文本）</span>
        </template>
        <template v-else>
          <span><i style="background:#e94560"></i>本轮已到 L4（准备 / 可参与）</span>
          <span><i style="background:#ef4444"></i>可能正在打</span>
          <span><i style="background:#6b7280"></i>本轮不打（灰显）</span>
        </template>
      </span>
    </div>

    <!-- ── 降级态：官方列集（无排期 / 顺序 / 血量 / 到 L4 推算） ── -->
    <template v-if="fallback">
      <ShellTable :shell="fallbackShell" bare>
        <tr v-for="o in officialRows" :key="o.id">
          <td class="sticky-col">
            <div class="nl-npc-cell">
              <div class="nl-npc-name">{{ o.name }}<span v-if="o.seasonLabel" class="nl-season">季节 {{ o.seasonLabel }}</span></div>
              <span class="nl-npc-hint">{{ o.available ? '降级态：仅官方状态' : '状态不可用' }}</span>
            </div>
          </td>
          <td>
            <template v-if="!o.available"><span class="badge b-gray">不可用</span></template>
            <template v-else-if="o.inHospital">
              <span class="badge b-red">住院中</span>
              <div v-if="o.defeatedBy" class="nl-npc-hint" style="margin-top:2px">{{ o.defeatedBy }}</div>
            </template>
            <span v-else class="badge b-green">已出院</span>
          </td>
          <td>
            <div v-if="o.inHospital && o.until != null" class="nl-tcell" :title="`TCT ${fmtUtcClock(o.until)}`">
              <b class="nl-num">{{ fmtLocalTime(o.until) }}</b>
              <span>预计出院 · TCT {{ fmtUtcTime(o.until) }}</span>
            </div>
            <div v-else class="nl-tcell">
              <b class="nl-dim">—</b>
              <span>开始时间不可得</span>
            </div>
          </td>
          <td>
            <span v-if="!o.available || o.inHospital" class="nl-dim">—</span>
            <span v-else-if="o.levelText" class="badge b-gray">{{ o.levelText }}</span>
            <span v-else class="badge b-gray">非活动期 / 不可攻击</span>
          </td>
          <td>
            <b v-if="o.inHospital && o.remainSec != null" class="nl-num nl-c-yellow">{{ formatCountdown(o.remainSec) }}</b>
            <span v-else class="nl-dim">—</span>
          </td>
          <td>
            <div class="nl-ops">
              <a :href="profileUrl(o.id)" target="_blank" rel="noopener noreferrer">资料</a>
              <a v-if="canFallbackAttack(o)" :href="attackUrl(o.id)" target="_blank" rel="noopener noreferrer">去打</a>
              <span v-else class="nl-off">去打</span>
            </div>
          </td>
        </tr>
      </ShellTable>
      <div class="nl-cards">
        <div v-for="o in officialRows" :key="o.id" class="nl-mcard">
          <div class="nl-mc-top">
            <span class="nl-npc-name">{{ o.name }}<span v-if="o.seasonLabel" class="nl-season">季节 {{ o.seasonLabel }}</span></span>
            <div class="nl-mc-links">
              <a :href="profileUrl(o.id)" target="_blank" rel="noopener noreferrer">资料</a>
              <a v-if="canFallbackAttack(o)" :href="attackUrl(o.id)" target="_blank" rel="noopener noreferrer">去打</a>
              <span v-else class="nl-off">去打</span>
            </div>
          </div>
          <div class="nl-mc-badges">
            <template v-if="!o.available"><span class="badge b-gray">不可用</span></template>
            <template v-else-if="o.inHospital">
              <span class="badge b-red">住院中</span>
              <span v-if="o.defeatedBy" class="badge b-gray">{{ o.defeatedBy }}</span>
            </template>
            <template v-else>
              <span class="badge b-green">已出院</span>
              <span v-if="o.levelText" class="badge b-gray">{{ o.levelText }}</span>
              <span v-else class="badge b-gray">非活动期 / 不可攻击</span>
            </template>
          </div>
          <div class="nl-mc-grid">
            <div>
              <label>{{ o.inHospital ? '预计出院' : '开始时间' }}</label>
              <template v-if="o.inHospital && o.until != null">
                <b class="nl-num">{{ fmtLocalTime(o.until) }}</b>
                <em>TCT {{ fmtUtcTime(o.until) }}</em>
              </template>
              <template v-else>
                <b class="nl-dim">—</b>
                <em>降级态不可得</em>
              </template>
            </div>
            <div>
              <label>出院倒计时</label>
              <template v-if="o.inHospital && o.remainSec != null">
                <b class="nl-num nl-c-yellow">{{ formatCountdown(o.remainSec) }}</b>
                <em>后出院</em>
              </template>
              <b v-else class="nl-dim">—</b>
            </div>
            <div>
              <label>等级 / 到 L4</label>
              <b class="nl-dim">—</b>
              <em>降级态不推算</em>
            </div>
          </div>
          <div class="nl-mc-hint">降级态：仅显示官方 state / details / until，不伪造排期与等级推算</div>
        </div>
      </div>
    </template>

    <!-- ── 正常：LZPT 完整视图 ── -->
    <template v-else>
      <ShellTable :shell="shell" bare>
        <tr v-for="r in view.rows" :key="r.id" :class="rowClass(r)">
          <td class="sticky-col"><span class="nl-ord" :class="{ hot: r.hot || r.liveCandidate }">{{ r.orderIndex }}</span></td>
          <td>
            <div class="nl-npc-cell">
              <div class="nl-npc-name">{{ r.name }}<span v-if="r.seasonLabel" class="nl-season">季节 {{ r.seasonLabel }}</span></div>
              <span v-for="(h, i) in r.hints" :key="i" class="nl-npc-hint" :class="{ warn: h.warn }">{{ h.text }}</span>
            </div>
          </td>
          <td>
            <span v-if="r.inHospital" class="badge b-red">住院中</span>
            <span v-else class="badge b-green">已出院</span>
          </td>
          <td>
            <div class="nl-tcell" :title="`TCT ${fmtUtcClock(r.hospOut)}`">
              <b class="nl-num">{{ fmtStartTime(r.hospOut) }}</b>
              <span>{{ r.inHospital ? '预计出院' : '周期起点' }} · TCT {{ fmtStartTimeTct(r.hospOut) }}</span>
            </div>
          </td>
          <td>
            <span v-if="r.inHospital" class="badge b-gray">—</span>
            <span v-else-if="r.level === 4" class="badge b-green">L4 · 常规目标</span>
            <span v-else-if="r.level === 5" class="badge b-purple">L5 · 满级</span>
            <span v-else class="badge b-gray">L{{ r.level }}</span>
          </td>
          <td>
            <div v-if="r.inHospital" class="nl-tcell">
              <b class="nl-num nl-c-yellow">{{ formatCountdown(Math.max(0, r.hospOut - view.nowSec)) }}</b>
              <span>后出院 → L1</span>
            </div>
            <span v-else-if="r.level >= 5" class="nl-dim">已满级</span>
            <div v-else class="nl-tcell">
              <b class="nl-num">{{ formatCountdown(r.toNextSec ?? 0) }}</b>
              <span>→ L{{ r.nextLevel }}</span>
            </div>
          </td>
          <td>
            <span v-if="r.inHospital" class="nl-dim">—</span>
            <div v-else-if="r.level >= 4" class="nl-tcell">
              <b class="nl-c-green">已达 L4</b>
              <span>已过 {{ formatElapsed(r.sinceL4Sec ?? 0) }}</span>
            </div>
            <div v-else class="nl-tcell">
              <b class="nl-num">{{ formatCountdown(r.toL4Sec ?? 0) }}</b>
              <span>{{ fmtLocalTime(r.l4At) }} → L4</span>
            </div>
          </td>
          <td>
            <div class="nl-life">
              <div class="nl-lb"><i :class="lifeTone(r.lifePct)" :style="{ width: (r.lifePct ?? 0) + '%' }"></i></div>
              <span class="nl-life-v">{{ formatLife(r.lifeCurrent) }} / {{ formatLife(r.lifeMax) }}{{ r.lifePct != null ? `（${r.lifePct}%）` : '' }}</span>
            </div>
          </td>
          <td>
            <span v-if="r.next" class="badge b-blue">本轮参战</span>
            <span v-else class="badge b-gray">不打</span>
          </td>
          <td>
            <div class="nl-ops">
              <a :href="profileUrl(r.id)" target="_blank" rel="noopener noreferrer">资料</a>
              <a v-if="r.next && !r.inHospital" :href="attackUrl(r.id)" target="_blank" rel="noopener noreferrer">去打</a>
              <span v-else class="nl-off" :title="r.inHospital ? '住院中' : '本轮不打'">去打</span>
            </div>
          </td>
        </tr>
      </ShellTable>

      <div class="nl-cards">
        <div v-for="r in view.rows" :key="r.id" class="nl-mcard" :class="cardClass(r)">
          <div class="nl-mc-top">
            <span class="nl-ord" :class="{ hot: r.hot || r.liveCandidate }">{{ r.orderIndex }}</span>
            <span class="nl-npc-name">{{ r.name }}<span v-if="r.seasonLabel" class="nl-season">季节 {{ r.seasonLabel }}</span></span>
            <div class="nl-mc-links">
              <a :href="profileUrl(r.id)" target="_blank" rel="noopener noreferrer">资料</a>
              <a v-if="r.next && !r.inHospital" :href="attackUrl(r.id)" target="_blank" rel="noopener noreferrer">去打</a>
              <span v-else class="nl-off">去打</span>
            </div>
          </div>
          <div class="nl-mc-badges">
            <span v-if="r.inHospital" class="badge b-red">住院中</span>
            <span v-else class="badge b-green">已出院</span>
            <span v-if="r.inHospital" class="badge b-gray">—</span>
            <span v-else-if="r.level === 4" class="badge b-green">L4 · 常规目标</span>
            <span v-else-if="r.level === 5" class="badge b-purple">L5 · 满级</span>
            <span v-else class="badge b-gray">L{{ r.level }}</span>
            <span v-if="r.next" class="badge b-blue">本轮参战</span>
            <span v-else class="badge b-gray">不打</span>
            <span v-if="r.liveCandidate" class="badge b-red">可能正在打</span>
          </div>
          <div class="nl-mc-grid">
            <div>
              <label>{{ r.inHospital ? '预计出院' : '开始时间' }}</label>
              <b class="nl-num">{{ r.inHospital ? fmtLocalTime(r.hospOut) : fmtStartTime(r.hospOut) }}</b>
              <em>TCT {{ fmtStartTimeTct(r.hospOut) }}</em>
            </div>
            <div>
              <label>升级倒计时</label>
              <template v-if="r.inHospital">
                <b class="nl-num nl-c-yellow">{{ formatCountdown(Math.max(0, r.hospOut - view.nowSec)) }}</b>
                <em>后出院 → L1</em>
              </template>
              <template v-else-if="r.level >= 5"><b class="nl-dim">已满级</b></template>
              <template v-else>
                <b class="nl-num">{{ formatCountdown(r.toNextSec ?? 0) }}</b>
                <em>→ L{{ r.nextLevel }}</em>
              </template>
            </div>
            <div>
              <label>距 L4</label>
              <template v-if="r.inHospital"><b class="nl-dim">—</b></template>
              <template v-else-if="r.level >= 4">
                <b class="nl-c-green">已达 L4</b>
                <em>已过 {{ formatElapsed(r.sinceL4Sec ?? 0) }}</em>
              </template>
              <template v-else>
                <b class="nl-num">{{ formatCountdown(r.toL4Sec ?? 0) }}</b>
                <em>{{ fmtLocalTime(r.l4At) }} → L4</em>
              </template>
            </div>
          </div>
          <div class="nl-mc-life">
            <span>血量</span>
            <div class="nl-lb"><i :class="lifeTone(r.lifePct)" :style="{ width: (r.lifePct ?? 0) + '%' }"></i></div>
            <span class="nl-num">{{ formatLife(r.lifeCurrent) }} / {{ formatLife(r.lifeMax) }}</span>
          </div>
          <div v-for="(h, i) in r.hints" :key="i" class="nl-mc-hint" :class="{ warn: h.warn }">{{ h.text }}</div>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
// NPC 排期表（技术文档 §6.2）：桌面表 + 移动卡片双 DOM（≤719px CSS 切换）；降级态用官方列集，不画不可得列。
// 只读 view；外链新标签页打开，住院中 / 本轮不打时「去打」为不可点灰字。
// 桌面表走 ShellTable 定宽契约（docs/common/UI布局规范.md §1.5 / §1.2）：列宽是常量、窄视口横滚、首列冻结；
// 移动卡片列表（.nl-cards）不是表，不在本次迁移范围内。
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import {
  attackUrl, fmtLocalTime, fmtStartTime, fmtStartTimeTct, fmtUtcClock, fmtUtcTime,
  formatCountdown, formatElapsed, formatLife, lifeTone, profileUrl,
  type NpcLootView, type NpcRow, type OfficialRow,
} from '../../lib/npc-loot';

const props = defineProps<{ view: NpcLootView }>();

/** 桌面表列集：Σw = 1012（原表 min-width 980px，宽出的是各列内容余量）；首列冻结 */
const COLS: TableCol[] = [
  { key: 'ord', label: '#', w: 40, group: 'basic', sticky: true },
  { key: 'npc', label: 'NPC / 行内提示', w: 168, group: 'basic' },
  { key: 'state', label: '状态', w: 76, group: 'basic' },
  { key: 'start', label: '开始时间', w: 128, group: 'basic' },
  { key: 'level', label: '当前等级', w: 108, group: 'basic' },
  { key: 'upgrade', label: '升级倒计时', w: 104, group: 'basic' },
  { key: 'toL4', label: '距 L4', w: 104, group: 'basic' },
  { key: 'life', label: '血量', w: 136, group: 'basic' },
  { key: 'round', label: '本轮', w: 88, group: 'basic' },
  { key: 'ops', label: '操作', w: 60, group: 'basic' },
];
/** 表头释义：原 `血量` 列的 title（问号气泡由 ShellTable 出） */
const TIPS: Record<string, string> = { life: '来自 LZPT，仅供参考' };
const shell = tableShell(COLS, { sortable: false, tips: TIPS });

/** 降级态列集（官方列集）：Σw = 760（原 thin 表 min-width 760px）；首列冻结 */
const FALLBACK_COLS: TableCol[] = [
  { key: 'npc', label: 'NPC', w: 200, group: 'basic', sticky: true },
  { key: 'state', label: '状态', w: 104, group: 'basic' },
  { key: 'start', label: '开始时间 / 预计出院', w: 140, group: 'basic' },
  { key: 'level', label: '当前等级（官方文本）', w: 148, group: 'basic' },
  { key: 'countdown', label: '出院倒计时', w: 100, group: 'basic' },
  { key: 'ops', label: '操作', w: 68, group: 'basic' },
];
const fallbackShell = tableShell(FALLBACK_COLS, { sortable: false });

const fallback = computed<boolean>(() => props.view.phase === 'fallback');
const officialRows = computed<OfficialRow[]>(() => props.view.officialRows ?? []);
const subtitle = computed<string>(() => (fallback.value
  ? '官方降级态 · 常驻 + 当月季节 NPC'
  : `共 ${props.view.rows.length} 只 · 按本轮顺序（order）排序 · 推算等级 = 距出院时间`));

function rowClass(r: NpcRow): Record<string, boolean> {
  const v = props.view;
  return {
    'nl-row--live': v.liveTargetId === r.id,
    'nl-row--hot': v.liveTargetId !== r.id && r.hot,
    'nl-row--dim': !r.next,
  };
}
function cardClass(r: NpcRow): Record<string, boolean> {
  const v = props.view;
  const live = v.liveTargetId === r.id;
  return { live, hot: !live && r.hot, dimmed: !r.next };
}
function canFallbackAttack(o: OfficialRow): boolean {
  return o.available && !o.inHospital && o.levelText != null;
}
</script>
