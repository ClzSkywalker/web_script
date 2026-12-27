// 普照助手 · 浮窗面板状态机（纯函数，Node 可测；需求 §5.3 / 技术文档 §7.2）
// 输入：进行中任务快照 + 页面上下文 + 本地瞬态（预填失败 / 已填入 / 物品行找到没）；
// 输出：S0–S10 的状态码、meta、提示、按钮集合与 canPrefill（写入路径唯一放行口）。
import { fmtClockAuto, fmtTimeMs } from '../utils/format';
import { countsOf, nextPending } from './model';
import type { GiveawayEntryRow, GiveawayForm, GiveawayTask } from './types';

export type PanelCode = 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'S9' | 'S10';
export type PanelLevel = 'plain' | 'info' | 'warn' | 'ok';
export interface PanelNote {
  level: PanelLevel;
  text: string;
}
export type PanelAction = 'skip' | 'markSent' | 'markSentConfirm' | 'notSent' | 'next' | 'openDetail' | 'openItem';
export interface PanelCounts {
  sent: number;
  skipped: number;
  failed: number;
  pending: number;
}

export interface PanelContext {
  /** 当前页类型（来自地址栏 pageContext；不传按旧口径只按 profileUid 判断） */
  pageKind?: 'profile' | 'item' | 'other';
  /** 现金：当前档案页 UID（来自地址栏，仅作字符串比对，不解析页面内容） */
  profileUid?: string | null;
  /** 本地瞬态：本页预填失败（S7；不落库） */
  prefillFail?: boolean;
  /** 本地瞬态：当前发送弹窗实例已写入（S2 / S10） */
  dialogFilled?: boolean;
  /** 本地瞬态：已填入后用户改动了输入（S10） */
  dialogEdited?: boolean;
  /** 本地瞬态：弹窗里本来就有用户手填内容，脚本未覆盖（与 dialogEdited 同走 S10，文案不同） */
  dialogPreexisting?: boolean;
  /** 物品：当前目标物品行是否找到（false → S9；未传视为已找到） */
  itemFound?: boolean;
}

export interface PanelState {
  code: PanelCode;
  taskId?: string;
  form?: GiveawayForm;
  meta: string;
  metaWarn: boolean;
  /** 当前目标 / 当前页目标 / 待确认目标（S5、S6、S0 无） */
  entry?: GiveawayEntryRow;
  /** 下一位（仅 S4 / S5 给；待发目标页不给，避免绕过记账） */
  next?: GiveawayEntryRow | null;
  /** 1-based 位置（S1–S4 / S7–S10 有） */
  idx?: number;
  total?: number;
  counts?: PanelCounts;
  /** S4 结算摘要：「已发 · 12-26 14:03」/「跳过 · …」/「失败 · …」 */
  settledText?: string;
  notes: PanelNote[];
  actions: PanelAction[];
  /** 唯一放行口：只有 S1 / S8 且 autoFill 开启时为 true */
  canPrefill: boolean;
}

const EMPTY: PanelState = { code: 'S0', meta: '', metaWarn: false, notes: [], actions: [], canPrefill: false };

function panelCounts(task: GiveawayTask): PanelCounts {
  const c = countsOf(task.entries);
  return { sent: c.sent, skipped: c.skipped, failed: c.failed, pending: c.pending };
}

function finishState(task: GiveawayTask, counts: PanelCounts): PanelState {
  const ended = counts.pending > 0;
  return {
    code: 'S6',
    taskId: task.id,
    form: task.form,
    meta: ended ? '已结束' : '已完成',
    metaWarn: false,
    total: task.entries.length,
    counts,
    notes: [{
      level: 'plain',
      text: ended
        ? `任务已结束，还有 ${counts.pending} 条未发。`
        : `已全部处理：已发 ${counts.sent} · 跳过 ${counts.skipped} · 失败 ${counts.failed}。`,
    }],
    actions: ['openDetail'],
    canPrefill: false,
  };
}

