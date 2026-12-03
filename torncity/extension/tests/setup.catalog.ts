// 测试 setup：把 public/data/catalog/*.json（与运行时同一份数据）装进固定信息查询模块。
// 走 fs 读取而不是 JSON import：测试跑在 node 环境，避免依赖 resolveJsonModule 与打包器的 JSON 处理差异。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { installCatalog } from '../lib/catalog';
import type { CityshopsFile, ItemsFile, MetaFile, StocksFile } from '../lib/catalog';
import { setLogCatalog, type LogCatalog } from '../lib/economy';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data');
const DIR = join(ROOT, 'catalog');
const read = <T>(name: string): T => JSON.parse(readFileSync(join(DIR, name), 'utf8')) as T;

installCatalog({
  items: read<ItemsFile>('items.json'),
  stocks: read<StocksFile>('stocks.json'),
  shops: read<CityshopsFile>('cityshops.json'),
  meta: read<MetaFile>('meta.json'),
});

// 日志索引表（审核 R3：运行时从 public/data/logCatalog.json 懒加载；测试直接从同一份文件读，
// 保证「名字解析与运行时同源」的口径不因搬家而漂移）
setLogCatalog(JSON.parse(readFileSync(join(ROOT, 'logCatalog.json'), 'utf8')) as LogCatalog);
