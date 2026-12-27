// 普照助手 · 批量粘贴解析（纯函数，Node 可测；规则见 docs/普照助手/需求文档.md §2.4 / §3.2.2）
import type { GiveawayForm, Incoming, IncomingPatch, PasteError } from './types';

/** 留言长度上限（2026-12-26 实测：现金 placeholder「Message (optional, up to 200 characters)」/ 物品 maxlength="200"） */
export const GIVEAWAY_MESSAGE_LIMIT = 200;

export interface PasteDefaults {
  form: GiveawayForm;
  defaultMoney?: number;
  defaultItemId?: string;
  defaultItemName?: string;
  defaultQty?: number;
  defaultMessage: string;
  /** 自身 UID（已知时拦「添加自己」；未知/为空则跳过该行校验） */
  selfUid?: string | null;
}

export interface PasteResult {
  incoming: Incoming[];
  errors: PasteError[];
  /** 同一次粘贴内重复 UID 被忽略的行数（保留首行） */
  dup: number;
}

const SEP = new Set(['\t', ',', '，']);

function isPosIntStr(s: string): boolean {
  if (!/^\d+$/.test(s)) return false;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0;
}

/**
 * 每行：UID[，奖励][，留言]（Tab / 英文逗号 / 中文逗号均可）。
 * 最多取前两个分隔符切三段（留言可含分隔符）；仅两段且第 2 段不是正整数 → 视为留言。
 * 缺省奖励 / 留言用任务默认值；空行、# 与 // 开头忽略。
 */
export function parsePaste(text: string, d: PasteDefaults): PasteResult {
  const out: PasteResult = { incoming: [], errors: [], dup: 0 };
  const seen = new Set<string>();
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const lineNo = i + 1;

    const seps: number[] = [];
    for (let k = 0; k < line.length && seps.length < 2; k++) {
      if (SEP.has(line[k] ?? '')) seps.push(k);
    }
    let uidStr: string;
    let seg2: string | null = null;
    let msg: string | null = null;
    if (seps.length === 0) {
      uidStr = line;
    } else if (seps.length === 1) {
      uidStr = line.slice(0, seps[0]);
      seg2 = line.slice(seps[0] + 1);
    } else {
      uidStr = line.slice(0, seps[0]);
      seg2 = line.slice(seps[0] + 1, seps[1]);
      msg = line.slice(seps[1] + 1);
    }

    uidStr = uidStr.trim();
    if (!isPosIntStr(uidStr)) { out.errors.push({ line: lineNo, reason: 'UID 不是数字' }); continue; }
    const uid = String(Number(uidStr));
    if (d.selfUid && uid === d.selfUid) { out.errors.push({ line: lineNo, reason: '不能添加自己' }); continue; }
    if (seen.has(uid)) { out.dup++; continue; }

    let award: number | null = null;
    if (seg2 !== null) {
      const s = seg2.trim();
      const numTry = s.replace(/^\$/, '').replace(/[\s,，]/g, '');
      if (isPosIntStr(numTry)) award = Number(numTry);
      else if (seps.length === 1) msg = s;             // 仅两段且第 2 段不是数字 → 视为留言
      else { out.errors.push({ line: lineNo, reason: '奖励须为纯数字' }); continue; }
    }

    let patch: IncomingPatch;
    if (d.form === 'cash') {
      const money = award !== null ? award : Number(d.defaultMoney);
      if (!Number.isSafeInteger(money) || money <= 0) {
        out.errors.push({ line: lineNo, reason: '缺奖励（任务没有默认金额）' });
        continue;
      }
      patch = { money, message: '' };
    } else {
      const qty = award !== null ? award : Number(d.defaultQty);
      if (!Number.isSafeInteger(qty) || qty <= 0) {
        out.errors.push({ line: lineNo, reason: '缺数量（任务没有默认数量）' });
        continue;
      }
      patch = { itemId: d.defaultItemId ?? '', itemName: d.defaultItemName ?? '', qty, message: '' };
    }

    const message = (msg === null ? d.defaultMessage : msg.trim()) || '';
    if (message.length > GIVEAWAY_MESSAGE_LIMIT) {
      out.errors.push({ line: lineNo, reason: `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` });
      continue;
    }
    patch.message = message;

    seen.add(uid);
    out.incoming.push({ uid, name: '', patch });
  }
  return out;
}

/**
 * 档案页昵称文本归一与合法性过滤（纯函数，Node 可测；需求 D11 补实现）：
 * 空白折叠 + trim；剔除纯数字 / 空 / 超长 / 含可疑分隔符（Torn 昵称不含 `[` `]` `:` `$` 等确认框结构符）。
 * 只做「是否可信昵称」的保守判定，宁可返回 null 也不写入脏快照。
 */
export function normalizeProfileName(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 40) return null;
  if (/^\d+$/.test(s)) return null;                       // 纯数字更像 UID，不是昵称
  if (/[\[\]:;${}<>]/.test(s)) return null;               // 确认框 / HTML / 模板残留
  if (/^(loading|unknown|n\/a|null|undefined)$/i.test(s)) return null;
  return s;
}
