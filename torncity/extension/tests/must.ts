// 测试断言助手：替代 `x!` 非空断言（审核 R4）
//
// 非空断言把「这里不该为空」写成编译器静默：真为空时测试只得到一句
// "Cannot read properties of undefined (reading 'x')"，还得回头找是哪一行。
// must() 在源头就抛带说明的错误——测试失败一眼定位，读代码也不再有 `!` 的噪音。
export function must<T>(v: T | null | undefined, why = ''): T {
  if (v == null) throw new Error(`must()${why ? ` · ${why}` : ''}：期望非空，实际是 ${String(v)}`);
  return v;
}
