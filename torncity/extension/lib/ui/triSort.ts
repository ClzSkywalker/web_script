// 三态排序状态（默认 → 升 → 降 → 默认）——此前 factionWar / employees 两个 store 与
// FinanceView 各写一份 toggleSort，v0.5.6 收敛于此。契约与 tableShell 排序指示（▲/▼）一致：
// key=null 或 dir=0 均表示「默认序」，由各表的 defaultOrder/倒序逻辑兜底。
import { reactive } from 'vue';

export interface TriSortState {
  /** 排序列 key（null = 默认序） */
  key: string | null;
  /** 0=默认 1=升 2=降（tableShell 三态契约） */
  dir: 0 | 1 | 2;
}

export function useTriSort(initial: TriSortState = { key: null, dir: 0 }) {
  const sort = reactive<TriSortState>({ ...initial });

  /** 三态切换：换 key 重置为升序；同 key 升→降→默认 */
  function toggleSort(key: string) {
    if (sort.key !== key) { sort.key = key; sort.dir = 1; return; }
    if (sort.dir === 1) { sort.dir = 2; return; }
    sort.key = null;
    sort.dir = 0;
  }

  return { sort, toggleSort };
}
