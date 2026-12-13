<template>
  <div class="card hh-result">
    <div class="panel-title" style="justify-content:flex-start;gap:8px">
      <span>结果</span>
      <span class="badge" :class="rows.length ? 'b-green' : 'b-yellow'">{{ rows.length }} 人达标</span>
      <span v-if="rows.length" class="badge" :class="pitchedCount === rows.length ? 'b-green' : 'b-yellow'"
            title="今天点过「发私信」的人数 / 达标总人数；两个数对不上 = 还有没点的。标记当天有效，只代表点过按钮，不代表已发出">
        已点 {{ pitchedCount }} / {{ rows.length }}</span>
      <span class="dim" style="font-size:11px">{{ coverText }}</span>
      <span style="flex:1"></span>
      <!-- 手机档排序入口（桌面有表头，CSS 隐藏）：字段下拉 + 升降切换，语义同表头点击 -->
      <span class="hh-sort-wrap">
        <select class="in" :value="sort.key" @change="onSortKey" title="排序字段（换字段重置为降序）">
          <option value="">发现顺序</option>
          <option v-for="c in sortCols" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
        <button class="btn" :title="sort.dir === 2 ? '当前降序，点击改升序' : '当前升序，点击改降序'"
                @click="sort.dir = sort.dir === 2 ? 1 : 2">{{ sort.dir === 2 ? '↓ 降' : '↑ 升' }}</button>
      </span>
      <label class="field hh-full-toggle"><input v-model="fullCols" type="checkbox"> 全字段</label>
      <button class="btn" :disabled="!rows.length" @click="emit('export')">导出 CSV</button>
    </div>

    <div class="tbl-wrap">
      <table class="emp" :class="fullCols ? 't-full' : (isSearch ? 't-search' : 't-company')" :style="tableStyle">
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
              <td data-td-key="name">
                <a class="user-link" :href="`https://www.torn.com/profiles.php?XID=${r.playerId}`" target="_blank" rel="noreferrer">{{ r.name }}</a>
                <span v-if="props.marks?.[r.playerId]?.tag === 'new'" class="mk mk-new" title="上次运行里没有这个人">新</span>
                <span v-if="props.marks?.[r.playerId]?.tag === 'mine'" class="mk mk-mine" title="已是我司员工">已入职</span>
              </td>
              <td class="ic-col" data-td-key="icons">
                <span class="ic-list">
                  <StatusIcon v-for="ic in r.icons" :key="ic.id" :icon="ic" class="ic" />
                  <span v-if="!r.icons.length" class="na" title="该来源不返回状态图标">—</span>
                </span>
              </td>
              <template v-if="fullCols">
                <td class="num" data-td-key="level" data-label="等级">{{ r.level ?? na('员工名单不含等级，要 profile（1 请求/人），默认不拉') }}</td>
              </template>
              <td class="num ws-cell" data-td-key="ws">
                <b>{{ kfmt(r.ws) }}</b>
                <span v-if="props.marks?.[r.playerId]?.tag === 'ws'" class="mk"
                      :class="(props.marks?.[r.playerId]?.delta ?? 0) > 0 ? 'mk-up' : 'mk-down'">
                  {{ fmtDelta(props.marks?.[r.playerId]?.delta ?? 0) }}
                </span>
                <span class="at">核验于 {{ agoText(r.wsAt) }}</span>
              </td>
              <template v-if="fullCols">
                <td class="ell" data-td-key="job" :title="jobText(r)">{{ jobText(r) }}</td>
                <td class="num" data-td-key="tenure" data-label="任职">{{ r.tenure != null ? r.tenure + ' 天' : na('搜索接口不返回任职天数，没有替代来源') }}</td>
                <td class="num" data-td-key="xan" data-label="Xan">{{ r.xan != null ? r.xan.toFixed(1) : na('要 profile（1 请求/人）') }}</td>
                <td class="num" data-td-key="streak" data-label="连续">{{ r.streak != null ? r.streak + ' 天' : na('要 profile（1 请求/人）') }}</td>
              </template>
              <template v-else-if="isSearch">
                <td class="ell" data-td-key="job" :title="jobText(r)">{{ jobText(r) }}</td>
                <td class="num" data-td-key="level" data-label="等级">{{ r.level ?? '—' }}</td>
                <td class="num" data-td-key="age" data-label="年龄">{{ r.age != null ? r.age + ' 天' : '—' }}</td>
              </template>
              <template v-else>
                <td class="ell" data-td-key="company" :title="`${r.companyName ?? '—'}${r.position ? ' · ' + r.position : ''}`">{{ r.companyName ?? '—' }}<span v-if="r.position" class="dim"> · {{ r.position }}</span></td>
                <td class="num" data-td-key="tenure" data-label="任职">{{ r.tenure != null ? r.tenure + ' 天' : '—' }}</td>
                <td class="num" data-td-key="xan" data-label="Xan">{{ r.xan != null ? r.xan.toFixed(1) : '—' }}</td>
                <td class="num" data-td-key="streak" data-label="连续">{{ r.streak != null ? r.streak + ' 天' : '—' }}</td>
              </template>
              <td data-td-key="lastActive" :title="activeTitle(r)">
                <span v-if="r.online" class="on" :class="'on-' + r.online.toLowerCase()">{{ onlineText(r.online) }}</span>
                <span v-if="r.online"> · </span>{{ activeText(r) }}
              </td>
              <td data-td-key="note">
                <input class="in note-in" :value="r.note" placeholder="记一笔"
                       @click.stop @change="emit('note', r.playerId, ($event.target as HTMLInputElement).value)">
              </td>
              <td class="act-cell" data-td-key="act">
                <button class="btn" @click.stop="emit('copy', r.playerId)">复制文案</button>
                <button class="btn" :class="{ 'pitched-btn': props.pitched?.[r.playerId] }"
                        :title="pitchTitle(r)"
                        @click.stop="emit('pitch', r.playerId)">{{ props.pitched?.[r.playerId] ? '已点 ✓' : '发私信' }}</button>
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
import { kfmt, ago, fmtClockAuto } from '../../lib/utils/format';

