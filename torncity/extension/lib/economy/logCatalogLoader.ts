// 经济收益模块 · 日志索引加载层（唯一碰网络/存储的地方，读扩展包内 JSON）
//
// 与 lib/catalog/loader.ts 同一套形态：扩展环境走 chrome.runtime.getURL，localhost 预览走相对路径，
// Node（测试）直接判「无资料」——测试由 tests/setup.catalog.ts 用 fs 读同一份 JSON 后 setLogCatalog()。
//
// 只在启动时读一次并常驻内存；再次调用复用同一个 Promise。失败不抛：记一条日志返回 null，
// 业务侧按「官方索引不可用」降级（条目进未识别池）。
import { setLogCatalog, type LogCatalog } from './logCatalog';
import { logger } from '../core/log';

const log = logger('economy');
const FILE = 'data/logCatalog.json';

let pending: Promise<LogCatalog | null> | null = null;

function fileUrl(): string | null {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  if (runtime?.getURL) return runtime.getURL(FILE);
  if (typeof window === 'undefined') return null;      // Node：没有可解析的基线 URL，交给测试注入
  return `/${FILE}`;
}

async function readCatalog(): Promise<LogCatalog | null> {
  const url = fileUrl();
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = (await res.json()) as LogCatalog;
    if (!doc?.typeFlags || !doc?.titleFlags) throw new Error('索引文件缺少 typeFlags/titleFlags');
    setLogCatalog(doc);
    log.info(`日志索引已加载：${doc.categories} 类别 / ${doc.types} 类型（有价值 ${doc.valuedTypes}），生成于 ${doc.generatedAt}`);
    return doc;
  } catch (e) {
    log.warn('日志索引加载失败，官方索引兜底降级（条目进未识别池）', e);
    return null;
  }
}

/** 装载日志索引（幂等）。失败返回 null，不抛。 */
export function loadLogCatalog(): Promise<LogCatalog | null> {
  pending ??= readCatalog();
  return pending;
}
