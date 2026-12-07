// 荣誉奖项域 · 翻译词典加载（IO 层；D4：构建期快照随扩展分发）
// 与 catalog 的差异：词典是**增强层**——加载失败不阻塞页面（log.warn 后返回空词典，
// 全部奖项走英文兜底，页面顶部由 store 给出"词典加载失败"提示横幅）。
import { logger } from '../core/log';
import type { AwardsDict } from './types';

const log = logger('awards-dict');
const DIR = 'data/awards';

function fileUrl(name: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  if (runtime?.getURL) return runtime.getURL(`${DIR}/${name}`);
  return `/${DIR}/${name}`;
}

let pending: Promise<AwardsDict> | null = null;

/** 加载中文词典（幂等单飞；失败降级为空词典——英文兜底，不抛错） */
export function loadDict(): Promise<AwardsDict> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const url = fileUrl('zh.json');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
      const dict = (await res.json()) as AwardsDict;
      if (dict == null || typeof dict !== 'object') throw new Error('词典结构非法');
      const n = Object.keys(dict).length;
      log.info(`荣誉奖项词典已加载：${n} 条`);
      return dict;
    } catch (e) {
      log.warn('词典加载失败，全部奖项回退英文展示', e);
      pending = null;
      return {};
    }
  })();
  return pending;
}