const props = defineProps<{
  rows: ResultRow[]; isSearch: boolean; coverText: string; emptyTitle: string; emptyHint: string;
  /** 与上次运行的差异标记：key = playerId */
  marks?: Record<number, { tag: 'new' | 'gone' | 'ws' | 'mine'; delta?: number }>;
  /** 今天点过「发私信」的标记：key = playerId，值 = 点击时刻 ms；纯视觉提示，不代表已发出 */
  pitched?: Record<number, number>;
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

/** 弹性列（只有图标列）的最小宽度：5 个图标一行，再多就换行。
 *  桌面横滚靠 min-width；但 inline style 里的 min-width 无法被手机档媒体查询清零——
 *  改由 CSS 变量持有（桌面 .tbl-wrap > table.emp 应用，手机档 min-width: 0 覆盖） */
const ICON_COL_MIN = 128;

const tableStyle = computed(() => {
  const fixed = cols.value.reduce((s, c) => s + (c.width ? parseInt(c.width, 10) : 0), 0);
  const flex = cols.value.filter((c) => !c.width).length;
  return { width: '100%', tableLayout: 'fixed' as const, '--hh-min-w': `${fixed + flex * ICON_COL_MIN}px` };
});

const fullCols = ref(false);
const expanded = ref<number | null>(null);
/** 默认「发现顺序」（key='' = 不重排，先挖到的在顶部）；key 有值时按该列排序 */
const sort = ref<{ key: string; dir: 1 | 2 }>({ key: '', dir: 2 });

const cols = computed(() => (fullCols.value ? FULL_COLS : props.isSearch ? SEARCH_COLS : COMPANY_COLS));
const shown = computed(() => (sort.value.key
  ? sortRows(props.rows, sort.value.key, sort.value.dir === 2 ? -1 : 1)
  : props.rows));

/** 表头三态：换列重置为降序；同列 降序 → 升序 → 回发现顺序 */
function toggleSort(key: string): void {
  if (sort.value.key !== key) { sort.value = { key, dir: 2 }; return; }
  if (sort.value.dir === 2) sort.value = { key, dir: 1 };
  else sort.value = { key: '', dir: 2 };
}

/** 手机档排序入口（表头 ≤719 被 CSS 收掉）：字段下拉 + 升降按钮，语义与表头点击一致（换字段重置降序） */
const sortCols = computed(() => cols.value.filter((c) => c.key !== 'icons' && c.key !== 'note' && c.key !== 'act'));
function onSortKey(e: Event): void {
  sort.value = { key: (e.target as HTMLSelectElement).value, dir: 2 };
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

/** 已点计数：当前表里有多少行带「已点」标记（不排序、不改数据） */
const pitchedCount = computed(() => props.rows.filter((r) => props.pitched?.[r.playerId]).length);

function pitchTitle(r: ResultRow): string {
  const ts = props.pitched?.[r.playerId];
  return ts
    ? `${fmtClockAuto(ts)} 点过「发私信」（标记当天有效，只代表点过按钮，不代表已发出；再点一次重新打开写消息页）`
    : '打开 Torn 的写消息页（compose），内容你自己写、自己发';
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
  const clock = fmtClockAuto(r.lastActiveTs);   // 统一展示时区（此前手写 UTC 并带 " UTC" 后缀）
  return `最后活跃：${clock}
${activeSource(r)}（活跃不跨轮复用，显示带数据时点）`;
}
</script>

<style scoped>
/* ── 布局契约（v0.16.22，v0.18 调整）：表格高度由 .tbl-wrap 自带的 --list-max-h 决定，
   不再靠 .page-primary 供高。空态仍要占一块像样的区域（用户反馈「列表窗口还是很低」），
   所以给空态下的容器一个下限，而不是让 table height:100% 去撑（容器已不是被拉满的 flex item）── */
.hh-result { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.hh-result > .panel-title, .hh-result > .dim { flex: 0 0 auto; }
.hh-result:has(.empty) .tbl-wrap { min-height: 220px; }
/* ── 手机档排序入口 / 全字段开关（桌面档）──
   手机卡片化后没有表头：排序收进标题行下拉（换字段重置降序，与表头点击语义一致）；
   「全字段」的手机档意义被卡片折叠吸收（字段差异全进展开区），隐藏。桌面档反之 */
.hh-sort-wrap { display: none; align-items: center; gap: 4px; }
.hh-sort-wrap select.in { max-width: 130px; }
.hh-sort-wrap .btn { padding: 2px 8px; font-size: 11px; white-space: nowrap; }
@media (max-width: 719px) {
  .hh-sort-wrap { display: inline-flex; }
  /* 特异性压过本 scoped 里后写的 .field（同 0,2,0 后写者赢，加 .panel-title 前缀抬到 0,3,0） */
  .panel-title label.hh-full-toggle { display: none; }
}

/* 桌面横滚宽度由 CSS 变量持有（原 inline min-width 无法被手机档媒体查询清零） */
.tbl-wrap > table.emp { min-width: var(--hh-min-w); }

/* 「已点 ✓」态（今天点过「发私信」，纯视觉提示；仍可点击重开 compose） */
.pitched-btn { opacity: .55; color: var(--c-dim); }

/* ── 手机档目标卡（G4，2026-12-07，用户确认 demo 方案）──────────
   同一 DOM 的 Grid 变形（帮派战 targets.css 同款机制）：≤719 表头收掉、tr 变 3 列 Grid
   （minmax(0,1fr) auto auto），td 按 data-td-key 落位。三套列集合（公司/搜索/全字段）共用
   一套 per-key 规则——同 key 同落位，切「全字段」不影响排版（全字段档 level 单独一行）。
   R1 名字(c1) | 总WS主数字(c3)；R2 公司·职位/在职形态(c1) | 在线·最后活跃(c3)；
   R3 任职·Xan·连续 各一格（搜索档 等级|年龄）；R4 复制文案/发私信整行 36px + ▾。
   图标列紧凑档隐藏——展开区「状态图标」kv 找回；备注列紧凑档隐藏——点卡展开后整行显示
   （规范「隐藏信息必须有找回入口」）。空态/展开明细行跨整行（colspan 在 grid 里失效）。
   权重：td[data-td-key] (0,2,0) 压过 employees.css 通用 td 规则，不依赖文件顺序 */
@media (max-width: 719px) {
  /* 表格退为普通块盒（employees.css 堆叠块的同一教训：不退块，Grid 行会被塞进
     第一列的匿名单元格，整卡只剩几个字符宽——390px 实测名字截成 A...） */
  .tbl-wrap > table.emp { display: block; min-width: 0; table-layout: auto; }
  .tbl-wrap > table.emp tbody { display: block; }
  .tbl-wrap > table.emp thead { display: none; }
  .tbl-wrap > table.emp tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 3px 10px; padding: 9px 6px; border-bottom: 1px solid var(--c-border); cursor: pointer; }
  .tbl-wrap > table.emp tbody tr:last-child { border-bottom: 0; }
  .tbl-wrap > table.emp tbody tr td { padding: 0; border: 0; background: none; }
  .tbl-wrap > table.emp tbody tr td[colspan] { grid-column: 1 / -1; }
  .tbl-wrap > table.emp tbody tr.detail-row { display: block; padding-top: 2px; }
  .tbl-wrap > table.emp tbody tr.detail-row td { display: block; }
  /* R1：名字+徽标 | 总WS（涨跌徽标跟随；核验时间收展开区） */
  td[data-td-key="name"] { grid-column: 1; order: 0; font-size: 13px; min-width: 0; }
  td[data-td-key="name"] .user-link { font-weight: 700; }
  td[data-td-key="ws"] { grid-column: 3; order: 1; justify-self: end; text-align: right; white-space: nowrap; }
  td[data-td-key="ws"] .at { display: none; }
  /* R2：在职形态 / 公司·职位 | 在线·最后活跃 */
  td[data-td-key="job"], td[data-td-key="company"] { grid-column: 1; order: 2; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  td[data-td-key="lastActive"] { grid-column: 3; order: 3; justify-self: end; text-align: right;
    font-size: 11px; color: var(--c-dim); }
  /* R3：数字行（公司/全字段 = 任职·Xan·连续 各一格；搜索档 = 等级|年龄；全字段档 level 单独一行）。
     数字格 flex + ::before 读 data-label——裸数字没有标签读不懂（1.8 是什么？） */
  td[data-td-key="tenure"], td[data-td-key="xan"], td[data-td-key="streak"],
  td[data-td-key="level"], td[data-td-key="age"] { display: flex; align-items: baseline; gap: 3px; }
  td[data-td-key="tenure"]::before, td[data-td-key="xan"]::before, td[data-td-key="streak"]::before,
  td[data-td-key="level"]::before, td[data-td-key="age"]::before { content: attr(data-label);
    color: var(--c-dim); font-size: 11px; flex-shrink: 0; }
  .t-company td[data-td-key="tenure"], .t-full td[data-td-key="tenure"] { grid-column: 1; order: 4; }
  .t-company td[data-td-key="xan"], .t-full td[data-td-key="xan"] { grid-column: 2; order: 5; }
  .t-company td[data-td-key="streak"], .t-full td[data-td-key="streak"] { grid-column: 3; order: 6; justify-self: end; text-align: right; }
  .t-search td[data-td-key="level"] { grid-column: 1; order: 4; }
  .t-search td[data-td-key="age"] { grid-column: 2; order: 5; }
  .t-full td[data-td-key="level"] { grid-column: 1; order: 7; }
  /* 图标列：紧凑档隐藏（展开区「状态图标」kv 找回全名） */
  td[data-td-key="icons"] { display: none; }
  /* 备注：紧凑档隐藏；点卡展开后整行显示（本表展开类是 picked，与帮派战的 expanded 不同名） */
  td[data-td-key="note"] { display: none; }
  tr.picked td[data-td-key="note"] { display: block; grid-column: 1 / -1; order: 8; }
  tr.picked td[data-td-key="note"] .note-in { width: 100%; min-height: 36px; font-size: 13px; }
  /* R4：操作行（复制文案/发私信 36px 触控钮 + 已联系徽标 + ▾ 展开提示） */
  td[data-td-key="act"] { grid-column: 1 / -1; order: 9; display: flex; align-items: center; gap: 8px; }
  td[data-td-key="act"] .btn { flex: 1 1 0; min-width: 0; min-height: 36px; padding: 6px 10px; font-size: 13px; }
  td[data-td-key="act"] .ct { flex-shrink: 0; }
  td[data-td-key="act"]::after { content: "▾"; color: var(--c-dim); font-size: 12px; flex-shrink: 0;
    transition: transform .2s; }
  tr.picked td[data-td-key="act"]::after { transform: rotate(180deg); }
}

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
/* 手机档空态文字左对齐：td colspan 跨整个表宽（~1500px），居中的文字落在横滚区外——
   390px 视口里要横向滚动才能看到空态提示（实机核对抓到）；左对齐保证文字在可视区左端 */
@media (max-width: 719px) {
  .empty { text-align: left; }
}
.empty .t { color: var(--c-text); font-size: 13px; margin-bottom: 4px; }
.empty .d { color: var(--c-dim); font-size: 12px; }
tr.picked td { box-shadow: inset 2px 0 0 var(--c-accent); }
tr { cursor: pointer; }
.detail { padding: 6px 4px; }
.detail .kv { display: flex; gap: 10px; font-size: 12px; margin: 3px 0; }
.detail .kv .k { width: 88px; color: var(--c-dim); flex: none; }
</style>
