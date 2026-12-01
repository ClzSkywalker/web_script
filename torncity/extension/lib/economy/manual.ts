// 经济收益模块 · 手动科目（贷款利息 / 工资 / 分成）的存取辅助（纯函数，Node 可测）
// 保存语义是「列表即真相」：库里有、列表里没有的科目必须删掉。早期只做 upsert，
// 于是用户删掉的分成项在下次读库（loadConfig → getAll）时又活回来了。

/** 需要从库里删除的主键：库中存在、但当前列表里已经没有 */
export function staleManualKeys(keepIds: readonly string[] | readonly number[], existingKeys: readonly unknown[]): string[] {
  const keep = new Set(keepIds.map(String));
  return existingKeys.map(String).filter((k) => !keep.has(k));
}
