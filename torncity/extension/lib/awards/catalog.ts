// 荣誉奖项域 · 打包目录加载（IO 层；D7：目录随扩展构建期打包，运行时零 API 请求）
// 加载模式照 lib/catalog/loader.ts（runtime.getURL + 相对路径双兼容 + pending 单飞）。
// 有意差异（需求 §8.2 / D7）：目录缺失属构建错误，加载失败 log.error 后 **上抛**，
// 由 store 置 catalogError 显示错误横幅——不做静默降级、不做运行时兜底请求。
import { logger } from '../core/log';
import type { CatalogEntry, CatalogFile } from './types';

const log = logger('awards-catalog');
const DIR = 'data/awards';

export interface AwardsCatalog {
  honors: CatalogEntry[];
  medals: CatalogEntry[];
  generatedAt: string;
}

// 取 chrome.runtime.getURL 而不 import #imports：localhost 预览路径没有扩展 API（loader.ts 同款）
function fileUrl(name: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  if (runtime?.getURL) return runtime.getURL(`${DIR}/${name}`);
  return `/${DIR}/${name}`;
}

async function readJson<T>(name: string): Promise<T> {
  const url = fileUrl(name);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

function parseFile(file: CatalogFile, kind: string): CatalogEntry[] {
  if (!file || !Array.isArray(file.items)) throw new Error(`${kind} 目录结构非法（缺 items 数组）`);
  return file.items;
}

let pending: Promise<AwardsCatalog> | null = null;

/** 加载奖项目录（幂等单飞）。失败抛错——调用方（store）负责错误态呈现。 */
export function loadCatalog(): Promise<AwardsCatalog> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const [honorsFile, medalsFile] = await Promise.all([
        readJson<CatalogFile>('honors.json'),
        readJson<CatalogFile>('medals.json'),
      ]);
      const catalog: AwardsCatalog = {
        honors: parseFile(honorsFile, 'honors'),
        medals: parseFile(medalsFile, 'medals'),
        generatedAt: honorsFile.generatedAt || medalsFile.generatedAt || '',
      };
      log.info(`奖项目录已加载：荣誉 ${catalog.honors.length} / 奖章 ${catalog.medals.length}（生成于 ${catalog.generatedAt}）`);
      return catalog;
    } catch (e) {
      log.error('奖项目录加载失败（构建期快照缺失或损坏）', e);
      pending = null;   // 允许下次重试（例如 dev 热更后目录文件补齐）
      throw e;
    }
  })();
  return pending;
}
