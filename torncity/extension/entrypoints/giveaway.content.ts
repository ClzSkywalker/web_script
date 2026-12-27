// 普照助手 · Torn 页面内容脚本（隔离世界；档案页 / 物品页浮窗 + B 档预填 + 成功记账）
//
// 生命周期（技术文档 §7.1）：启动向 SW 取进行中任务快照 → 无则零 DOM / 零观察器；有则挂 FloatPanel +
// MutationObserver + 文档级 passive 监听（确认点击监听只读、不 preventDefault）。任务变更 / 事件回执后重绘。
// 红线（SD-4）：不点 Torn 按钮、不提交表单、不派发点击事件、不发网络请求、不读页面 localStorage / Cookie；
// 写入唯一入口是 derivePanelState.canPrefill（S1 / S8 且 autoFill）与本地「待发 + 页面目标匹配」门控。
import { browser, defineContentScript } from '#imports';
import { FloatPanel, escapeHtml } from '../lib/ui/floatPanel';
import { copyToClipboard } from '../lib/ui/clipboard';
import { logger } from '../lib/core/log';
import {
  MSG_GW_CHANGED, MSG_GW_EVENT, MSG_GW_OPEN_DETAIL, MSG_GW_PROFILE_NAME, MSG_GW_SNAPSHOT_GET,
  cashConfirmMatches, cashSuccessMatches, collectYouSentEntries, derivePanelState, digitsOnly, entryRewardText,
  fillCashDialog, fillItemMessage, fillItemSendPanel, findCashDialog, findItemRow, findItemSendPanel,
  isCashSendEnabled, isStaleSuccessText, itemConfirmMatches, itemRowHasSend, itemSuccessMatches,
  openItemMessageField, pageContext, parseItemSendTitle, readCashDialog, readItemSendPanel, readProfileName,
  readSendConfirmFromDialog, syncItemHighlight, clearItemHighlight,
  type EntryEvent, type GiveawayEntryRow, type GiveawayTask, type GwEventResponse, type GwProfileNameResponse,
  type ItemExpect, type PanelState,
} from '../lib/giveaway';

const log = logger('giveaway');

const PANEL_CSS = `
.gw-wrap { display:flex; flex-direction:column; gap:7px; padding:8px 9px; }
.gw-card { display:flex; flex-direction:column; gap:4px; }
.gw-k { color:#8b94a5; font-size:11px; }
.gw-who { display:flex; align-items:baseline; gap:6px; flex-wrap:wrap; }
.gw-name { font-size:14px; font-weight:700; color:#e7e9ee; }
.gw-uid { font-size:11px; color:#8b94a5; font-variant-numeric:tabular-nums; }
.gw-copy { background:none; border:0; padding:0; font:inherit; color:inherit; cursor:pointer; text-align:left;
  font-family:inherit; }
.gw-copy:hover { color:#7dd3fc; text-decoration:underline; }
.gw-reward { font-size:16px; font-weight:700; color:#e7e9ee; font-variant-numeric:tabular-nums; }
.gw-reward .gw-copy { font-weight:700; }
.gw-item { font-size:12.5px; color:#c3c9d4; }
.gw-item .gw-copy { font-weight:600; }
.gw-msg { font-size:12px; color:#c3c9d4; display:flex; align-items:baseline; gap:5px; overflow-wrap:anywhere; }
.gw-msg .gw-k { flex:0 0 auto; }
.gw-msg .gw-copy { overflow-wrap:anywhere; white-space:normal; }
.gw-counts { color:#8b94a5; font-size:11px; margin-top:1px; }
.gw-note { font-size:11.5px; line-height:1.55; color:#9aa3b2; }
.gw-note.warn { color:#fbbf24; }
.gw-note.info { color:#bae6fd; }
.gw-note.ok { color:#4ade80; }
.gw-done { font-size:12px; color:#c3c9d4; line-height:1.6; }
.gw-next-info { font-size:11.5px; color:#9aa3b2; line-height:1.55; margin-top:2px; }
.gw-next-info b { color:#e7e9ee; }
.gw-muted { color:#8b94a5; font-size:11.5px; }
.gw-copied { color:#4ade80 !important; }
.gw-foot-acts { display:flex; flex-wrap:wrap; gap:6px; padding:8px 9px; }
.gw-btn { flex:1 1 120px; min-height:32px; display:inline-flex; align-items:center; justify-content:center; gap:4px;
  background:#262b36; border:1px solid #3b4150; color:#cbd5e1; border-radius:6px; cursor:pointer;
  font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; text-decoration:none;
  padding:6px 9px; box-sizing:border-box; }
.gw-btn:hover { background:#323947; color:#fff; }
.gw-btn.gw-primary { background:#1e3a52; border-color:#2f6f99; color:#bae6fd; }
.gw-btn.gw-primary:hover { background:#24496a; color:#fff; }
`;

