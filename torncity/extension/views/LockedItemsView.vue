<template>
  <div class="lk-page" data-state="ready">
    <div class="page-head">
      <h1>锁定物品</h1>
      <span class="dim">防手滑卖错 / 送错 · 只锁你锁的那一件</span>
    </div>

    <div v-if="IS_PWA" class="banner warn">
      PWA 没有内容脚本：这里可以查看、编辑和同步锁定列表，但不能在 Torn 页面上拦截点击。拦截请装浏览器扩展。
    </div>

    <div class="card lk-status">
      <span><b>{{ st.counts.total }}</b> 条锁定（实例 {{ st.counts.instance }} / 整类 {{ st.counts.type }}）</span>
      <span class="dim">·</span>
      <span v-if="st.sync?.cloudOn" class="c-green">云备份已启用 · 上次同步 {{ st.sync.lastSyncAt ? fmtDateTimeAuto(st.sync.lastSyncAt) : '尚未同步' }}</span>
      <span v-else class="c-yellow">未启用云备份（仅本机）</span>
      <span v-if="st.sync?.conflicts" class="badge b-yellow" title="到设置页裁决同步冲突">冲突 {{ st.sync.conflicts }}</span>
      <span v-if="st.lastScanAt" class="dim">· 上次校验 {{ fmtDateTimeAuto(st.lastScanAt) }}</span>
    </div>

    <div class="page-section">
      <div class="toolbar">
        <input v-model="st.query" class="lk-input" type="search" placeholder="搜索名称 / 物品 ID / 备注" title="搜索锁定列表">
        <select v-model="st.typeFilter" class="lk-select" title="按物品类型筛选">
          <option value="all">全部类型</option>
          <option v-for="t in st.typeOptions" :key="t" :value="t">{{ t }}</option>
        </select>
        <select v-model="st.scopeFilter" class="lk-select" title="按粒度筛选">
          <option value="all">全部粒度</option>
          <option value="instance">只锁一件</option>
          <option value="type">整类</option>
        </select>
        <select v-model="st.statusFilter" class="lk-select" title="按库存状态筛选">
          <option value="all">全部状态</option>
          <option value="stock">在库</option>
          <option value="missing">未在库存见到</option>
          <option value="unknown">未校验</option>
        </select>
        <button class="btn" :disabled="st.busy" @click="st.addOpen = !st.addOpen">+ 从目录加锁</button>
        <button class="btn" :disabled="st.busy" @click="void st.verify()">校验库存</button>
        <button class="btn btn-danger" :disabled="!st.selected.length || st.busy" @click="onRemoveSelected">解锁选中</button>
        <button class="btn btn-danger" :disabled="!st.counts.total || st.busy" @click="onClear">清空</button>
      </div>

      <div v-if="st.addOpen" class="card lk-add">
        <div class="form-row"><label>目录搜索</label><input v-model="catalogQuery" class="lk-input" type="search" placeholder="输入物品名，如 AK-47 / Xanax"></div>
        <div class="lk-add-list">
          <div v-for="it in catalogHits" :key="it.id" class="lk-add-row">
            <img :src="it.image" alt="" width="26" height="26">
            <span class="lk-add-name">{{ it.name }}</span>
            <span class="dim">{{ it.type }}<template v-if="it.subType"> · {{ it.subType }}</template></span>
            <button class="btn" :disabled="st.busy || st.rows.some((r) => r.scope === 'type' && r.itemId === it.id)" @click="void st.addType(it.id, it.name)">
              {{ st.rows.some((r) => r.scope === 'type' && r.itemId === it.id) ? '已锁' : '锁整类' }}
            </button>
          </div>
          <div v-if="!catalogQuery" class="dim" style="padding:6px">输入至少 2 个字；这里只能建整类锁，单一实例请到 Torn 库存页点「锁」。</div>
          <div v-else-if="!catalogHits.length" class="dim" style="padding:6px">目录里没有匹配的物品</div>
        </div>
      </div>

      <div class="card lk-table-wrap">
        <div v-if="st.loading" class="dim" style="padding:18px;text-align:center">读取锁定列表…</div>
        <div v-else-if="!st.rows.length" class="dim" style="padding:24px;text-align:center">
          还没有锁定任何物品。到 Torn 库存页点行内的「锁」，或在这里从目录锁整类。
        </div>
        <div v-else-if="!st.displays.length" class="dim" style="padding:18px;text-align:center">
          没有匹配的锁定条目。<button class="btn" style="margin-left:8px" @click="st.clearFilters()">清空筛选</button>
        </div>
        <table v-else class="lk-table">
          <thead>
            <tr>
              <th></th><th></th><th>名称</th><th>类型</th><th>粒度</th><th>快照摘要</th><th>状态</th><th>最后在库</th><th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="d in st.displays" :key="d.key" :class="{ 'lk-sel': st.selected.includes(d.key) }" @click="st.detailKey = d.key">
              <td @click.stop><input type="checkbox" :checked="st.selected.includes(d.key)" @change="st.toggleSelected(d.key)"></td>
              <td><img :src="d.image ?? undefined" alt="" width="26" height="26" loading="lazy"></td>
              <td><b>{{ d.name }}</b><span class="dim lk-id">{{ d.key }}</span></td>
              <td>{{ catalogItem(itemIdOf(d.key))?.type ?? '—' }}</td>
              <td><span class="badge" :class="d.scopeLabel.startsWith('实例') ? 'b-blue' : 'b-purple'">{{ d.scopeLabel }}</span></td>
              <td class="lk-sum">{{ d.summary }}</td>
              <td><span class="badge" :class="statusClass(d.status)">{{ d.statusLabel }}</span></td>
              <td class="dim">{{ rowOf(d.key)?.lastSeenAt ? fmtDateTimeAuto(rowOf(d.key)?.lastSeenAt ?? 0) : '—' }}</td>
              <td @click.stop><button class="btn btn-danger" :disabled="st.busy" @click="onRemove(d.key)">解锁</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 详情卡：L1 catalog + L2 锁时快照；七区块有数据才出 -->
    <div v-if="st.detail && st.detailRow" class="modal-overlay" @click.self="st.detailKey = null">
      <div class="modal-card lk-modal">
        <div class="lk-modal-head">
          <img v-if="st.detail.image" :src="st.detail.image" alt="" width="42" height="42">
          <div class="lk-modal-title"><b>{{ st.detail.name }}</b><span class="dim">{{ st.detail.scopeLabel }}</span></div>
          <button class="btn" @click="st.detailKey = null">关闭</button>
        </div>
        <div class="lk-modal-meta">
          <span class="badge" :class="statusClass(st.detail.status)">{{ st.detail.statusLabel }}</span>
          <span class="dim">锁定于 {{ fmtDateTimeAuto(st.detailRow.lockedAt) }} · 更新 {{ fmtDateTimeAuto(st.detailRow.updated) }}</span>
        </div>
        <div class="lk-sections">
          <div v-for="sec in st.detail.sections" :key="sec.title" class="lk-section">
            <div class="lk-sec-title">{{ sec.title }}</div>
            <div v-for="(r, i) in sec.rows" :key="i" class="kv">
              <span class="k">{{ r.k }}</span><span>{{ r.v }}</span>
              <span v-if="r.hint" class="dim">（{{ r.hint }}）</span>
            </div>
          </div>
        </div>
        <div class="lk-note">
          <div class="lk-sec-title">备注（随锁定一起同步）</div>
          <textarea v-model="noteDraft" class="lk-textarea" rows="2" placeholder="例如：满改，留着打战"></textarea>
          <button class="btn" :disabled="st.busy" @click="onSaveNote">保存备注</button>
        </div>
        <div class="lk-modal-foot">
          <button class="btn btn-danger" :disabled="st.busy" @click="onRemoveDetail">解锁并移入回收站</button>
        </div>
      </div>
    </div>

    <div class="page-section">
      <div class="card">
        <div class="form-row">
          <b>最近删除</b><span class="dim">{{ st.trash.length }} 条（只存本机，可恢复）</span>
          <span style="flex:1"></span>
          <button class="btn" @click="st.trashOpen = !st.trashOpen">{{ st.trashOpen ? '收起' : '展开' }}</button>
          <button v-if="st.trash.length" class="btn btn-danger" @click="onClearTrash">清空记录</button>
        </div>
        <div v-if="st.trashOpen">
          <div v-for="t in st.trash" :key="`${t.key}-${t.removedAt}`" class="lk-add-row">
            <span class="lk-add-name">{{ t.name }}</span>
            <span class="dim">{{ t.key }} · 删除于 {{ fmtDateTimeAuto(t.removedAt) }}</span>
            <span style="flex:1"></span>
            <button class="btn" :disabled="st.busy" @click="void st.restore(t.key)">恢复</button>
          </div>
          <div v-if="!st.trash.length" class="dim" style="padding:6px">暂无删除记录</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 锁定物品管理页（#/locked，方案 §5）：列表 / 筛选 / 快照详情卡 / 备注 / 批量解锁 / 回收站 / 从目录加锁。
