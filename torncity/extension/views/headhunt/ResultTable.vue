<template>
  <div class="card">
    <div class="panel-title" style="justify-content:flex-start;gap:8px">
      <span>结果</span>
      <span class="badge" :class="rows.length ? 'b-green' : 'b-yellow'">{{ rows.length }} 人达标</span>
      <span class="dim" style="font-size:11px">{{ coverText }}</span>
      <span style="flex:1"></span>
      <label class="field"><input v-model="fullCols" type="checkbox"> 全字段</label>
      <button class="btn" :disabled="!rows.length" @click="emit('export')">导出 CSV</button>
    </div>

    <div class="tbl-wrap">
      <table class="emp" :style="tableStyle">
        <colgroup>
          <col v-for="c in cols" :key="c.key" :style="{ width: c.width }">
        </colgroup>
        <thead>
          <tr>
            <th v-for="c in cols" :key="c.key" :class="[{ num: c.num }, c.cls]"
                :title="c.tip" @click="c.key !== 'icons' && c.key !== 'act' && c.key !== 'note' && toggleSort(c.key)">
              {{ c.label }}<span v-if="sort.key === c.key" class="sort-ind">{{ sort.dir === 2 ? '▼' : '▲' }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-if="!shown.length">
            <tr><td :colspan="cols.length">
              <div class="empty">
                <div class="t">{{ emptyTitle }}</div>
                <div class="d">{{ emptyHint }}</div>
              </div>
            </td></tr>
          </template>
          <template v-for="r in shown" :key="r.playerId">
            <tr :class="{ picked: expanded === r.playerId }" @click="expanded = expanded === r.playerId ? null : r.playerId">
              <td>
                <a class="user-link" :href="`https://www.torn.com/profiles.php?XID=${r.playerId}`" target="_blank" rel="noreferrer">{{ r.name }}</a>
                <span v-if="props.marks?.[r.playerId]?.tag === 'new'" class="mk mk-new" title="上次运行里没有这个人">新</span>
                <span v-if="props.marks?.[r.playerId]?.tag === 'mine'" class="mk mk-mine" title="已是我司员工">已入职</span>
              </td>
              <td class="ic-col">
                <span class="ic-list">
                  <StatusIcon v-for="ic in r.icons" :key="ic.id" :icon="ic" class="ic" />
                  <span v-if="!r.icons.length" class="na" title="该来源不返回状态图标">—</span>
                </span>
              </td>
              <template v-if="fullCols">
                <td class="num">{{ r.level ?? na('员工名单不含等级，要 profile（1 请求/人），默认不拉') }}</td>
              </template>
              <td class="num ws-cell">
                <b>{{ kfmt(r.ws) }}</b>
                <span v-if="props.marks?.[r.playerId]?.tag === 'ws'" class="mk"
                      :class="(props.marks?.[r.playerId]?.delta ?? 0) > 0 ? 'mk-up' : 'mk-down'">
                  {{ fmtDelta(props.marks?.[r.playerId]?.delta ?? 0) }}
                </span>
                <span class="at">核验于 {{ agoText(r.wsAt) }}</span>
              </td>
              <template v-if="fullCols">
                <td class="ell" :title="jobText(r)">{{ jobText(r) }}</td>
                <td class="num">{{ r.tenure != null ? r.tenure + ' 天' : na('搜索接口不返回任职天数，没有替代来源') }}</td>
                <td class="num">{{ r.xan != null ? r.xan.toFixed(1) : na('要 profile（1 请求/人）') }}</td>
                <td class="num">{{ r.streak != null ? r.streak + ' 天' : na('要 profile（1 请求/人）') }}</td>
              </template>
              <template v-else-if="isSearch">
                <td class="ell" :title="jobText(r)">{{ jobText(r) }}</td>
                <td class="num">{{ r.level ?? '—' }}</td>
                <td class="num">{{ r.age != null ? r.age + ' 天' : '—' }}</td>
              </template>
              <template v-else>
                <td class="ell" :title="`${r.companyName ?? '—'}${r.position ? ' · ' + r.position : ''}`">{{ r.companyName ?? '—' }}<span v-if="r.position" class="dim"> · {{ r.position }}</span></td>
                <td class="num">{{ r.tenure != null ? r.tenure + ' 天' : '—' }}</td>
                <td class="num">{{ r.xan != null ? r.xan.toFixed(1) : '—' }}</td>
                <td class="num">{{ r.streak != null ? r.streak + ' 天' : '—' }}</td>
              </template>
              <td :title="activeTitle(r)">
                <span v-if="r.online" class="on" :class="'on-' + r.online.toLowerCase()">{{ onlineText(r.online) }}</span>
                <span v-if="r.online"> · </span>{{ activeText(r) }}
              </td>
              <td>
                <input class="in note-in" :value="r.note" placeholder="记一笔"
                       @click.stop @change="emit('note', r.playerId, ($event.target as HTMLInputElement).value)">
              </td>
              <td class="act-cell">
                <button class="btn" @click.stop="emit('copy', r.playerId)">复制文案</button>
                <button class="btn" title="打开 Torn 的写消息页（compose），内容你自己写、自己发；这里不记录任何东西"
                        @click.stop="emit('pitch', r.playerId)">发私信</button>
                <span v-if="r.contactedAt != null" class="ct"
                      :title="`官方日志 Message send：${contactedText(r.contactedAt)}给他发过消息，会被「最近 N 天内发过消息」挡掉`">
                  已联系
                </span>
              </td>
            </tr>
            <tr v-if="expanded === r.playerId" class="detail-row">
              <td :colspan="cols.length">
                <div class="detail">
                  <div class="kv"><span class="k">在职形态</span><span>{{ jobText(r) }}
                    <span class="dim">（{{ isSearch ? 'v2 /user/{id}/job' : '来自公司员工名单' }}）</span></span></div>
                  <div class="kv"><span class="k">数据时点</span><span>WS 核验于 {{ agoText(r.wsAt) }}（<code>v2 /user/{{ r.playerId }}/hof</code>）</span></div>
                  <div class="kv"><span class="k">状态图标</span><span>{{ r.icons.length ? r.icons.map((i) => i.description ? `${i.title}（${i.description}）` : i.title).join(' · ') : '该来源不返回图标' }}</span></div>
                  <div class="kv"><span class="k">发信记录</span><span>{{ r.contactedAt != null
                    ? `${contactedText(r.contactedAt)}给他发过消息（来自官方日志 Message send）`
                    : '官方日志里最近 N 天没有发给他的记录' }}</span></div>
                  <div class="kv"><span class="k">活跃</span><span>最后活跃 {{ activeText(r) }}
                    （{{ activeSource(r) }}）· 连续 {{ r.streak ?? '—' }} 天
                    · 日均 Xan {{ r.xan != null ? r.xan.toFixed(1) : '—' }}</span></div>
                  <div style="margin-top:6px">
                    <a class="btn" :href="`https://www.torn.com/profiles.php?XID=${r.playerId}`" target="_blank" rel="noreferrer">打开档案</a>
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <div class="dim" style="font-size:11px;margin-top:6px">
      {{ fullCols ? '「—」= 该来源拿不到这个字段（需求 §7.1 规格表）· ' : '' }}复制文案只写剪贴板，发送由你自己决定
    </div>
  </div>
</template>

<script setup lang="ts">
// 结果表：列配置与需求 §7.1 一一对应；「全字段」只切列集合，不改数据
import { computed, ref } from 'vue';
import { fmtDelta, sortRows, type ResultRow } from '../../lib/headhunt';
import StatusIcon from './StatusIcon.vue';
import { kfmt, ago } from '../../lib/utils/format';

const props = defineProps<{
  rows: ResultRow[]; isSearch: boolean; coverText: string; emptyTitle: string; emptyHint: string;
  /** 与上次运行的差异标记：key = playerId */
  marks?: Record<number, { tag: 'new' | 'gone' | 'ws' | 'mine'; delta?: number }>;
}>();
const emit = defineEmits<{
  note: [number, string]; copy: [number]; export: [];
  /** 私信：打开 Torn 消息系统的写消息页（compose） */
  pitch: [number];
}>();

interface Col { key: string; label: string; num?: boolean; cls?: string; tip?: string; width?: string }

const COMPANY_COLS: Col[] = [
  { key: 'name', label: '姓名', width: '150px' },
  { key: 'icons', label: '图标', tip: '官方 v2 /user/{id}/icons 的全部图标；弹性列，窗口有多宽就吃多宽，放不下自动换行' },
  { key: 'ws', label: '总 WS', num: true, tip: 'v2 /user/{id}/hof 实测值', width: '110px' },
  { key: 'company', label: '公司 · 职位', width: '160px' },
  { key: 'tenure', label: '任职', num: true, width: '86px' },
  { key: 'xan', label: '日均Xan', num: true, width: '86px' },
  { key: 'streak', label: '连续活跃', num: true, width: '92px' },
  { key: 'lastActive', label: '最后活跃', width: '96px' },
  { key: 'note', label: '备注', width: '132px', tip: '列宽收窄到 132px，省下的宽度全给图标列' },
  { key: 'act', label: '操作', width: '176px' },
];

const SEARCH_COLS: Col[] = [
  { key: 'name', label: '姓名', width: '150px' },
  { key: 'icons', label: '图标', tip: '官方 v2 /user/{id}/icons 的全部图标；弹性列，窗口有多宽就吃多宽，放不下自动换行' },
  { key: 'ws', label: '总 WS', num: true, width: '110px' },
  { key: 'job', label: '在职形态', width: '132px' },
  { key: 'level', label: '等级', num: true, width: '72px' },
  { key: 'age', label: '年龄', num: true, width: '86px' },
  { key: 'lastActive', label: '最后活跃', width: '96px' },
  { key: 'note', label: '备注', width: '132px', tip: '列宽收窄到 132px，省下的宽度全给图标列' },
  { key: 'act', label: '操作', width: '176px' },
];

const FULL_COLS: Col[] = [
  { key: 'name', label: '姓名', width: '150px' },
  { key: 'icons', label: '图标', tip: '官方 v2 /user/{id}/icons 的全部图标；弹性列，窗口有多宽就吃多宽，放不下自动换行' },
  { key: 'level', label: '等级', num: true, width: '72px' },
  { key: 'ws', label: '总 WS', num: true, width: '110px' },
  { key: 'job', label: '在职 / 公司·职位', width: '150px' },
  { key: 'tenure', label: '任职', num: true, width: '86px' },
  { key: 'xan', label: '日均Xan', num: true, width: '86px' },
  { key: 'streak', label: '连续活跃', num: true, width: '92px' },
  { key: 'lastActive', label: '最后活跃', width: '96px' },
  { key: 'note', label: '备注', width: '132px', tip: '列宽收窄到 132px，省下的宽度全给图标列' },
  { key: 'act', label: '操作', width: '176px' },
];

/** 弹性列（只有图标列）的最小宽度：5 个图标一行，再多就换行 */
const ICON_COL_MIN = 128;

const tableStyle = computed(() => {
  const fixed = cols.value.reduce((s, c) => s + (c.width ? parseInt(c.width, 10) : 0), 0);
  const flex = cols.value.filter((c) => !c.width).length;
  return { minWidth: `${fixed + flex * ICON_COL_MIN}px`, width: '100%', tableLayout: 'fixed' as const };
});

const fullCols = ref(false);
const expanded = ref<number | null>(null);
const sort = ref<{ key: string; dir: 1 | 2 }>({ key: 'ws', dir: 2 });

const cols = computed(() => (fullCols.value ? FULL_COLS : props.isSearch ? SEARCH_COLS : COMPANY_COLS));
const shown = computed(() => sortRows(props.rows, sort.value.key, sort.value.dir === 2 ? -1 : 1));

function toggleSort(key: string): void {
  if (sort.value.key === key) sort.value.dir = sort.value.dir === 2 ? 1 : 2;
  else sort.value = { key, dir: 2 };
}

function na(tip: string): string { return '—'; }
function jobText(r: ResultRow): string {
  if (r.jobKind === 'system') return `系统职业 ${r.jobName ?? ''}`.trim();
  if (r.jobKind === 'company') return `${r.companyName ?? ''}${r.position ? ' · ' + r.position : ''}`.trim() || '玩家公司';
  if (r.jobKind === 'none') return '无工作';
  return '未确认';
}
function agoText(ts: number): string { return ago(Math.floor(ts / 1000)); }
/** 「3 天前」这类短说法，用于「联系」记录 */
function contactedText(ts: number): string {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 60) return '刚刚';
  if (m < 1440) return `${Math.round(m / 60)} 小时前`;
  return `${Math.round(m / 1440)} 天前`;
}
/** 活跃值一律由「绝对时刻」现算：冻结的分钟数会让一行数据越看越假（D17） */
function activeMinutes(r: ResultRow): number | null {
  if (r.lastActiveTs == null) return null;
  return Math.max(0, Math.floor((Date.now() / 1000 - r.lastActiveTs) / 60));
}
function agoMin(min: number | null): string {
  if (min == null) return '—';
  if (min < 60) return `${min} 分钟前`;
  if (min < 1440) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
}
function activeText(r: ResultRow): string { return agoMin(activeMinutes(r)); }
function onlineText(v: string): string {
  return v === 'Online' ? '在线' : v === 'Idle' ? '闲置' : v === 'Offline' ? '离线' : v;
}
/** 数据时点：活跃值是几时取的，谁也别把旧值当「现在」 */
function activeSource(r: ResultRow): string {
  if (r.lastActiveTs == null) return '这轮没取到';
  if (r.lastActiveAt == null) return '时点未知';
  return `数据取自 ${agoText(r.lastActiveAt)}`;
}
function activeTitle(r: ResultRow): string {
  if (r.lastActiveTs == null) return '这轮没拿到最后活跃（搜索接口不返回该字段）';
  const at = new Date(r.lastActiveTs * 1000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  const clock = `${p2(at.getUTCMonth() + 1)}-${p2(at.getUTCDate())} ${p2(at.getUTCHours())}:${p2(at.getUTCMinutes())} UTC`;
  return `最后活跃：${clock}
${activeSource(r)}（活跃不跨轮复用，显示带数据时点）`;
}
</script>

<style scoped>
.field { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--c-dim); }
.ic-col { text-align: left; white-space: normal; }
/* 图标挤成一行会被 td 的 overflow:hidden 裁掉，所以用 flex 容器包起来：列宽不够就换行 */
.ic-list { display: flex; flex-wrap: wrap; align-items: center; column-gap: 6px; row-gap: 2px; }
.ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ic { margin: 0; }
.na { color: var(--c-dim); opacity: .7; cursor: help; }
.mk { display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 8px;
  font-size: 10px; font-weight: 600; border: 1px solid var(--c-border); color: var(--c-dim); }
