// NPC Loot 域 · 静态目录：常驻 / 季节 NPC 元数据、掉落池、外链 URL、降级名单（纯函数：零 DOM / 存储 / 网络）
// 口径：docs/npc-loot/需求文档.md §2；掉落池来自 Torn Wiki + 社区指南（Hemigidius 2026-10-15），标注「社区整理」。
import { MAX_OFFICIAL_NPCS } from './types';

export interface NpcDropTable {
  common: string[];
  rare: string[];
}
export interface NpcMeta {
  id: number;
  name: string;
  maxHp: number;
  season?: { label: string; months: number[] };
  drops: NpcDropTable;
}

export const NPC_META: Readonly<Record<number, NpcMeta>> = {
  4: {
    id: 4, name: 'Duke', maxHp: 5_500_000,
    drops: {
      common: ['Classic Fedora', 'Pinstripe Suit Trousers', 'Nail Bomb ×3', 'Madball', 'Homemade Pocket Shotgun'],
      rare: ['Duster', 'Rheinmetall MG 3'],
    },
  },
  15: {
    id: 15, name: 'Leslie', maxHp: 4_000_000,
    drops: {
      common: ['Black Oxfords', 'Sweatpants', 'String Vest', 'Sand', 'Beretta Pico', 'Bolas ×3'],
      rare: ['Nock Gun', 'Riding Crop'],
    },
  },
  19: {
    id: 19, name: 'Jimmy', maxHp: 2_000_000,
    drops: {
      common: ['Ripped Jeans', 'Concussion Grenade ×3', 'Lawyer Business Card', 'Bag of Sherbet', 'Jawbreaker', 'Pixie Sticks'],
      rare: ['Bread Knife'],
    },
  },
  20: {
    id: 20, name: 'Fernando', maxHp: 2_500_000,
    drops: {
      common: ['Bandit Mask', 'Feathery Hotel Coupon'],
      rare: ['Poison Umbrella'],
    },
  },
  21: {
    id: 21, name: 'Tiny', maxHp: 4_500_000,
    drops: {
      common: ['Can of Munster', 'Can of Red Cow', 'Can of Taurine Elite', 'Six Pack of Energy Drink'],
      rare: ['Sledgehammer', 'Boxing Gloves', 'Dumbbells'],
    },
  },
  10: {
    id: 10, name: 'Scrooge', maxHp: 9_500_000, season: { label: '12 月', months: [12] },
    drops: {
      common: ['Snow Cannon', 'Diamond Icicle', 'Snowball', "Scrooge's Top Hat", "Scrooge's Topcoat", "Scrooge's Trousers", "Scrooge's Boots", "Scrooge's Gloves"],
      rare: [],
    },
  },
  17: {
    id: 17, name: 'Easter Bunny', maxHp: 8_500_000, season: { label: '复活节', months: [4] },
    drops: {
      common: ["Bunny Nose", 'Bunny Suit', 'Ski Mask', 'Egg Propelled Launcher', "Lucky Rabbit's Foot", 'Goodie Bag', 'Frying Pan'],
      rare: [],
    },
  },
};

/** 常驻五只（降级名单基础） */
export const FALLBACK_BASE_IDS = [4, 15, 19, 20, 21] as const;
/** 掉落池速查表显示顺序（常驻 5 + 季节 2） */
export const DROPS_ORDER = [4, 15, 19, 20, 21, 10, 17] as const;

export function npcNameOf(id: number): string {
  return NPC_META[id]?.name ?? `NPC ${id}`;
}

export function seasonLabelOf(id: number): string | null {
  return NPC_META[id]?.season?.label ?? null;
}

/**
 * 官方降级态的 NPC 名单：
 * - 上一轮 LZPT 实际返回过的 id（含活动期季节 NPC）优先；
 * - 否则常驻 5 只 + 当月季节（12 月 Scrooge 10 / 4 月 Easter Bunny 17）。
 */
export function fallbackNpcIds(utcMonth: number, lastKnownIds?: number[]): number[] {
  const known = [...new Set((lastKnownIds ?? []).map(Number).filter((id): id is number => Number.isInteger(id) && id > 0 && NPC_META[id] != null))];
  // 封顶：官方降级每轮最多 6 次请求（需求 §5.4）——历史 id 多了也不能超
  if (known.length) return known.slice(0, MAX_OFFICIAL_NPCS);
  const ids: number[] = [...FALLBACK_BASE_IDS];
  if (utcMonth === 12) ids.push(10);
  if (utcMonth === 4) ids.push(17);
  return ids;
}

/** 资料页外链（只读跳转；Torn 站内 URL 由合规扫描白名单 www.torn.com 前缀放行） */
export function profileUrl(id: number): string {
  return `https://www.torn.com/profiles.php?XID=${encodeURIComponent(String(id))}`;
}

/** 攻击页外链（旧 loader.php?sid=attack 已废弃，沿用悬赏看板口径） */
export function attackUrl(id: number): string {
  return `https://www.torn.com/page.php?sid=attack&user2ID=${encodeURIComponent(String(id))}`;
}