export function derivePanelState(taskIn: GiveawayTask | null | undefined, ctx: PanelContext = {}): PanelState {
  if (!taskIn) return EMPTY;
  const task = taskIn;
  // 非进行中任务不应出现在 Torn 页面；finished 走完成 / 已结束态，draft / 为空则不渲染
  if (task.status === 'draft') return EMPTY;
  const counts = panelCounts(task);
  const total = task.entries.length;
  if (task.status === 'finished' || counts.pending === 0) return finishState(task, counts);

  if (task.form === 'cash') {
    const entry = ctx.profileUid ? task.entries.find((e) => e.uid === ctx.profileUid) : undefined;
    if (!entry) {
      const next = task.entries.find((e) => e.status === 'pending' && !e.confirmAt)
        ?? task.entries.find((e) => e.status === 'pending')
        ?? null;
      const noteText = ctx.pageKind && ctx.pageKind !== 'profile'
        ? '当前不是档案页：现金任务请打开目标档案页（profiles.php）再点 Send Money。'
        : '此页不在本任务名单。';
      return {
        code: 'S5', taskId: task.id, form: 'cash', meta: '进行中 · 现金', metaWarn: false,
        next, counts, total,
        notes: [{ level: 'warn', text: noteText }],
        actions: next ? ['next'] : ['openDetail'],
        canPrefill: false,
      };
    }
    const idx = task.entries.indexOf(entry) + 1;
    if (entry.status === 'pending') {
      const base = { taskId: task.id, form: task.form, entry, idx, total, counts };
      if (entry.confirmAt) {
        return {
          ...base, code: 'S3', meta: '进行中 · 待确认', metaWarn: true,
          notes: [{ level: 'warn', text: '上次点过确认，但没识别到成功提示。先到 Torn 日志确认是否已发。' }],
          actions: ['notSent', 'markSentConfirm'], canPrefill: false,
        };
      }
      if (ctx.prefillFail) {
        return {
          ...base, code: 'S7', meta: '进行中 · 未能自动填入', metaWarn: true,
          notes: [{ level: 'warn', text: '未能自动填入（可能页面改版）。点金额 / 留言复制后手动填写。' }],
          actions: ['skip', 'markSent'], canPrefill: false,
        };
      }
      if (ctx.dialogFilled) {
        return {
          ...base, code: ctx.dialogEdited ? 'S10' : 'S2', meta: '进行中 · 已填入', metaWarn: false,
          notes: [{ level: 'info', text: ctx.dialogPreexisting
            ? '检测到弹窗里已有你填写的内容，脚本未覆盖；请核对后点确认。'
            : ctx.dialogEdited
              ? '已填入金额与留言；你已改动输入，脚本不再覆盖，请核对后点确认。'
              : '已填入金额与留言，请核对后点确认。' }],
          actions: ['skip', 'markSent'], canPrefill: false,
        };
      }
      const hint = task.autoFill
        ? '点开 Send Money 后自动填入，确认键由你点。'
        : '已关闭自动预填：点金额 / 留言可复制，填好后你自己点确认。';
      return {
        ...base, code: 'S1', meta: `进行中 · 现金 · 第 ${idx} / ${total} 位`, metaWarn: false,
        notes: [{ level: 'plain', text: hint }], actions: ['skip', 'markSent'], canPrefill: task.autoFill,
      };
    }
    // S4：当前页目标已结算
    const next = nextPending(task, entry.uid);
    const when = entry.settledAt ? fmtClockAuto(entry.settledAt) : '';
    const hm = entry.settledAt ? fmtTimeMs(entry.settledAt) : '';
    let meta: string;
    let settledText: string;
    if (entry.status === 'sent') {
      meta = `进行中 · 已发${hm ? `（${hm}）` : ''}`;
      settledText = `已发${when ? ` · ${when}` : ''}`;
    } else if (entry.status === 'skipped') {
      meta = '进行中 · 跳过';
      settledText = `跳过${when ? ` · ${when}` : ''}`;
    } else {
      meta = '进行中 · 失败';
      settledText = `失败${when ? ` · ${when}` : ''}`;
    }
    return {
      code: 'S4', taskId: task.id, form: 'cash', meta, metaWarn: false,
      entry, next, idx, total, counts, settledText,
      notes: [],
      actions: next ? ['next'] : ['openDetail'],
      canPrefill: false,
    };
  }

  // 物品：执行目标 = 名单首位 pending（含待确认）
  const cur = task.entries.find((e) => e.status === 'pending');
  if (!cur) return finishState(task, counts);
  // 物品发送只在物品页（item.php）发生：档案页等其它页面给中性引导（不显示误导性 S9）
  if (ctx.pageKind && ctx.pageKind !== 'item') {
    const next = task.entries.find((e) => e.status === 'pending' && !e.confirmAt)
      ?? task.entries.find((e) => e.status === 'pending')
      ?? null;
    return {
      code: 'S5', taskId: task.id, form: 'item', meta: '进行中 · 物品', metaWarn: false,
      next, counts, total,
      notes: [{ level: 'warn', text: '当前不是物品页：物品任务请到物品页（item.php）点开对应物品的 Send 面板。' }],
      actions: ['openItem'], canPrefill: false,
    };
  }
  const idx = task.entries.indexOf(cur) + 1;
  const base = { taskId: task.id, form: task.form, entry: cur, idx, total, counts };
  if (cur.confirmAt) {
    return {
      ...base, code: 'S3', meta: '进行中 · 待确认', metaWarn: true,
      notes: [{ level: 'warn', text: '上次点过确认，但没识别到成功提示。先到 Torn 日志确认是否已发。' }],
      actions: ['notSent', 'markSentConfirm'], canPrefill: false,
    };
  }
  if (ctx.prefillFail) {
    return {
      ...base, code: 'S7', meta: '进行中 · 未能自动填入', metaWarn: true,
      notes: [{ level: 'warn', text: '未能自动填入（可能页面改版）。点金额 / 留言复制后手动填写。' }],
      actions: ['skip', 'markSent'], canPrefill: false,
    };
  }
  if (ctx.dialogFilled) {
    return {
      ...base, code: ctx.dialogEdited ? 'S10' : 'S2', meta: '进行中 · 已填入', metaWarn: false,
      notes: [{ level: 'info', text: ctx.dialogPreexisting
        ? '检测到面板里已有你填写的内容，脚本未覆盖；请核对后点确认。'
        : ctx.dialogEdited
          ? '已填入 UID、数量与留言；你已改动输入，脚本不再覆盖，请核对后点确认。'
          : '已填入 UID、数量与留言，请核对后点确认。' }],
      actions: ['skip', 'markSent'], canPrefill: false,
    };
  }
  if (ctx.itemFound === false) {
    const name = cur.itemName || cur.itemId || '物品';
    return {
      ...base, code: 'S9', meta: '进行中 · 物品', metaWarn: false,
      notes: [{ level: 'plain', text: `没在背包里找到 ${name} 的可发送行，请展开对应分类。` }],
      actions: ['skip', 'markSent'], canPrefill: false,
    };
  }
  const hint = task.autoFill
    ? '打开该物品的 Send 弹窗后自动填入，确认键由你点。'
    : '已关闭自动预填：点金额 / 留言可复制，填好后你自己点确认。';
  return {
    ...base, code: 'S8', meta: `进行中 · 物品 · 第 ${idx} / ${total} 位`, metaWarn: false,
    notes: [{ level: 'plain', text: hint }], actions: ['skip', 'markSent'], canPrefill: task.autoFill,
  };
}
