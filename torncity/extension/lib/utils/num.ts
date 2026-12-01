// 数值边界工具（无 DOM，Node 可测）—— JSON/API 字段可能缺省、为字符串或为 NaN，
// 各域解析层统一用它做宽容数值化，避免同一段 `Number.isFinite` 模板散落多份（原定义在 finance/model.ts）。
export const numOr0 = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
