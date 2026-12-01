// 经济收益模块 · 物品使用与进出规则：消耗 / 开箱 / 分红 / 犯罪 / 战利品 / 赠送 / 帮派物资（纯粹表顺序：RULES 先匹配先生效，调整条目顺序会改变归类结果）
import { d, extractItems, itemPost, num } from './shared';
import type { LedgerPost, LogRule } from './shared';

export const ITEM_FLOW_RULES: LogRule[] = [
  // ── 物品使用（消耗）：标题前缀，数量取 data.quantity ──
  {
    id: 'item-use', label: '使用物品（消耗；开箱类同时记得到的物品）',
    test: (t) => t.startsWith('Item use '),
    build: (e, ctx) => {
      const data = d(e);
      const itemId = num(data.item);
      if (!itemId) return null;
      // 帮派物资：不是我的资产，用掉不构成支出，只记表外备忘数量（需求 §3.5）。
      // 日志的 data.faction 实测恒为 0（连自己仓库的物品也是 0），没有来源字段，
      // 所以来源只能逐笔人工指定；默认按自己的算（宁可多记消耗，也不凭空免支）。
      if (ctx.memoOverrides?.[e.id] === 'faction') {
        return {
          posts: [{ ...itemPost('out', itemId, num(data.quantity) || 1, 'consume'), memo: true }],
          note: '帮派物资（表外备忘，不计收支）',
        };
      }
      const posts: LedgerPost[] = [];
      // 开箱类（Drug Pack / Dukes Safe 等）：data.item2 是开出来的物品，quantity 是**产出数量**
      // 实测依据：Drug Pack 官方描述「Provides 10 Xanax or 10 Vicodin when opened」，
      // 日志 {item:370, item2:206, quantity:10} = 消耗 1 个包、得到 10 个 Xanax。
      const item2 = num(data.item2);
      if (item2) {
        const gained = num(data.quantity) || 1;
        posts.push(itemPost('out', itemId, 1, 'consume'));
        posts.push(itemPost('in', item2, gained));
      } else {
        const qty = num(data.quantity) || 1;
        posts.push(itemPost('out', itemId, qty, 'consume'));
      }
      return { posts, cashCategory: 'other' };
    },
  },

  // ── 物品流入：分红 / 犯罪 / 战利品 / 赠送 / 赌场 ──
  {
    id: 'stock-item', label: '股票分红发放物品',
    test: (t) => t === 'Stock special item',
    build: (e) => {
      // 实测 {stock:18, item:{"366":1}}：item 是「物品 id → 数量」的字典，不是标量或数组
      const posts = extractItems(d(e).item).map((it) => itemPost('in', it.itemId, it.qty));
      return posts.length ? { posts, cashCategory: 'stock_cash' } : null;
    },
  },
  {
    id: 'crime-item', label: '犯罪获得物品',
    test: (t) => t === 'Crime success item gain' || t === 'Crime success item gain (new)',
    build: (e) => {
      const posts = extractItems(d(e).items_gained).map((it) => itemPost('in', it.itemId, it.qty));
      return posts.length ? { posts, cashCategory: 'crime' } : null;
    },
  },
  {
    id: 'attack-loot', label: '攻击战利品',
    test: (t) => t === 'Attack receive loot',
    build: (e) => {
      const posts = extractItems(d(e)).map((it) => itemPost('in', it.itemId, it.qty));
      return posts.length ? { posts, cashCategory: 'mug' } : null;
    },
  },
  {
    id: 'item-receive', label: '收到他人赠送的物品',
    test: (t) => t === 'Item receive' || t === 'Item receive (legacy)' || t === 'Item receive (legacy 2)',
    build: (e) => {
      const posts = extractItems(d(e).items).map((it) => itemPost('in', it.itemId, it.qty));
      return posts.length ? { posts, cashCategory: 'transfer_in' } : null;
    },
  },
  {
    // 帮派发物：东西是帮派的，不是我的资产——只记数量（表外备忘），不计收入也不进库存变动
    id: 'faction-item-in', label: '帮派发物（表外备忘）',
    test: (t) => t === 'Faction payout item receive' || t === 'Faction give item receive',
    build: (e) => {
      const items = extractItems(d(e).items ?? d(e));
      return items.length
        ? { posts: items.map((it) => ({ ...itemPost('in', it.itemId, it.qty), memo: true })), note: '帮派物资（表外备忘）' }
        : null;
    },
  },
  {
    // 帮派物资进出：借来 / 还回都不是我的资产买卖，按表外备忘只记数量（需求 §3.4）
    id: 'faction-loan-in', label: '帮派借入物品（表外备忘）',
    test: (t) => t === 'Faction loan item receive' || t === 'Faction loan item retrieve receive',
    build: (e) => {
      // 实测 {sender, faction, item:[{id,qty}], quantity}：item 是数组，不是标量
      const items = extractItems(d(e).item);
      return items.length
        ? { posts: items.map((it) => ({ ...itemPost('in', it.itemId, it.qty), memo: true })), note: '帮派物资借入（表外备忘）' }
        : null;
    },
  },
  {
    id: 'faction-loan-out', label: '帮派借出 / 归还物品（表外备忘）',
    test: (t) => t === 'Faction loan item send',
    build: (e) => {
      const items = extractItems(d(e).item);
      return items.length
        ? { posts: items.map((it) => ({ ...itemPost('out', it.itemId, it.qty, 'gift'), memo: true })), note: '帮派物资归还（表外备忘）' }
        : null;
    },
  },
  {
    id: 'casino-item', label: '赌场赢得物品',
    test: (t) => t === 'Casino spin the wheel win item' || t === 'Choose your prize item',
    build: (e) => {
      const itemId = num(d(e).item);
      return itemId ? { posts: [itemPost('in', itemId, 1)], cashCategory: 'casino' } : null;
    },
  },

  // ── 物品流出：赠送 / 损失 / OC 投入 ──
  {
    id: 'item-send', label: '赠送给他人',
    test: (t) => t === 'Item send' || t === 'Item send (legacy)' || t === 'Item send (legacy 2)'
      || t === 'Faction payout item send' || t === 'Faction give item send',
    build: (e) => {
      const posts = extractItems(d(e).items).map((it) => itemPost('out', it.itemId, it.qty, 'gift'));
      return posts.length ? { posts, cashCategory: 'transfer_out' } : null;
    },
  },
  {
    id: 'item-loss', label: '物品损失（犯罪失败等）',
    test: (t) => t === 'Crime critical fail item loss',
    build: (e) => {
      const posts = extractItems(d(e)).map((it) => itemPost('out', it.itemId, it.qty, 'loss'));
      return posts.length ? { posts, cashCategory: 'other' } : null;
    },
  },
  {
    id: 'oc-use-items', label: '帮派 OC 投入物品',
    test: (t) => t === 'Faction organized crimes use items',
    build: (e) => {
      const posts = extractItems(d(e).items_added).map((it) => itemPost('out', it.itemId, it.qty, 'consume'));
      return posts.length ? { posts, cashCategory: 'faction_deposit' } : null;
    },
  },

];