import { computed, onMounted, ref, watch } from 'vue';
import { useLockedStore } from '../lib/stores/locked';
import { catalogItem, getCatalog } from '../lib/catalog/store';
import { fmtDateTimeAuto } from '../lib/utils/format';
import type { LockStatus } from '../lib/locked';

const st = useLockedStore();
const IS_PWA = import.meta.env.MODE === 'pwa';
const catalogQuery = ref('');
const noteDraft = ref('');

const catalogHits = computed(() => {
  const q = catalogQuery.value.trim().toLowerCase();
  const catalog = getCatalog();
  if (q.length < 2 || !catalog) return [];
  return catalog.allItems()
    .filter((it) => it.name.toLowerCase().includes(q) || String(it.id) === q)
    .slice(0, 12);
});

onMounted(() => { void st.refresh(); });
watch(() => st.detailKey, () => { noteDraft.value = st.detailRow?.note ?? ''; });

const itemIdOf = (key: string): number => Number(key.split(':')[1] ?? 0);
const rowOf = (key: string) => st.rows.find((r) => r.key === key);
const statusClass = (s: LockStatus): string => s === 'stock' ? 'b-green' : s === 'missing' ? 'b-yellow' : 'b-gray';

function onSaveNote(): void {
  const key = st.detail?.key;
  if (key) void st.saveNote(key, noteDraft.value);
}
function onRemoveDetail(): void {
  const key = st.detail?.key;
  if (key) onRemove(key);
}
// 解锁不需要二次确认（用户 2026-12-09 裁定）：条目会进回收站，误操作可恢复。
function onRemove(key: string): void {
  if (!rowOf(key)) return;
  void st.removeKeys([key]);
}
function onRemoveSelected(): void {
  void st.removeKeys([...st.selected]);
}
function onClear(): void {
  if (!window.confirm(`清空全部 ${st.counts.total} 条锁定？\n删除后库存里的这些物品将不再受保护；可在回收站恢复最近 30 条。`)) return;
  void st.clearAll();
}
function onClearTrash(): void {
  if (!window.confirm('清空本机删除记录？此操作不可恢复（不影响仍在锁定列表里的条目）。')) return;
  void st.clearTrash();
}
</script>