.mk-new { color: var(--c-blue); border-color: #164e63; background: #082f49; }
.mk-mine { color: var(--c-green); border-color: #14532d; background: #0f2a1c; }
.mk-up { color: var(--c-green); border-color: #14532d; background: #0f2a1c; }
.mk-down { color: var(--c-red); border-color: #7f1d1d; background: #2a1113; }
.ws-cell b { color: #fff; font-variant-numeric: tabular-nums; }
.ws-cell .at { display: block; font-size: 10px; color: var(--c-dim); }
.note-in { width: 100%; font-size: 11.5px; padding: 2px 6px; }
.act-cell { white-space: nowrap; }
.act-cell .btn { padding: 1px 7px; font-size: 11px; margin-right: 6px; }
.on { font-size: 11px; padding: 0 4px; border-radius: 6px; border: 1px solid var(--c-border); }
.on-online { color: var(--c-green); border-color: #14532d; }
.on-idle { color: #d97706; border-color: #78350f; }
.on-offline { color: var(--c-dim); }
.ct { display: inline-block; padding: 0 6px; border-radius: 8px; font-size: 10px; font-weight: 600;
  color: var(--c-green); border: 1px solid #14532d; background: #0f2a1c; cursor: help; }


.empty { padding: 22px 10px; text-align: center; }
.empty .t { color: var(--c-text); font-size: 13px; margin-bottom: 4px; }
.empty .d { color: var(--c-dim); font-size: 12px; }
tr.picked td { box-shadow: inset 2px 0 0 var(--c-accent); }
tr { cursor: pointer; }
.detail { padding: 6px 4px; }
.detail .kv { display: flex; gap: 10px; font-size: 12px; margin: 3px 0; }
.detail .kv .k { width: 88px; color: var(--c-dim); flex: none; }
</style>
