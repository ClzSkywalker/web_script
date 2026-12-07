<template>
  <div class="page">
    <!-- 骨架（首载） -->
    <div v-if="st.loading && !st.snap" class="page-section card">
      <div class="panel-title">帮派战目标看板</div>
      <div class="dim" style="margin:4px 0 10px">⏳ {{ st.stage || '加载中…' }}</div>
      <div v-for="i in 6" :key="i" class="skel"><span style="width:92%"></span></div>
    </div>

    <template v-else>
      <!-- 错误 / 退避横幅 -->
      <div v-if="st.error" class="page-section">
        <div class="banner" :class="st.snap ? 'warn' : 'error'">{{ st.error }}<template v-if="st.snap">（以下为已缓存数据）</template></div>
      </div>
      <div v-if="st.ffWait" class="page-section"><div class="banner warn">{{ st.ffWait }}</div></div>

      <!-- 顶部：帮派加载 + 阅兵控制 + 快照信息
           移动档（≤719，方案 A 摘要条折叠）：顶栏是 .page-primary 契约下唯一不滚动的大块，
           ~310px 控件堆叠把列表挤成半屏。手机档隐藏标题、折叠工具区，信息行变成摘要条
           （单行截断 + ▾，点击展开/收起工具区，展开态持久化 topbarOpen）；无快照时工具区
           常显（首次进页面必须能输 ID）。桌面档 CSS 不动：信息行 pointer-events 关闭，
           点击行为只在手机档生效（无 JS 视口测量，与 G5 双 DOM 纪律一致） -->
      <div class="page-section">
        <div class="card fw-top" :class="{ 'fw-top-open': st.topbarOpen, 'fw-top-nosnap': !st.snap }">
          <div class="panel-title">帮派战目标看板</div>
          <div class="toolbar fw-top-tools">
            <select v-if="st.cachedFactions.length" class="in" style="width:250px" :value="''"
              title="直接装载已缓存的帮派快照（秒读，免重输 ID）" @change="onPickCached">
              <option value="" disabled>已缓存帮派（{{ st.cachedFactions.length }}）…</option>
              <option v-for="f in st.cachedFactions" :key="f.factionId" :value="String(f.factionId)">
                {{ f.factionName }} [{{ f.factionId }}]{{ f.tag ? ` · ${f.tag}` : '' }} · {{ f.count }} 人{{ f.ffScannedAt ? ' · 已阅兵' : '' }}
              </option>
            </select>
            <input v-model="st.factionIdInput" class="in" placeholder="帮派 ID" style="width:130px" @keyup.enter="st.load()">
            <button class="btn btn-pri" :disabled="st.loading || st.ffScanning" title="缓存优先；无缓存时拉取成员列表" @click="st.load()">加载</button>
            <button class="btn" :disabled="st.loading || st.ffScanning" title="重新拉取成员列表（官方 API，保留已有 BS/FF）" @click="st.refresh()">强刷成员</button>
            <span class="spacer"></span>
            <button v-if="!st.ffScanning" class="btn" :disabled="!st.snap || st.loading"
              title="ffscouter 批量阅兵：BS 估算 + FF（按 200/批自动分批，可停止）" @click="st.scanFF()">开始阅兵</button>
            <button v-else class="btn btn-danger" @click="st.stopScan()">停止阅兵</button>
            <button class="btn" :class="{ 'btn-on': st.autoRefresh }"
              :disabled="!st.snap || st.loading"
              :title="st.autoRefresh
                ? '已开启：页面可见时每 3 秒刷新一次成员状态（在线/住院/最后行动），每次 1 个官方 API 请求（≈20 次/分），阅兵期间暂停；多标签页时只有正在看的那个页面在刷。点此关闭。'
                : '已关闭：状态只在「加载 / 强刷成员」时更新。点此开启（3 秒一次，1 个请求 ≈ 20 次/分）'"
              @click="toggleAuto">
              {{ st.autoRefresh ? '自动刷新 3s · 开' : '自动刷新 · 关' }}
            </button>
            <button class="btn" :disabled="!st.snap" @click="confirmClear = true">清缓存</button>
          </div>
          <!-- 信息行 / 手机摘要条：阅兵进度徽标提为独立子元素（摘要条单行截断时进度仍可见） -->
          <div v-if="st.snap" class="dim fw-top-sum" title="点此展开/收起顶部工具区"
            @click="st.setTopbarOpen(!st.topbarOpen)">
            <span class="fw-sum-txt">
              <img v-if="st.snap.tagImage" :src="st.snap.tagImage" alt="" style="height:16px;vertical-align:-3px;margin-right:4px">
              <b>{{ st.snap.factionName }}</b> [{{ st.snap.factionId }}]{{ st.snap.tag ? ` · [${st.snap.tag}]` : '' }}
              · {{ st.snap.members.length }} 人
              · 名册 {{ fmtTime(st.snap.membersScannedAt) }}<span class="dim">（{{ freshText }}）</span>
              <span v-if="st.autoRefresh && st.refresherRole === 'follower'" class="dim" style="margin-left:4px" title="多标签页保护：同一时刻只有一个看板页在请求官方接口，避免多开把频控打满">· 其它标签页在刷新</span>
              · {{ st.snap.ffScannedAt ? `阅兵 ${fmtTime(st.snap.ffScannedAt)}` : '未阅兵' }}
            </span>
            <span v-if="st.scanProgress" class="badge b-blue fw-sum-badge">阅兵进度 {{ st.scanProgress.done }}/{{ st.scanProgress.total }}</span>
          </div>
        </div>
      </div>

      <template v-if="st.snap">
        <div class="page-section">
          <TargetsFilterBar />
          <RegionStats />
        </div>

        <!-- 主数据区：填满视口剩余高度（布局契约 .page-primary） -->
        <div v-if="st.filtered.length" class="page-primary">
          <TargetsTable :rows="st.filtered" :grouped="st.groupByRegion" :sort-key="st.sort.key" :sort-dir="st.sort.dir" :now="st.now"
            @sort="st.toggleSort" @chat="onChat" />
        </div>
        <div v-else class="page-section card dim">无匹配成员（未收录成员默认隐藏，可在过滤栏打开「未收录」）。</div>

        <div class="page-footer">
          <div class="dim" style="font-size:11px;margin-top:6px">
            {{ st.filtered.length }} 人<span class="fw-legend-help">（不分页，表内滚动）
            · 状态数据{{ st.autoRefresh ? '每 3 秒自动刷新' : '仅手动刷新' }}（页面可见时；倒计时逐秒跳动；多标签页只由一页轮询）
            · BS 单位随量级走（m/b）· FF = ffscouter 估算（按你的 BS 由其服务端计算，官方上限 3；≥3 = 尊重收益上限）
            · 私聊 = 打开 Torn 原生 DM 窗口（需 torn.com 标签页在线，单次手动点击）
            · 表头点击排序（升→降→默认），? 悬停看释义</span>
          </div>
        </div>
      </template>

      <!-- 空闲态 -->
      <div v-else class="page-section card" style="text-align:center;padding:2.5rem 1rem">
        <div style="font-size:15px;color:#fff;margin-bottom:6px">尚未加载帮派</div>
        <div class="dim" style="margin-bottom:12px">
          输入帮派 ID 加载目标看板；已缓存过的帮派可从上方下拉直接选择。快照保存在本地（含 BS/FF），下次打开秒读免重扫。
          阅兵需要 key（设置页主 key 或 FF Scouter key，后者须已注册到 ffscouter.com）且成员被 ffscouter 收录。
        </div>
        <button class="btn btn-pri" :disabled="st.loading" @click="st.load()">加载帮派</button>
      </div>
    </template>

    <!-- 清缓存确认 -->
    <AppModal :open="confirmClear" @close="confirmClear = false">
      <div class="panel-title">清除快照</div>
      <div style="margin:10px 0 14px">
        将删除「{{ st.snap?.factionName ?? st.factionIdInput }}」的本地快照（{{ st.snap?.members.length ?? 0 }} 人，含 BS/FF 阅兵结果），下次需重新阅兵。
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" @click="confirmClear = false">取消</button>
        <button class="btn btn-danger" @click="doClear">确认清除</button>
      </div>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 帮派战目标看板视图：帮派加载（缓存优先）→ 过滤/排序表 → 私聊/攻击操作。