const esc = escapeHtml;

class GiveawayRunner {
  private fp: FloatPanel | null = null;
  private task: GiveawayTask | null = null;
  private observer: MutationObserver | null = null;
  private evalTimer: number | null = null;
  private lastBody = '';
  private lastFoot = '';
  private lastMeta = '';
  private lastState: PanelState | null = null;

  /* 目标级瞬态（切换条目 / 状态 / 确认标记时重置） */
  private transientKey = '';
  private prefillFail = false;
  private dialogFilled = false;
  private dialogEdited = false;
  private dialogPreexisting = false;
  private itemFound: boolean | undefined;
  private lastCashEl: HTMLElement | null = null;
  private lastItemPanel: HTMLElement | null = null;
  private filledEntryId = '';
  private lastPrefillReason = '';
  /**
   * 成功提示基线：进入目标 / 重置瞬态时记录当前已存在的成功提示节点 → 文本；
   * 同一节点文本未变的提示视为上一位残留的旧提示，不参与记账（避免把旧成功误记到下一位）。
   */
  private baselineSuccess = new Map<Element, string>();

  private readonly confirming = new Set<string>();
  private readonly sendingSuccess = new Set<string>();
  /** 档案页昵称回填去重（D11）：key = `${taskId}:${uid}`，每个空 name 目标只请求一次，避免广播循环 */
  private readonly nameHinted = new Set<string>();

  start(): void {
    try {
      browser.runtime.onMessage.addListener((msg: unknown) => {
        const m = msg as { type?: string } | null;
        if (m?.type === MSG_GW_CHANGED) void this.refresh();
        return undefined;
      });
    } catch { /* 非扩展环境 */ }
    document.addEventListener('click', this.onDocumentClick, true);
    document.addEventListener('input', this.onDocumentInput, true);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('popstate', this.onPopState);
    window.addEventListener('hashchange', this.onPopState);
    void this.refresh();
  }

  private onPageHide = (): void => {
    clearItemHighlight();
  };

  private onPopState = (): void => {
    this.scheduleEval();
  };

  private async refresh(): Promise<void> {
    try {
      const raw: unknown = await browser.runtime.sendMessage({ type: MSG_GW_SNAPSHOT_GET });
      const resp = raw && typeof raw === 'object' ? raw as { active?: GiveawayTask | null } : null;
      this.applySnapshot(resp?.active ?? null);
    } catch (e) {
      log.warn('读取普照助手快照失败', e);
    }
  }

  private applySnapshot(active: GiveawayTask | null): void {
    if (!active || active.status !== 'active') {
      this.teardown();
      return;
    }
    this.task = active;
    this.ensurePanel();
    this.ensureObserver();
    this.evaluate();
  }

  private teardown(): void {
    log.info('普照助手浮窗已移除（无进行中任务）');
    this.task = null;
    if (this.evalTimer != null) { window.clearTimeout(this.evalTimer); this.evalTimer = null; }
    this.observer?.disconnect();
    this.observer = null;
    this.fp?.destroy();
    this.fp = null;
    this.lastBody = '';
    this.lastFoot = '';
    this.lastMeta = '';
    this.lastState = null;
    this.nameHinted.clear();
    this.resetTransient('');
    clearItemHighlight();
  }

