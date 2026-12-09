// 价格池边界护栏（架构级）：价格池的 recycle 是「展示 + 经济估值」口径，不参与 deals 判定。
// 契约见 docs/物品价格/需求文档.md §9 与 docs/weav3r/价格体系-分层规范.md：
// 扫货 / bazaar 侧栏的回收价唯一来源仍是 catalog 官方 shops 派生价，市场价唯一来源是 weav3r。
// 价格池的 vendor 扁平价是第三口径，一旦进入 deals 会绕过「挂单行 sell 不是回收价」的历史修复。
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DEALS_DIR = new URL('../lib/deals/', import.meta.url);
const POOL_REFS = /\b(getPricePool|PricePoolRow|PricePool|pricePool|itemprices)\b/;

/** 去掉块注释 + 行注释，避免文档性描述（如本文件注释）误触发 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('架构护栏：价格池不接入 deals 判定', () => {
  it('lib/deals 全部源码不得引用价格池 / itemprices', () => {
    const files = readdirSync(DEALS_DIR).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const code = stripComments(readFileSync(new URL(f, DEALS_DIR), 'utf8'));
      expect(POOL_REFS.test(code), `${f} 引用了价格池——违反分层规范，回收价应来自 catalog`).toBe(false);
    }
  });

  it('经济估值消费者确实读池子（正向锁：护栏没有把合法消费者一起禁掉）', () => {
    const src = readFileSync(new URL('../lib/economy/items.ts', import.meta.url), 'utf8');
    expect(src).toContain('getPricePool');
  });
});
