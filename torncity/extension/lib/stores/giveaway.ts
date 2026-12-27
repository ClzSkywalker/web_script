// 普照助手 · 配置页状态与动作（Pinia）
// 领域规则全在 lib/giveaway 纯函数里；这里只做「校验结果 → 落库 → 提示 → 广播」。
// 数据只存本机 IndexedDB（不进备份 / 配置同步）；写成功后发 MSG_GW_CHANGED（M3 由 SW 转发给 Torn 内容脚本）。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { browser } from '#imports';
import { toast } from '../../components/toast';
import {
  GIVEAWAY_EXEC_READY, MSG_GW_CHANGED, addTargetsBlockedReason, applyDefaultsToPending, applyEntryEvent,
  applyIncoming, copyTask, createDraftTask, endTask, evalSingle, fetchSendableInventory, fetchWalletCash,
  getGiveawayTask, giveawayMembers, giveawayNames, listGiveawayTasks, makeGiveawayId, removeEntry,
  removeGiveawayTask, restartTask, saveGiveawayTask, startTask, updateEntryFields, updateTaskSettings,
  type ApplyDefaultsResult, type EntryEventType, type EntryFieldsPatch, type GiveawayTask, type Incoming,
  type MemberFetchResult, type MemberKind, type NameResult, type NewTaskInput, type SelfInfo, type SingleInput,
  type TaskSettingsPatch,
} from '../giveaway';

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? '未知错误');
}

function hasRuntime(): boolean {
  try { return !!browser?.runtime?.id; } catch { return false; }
}

export interface GwResourceState {
  loading: boolean;
  loaded: boolean;
  noKey: boolean;
  cash?: number | null;
  inventory?: Record<string, number> | null;
  at: number;
}

const RESOURCE_TTL_MS = 60_000;
const IS_PWA = import.meta.env.MODE === 'pwa';

