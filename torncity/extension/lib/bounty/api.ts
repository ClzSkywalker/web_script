// 悬赏域 · I/O（全部经 core/api 统一限速闸门，只读官方接口）
import { API, type TornJson } from '../core/api';
import { fetchFfStats as coreFetchFfStats } from '../core/ffscouter';
import type { FfStat } from '../utils/ffstats';
import { normalizeBounties, parseStatus } from './parse';
import type { Bounty, BountyStatusInfo } from './types';
import { PAGE_SIZE } from './engine';

export interface BountyPage {
  bounties: Bounty[];
  total: number | null;
  /** 官方快照生成时刻（Unix 秒） */
  timestamp: number;
  /** 官方最短刷新间隔（秒） */
  delay: number;
}

/** 拉一页全服悬赏（limit 上限 100；offset 翻页） */
export async function fetchBountyPage(offset: number, limit = PAGE_SIZE): Promise<BountyPage> {
  const j = await API.v2(`/torn/bounties?limit=${limit}&offset=${offset}`);
  const rawTotal = j?._metadata?.total;
  const total = rawTotal != null && Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  return {
    bounties: normalizeBounties(j?.bounties),
    total,
    timestamp: Number(j?.bounties_timestamp ?? 0) || 0,
    delay: Number(j?.bounties_delay ?? 0) || 0,
  };
}

/** 拉指定玩家状态（v1 profile；医院/监狱带 until，用来算出院倒计时） */
export async function fetchTargetStatus(targetId: number): Promise<BountyStatusInfo> {
  const j: TornJson = await API.raw('user', 'profile', targetId);
  return parseStatus(j);
}

/**
 * 批量取战力（bs_estimate）与 FF（fair_fight）。
 * 请求与契约解析都在公共层（lib/core/ffscouter.ts + lib/utils/ffstats.ts），
 * 这里只做「用主 key 兜底」的接线；失败返回空 Map 并带原因，不抛（展示层降级为「未收录」）。
 */
export async function fetchFfStats(ids: number[]): Promise<{ stats: Map<number, FfStat>; error: string | null }> {
  const mainKey = await API.getKey();
  return coreFetchFfStats(ids, mainKey);
}
