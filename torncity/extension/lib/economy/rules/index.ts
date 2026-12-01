// 经济收益模块 · 规则总表（需求 docs/经济收益/需求文档.md §5.4）
// 维护约定：新增规则 = 在对应分组文件里加一条 + 在 tests/economy.test.ts 里补一条真实样本。
// **顺序即优先级**：parseLogEntry 取第一条 test() 命中的规则，所以这里的拼接顺序必须与历史一致
//（交易 → 活动/容器 → 物品 → 现金），组内条目也不要随意调整。
import type { LogRule } from './shared';
import { TRADE_RULES } from './trade';
import { LOGISTICS_RULES } from './logistics';
import { ITEM_FLOW_RULES } from './itemFlow';
import { CASH_RULES } from './cash';

export * from './shared';

export const RULES: LogRule[] = [
  ...TRADE_RULES,
  ...LOGISTICS_RULES,
  ...ITEM_FLOW_RULES,
  ...CASH_RULES,
];

/** 明确忽略的日志（不是账：训练、行程、列表、页面操作等） */
export const IGNORE_PATTERNS: RegExp[] = [
  /^Gym train /,
  /^Travel depart$/,
  /^Travel arrive$/,
  /^Bazaar add/,
  /^Bazaar remove/,
  /^Bazaar edit/,
  /^Bazaar open \/ close$/,
  /^Display add/,
  /^Display remove/,
  /^Item market add/,
  /^Item market remove/,
  /^Item market price edit/,
  /^Item market anonymity edit/,
  // 车库里改车（改名 / 拆升级 / 换车）不动物品：官方把 rename car 也归到 itemsIn，
  // 照它记账会给一辆车凭空记一笔流入，所以显式判为状态变更（enlist / unenlist 另有规则）
  /^Racing (rename car|remove upgrade|change car)$/,
  /^Company (rank|wage) change/,
  /^Company (application|train|fire|newsletter|stock pricing|advertising|deposit|withdraw|storage|staffroom|size|name|image)/,
  /^Lists? /,
  /Recently met list/,
  /^Forums? /,
  /^Authentication /,
  /Successful login/,
  /^2FA /,
  /^Preferences /,
  /^Authorised device/,
  /^API key /,
  /^Points building/,
  /^Points (friend|enemy|target|loadout) capacity/,
  /^Crime (fail|success)(?! money gain| item gain)/,
  /^Crime skill level/,
  /^Crime (item add|item remove|item retrieve|use items for|arson inquire|cracking|bootlegging|scamming|graffiti|unlock)/,
  /^Faction organized crimes (join|leave|remove|spawn|plan|initiate|cancel|success|failure|radiation)/,
  /^Faction (deposit points|give points|points)/,
  // 注意：`special gain item` 不在此列——那是真发物品（实测 Job special gain item 发 Small First Aid Kit），
  // 忽略掉就等于物品账里凭空少一件。交给官方索引兜底层去记物品流入。
  /^Job (join|quit|promote|fire|interview|special gain (strength|defense|spy|casino tokens|nerve|working stats))/,
  /^Virus /,
  /^Life /,
  /^Jail /,
  /^Bust /,
  /^Hospital /,
  // 注意：不能写 /^Trade / —— 成交条目本身就是 `Trade money incoming` 与 `Trade items outgoing`，
  // 那条通配把整个玩家交易吞了（用户 92m 的花草交易一直没进账本）。报价变更在 PROCESS_IDS 里按 id 拦，
  // 其余的 Trade*（initiate / cancel / expire / accepted / completed / comment）官方标 0 位，由兜底层忽略。
  /^Property rental market/,
  /^Property (staff|upkeep)/,
  /^Hospital$/,
  /^Jail$/,
  /^Missions (accept|decline)$/,
  /^Stock special withdrawal ready$/,
  /^Crime critical fail$/,
  /^Attack leave$/,
  /^Casino spin the wheel (free spin|hospital|win property|win casino tokens|win points)$/,
];
