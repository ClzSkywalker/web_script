// 定宽列表格骨架（布局契约算法层，见 docs/common/UI布局规范.md「表格规范」）
// 原则：零 DOM 测量、零 resize 监听——列宽是常量，窗口缩放只触发容器滚动，永不改变表格内部布局。
// 宽度策略（v0.7.4）：min-width = Σ列宽（常量下界）+ width:100%——宽窗口按比例填满、不留右侧空白，
// 窄窗口退回 min-width 并由容器横向滚动（仍零测量）。sticky 偏移 = 前置定宽列之和（常量）。
import { esc } from '../utils/format';

export interface TableCol {
  key: string;
  label: string;
  /** 设计列宽(px)，渲染为 <col>，配合 table-layout:fixed 保证列宽恒定 */
  w: number;
  /** 表头分组底色（g-basic/g-ws/g-eff/g-act/g-ext） */
  group: string;
  /** 冻结列（最多一列；偏移 = 其前置列宽之和） */
  sticky?: boolean;
  /** 单元格附加类（如 num = 右对齐 + 表格数字） */
  cls?: string;
}

export interface TableShellOpts {
  sortKey?: string;
  /** 0=默认 1=升 2=降 */
  sortDir?: number;
  /** key → 表头 ? 释义 */
  tips?: Record<string, string>;
  /** false = 静态表（无排序交互）：th 不带 data-key / 排序箭头、游标恢复默认。默认 true */
  sortable?: boolean;
}

export interface TableShell {
  colgroup: string;
  ths: string;
  /** 各列 w 之和（表格宽度下界；容器更宽则按比例填满、更窄则容器横滚） */
  width: number;
  stickyLeft: number;
  /** 内联到 <table> 的样式串（定宽 + fixed 布局 + --sticky-left 变量） */
  style: string;
}

export function tableShell(cols: TableCol[], { sortKey = '', sortDir = 0, tips = {}, sortable = true }: TableShellOpts = {}): TableShell {
  let stickyLeft = 0;
  let stickyDone = false;
  let width = 0;

  const colgroup = '<colgroup>' + cols.map((c) => {
    width += c.w;
    if (c.sticky && !stickyDone) stickyDone = true;
    else if (!stickyDone) stickyLeft += c.w;
    return `<col style="width:${c.w}px">`;
  }).join('') + '</colgroup>';

  const ths = cols.map((c) => {
    const ind = sortable && sortKey === c.key && sortDir ? (sortDir === 1 ? '▲' : '▼') : '';
    const tip = tips[c.key] || '';
    // 列的 cls（如 num）同时写到 th：表头与列内容同侧对齐（td.num 右对齐 → th.num 右对齐），
    // 否则窄列数字贴在右边缘、表头却居中，看着像"字段与数据没对上"（v0.15.9）
    const cls = `g-${c.group}${c.cls ? ` ${c.cls}` : ''}${c.sticky ? ' sticky-col' : ''}${sortable ? '' : ' no-sort'}`;
    const sortAttr = sortable ? `data-key="${c.key}" title="点击排序（升→降→默认）"` : '';
    const stickyAttr = c.sticky ? 'data-sticky="1"' : '';
    return `<th class="${cls}" ${sortAttr} ${stickyAttr}>${c.label}${tip ? `<span class="th-q" title="${esc(tip)}">?</span>` : ''}${ind ? ` <span class="sort-ind">${ind}</span>` : ''}</th>`;
  }).join('');

  // min-width 是常量下界、width:100% 让宽窗口填满（不留右侧空白），窄窗口容器横滚——零测量契约不变
  const style = `min-width:${width}px;width:100%;table-layout:fixed;--sticky-left:${stickyLeft}px`;
  return { colgroup, ths, width, stickyLeft, style };
}