<style scoped>
.lk-page { max-width: 1180px; }
.lk-status { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; }
.lk-input { background: var(--c-surface); border: 1px solid var(--c-border); color: var(--c-text); border-radius: 5px; padding: 5px 8px; min-width: 190px; font-size: 12px; }
.lk-select { background: var(--c-surface); border: 1px solid var(--c-border); color: var(--c-text); border-radius: 5px; padding: 5px 6px; font-size: 12px; }
.lk-add-list { max-height: var(--list-max-h-sm); overflow: auto; }
.lk-add-row { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--c-border); font-size: 12px; }
.lk-add-name { flex: 1; font-weight: 600; }
.lk-table-wrap { padding: 0; overflow-x: auto; }
.lk-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.lk-table th, .lk-table td { padding: 7px 8px; border-bottom: 1px solid var(--c-border); text-align: left; white-space: nowrap; }
.lk-table th { color: var(--c-dim); font-weight: 600; background: var(--c-surface); }
.lk-table tbody tr { cursor: pointer; }
.lk-table tbody tr:hover { background: #252a31; }
.lk-table tbody tr.lk-sel { background: #2a2130; }
.lk-id { display: block; font-size: 10px; }
.lk-sum { max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
.lk-modal { max-width: 640px; max-height: 86vh; overflow: auto; padding: 14px 16px; }
.lk-modal-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.lk-modal-title { flex: 1; display: flex; flex-direction: column; }
.lk-modal-title b { font-size: 15px; }
.lk-modal-meta { display: flex; gap: 8px; align-items: center; font-size: 11px; padding-bottom: 8px; border-bottom: 1px solid var(--c-border); }
.lk-sections { max-height: var(--list-max-h); overflow: auto; }
.lk-section { margin: 10px 0; }
.lk-sec-title { font-size: 11px; color: var(--c-blue); font-weight: 700; margin-bottom: 4px; }
.lk-section .kv { font-size: 12px; }
.lk-section .kv .k { width: 150px; }
.lk-note { border-top: 1px solid var(--c-border); padding-top: 8px; }
.lk-textarea { width: 100%; background: var(--c-surface); border: 1px solid var(--c-border); border-radius: 5px; color: var(--c-text); padding: 6px; font-size: 12px; resize: vertical; }
.lk-modal-foot { margin-top: 10px; display: flex; justify-content: flex-end; }
</style>