export const useGiveawayStore = defineStore('giveaway', () => {
  const tasks = ref<GiveawayTask[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  const saving = ref(false);
  const error = ref('');
  const selfInfo = ref<SelfInfo | null>(null);
  const selfLoading = ref(false);
  /** 预检资源（钱包现金 / 可发送库存），按任务 id 缓存 60 秒；仅提示，失败 / 无 key 不阻断 */
  const resources = ref<Record<string, GwResourceState>>({});
  let loadPending = false;

  const activeTask = computed<GiveawayTask | null>(() => tasks.value.find((t) => t.status === 'active') ?? null);
  const selfUid = computed<string | null>(() => selfInfo.value?.uid ?? null);

  function getTask(id: string): GiveawayTask | undefined {
    return tasks.value.find((t) => t.id === id);
  }

  function replaceTask(next: GiveawayTask): void {
    const i = tasks.value.findIndex((t) => t.id === next.id);
    if (i >= 0) tasks.value.splice(i, 1, next);
    else tasks.value.push(next);
  }

  function notifyChanged(taskId: string): void {
    if (!hasRuntime()) return;
    try {
      void Promise.resolve(browser.runtime.sendMessage({ type: MSG_GW_CHANGED, taskId })).catch(() => undefined);
    } catch { /* 本地预览 / PWA：无 SW */ }
  }

  async function commit(next: GiveawayTask): Promise<boolean> {
    saving.value = true;
    try {
      await saveGiveawayTask(next);
      replaceTask(next);
      notifyChanged(next.id);
      return true;
    } catch (e) {
      toast('保存失败：' + errorText(e), 'error', 5000);
      return false;
    } finally {
      saving.value = false;
    }
  }

  async function load(): Promise<void> {
    // 加载中再次触发：记下 pending，当前一轮结束后自动再读一次，避免广播 / 首屏竞争丢刷新
    if (loading.value) { loadPending = true; return; }
    loading.value = true;
    error.value = '';
    try {
      do {
        loadPending = false;
        tasks.value = await listGiveawayTasks();
        loaded.value = true;
      } while (loadPending);
    } catch (e) {
      error.value = '读取任务失败：' + errorText(e);
    } finally {
      loading.value = false;
      if (loadPending) void load();
    }
  }

  /** 写动作前从 IndexedDB 重读最新任务（后台事件可能刚写入 confirmAt / sent），避免用内存旧快照覆盖 */
  async function latestTask(id: string): Promise<GiveawayTask | null> {
    try {
      const fresh = await getGiveawayTask(id);
      if (fresh) {
        replaceTask(fresh);
        return fresh;
      }
    } catch { /* 读库失败退回内存副本（后续保存会走 commit 的错误提示） */ }
    return getTask(id) ?? null;
  }

  /** 自身身份（UID / 公司 / 帮派）：懒加载，一次会话只拉一次（10 分钟缓存由 members 服务管） */
  async function ensureSelf(force = false): Promise<void> {
    if (selfLoading.value) return;
    selfLoading.value = true;
    try {
      selfInfo.value = await giveawayMembers.loadSelf(force);
    } catch { /* loadSelf 内部 allSettled，不会抛；保底忽略 */ }
    finally {
      selfLoading.value = false;
    }
  }

  function fetchMembers(kind: MemberKind, idInput: string, force = false): Promise<MemberFetchResult> {
    return giveawayMembers.fetchMembers(kind, idInput, { force });
  }

  /* ---------- 昵称解析（单个 ID / 粘贴预览直接调 lookupName；补名走 fillNames） ---------- */

  function lookupName(uid: string): Promise<NameResult> {
    return giveawayNames.lookup(uid);
  }

  const filling = new Map<string, Promise<number>>();

  async function fillNamesInner(id: string): Promise<number> {
    const task = getTask(id);
    if (!task) return 0;
    const missing = [...new Set(task.entries.filter((e) => e.status === 'pending' && !e.name).map((e) => e.uid))];
    if (!missing.length) return 0;
    const names = await giveawayNames.lookupMany(missing);
    if (!names.size) return 0;
    const cur = await latestTask(id);
    if (!cur) return 0;
    let filled = 0;
    const entries = cur.entries.map((e) => {
      if (e.status !== 'pending' || e.name) return e;
      const nm = names.get(e.uid);
      if (!nm) return e;
      filled++;
      return { ...e, name: nm };
    });
    if (!filled) return 0;
    // 只补 name 快照：不碰 updatedAt（否则详情页未保存的设置表单会被 watch 重置）
    if (!(await commit({ ...cur, entries }))) return 0;
    return filled;
  }

  /** 给任务里还没有昵称的待发条目补 name 快照（同任务串行排队，避免并发覆盖；失败静默） */
  function fillNames(id: string): Promise<number> {
    const prev = filling.get(id) ?? Promise.resolve(0);
    const p = prev.catch(() => 0).then(() => fillNamesInner(id));
    filling.set(id, p);
    p.finally(() => { if (filling.get(id) === p) filling.delete(id); }).catch(() => undefined);
    return p;
  }

  /* ---------- 预检资源（提示级，不阻断；按任务 60s 缓存） ---------- */

  function resourceState(id: string): GwResourceState | null {
    return resources.value[id] ?? null;
  }

  async function loadResources(id: string, force = false): Promise<void> {
    const task = getTask(id);
    if (!task || task.status === 'finished') return;
    const cur = resources.value[id];
    if (cur && (cur.loading || (!force && cur.at > 0 && Date.now() - cur.at < RESOURCE_TTL_MS))) return;
    resources.value = { ...resources.value, [id]: { loading: true, loaded: false, noKey: false, at: 0 } };
    const finish = (patch: Partial<GwResourceState>): void => {
      resources.value = {
        ...resources.value,
        [id]: { loading: false, loaded: true, noKey: false, at: Date.now(), ...patch },
      };
    };
    try {
      if (task.form === 'cash') {
        const r = await fetchWalletCash();
        finish(r.ok ? { cash: r.value } : { cash: null, noKey: !!r.noKey });
      } else {
        const r = await fetchSendableInventory();
        finish(r.ok ? { inventory: r.value } : { inventory: null, noKey: !!r.noKey });
      }
    } catch {
      finish({ cash: null, inventory: null });
    }
  }

  /* ---------- 任务 ---------- */

  async function createTask(input: NewTaskInput): Promise<{ ok: boolean; id?: string; reason?: string }> {
    const r = createDraftTask(input, { now: Date.now(), idFactory: makeGiveawayId });
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    return { ok: true, id: r.task.id };
  }

  async function updateSettings(id: string, patch: TaskSettingsPatch): Promise<{ ok: boolean; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const r = updateTaskSettings(task, patch, Date.now());
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    return { ok: true };
  }

  async function applyDefaults(id: string): Promise<{ ok: boolean; updated?: number; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const r: ApplyDefaultsResult = applyDefaultsToPending(task, Date.now());
    if (!r.ok) {
      toast(r.reason, 'warning');
      return { ok: false, reason: r.reason };
    }
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    toast(`已覆盖 ${r.updated} 条待发目标`, 'success');
    return { ok: true, updated: r.updated };
  }

  /* ---------- 添加目标（四来源共用写入） ---------- */

  async function addIncoming(
    id: string,
    incoming: readonly Incoming[],
  ): Promise<{ ok: boolean; added: number; updated: number; ignored: number; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, added: 0, updated: 0, ignored: 0, reason: '任务不存在' };
    const blocked = addTargetsBlockedReason(task);
    if (blocked) return { ok: false, added: 0, updated: 0, ignored: 0, reason: blocked };
    if (!incoming.length) return { ok: true, added: 0, updated: 0, ignored: 0 };
    const res = applyIncoming(task, incoming, { now: Date.now(), idFactory: makeGiveawayId });
    if (!res.added && !res.updated) return { ok: true, added: 0, updated: 0, ignored: res.ignored };
    if (!(await commit(res.task))) return { ok: false, added: 0, updated: 0, ignored: 0, reason: '保存失败' };
    // 新增 / 覆盖的条目若还没昵称，后台补解析（不阻塞添加；结果落 name 快照，不改 updatedAt）
    if (res.task.entries.some((e) => e.status === 'pending' && !e.name)) {
      void fillNames(id).catch(() => undefined);
    }
    return { ok: true, added: res.added, updated: res.updated, ignored: res.ignored };
  }

  async function addSingle(
    id: string,
    input: SingleInput,
  ): Promise<{ ok: boolean; mode?: 'add' | 'update'; name?: string; uid?: string; added?: number; updated?: number; ignored?: number; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const ev = evalSingle(task, input, selfUid.value);
    if (ev.state === 'empty') return { ok: false, reason: ev.msg };
    if (ev.state === 'error') return { ok: false, reason: ev.msg };
    const r = await addIncoming(id, [ev.incoming]);
    if (!r.ok) return { ok: false, reason: r.reason ?? '添加失败' };
    return { ok: true, mode: ev.mode, name: ev.incoming.name, uid: ev.incoming.uid, added: r.added, updated: r.updated, ignored: r.ignored };
  }

  /* ---------- 条目 ---------- */

  async function updateEntry(id: string, entryId: string, fields: EntryFieldsPatch): Promise<{ ok: boolean; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const r = updateEntryFields(task, entryId, fields, Date.now());
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    return { ok: true };
  }

  async function deleteEntry(id: string, entryId: string): Promise<{ ok: boolean; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const r = removeEntry(task, entryId, Date.now());
    if (!r.ok) {
      toast(r.reason, 'warning');
      return { ok: false, reason: r.reason };
    }
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    toast('已删除条目', 'success');
    return { ok: true };
  }

  /** 条目状态动作（手动标记 / 跳过 / 没发成 / 重置）；页面事件（confirm / success）在 M3 由后台调用纯函数 */
  async function entryAction(id: string, entryId: string, type: EntryEventType): Promise<{ ok: boolean; reason?: string; reopened?: boolean }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const otherActive = tasks.value.some((t) => t.status === 'active' && t.id !== id);
    const reopenFinished = type === 'reset' && GIVEAWAY_EXEC_READY && !IS_PWA && !otherActive;
    const r = applyEntryEvent(task, { type, entryId, reopenFinished }, { now: Date.now() });
    if (!r.ok) {
      toast(r.reason, 'warning');
      return { ok: false, reason: r.reason };
    }
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    const reopened = type === 'reset' && task.status === 'finished' && r.task.status === 'active';
    if (type === 'reset') {
      if (reopened) toast('已重置为待发，任务已重新打开', 'success');
      else if (task.status === 'finished' && otherActive) toast('已重置为待发；另有进行中任务，结束后可「重新开始」', 'info', 4000);
      else toast('已重置为待发', 'success');
    } else {
      const msgMap: Partial<Record<EntryEventType, string>> = {
        markSent: '已标记已发', markFail: '已标记失败', skip: '已跳过', notSent: '已恢复为待发',
      };
      const m = msgMap[type];
      if (m) toast(m, 'success');
    }
    return { ok: true, reopened };
  }

  /* ---------- 任务状态动作 ---------- */

  const execBlockedReason = IS_PWA
    ? '发放需在浏览器扩展里执行（PWA 没有内容脚本）'
    : (!GIVEAWAY_EXEC_READY ? '执行端（Torn 页面浮窗 / 预填）暂未开放' : '');

  async function startTaskAction(id: string): Promise<{ ok: boolean; reason?: string; blockedBy?: { id: string; name: string } }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    if (execBlockedReason) return { ok: false, reason: execBlockedReason };
    const other = tasks.value.find((t) => t.status === 'active' && t.id !== id) ?? null;
    const r = startTask(task, { now: Date.now(), hasOtherActive: !!other, selfUid: selfUid.value });
    if (!r.ok) return { ok: false, reason: r.reason, blockedBy: other ? { id: other.id, name: other.name } : undefined };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    toast('已开始发放', 'success');
    return { ok: true };
  }

  async function endTaskAction(id: string): Promise<{ ok: boolean; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    const r = endTask(task, Date.now());
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    toast('任务已结束', 'success');
    return { ok: true };
  }

  async function restartTaskAction(id: string): Promise<{ ok: boolean; reason?: string; blockedBy?: { id: string; name: string } }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    if (execBlockedReason) return { ok: false, reason: execBlockedReason };
    const other = tasks.value.find((t) => t.status === 'active' && t.id !== id) ?? null;
    const r = restartTask(task, { now: Date.now(), hasOtherActive: !!other });
    if (!r.ok) return { ok: false, reason: r.reason, blockedBy: other ? { id: other.id, name: other.name } : undefined };
    if (!(await commit(r.task))) return { ok: false, reason: '保存失败' };
    toast('任务已重新开始', 'success');
    return { ok: true };
  }

  async function copyTaskAction(id: string): Promise<string | null> {
    const task = await latestTask(id);
    if (!task) return null;
    const next = copyTask(task, { now: Date.now(), idFactory: makeGiveawayId });
    if (!(await commit(next))) return null;
    toast('已复制为新任务', 'success');
    return next.id;
  }

  async function deleteTaskAction(id: string): Promise<{ ok: boolean; reason?: string }> {
    const task = await latestTask(id);
    if (!task) return { ok: false, reason: '任务不存在' };
    if (task.status === 'active') return { ok: false, reason: '进行中任务不能删除，先结束任务' };
    saving.value = true;
    try {
      await removeGiveawayTask(id);
      tasks.value = tasks.value.filter((t) => t.id !== id);
      notifyChanged(id);
      toast('已删除任务', 'success');
      return { ok: true };
    } catch (e) {
      toast('删除失败：' + errorText(e), 'error', 5000);
      return { ok: false, reason: errorText(e) };
    } finally {
      saving.value = false;
    }
  }

  return {
    tasks, loaded, loading, saving, error, selfInfo, selfLoading, activeTask, selfUid, resources,
    getTask, load, ensureSelf, fetchMembers, lookupName, fillNames, resourceState, loadResources,
    createTask, updateSettings, applyDefaults, addIncoming, addSingle,
    updateEntry, deleteEntry, entryAction,
    startTask: startTaskAction, endTask: endTaskAction, restartTask: restartTaskAction,
    copyTask: copyTaskAction, deleteTask: deleteTaskAction,
  };
});