  private resetTransient(key: string): void {
    this.transientKey = key;
    this.prefillFail = false;
    this.dialogFilled = false;
    this.dialogEdited = false;
    this.dialogPreexisting = false;
    this.itemFound = undefined;
    this.lastCashEl = null;
    this.lastItemPanel = null;
    this.filledEntryId = '';
    this.lastPrefillReason = '';
    this.captureSuccessBaseline();
  }

  private captureSuccessBaseline(): void {
    this.baselineSuccess = new Map<Element, string>();
    try {
      for (const hit of collectYouSentEntries()) this.baselineSuccess.set(hit.el, hit.parsed.text);
    } catch { /* 页面结构异常时基线为空，后续仍靠严格匹配兜底 */ }
  }

  private isStaleHit(el: Element, text: string): boolean {
    return isStaleSuccessText(this.baselineSuccess.get(el), text);
  }

  private ensurePanel(): void {
    if (this.fp) return;
    const fp = new FloatPanel({
      id: 'giveaway',
      title: '普照助手',
      width: 320,
      top: 76,
      right: 12,
      css: PANEL_CSS,
    });
    fp.root.addEventListener('click', this.onPanelClick);
    this.fp = fp;
  }

  private ensureObserver(): void {
    if (this.observer || !document.body) return;
    const obs = new MutationObserver(() => this.scheduleEval());
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'disabled'],
      characterData: false,
    });
    this.observer = obs;
  }

  private scheduleEval(): void {
    if (!this.task || this.evalTimer != null) return;
    this.evalTimer = window.setTimeout(() => {
      this.evalTimer = null;
      this.evaluate();
    }, 70);
  }

  private currentPendingEntry(pc: ReturnType<typeof pageContext>): GiveawayEntryRow | null {
    const task = this.task;
    if (!task) return null;
    if (task.form === 'cash') {
      if (pc.kind !== 'profile' || !pc.profileUid) return null;
      return task.entries.find((e) => e.uid === pc.profileUid) ?? null;
    }
    return task.entries.find((e) => e.status === 'pending') ?? null;
  }

  private evaluate(): void {
    const task = this.task;
    if (!task) return;
    try {
      const pc = pageContext(location.href);
      const entry = this.currentPendingEntry(pc);
      const rawKey = entry ? `${entry.id}:${entry.status}:${entry.confirmAt ?? 0}` : '';
      if (rawKey !== this.transientKey) this.resetTransient(rawKey);
      const pendingEntry = entry && entry.status === 'pending' ? entry : null;

      if (task.form === 'cash') {
        syncItemHighlight(null);
        if (pc.kind === 'profile' && pc.profileUid) {
          this.maybeReportProfileName(task, pc.profileUid);
          if (pendingEntry && pc.profileUid === pendingEntry.uid) {
            this.prefillCash(task, pendingEntry);
            this.detectCashSuccess(pendingEntry, pc.profileUid);
          }
        }
      } else if (pc.kind === 'item') {
        this.prefillItem(task, pendingEntry);
        this.detectItemSuccess(task, pendingEntry);
      } else {
        // 物品任务只在物品页执行：其它页不判 itemFound / 不高亮 / 不检测成功（面板给 S5 引导）
        this.itemFound = undefined;
        syncItemHighlight(null);
      }

      const state = derivePanelState(task, {
        pageKind: pc.kind,
        profileUid: pc.kind === 'profile' ? pc.profileUid : null,
        prefillFail: this.prefillFail,
        dialogFilled: this.dialogFilled,
        dialogEdited: this.dialogEdited,
        dialogPreexisting: this.dialogPreexisting,
        itemFound: this.itemFound,
      });
      this.lastState = state;
      this.renderPanel(state, task);
    } catch (e) {
      log.warn('普照助手状态计算失败', e);
    }
  }

  /* ---------- 现金 ---------- */

  /**
   * D11 档案页昵称只读回填：当前档案页 UID 在名单中且存在空 name 条目时，
   * 只读 span.honor-text 等昵称节点 → 请后台补空 name 快照（不覆盖已有名字、不 bump updatedAt）。
   * 每个 (taskId, uid) 只请求一次；后台回填后广播，本页据此重绘浮窗显示昵称。
   */
  private maybeReportProfileName(task: GiveawayTask, uid: string): void {
    const key = `${task.id}:${uid}`;
    if (this.nameHinted.has(key)) return;
    if (!task.entries.some((e) => e.uid === uid && e.name.trim() === '')) return;
    const name = readProfileName();
    if (!name) return;                                 // 昵称尚未渲染时留待下次 evaluate（MutationObserver 触发）
    this.nameHinted.add(key);
    void this.sendProfileName(task.id, uid, name);
  }

  private async sendProfileName(taskId: string, uid: string, name: string): Promise<void> {
    try {
      const raw: unknown = await browser.runtime.sendMessage({ type: MSG_GW_PROFILE_NAME, taskId, uid, name });
      const resp = raw && typeof raw === 'object' ? raw as GwProfileNameResponse : null;
      if (resp?.ok) this.applySnapshot(resp.active ?? null);
      else log.warn('档案页昵称回填被拒绝', resp?.reason ?? '');
    } catch (e) {
      log.warn('发送档案页昵称回填失败', e);
    }
  }

  private prefillCash(task: GiveawayTask, entry: GiveawayEntryRow): void {
    if (entry.confirmAt) return;                      // 待确认：不再自动填
    const dlg = findCashDialog();
    if (!dlg) return;
    if (this.lastCashEl !== dlg) {                    // 新弹窗实例：重置本实例的填状态（每实例只写一次）
      this.lastCashEl = dlg;
      this.dialogFilled = false;
      this.dialogEdited = false;
      this.dialogPreexisting = false;
    }
    if (this.dialogFilled) {
      this.checkCashEdited(dlg, entry);
      return;
    }
    if (this.prefillFail || !task.autoFill) return;
    const parts = readCashDialog(dlg);
    if (!parts) {
      this.prefillFail = true;
      this.lastPrefillReason = '缺少金额/留言输入框';
      return;
    }
    // 用户已经在弹窗里手打了内容 → 不覆盖，视为用户手动管理（S10，文案说明脚本未覆盖）
    if (parts.amountInput.value.trim() !== '' || parts.messageInput.value.trim() !== '') {
      this.dialogFilled = true;
      this.dialogEdited = true;
      this.dialogPreexisting = true;
      return;
    }
    const r = fillCashDialog(dlg, { money: Number(entry.money), message: entry.message ?? '' });
    if (!r.ok) {
      this.prefillFail = true;
      this.lastPrefillReason = r.reason ?? '写入失败';
      log.warn('现金弹窗预填失败', r.reason);
      return;
    }
    this.dialogFilled = true;
    this.filledEntryId = entry.id;
    // SEND 按钮可能异步解除 disabled；仅记录，不点击、不循环重试
    if (!isCashSendEnabled(dlg)) log.info('现金弹窗已写入，等待页面启用 SEND 按钮');
  }

  private checkCashEdited(dlg: HTMLElement, entry: GiveawayEntryRow): void {
    if (this.dialogEdited) return;
    const parts = readCashDialog(dlg);
    if (!parts) return;
    const moneyOk = digitsOnly(parts.amountInput.value) === String(entry.money ?? '');
    const msgOk = parts.messageInput.value === (entry.message ?? '');
    if (!moneyOk || !msgOk) this.dialogEdited = true;
  }

  private detectCashSuccess(entry: GiveawayEntryRow, pageUid: string | null): void {
    if (this.sendingSuccess.has(entry.id)) return;
    if (!entry.confirmAt && this.filledEntryId !== entry.id) return;
    for (const hit of collectYouSentEntries()) {
      if (this.isStaleHit(hit.el, hit.parsed.text)) continue;       // 旧成功提示残留：不记账
      if (!cashSuccessMatches(hit.parsed, entry, pageUid)) continue;
      void this.completeSuccess(entry, !!entry.confirmAt);
      return;
    }
  }

  /* ---------- 物品 ---------- */

  private prefillItem(task: GiveawayTask, entry: GiveawayEntryRow | null): void {
    if (!entry) {
      this.itemFound = undefined;
      syncItemHighlight(null);
      return;
    }
    const itemId = entry.itemId || task.defaultItemId || '';
    const row = itemId ? findItemRow(itemId) : null;
    const sendable = !!row && itemRowHasSend(row);
    this.itemFound = sendable;
    if (entry.status === 'pending' && !entry.confirmAt) syncItemHighlight(sendable ? itemId : null);
    else syncItemHighlight(null);
    if (!sendable || !itemId || entry.confirmAt) return;

    const panelEl = findItemSendPanel();
    if (!panelEl) return;
    const parts = readItemSendPanel(panelEl);
    if (!parts) return;
    const panelItemId = parts.row?.getAttribute('data-item') ?? '';
    const titleName = parseItemSendTitle(parts.titleText);
    const itemName = entry.itemName || task.defaultItemName || '';
    const matches = panelItemId
      ? panelItemId === itemId
      : (!!itemName && titleName.toLowerCase() === itemName.toLowerCase());
    if (!matches) return;                              // 当前打开的是别的物品 Send 面板：不写

    if (this.lastItemPanel !== panelEl) {
      this.lastItemPanel = panelEl;
      this.dialogFilled = false;
      this.dialogEdited = false;
      this.dialogPreexisting = false;
    }
    if (this.dialogFilled) {
      this.reconcileItemMessage(panelEl, parts, entry);
      this.checkItemEdited(parts, entry);
      return;
    }
    if (this.prefillFail || !task.autoFill) return;
    // 条目有留言时自动展开留言栏（只加 msg-active 类，不点 Add message；用户手动 Remove message 后不重复展开）
    if (entry.message) openItemMessageField(panelEl);
    const uidRaw = parts.uidInput.value.trim();
    const qtyRaw = parts.qtyInput.value.trim();
    const msgRaw = parts.messageInput.value;
    if (uidRaw !== '' || qtyRaw !== '' || msgRaw !== '') {
      // 面板里已有内容（用户手改 / Torn 默认值）：不覆盖
      if (uidRaw !== '' || msgRaw !== '') {
        this.dialogFilled = true;
        this.dialogEdited = true;
        this.dialogPreexisting = true;
        return;
      }
    }
    const r = fillItemSendPanel(panelEl, {
      uid: entry.uid,
      qty: Number(entry.qty ?? task.defaultQty ?? 0),
      message: entry.message ?? '',
    });
    if (!r.ok) {
      this.prefillFail = true;
      this.lastPrefillReason = r.reason ?? '写入失败';
      log.warn('物品 Send 面板预填失败', r.reason);
      return;
    }
    this.dialogFilled = true;
    this.filledEntryId = entry.id;
    // 实测：面板刚打开时留言栏可能尚未激活 / Torn 在 msg-active 初始化时会重置留言框 → 延迟多次对账
    window.setTimeout(() => { if (this.task) this.evaluate(); }, 450);
    window.setTimeout(() => { if (this.task) this.evaluate(); }, 1200);
  }

  /**
   * 物品留言对账（实测问题：预填时留言可能被 Torn 在展开留言栏时清空）：
   * 仅在「未检测到用户手改 + `.send-act.msg-active` 已出现 + 留言框为空 + 条目有留言」时补写留言一次；
   * 不碰 UID / 数量，用户手改过或已填入其它内容都不覆盖。
   */
  private reconcileItemMessage(
    panelEl: HTMLElement,
    parts: NonNullable<ReturnType<typeof readItemSendPanel>>,
    entry: GiveawayEntryRow,
  ): void {
    if (this.dialogEdited || this.prefillFail) return;
    const want = entry.message ?? '';
    if (!want) return;
    if (parts.messageInput.value === want) return;
    if (parts.messageInput.value !== '') return;
    if (!panelEl.classList.contains('msg-active')) return;
    const r = fillItemMessage(panelEl, want);
    if (r.ok) {
      log.info('物品留言在 msg-active 后补写完成');
    } else {
      // 留言补不进时按预填失败降级（复制引导），不再反复尝试
      this.prefillFail = true;
      this.dialogFilled = false;
      this.lastPrefillReason = r.reason ?? '留言补写失败';
      log.warn('物品留言补写失败', r.reason);
    }
  }

  private checkItemEdited(parts: NonNullable<ReturnType<typeof readItemSendPanel>>, entry: GiveawayEntryRow): void {
    if (this.dialogEdited) return;
    // 留言变化不在此处判「用户手改」：Torn 展开留言栏时会清空输入框，需留给 reconcileItemMessage 补写；
    // 用户真实编辑由 document input/change（isTrusted）事件标记。
    const uidOk = digitsOnly(parts.uidInput.value) === entry.uid;
    const qtyOk = digitsOnly(parts.qtyInput.value) === String(entry.qty ?? '');
    if (!uidOk || !qtyOk) this.dialogEdited = true;
  }

  private itemExpect(task: GiveawayTask, entry: GiveawayEntryRow): ItemExpect {
    return {
      uid: entry.uid,
      itemName: entry.itemName || task.defaultItemName || '',
      qty: Number(entry.qty ?? task.defaultQty ?? 0),
      name: entry.name,
    };
  }

  private detectItemSuccess(task: GiveawayTask, entry: GiveawayEntryRow | null): void {
    if (!entry || this.sendingSuccess.has(entry.id)) return;
    if (!entry.confirmAt && this.filledEntryId !== entry.id) return;
    const expect = this.itemExpect(task, entry);
    for (const hit of collectYouSentEntries()) {
      if (this.isStaleHit(hit.el, hit.parsed.text)) continue;       // 旧成功提示残留：不记账
      if (itemSuccessMatches(hit.parsed, expect)) {
        void this.completeSuccess(entry, !!entry.confirmAt);
        return;
      }
    }
  }

  /* ---------- 确认点击 / 成功上报 ---------- */

  private onDocumentClick = (e: MouseEvent): void => {
    const task = this.task;
    if (!task || !e.isTrusted) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    // 用户点物品发送面板内的链接（如 Add message 展开留言栏）后，稍后对账补写留言
    if (target.closest('.send-act')) window.setTimeout(() => { if (this.task) this.evaluate(); }, 150);
    const yes = target.closest('.profile-buttons-dialog .confirm-action-yes');
    if (!yes) return;
    const dlg = yes.closest('.profile-buttons-dialog');
    if (!dlg) return;
    const info = readSendConfirmFromDialog(dlg);
    if (!info) return;
    const pc = pageContext(location.href);
    const entry = this.currentPendingEntry(pc);
    if (!entry || entry.status !== 'pending' || entry.confirmAt) return;
    if (info.uid !== entry.uid) return;
    if (task.form === 'cash') {
      if (pc.kind !== 'profile' || pc.profileUid !== entry.uid || !cashConfirmMatches(info, entry)) return;
    } else {
      if (pc.kind !== 'item' || !itemConfirmMatches(info, this.itemExpect(task, entry))) return;
    }
    if (this.confirming.has(entry.id)) return;
    this.confirming.add(entry.id);
    log.info(`检测到确认点击（${task.form} · 目标 #${entry.uid}）`);
    void this.sendEvent({ type: 'confirm', entryId: entry.id }).finally(() => this.confirming.delete(entry.id));
  };

  private onDocumentInput = (e: Event): void => {
    if (!this.task || !this.dialogFilled || this.dialogEdited) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (!e.isTrusted) return;                          // 只认用户真实输入，忽略脚本写入派发的事件
    const inCash = this.lastCashEl && this.lastCashEl.contains(target);
    const inItem = this.lastItemPanel && this.lastItemPanel.contains(target);
    if (!inCash && !inItem) return;
    this.dialogEdited = true;
    this.scheduleEval();
  };

  private async completeSuccess(entry: GiveawayEntryRow, hasConfirm: boolean): Promise<void> {
    if (this.sendingSuccess.has(entry.id)) return;
    this.sendingSuccess.add(entry.id);
    try {
      if (!hasConfirm) {
        const r1 = await this.sendEvent({ type: 'confirm', entryId: entry.id });
        if (!r1.ok) return;
      }
      const r2 = await this.sendEvent({ type: 'success', entryId: entry.id });
      if (r2.ok) log.info(`已识别成功提示并记为已发（#${entry.uid}）`);
    } finally {
      this.sendingSuccess.delete(entry.id);
    }
  }

  private async sendEvent(ev: EntryEvent): Promise<GwEventResponse> {
    const task = this.task;
    if (!task) return { ok: false, reason: '无进行中任务' };
    try {
      const raw: unknown = await browser.runtime.sendMessage({ type: MSG_GW_EVENT, taskId: task.id, event: ev });
      const resp = raw && typeof raw === 'object' ? raw as GwEventResponse : null;
      if (!resp) return { ok: false, reason: '后台未响应' };
      if (resp.ok) this.applySnapshot(resp.active ?? null);
      else log.warn('普照助手事件被拒绝', resp.reason ?? '');
      return resp;
    } catch (e) {
      log.warn('发送普照助手事件失败', e);
      return { ok: false, reason: '后台通道不可用' };
    }
  }

  /* ---------- 浮窗渲染 ---------- */

  private renderPanel(state: PanelState, task: GiveawayTask): void {
    const fp = this.fp;
    if (!fp) return;
    if (state.meta !== this.lastMeta) {
      fp.setMeta(state.meta, state.metaWarn);
      this.lastMeta = state.meta;
    }
    const body = this.buildBody(state, task);
    if (body !== this.lastBody) {
      fp.setBody(body);
      this.lastBody = body;
    }
    const foot = this.buildFoot(state);
    if (foot !== this.lastFoot) {
      fp.setFoot(foot);
      this.lastFoot = foot;
    }
  }

  private buildBody(state: PanelState, task: GiveawayTask): string {
    const parts: string[] = [];
    const entry = state.entry;
    if (state.code === 'S4' && entry) {
      const who = entry.name ? `${entry.name} #${entry.uid}` : `#${entry.uid}`;
      parts.push('<div class="gw-wrap"><div class="gw-card">');
      parts.push(`<div class="gw-done">${esc(who)} ${esc(state.settledText ?? '已处理')}。</div>`);
      if (state.next) {
        const n = state.next;
        parts.push(`<div class="gw-next-info">下一位：<b>${esc(n.name || '#' + n.uid)} #${esc(n.uid)}</b> · ${esc(entryRewardText(task, n))}</div>`);
      } else {
        parts.push('<div class="gw-next-info">没有其它待发目标。</div>');
      }
      parts.push('</div></div>');
      return parts.join('');
    }
    if (entry && (state.code === 'S1' || state.code === 'S2' || state.code === 'S3'
      || state.code === 'S7' || state.code === 'S8' || state.code === 'S9' || state.code === 'S10')) {
      const reward = entryRewardText(task, entry);
      const isCash = task.form === 'cash';
      parts.push('<div class="gw-wrap"><div class="gw-card">');
      parts.push('<div class="gw-k">当前目标</div>');
      parts.push('<div class="gw-who">');
      if (entry.name) {
        parts.push(`<button type="button" class="gw-name gw-copy" data-gw-copy="${esc(entry.name)}" data-gw-label="${esc(entry.name)}" title="点击复制名字">${esc(entry.name)}</button>`);
      } else {
        parts.push(`<span class="gw-name">#${esc(entry.uid)}</span>`);
      }
      if (entry.name) {
        parts.push(`<button type="button" class="gw-uid gw-copy" data-gw-copy="${esc(entry.uid)}" data-gw-label="#${esc(entry.uid)}" title="点击复制 UID">#${esc(entry.uid)}</button>`);
      }
      parts.push('</div>');
      if (isCash) {
        parts.push(`<div class="gw-reward"><button type="button" class="gw-copy" data-gw-copy="${esc(String(entry.money ?? ''))}" data-gw-label="${esc(reward)}" title="点击复制金额（纯数字）">${esc(reward)}</button></div>`);
      } else {
        parts.push(`<div class="gw-item">物品 <button type="button" class="gw-copy" data-gw-copy="${esc(reward)}" data-gw-label="${esc(reward)}" title="点击复制物品与数量">${esc(reward)}</button></div>`);
      }
      if (entry.message) {
        parts.push(`<div class="gw-msg"><span class="gw-k">留言</span><button type="button" class="gw-copy" data-gw-copy="${esc(entry.message)}" data-gw-label="${esc(entry.message)}" title="点击复制留言">${esc(entry.message)}</button></div>`);
      } else {
        parts.push('<div class="gw-msg"><span class="gw-k">留言</span><span class="gw-muted">无留言</span></div>');
      }
      if (state.counts) {
        parts.push(`<div class="gw-counts">已发 ${state.counts.sent} · 跳过 ${state.counts.skipped} · 待发 ${state.counts.pending}</div>`);
      }
      parts.push('</div>');
      for (const n of state.notes) parts.push(`<div class="gw-note ${esc(n.level)}">${esc(n.text)}</div>`);
      parts.push('</div>');
      return parts.join('');
    }
    // S5 / S6（通常无 entry）
    parts.push('<div class="gw-wrap">');
    if (state.next) {
      const n = state.next;
      parts.push(`<div class="gw-card"><div class="gw-next-info">下一位：<b>${esc(n.name || '#' + n.uid)} #${esc(n.uid)}</b> · ${esc(entryRewardText(task, n))}</div></div>`);
    }
    for (const n of state.notes) parts.push(`<div class="gw-note ${esc(n.level)}">${esc(n.text)}</div>`);
    parts.push('</div>');
    return parts.join('');
  }

  private buildFoot(state: PanelState): string {
    const btns: string[] = [];
    for (const act of state.actions) {
      if (act === 'next' && state.next) {
        const n = state.next;
        btns.push(`<a class="gw-btn gw-primary" href="https://www.torn.com/profiles.php?XID=${esc(n.uid)}">下一位：${esc(n.name || '#' + n.uid)} →</a>`);
      } else if (act === 'openDetail') {
        btns.push('<button type="button" class="gw-btn gw-primary" data-gw-act="openDetail">打开明细</button>');
      } else if (act === 'openItem') {
        btns.push('<a class="gw-btn gw-primary" href="https://www.torn.com/item.php">打开物品页 →</a>');
      } else if (act === 'skip') {
        btns.push('<button type="button" class="gw-btn" data-gw-act="skip">跳过</button>');
      } else if (act === 'notSent') {
        btns.push('<button type="button" class="gw-btn" data-gw-act="notSent">没发成</button>');
      } else if (act === 'markSent' || act === 'markSentConfirm') {
        btns.push('<button type="button" class="gw-btn gw-primary" data-gw-act="markSent">标记已发</button>');
      }
    }
    return btns.length ? `<div class="gw-foot-acts">${btns.join('')}</div>` : '';
  }

  private onPanelClick = (e: Event): void => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const copyEl = target.closest('[data-gw-copy]');
    if (copyEl instanceof HTMLElement) {
      const text = copyEl.dataset.gwCopy ?? '';
      const label = copyEl.dataset.gwLabel ?? copyEl.textContent ?? '';
      void copyToClipboard(text).then((ok) => {
        if (!ok || !copyEl.isConnected) return;
        copyEl.textContent = '已复制';
        copyEl.classList.add('gw-copied');
        window.setTimeout(() => {
          if (copyEl.isConnected) {
            copyEl.textContent = label;
            copyEl.classList.remove('gw-copied');
          }
        }, 1200);
      });
      return;
    }
    const actEl = target.closest('[data-gw-act]');
    if (!(actEl instanceof HTMLElement)) return;
    const act = actEl.dataset.gwAct ?? '';
    const task = this.task;
    if (!task) return;
    if (act === 'openDetail') {
      try {
        void Promise.resolve(browser.runtime.sendMessage({ type: MSG_GW_OPEN_DETAIL, taskId: task.id })).catch(() => undefined);
      } catch { /* ignore */ }
      return;
    }
    const entry = this.lastState?.entry;
    if (!entry) return;
    if (act === 'skip') void this.sendEvent({ type: 'skip', entryId: entry.id });
    else if (act === 'markSent') void this.sendEvent({ type: 'markSent', entryId: entry.id });
    else if (act === 'notSent') void this.sendEvent({ type: 'notSent', entryId: entry.id });
  };
}

export default defineContentScript({
  matches: ['https://www.torn.com/profiles.php*', 'https://www.torn.com/item.php*'],
  runAt: 'document_idle',
  main() {
    const runner = new GiveawayRunner();
    runner.start();
    log.info('普照助手内容脚本已注入');
  },
});
