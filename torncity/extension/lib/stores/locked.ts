// 锁定物品 · 管理页状态与动作（Pinia）
// 扩展里读写统一经 SW（落库 → 广播 → 5s 防抖同步只有一条路径）；PWA 没有 SW，直接在同源 IndexedDB 跑。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { browser } from '#imports';
import { toast } from '../../components/toast';
import { catalogItem } from '../catalog/store';
import {
  MSG_LOCKED_CLEAR, MSG_LOCKED_GET, MSG_LOCKED_NOTE, MSG_LOCKED_REMOVE,
  MSG_LOCKED_RESTORE, MSG_LOCKED_TOGGLE, MSG_LOCKED_TRASH, displayOf, listLocked, lockType,
  readTrash, removeLockedMany, clearLocked, clearTrash as clearTrashRows,
  restoreFromTrash, setNote, type LockDisplay, type LockTrashEntry, type LockedItem, type LockStatus,
} from '../locked';

export interface LockedSyncStatus {
  cloudOn: boolean;
  lastAutoAt: number;
  lastSyncAt: number;
  lastError: string | null;
  conflicts: number;
}

function inExtension(): boolean {
  try { return !!browser?.runtime?.id; } catch { return false; }
}

/** 扩展走 SW；PWA / 本地预览直接跑域存储 */
async function call<T>(msg: Record<string, unknown>, local: () => Promise<T>): Promise<T> {
  if (inExtension()) return await browser.runtime.sendMessage(msg);
  return local();
}

