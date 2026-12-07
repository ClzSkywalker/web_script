// 固定信息表 · 后置加载的响应式依赖（docs/总仪表盘/首屏快照-技术方案.md §6 第二批）
//
// 这是「首帧不等 520KB JSON」能成立的**唯一前提**：查询函数内部读 catalogVersion，
// 调用方的 computed / render 自动建立依赖，装载完成后自己就重算了。
// 如果这条链路断了，页面会永久显示 #id 而不自知——所以单独锁一个测试。
import { computed } from 'vue';
import { describe, expect, it } from 'vitest';
import { catalogItemName, catalogVersion, isCatalogReady, setCatalog } from '../lib/catalog/store';
import type { Catalog } from '../lib/catalog/types';

const fakeCatalog = (name: string): Catalog => ({
  itemName: (id: unknown) => (Number(id) === 1 ? name : null),
} as unknown as Catalog);

describe('固定信息表 · 后置加载的响应式依赖', () => {
  it('未装载时返回 null，装载后 computed 自动重算', () => {
    setCatalog(null);
    const name = computed(() => catalogItemName(1));
    expect(name.value).toBeNull();

    const before = catalogVersion.value;
    setCatalog(fakeCatalog('Water'));
    expect(catalogVersion.value).toBe(before + 1);   // 版本号推进 → 依赖方被标脏
    expect(name.value).toBe('Water');                // 不需要任何手动刷新
  });

  it('已求值过的 computed 在重新装载时也会更新（失败后重试场景）', () => {
    setCatalog(fakeCatalog('Water'));
    const name = computed(() => catalogItemName(1));
    expect(name.value).toBe('Water');

    setCatalog(fakeCatalog('Xanax'));
    expect(name.value).toBe('Xanax');
  });

  it('isCatalogReady 在 computed 里也能随装载翻转', () => {
    setCatalog(null);
    const ready = computed(() => isCatalogReady());
    expect(ready.value).toBe(false);
    setCatalog(fakeCatalog('Water'));
    expect(ready.value).toBe(true);
  });
});
