// 提醒闹钟 · 铃声（借 offscreen 文档播放音频；MV3 SW 无 DOM）。
// 用户上传铃声以 'user:<名>' 引用：存 IndexedDB rings 表（blob），播放时直接传 Blob 给 offscreen
// （runtime 消息结构化克隆支持 Blob；offscreen 用 URL.createObjectURL 播放并在停止时 revoke——
// 不再 base64 转 data URL：3MB 文件转 data URL 约 4MB 字符串，2026-12-30 检视 🟡）。
import { chromeApi } from '../chrome';
import { DB } from '../db';
import { ensureOffscreen } from '../offscreen';
import { logger } from '../log';
import { DEFAULT_AUTO_STOP_SEC, DEFAULT_RING_FILE, DEFAULT_VOLUME, type AlarmSound } from './model';

const log = logger('alarm');
const OFFSCREEN_TARGET = 'offscreen-copy';
const USER_RING_PREFIX = 'user:';
let seq = 0;

export interface ResolvedSound {
  file: string;
  loop: boolean;
  autoStopSec: number;
  volume: number;
}

export function resolveSound(sound?: AlarmSound): ResolvedSound {
  const autoStop = Number(sound?.autoStopSec);
  const volume = Number(sound?.volume);
  return {
    file: sound?.file || DEFAULT_RING_FILE,
    loop: sound?.loop !== false,
    autoStopSec: Number.isFinite(autoStop) && autoStop >= 0 ? Math.min(Math.floor(autoStop), 3600) : DEFAULT_AUTO_STOP_SEC,
    volume: Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : DEFAULT_VOLUME,
  };
}

/** 铃声源：内置 → runtime.getURL 得到的扩展源 URL；'user:<名>' → IndexedDB rings 表的 Blob（结构化克隆直传）。读不到返回 null */
async function ringSource(file: string, api: NonNullable<ReturnType<typeof chromeApi>>): Promise<{ url: string } | { blob: Blob } | null> {
  if (!file.startsWith(USER_RING_PREFIX)) {
    const url = api.runtime?.getURL?.(file) ?? null;
    return url ? { url } : null;
  }
  const name = file.slice(USER_RING_PREFIX.length);
  try {
    await DB.init();
    const row = await DB.get<{ name: string; blob: Blob }>('rings', name);
    if (!row?.blob) { log.warn('用户铃声不存在', name); return null; }
    return { blob: row.blob };
  } catch (e) {
    log.warn('读取用户铃声失败', e);
    return null;
  }
}

export async function playRing(sound?: AlarmSound): Promise<boolean> {
  const api = chromeApi();
  if (!api?.runtime?.sendMessage || !api.offscreen) return false;
  const s = resolveSound(sound);
  try {
    await ensureOffscreen(api);
    const src = await ringSource(s.file, api);
    if (!src) return false;
    const id = `ring-${Date.now()}-${++seq}`;
    const message: Record<string, unknown> = {
      target: OFFSCREEN_TARGET, type: 'audio:play', id,
      loop: s.loop, autoStopSec: s.autoStopSec, volume: s.volume,
    };
    if ('blob' in src) message.blob = src.blob; else message.url = src.url;
    const reply = await api.runtime.sendMessage(message) as { ok?: boolean } | null;
    if (!reply?.ok) log.warn('offscreen 未确认播放铃声', reply);
    return !!reply?.ok;
  } catch (e) {
    log.warn('播放铃声失败', e);
    return false;
  }
}

export async function stopRing(): Promise<void> {
  const api = chromeApi();
  if (!api?.runtime?.sendMessage || !api.offscreen) return;
  try { await api.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: 'audio:stop' }); } catch { /* 文档已关 */ }
}