export const useLockedStore = defineStore('locked', () => {
  const rows = ref<LockedItem[]>([]);
  const trash = ref<LockTrashEntry[]>([]);
  const lastScanAt = ref(0);
  const sync = ref<LockedSyncStatus | null>(null);
  const loading = ref(false);
  const busy = ref(false);
  const query = ref('');
  const typeFilter = ref('all');
  const scopeFilter = ref<'all' | 'instance' | 'type'>('all');
  const statusFilter = ref<'all' | LockStatus>('all');
  const selected = ref<string[]>([]);
  const detailKey = ref<string | null>(null);
  const trashOpen = ref(false);
  const addOpen = ref(false);

  const displays = computed<LockDisplay[]>(() => {
    const q = query.value.trim().toLowerCase();
    return rows.value
      .filter((r) => {
        if (scopeFilter.value !== 'all' && r.scope !== scopeFilter.value) return false;
        const d = displayOf(r, catalogItem(r.itemId), Date.now(), lastScanAt.value);
        if (typeFilter.value !== 'all' && (catalogItem(r.itemId)?.type ?? '') !== typeFilter.value) return false;
        if (statusFilter.value !== 'all' && d.status !== statusFilter.value) return false;
        if (!q) return true;
        return `${d.name} ${r.name} ${r.itemId} ${r.instanceId ?? ''} ${r.note ?? ''} ${d.summary}`.toLowerCase().includes(q);
      })
      .map((r) => displayOf(r, catalogItem(r.itemId), Date.now(), lastScanAt.value));
  });
  const typeOptions = computed<string[]>(() => {
    const set = new Set<string>();
    for (const r of rows.value) {
      const t = catalogItem(r.itemId)?.type;
      if (t) set.add(t);
    }
    return [...set].sort();
  });
  const counts = computed(() => ({
    total: rows.value.length,
    instance: rows.value.filter((r) => r.scope === 'instance').length,
    type: rows.value.filter((r) => r.scope === 'type').length,
    missing: displays.value.filter((d) => d.status === 'missing').length,
  }));
  const detail = computed(() => displays.value.find((d) => d.key === detailKey.value) ?? null);
  const detailRow = computed(() => rows.value.find((r) => r.key === detailKey.value) ?? null);

  async function refresh(): Promise<void> {
    loading.value = true;
    try {
      const r = await call<{
        rows?: LockedItem[]; trash?: LockTrashEntry[]; lastScanAt?: number; sync?: LockedSyncStatus | null;
      }>({ type: MSG_LOCKED_GET }, async () => ({
        rows: await listLocked(), trash: await readTrash(), lastScanAt: 0, sync: null,
      }));
      rows.value = Array.isArray(r?.rows) ? r.rows : [];
      trash.value = Array.isArray(r?.trash) ? r.trash : [];
      lastScanAt.value = typeof r?.lastScanAt === 'number' ? r.lastScanAt : 0;
      sync.value = r?.sync ?? null;
      selected.value = selected.value.filter((k) => rows.value.some((r) => r.key === k));
    } catch (e) {
      toast('读取锁定列表失败：' + (e as Error).message, 'error', 5000);
    } finally {
      loading.value = false;
    }
  }

  async function addType(itemId: number, name: string): Promise<boolean> {
    busy.value = true;
    try {
      const r = await call<{ ok?: boolean; error?: string }>({
        type: MSG_LOCKED_TOGGLE,
        input: { scope: 'type', itemId, name },
      }, async () => { await lockType({ itemId, name }); return { ok: true }; });
      if (!r?.ok) { toast(r?.error ?? '加锁失败', 'error'); return false; }
      toast(`已锁整类「${name}」`, 'success');
      await refresh();
      return true;
    } catch (e) {
      toast('加锁失败：' + (e as Error).message, 'error');
      return false;
    } finally { busy.value = false; }
  }

  async function saveNote(key: string, note: string): Promise<void> {
    try {
      await call({ type: MSG_LOCKED_NOTE, key, note }, async () => { await setNote(key, note); return { ok: true }; });
      toast('备注已保存', 'success');
      await refresh();
    } catch (e) { toast('保存失败：' + (e as Error).message, 'error'); }
  }

  async function removeKeys(keys: readonly string[]): Promise<number> {
    if (!keys.length) return 0;
    busy.value = true;
    try {
      let removed = 0;
      if (inExtension()) {
        for (const key of keys) {
          const r = (await browser.runtime.sendMessage({ type: MSG_LOCKED_REMOVE, key })) as unknown as { ok?: boolean };
          if (r?.ok) removed++;
        }
      } else {
        removed = await removeLockedMany(keys);
      }
      toast(`已解锁 ${removed} 条（可在「最近删除」恢复）`, 'success');
      selected.value = [];
      detailKey.value = null;
      await refresh();
      return removed;
    } catch (e) {
      toast('解锁失败：' + (e as Error).message, 'error');
      return 0;
    } finally { busy.value = false; }
  }

  async function restore(key: string): Promise<void> {
    try {
      await call({ type: MSG_LOCKED_RESTORE, key }, async () => {
        const r = await restoreFromTrash(key);
        return { ok: !!r };
      });
      toast('已恢复到锁定列表', 'success');
      await refresh();
    } catch (e) { toast('恢复失败：' + (e as Error).message, 'error'); }
  }

  async function clearAll(): Promise<void> {
    busy.value = true;
    try {
      const r = await call<{ removed?: number }>({ type: MSG_LOCKED_CLEAR }, async () => ({ removed: await clearLocked() }));
      toast(`已清空 ${r?.removed ?? 0} 条（可在「最近删除」恢复）`, 'success');
      selected.value = [];
      detailKey.value = null;
      await refresh();
    } catch (e) { toast('清空失败：' + (e as Error).message, 'error'); }
    finally { busy.value = false; }
  }

  async function clearTrash(): Promise<void> {
    try {
      await call({ type: MSG_LOCKED_TRASH, clear: true }, async () => { await clearTrashRows(); return { ok: true }; });
      await refresh();
    } catch (e) { toast('清空回收站失败：' + (e as Error).message, 'error'); }
  }

  /** 校验：管理页没有 DOM，只能把用户送到库存页；内容脚本里有「校验完成」按钮写 lastScanAt */
  function verify(): void {
    const url = 'https://www.torn.com/item.php';
    try { window.open(url, '_blank', 'noopener'); }
    catch { toast(`请打开 ${url} 后点左下角「校验完成」`, 'info', 6000); return; }
    toast('已打开 Torn 库存页：浏览各分类后点左下角「校验完成」', 'info', 6000);
  }

  function toggleSelected(key: string): void {
    selected.value = selected.value.includes(key)
      ? selected.value.filter((k) => k !== key)
      : [...selected.value, key];
  }

  function clearFilters(): void {
    query.value = '';
    typeFilter.value = 'all';
    scopeFilter.value = 'all';
    statusFilter.value = 'all';
  }

  return {
    rows, trash, lastScanAt, sync, loading, busy, query, typeFilter, scopeFilter, statusFilter,
    selected, detailKey, trashOpen, addOpen,
    displays, typeOptions, counts, detail, detailRow,
    refresh, addType, saveNote, removeKeys, restore, clearAll, clearTrash, verify,
    toggleSelected, clearFilters,
  };
});
