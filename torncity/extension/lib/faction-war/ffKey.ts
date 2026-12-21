// FF Scouter key 存取 —— 实现在公共层 lib/core/ffKey.ts（悬赏看板与帮派战看板共用，域间禁止互相 import）。
// 本文件只做「域内对外入口」的再导出，保持既有导入路径与语义不变。
export { resolveFFKey, storageGetFFKey, storageSetFFKey } from '../core/ffKey';
