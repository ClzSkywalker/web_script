import { describe, expect, it } from 'vitest';
import { tableShell, mobileTdClass, type TableCol } from '../lib/ui/tableShell';

const COLS: TableCol[] = [
  { key: 'name', label: '行业', w: 230, group: 'basic', sticky: true },
  { key: 'cost', label: '启动成本', w: 96, group: 'basic', cls: 'num' },
  { key: 'active', label: '活跃', w: 68, group: 'eff', cls: 'num' },
];

describe('tableShell · 定宽契约', () => {
  it('width = Σ列宽，作为 min-width 下界；同时 width:100% 让宽窗口填满（不再右侧留白）', () => {
    const s = tableShell(COLS);
    expect(s.width).toBe(394);
    expect(s.style).toContain('min-width:394px');
    expect(s.style).toContain('width:100%');
    expect(s.style).toContain('table-layout:fixed');
  });

  it('colgroup 每列一个 <col>，宽度按声明值渲染', () => {
    const s = tableShell(COLS);
    expect(s.colgroup).toBe('<colgroup><col style="width:230px"><col style="width:96px"><col style="width:68px"></colgroup>');
  });

  it('冻结列偏移 = 其前置列宽之和（常量，零测量）', () => {
    const s = tableShell([{ key: 'a', label: 'A', w: 50, group: 'basic' }, { key: 'b', label: 'B', w: 70, group: 'basic', sticky: true }]);
    expect(s.stickyLeft).toBe(50);
    expect(s.style).toContain('--sticky-left:50px');
    expect(s.ths).toContain('sticky-col');
  });

  it('排序表：th 带 data-key 与排序说明，当前排序列带箭头', () => {
    const s = tableShell(COLS, { sortKey: 'cost', sortDir: 2 });
    expect(s.ths).toContain('data-key="cost"');
    expect(s.ths).toContain('点击排序');
    expect(s.ths).toContain('sort-ind">▼');
    expect(s.ths).not.toContain('no-sort');
  });

  it('静态表（sortable:false）：th 不可点——无 data-key / 无排序提示 / no-sort，但 ? 释义保留', () => {
    const s = tableShell(COLS, { sortable: false, sortKey: 'cost', sortDir: 1, tips: { cost: '官方启动成本' } });
    expect(s.ths).not.toContain('data-key');
    expect(s.ths).not.toContain('点击排序');
    expect(s.ths).not.toContain('sort-ind');
    expect(s.ths).toContain('no-sort');
    expect(s.ths).toContain('class="th-q" title="官方启动成本"');
  });

  it('单列 sortable:false：该列表头不可点（无 data-key / 箭头 / 提示），其余列仍可排', () => {
    const s = tableShell(
      [...COLS, { key: 'ops', label: '操作', w: 60, group: 'basic', sortable: false }],
      { sortKey: 'ops', sortDir: 2 },
    );
    expect(s.ths).not.toContain('data-key="ops"');
    expect(s.ths).not.toContain('sort-ind">▼');
    expect(s.ths).toContain('data-key="name"');
    expect(s.ths).toContain('g-basic no-sort');
  });

  it('表头与列内容同侧对齐：num 列的 th 也带 num（CSS 据此右对齐表头，别的列不带）', () => {
    const s = tableShell(COLS);
    expect(s.ths).toContain('<th class="g-basic num" ');
    expect(s.ths).toContain('<th class="g-eff num" ');
    expect(s.ths).toContain('<th class="g-basic sticky-col" ');
    expect(s.ths).not.toContain('sticky-col num');
  });

  it('tips 走 HTML 转义（释义里出现尖括号不会破坏表头）', () => {
    const s = tableShell(COLS, { tips: { name: 'a<b>&"c' } });
    expect(s.ths).toContain('a&lt;b&gt;&amp;&quot;c');
  });
});

describe('tableShell · 移动档列行为（规范 §6 表格移动档分型）', () => {
  const MCOLS: TableCol[] = [
    { key: 'name', label: '名字', w: 120, group: 'basic', m: 'stay' },
    { key: 'man', label: 'MAN', w: 100, group: 'ws', m: 'popin' },
    { key: 'book', label: '书', w: 44, group: 'ext', m: 'hide' },
    { key: 'wage', label: '薪', w: 88, group: 'act' },  // 不声明 m = stay（桌面行为完全不变）
  ];

  it('mobileTdClass：popin → m-popin，hide → m-hide，显式 stay → m-stay，未声明 → 空串', () => {
    expect(mobileTdClass(MCOLS[0])).toBe('m-stay');
    expect(mobileTdClass(MCOLS[3])).toBe('');
    expect(mobileTdClass(MCOLS[1])).toBe('m-popin');
    expect(mobileTdClass(MCOLS[2])).toBe('m-hide');
  });

  it('? 释义同时带 data-tip（TapTip 全站点击委托，触屏可看）与 title（桌面原生提示）', () => {
    const s = tableShell(MCOLS, { tips: { man: '手工劳动' } });
    expect(s.ths).toContain('data-tip="手工劳动"');
    expect(s.ths).toContain('title="手工劳动"');
  });
});
