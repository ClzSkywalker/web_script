// 固定信息查询模块入口：固定信息（物品/股票/商店）一处维护，其余业务经此查询。
// 详见 docs/固定信息查询模块/需求文档.md；数据由 scripts/gen-catalog.mjs 生成到 public/data/catalog/。
export * from './types';
export * from './build';
export * from './store';
export * from './regions';
export * from './stockBonus';
export { stockLogoPath, stockLogoUrl } from './stockLogo';
export { loadCatalog } from './loader';