// 分层纪律：数据与动作全部在 lib/stores/factionWar.ts，本组件只渲染与转发。
import { computed, onMounted, ref } from 'vue';
import { fmtClockAuto } from '../lib/utils/format';
import { useFactionWarStore } from '../lib/stores/factionWar';
import TargetsTable from './faction-war/TargetsTable.vue';
import TargetsFilterBar from './faction-war/TargetsFilterBar.vue';
import RegionStats from './faction-war/RegionStats.vue';
import AppModal from '../components/AppModal.vue';

const st = useFactionWarStore();
const confirmClear = ref(false);

onMounted(() => { void st.loadLast(); });

function fmtTime(ms: number): string {
  return fmtClockAuto(ms);
}

/** 名册新鲜度（跟随 store 的 1s tick 走，读数不再冻结在渲染那一刻） */
const freshText = computed(() => {
  if (!st.snap) return '';
  const sec = Math.max(0, Math.round((st.now - st.snap.membersScannedAt) / 1000));
  if (sec < 5) return '刚刚';
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  return `${Math.floor(sec / 3600)} 小时前`;
});

/** 自动刷新开关（持久化到 settings，重开页面保持） */
function toggleAuto() {
  void st.setAutoRefresh(!st.autoRefresh);
}

async function doClear() {
  confirmClear.value = false;
  await st.clearCache();
}

function onChat(xid: number, name: string) {
  void st.chat(xid, name);
}

/** "已缓存帮派"下拉直选（缓存优先秒读快照） */
function onPickCached(e: Event) {
  const id = Number((e.target as HTMLSelectElement).value);
  if (Number.isFinite(id) && id > 0) void st.pickCached(id);
}
</script>
