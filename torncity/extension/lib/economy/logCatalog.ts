// 经济收益模块 · 官方日志索引（类型 id / 标题 → 位标记）
//
// 数据来自官方 `/torn/logcategories`（229 个类别）+ `/torn/{id}/logtypes`（1174 个类型，其中 344 个
// 涉及价值流动），由 `scripts/gen-log-catalog.mjs` 生成到 `public/data/logCatalog.json`。
//
// 为什么不再写成 TS 字面量（审核 R3）：原来是 1264 行、42 KB 的硬编码常量，跟着 classify.ts 一起打进
// 首屏 chunk；而它只在「规则表没命中、要按官方索引兜底」时才用得到。现在与 `lib/catalog/` 同一套做法：
// 静态 JSON + 启动时懒加载一次，常驻内存。
//
// 没加载成功时 `getLogCatalog()` 返回 null：`classifyByCatalog` 按「官方索引也不认」处理，条目进未识别
// 池——页面本来就有该视图，绝不因为缺表而丢账或阻塞请求。
export const LOG_FLAG = {
  moneyIn: 1,
  moneyOut: 2,
  itemsIn: 4,
  itemsOut: 8,
  use: 16,
  state: 32,
} as const;

export interface LogCatalog {
  /** 生成日期（YYYY-MM-DD） */
  generatedAt: string;
  /** 官方索引类别数（229） */
  categories: number;
  /** 官方日志类型总数（1174） */
  types: number;
  /** 进了位标记表、涉及价值流动的类型数（344） */
  valuedTypes: number;
  /** 日志类型 id → 位标记（只含有价值流动的类型；0 = 官方判定不动钱也不动物品） */
  typeFlags: Record<number, number>;
  /** 标题 → 位标记（早期缓存行没有 details.id，按标题回查；标题在官方目录里全局唯一） */
  titleFlags: Record<string, number>;
}

let catalog: LogCatalog | null = null;

/** 当前装载的索引（未装载 → null） */
export function getLogCatalog(): LogCatalog | null {
  return catalog;
}

/** 装载 / 清空索引（loader 与测试用） */
export function setLogCatalog(next: LogCatalog | null): void {
  catalog = next;
}
