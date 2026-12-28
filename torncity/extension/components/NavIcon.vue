<template>
  <svg class="nav-svg" viewBox="0 0 24 24" aria-hidden="true" v-html="ICON_PATHS[name]" />
</template>

<script setup lang="ts">
// 侧栏图标：内联 SVG 路径（24×24 视图盒，纯 stroke，颜色由 CSS 的 currentColor 决定）。
// 不引图标库也不留 emoji——emoji 在 Windows 上是彩色位图，与单色界面格格不入，且每个字形
// 自带留白不同、对不齐 16px 栏位（见 UI 布局规范 §5）。新增图标：往 ICON_PATHS 加一条即可。
import type { NavIconName } from '../lib/ui/nav';

defineProps<{ name: NavIconName }>();

const ICON_PATHS: Record<NavIconName, string> = {
  overview: '<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/>'
    + '<rect x="13" y="13" width="8" height="7" rx="1.5"/><path d="M6 7h8"/>',
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/>'
    + '<rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  employees: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>'
    + '<path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  headhunt: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  finance: '<path d="M3 3v18h18"/><path d="M8 17v-7"/><path d="M13 17V5"/><path d="M18 17v-4"/>',
  industry: '<path d="M3 21h18"/><path d="M4 21V10l5 3v-3l5 3V6h4v15"/>',
  faction: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  watch: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  bounty: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10"/>'
    + '<path d="M15 9.2c-.6-.8-1.7-1.3-3-1.3-1.7 0-3 .9-3 2.1 0 1.3 1.3 1.8 3 2.2 1.7.4 3 .9 3 2.2 0 1.2-1.3 2.1-3 2.1-1.3 0-2.4-.5-3-1.3"/>',
  loot: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3"/><path d="M12 19v3"/><path d="M2 12h3"/><path d="M19 12h3"/>',
  training: '<path d="M4 9v6"/><path d="M7 6v12"/><path d="M17 6v12"/><path d="M20 9v6"/><path d="M7 12h10"/>',
  economy: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/>',
  stocks: '<path d="M3 17l6-6 4 4 7-7"/><path d="M14 8h6v6"/>',
  items: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  locked: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1.3"/>',
  awards: '<circle cx="12" cy="9" r="5"/><path d="M8.5 13.5 6 21l6-3 6 3-2.5-7.5"/>',
  travel: '<path d="M3.5 13.5l17-7.5-4.5 9-4 1-1.5 4-2-3.5-5-3z"/>',
  giveaway: '<rect x="3" y="8" width="18" height="5" rx="1"/><path d="M5 13v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/>'
    + '<path d="M12 8v13"/><path d="M12 8c-2 0-4.5-.4-4.5-2.5A2.5 2.5 0 0 1 12 4a2.5 2.5 0 0 1 4.5 1.5C16.5 7.6 14 8 12 8z"/>',
  settings: '<path d="M21 4h-7"/><path d="M10 4H3"/><path d="M21 12h-9"/><path d="M8 12H3"/>'
    + '<path d="M21 20h-5"/><path d="M12 20H3"/><path d="M14 2v4"/><path d="M8 10v4"/><path d="M16 18v4"/>',
};
</script>
