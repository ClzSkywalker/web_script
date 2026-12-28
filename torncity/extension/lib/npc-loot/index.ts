// NPC Loot 域 · barrel（对外只暴露这里导出的类型 / 计算函数 / 常量 / 客户端）
// 口径：docs/npc-loot/需求文档.md；工程约定：docs/npc-loot/技术文档.md
export type {
  ActionHint, BuildViewInput, ClearWarning, DataSource, LootLevel, LootPhase, LzptLoot, LzptNpc, LzptTime,
  NpcLootView, NpcRow, OfficialNpc, OfficialRow, OrderChip, PollContext, PollRow, RoutineSlot, RowHint, ScheduleSlotDef,
} from './types';
export {
  HINT_HOLD_WINDOW_SEC, HINT_JOIN_WINDOW_SEC, HINT_PREP_WINDOW_SEC, LOOT_OFFSETS_MIN, MANUAL_MIN_GAP_MS,
  MAX_OFFICIAL_NPCS, NEAR_WINDOW_SEC, POLL_ATTACK_MS, POLL_BACKOFF_MS, POLL_IDLE_MS, POLL_NEAR_MS, POLL_OFFICIAL_MS,
  SCHEDULE_SLOT_DEFS, SCHEDULE_SLOTS_TCT, TARGET_LEVEL,
} from './types';
export {
  DROPS_ORDER, FALLBACK_BASE_IDS, NPC_META, attackUrl, fallbackNpcIds, npcNameOf, profileUrl, seasonLabelOf,
  type NpcDropTable, type NpcMeta,
} from './catalog';
export {
  fmtLocalClock, fmtLocalClockSecMs, fmtLocalTime, fmtStartTime, fmtStartTimeTct, fmtUtcClock, fmtUtcClockSecMs,
  fmtUtcTime, formatBlockCountdown, formatCountdown, formatElapsed, formatLife, lifePct, lifeTone,
  nextRoutineSlot, routineSlots,
} from './format';
export {
  LzptParseError, buildView, computeOffsetMs, countdownToLevelSec, levelAtElapsedMin, levelAtTs, nextPollDelayMs,
  parseLzptLoot, parseOfficialBasic, serverNowSec,
} from './model';
export { GUIDE, type GuideBlock, type GuideSection } from './guide';
export {
  LZPT_MIN_GAP_MS, LZPT_RATE_COOLDOWN_MS, LZPT_RETRY_DELAY_MS, LZPT_TIMEOUT_MS, LZPT_URL, LzptError, _resetLzptClient,
  fetchLzptLoot, lzptDeps, lzptErrorText, type LzptErrorKind,
} from './lzpt';
export { OFFICIAL_MIN_GAP_MS, fetchOfficialBatch, fetchOfficialNpc, shouldAbort, type OfficialBatchResult } from './official';
