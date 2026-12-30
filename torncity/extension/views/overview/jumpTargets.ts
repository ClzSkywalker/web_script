// 总仪表盘 · 卡片级快速跳转（2026-12-30 用户裁定：顶部快速跳转条撤销，跳转改由卡片点击承载；
// 2026-12-07「KPI 卡区不放跳转入口」的旧裁定同日被本需求显式推翻，见需求文档 §7.3）。
// 红线评估：等同浏览器书签——用户主动点击卡片、只做页面跳转（openTorn 与挖人页 openCompose /
// 飞花页 openTravelPage 同款惯例），不发 API 请求、不注入页面请求、不代替玩家执行任何游戏内动作。
import { browser } from '#imports';

/** Torn 官网目标页。
 *  帮派武器库「医疗 / 消耗品」子分类 hash 待实机核对（用户在游戏里点对应分类、把地址栏 hash 贴回），
 *  核对出前两者都先落到武器库整页。 */
export const TORN_URLS = {
  itemsDrugs: 'https://www.torn.com/item.php#drugs-items',                     // 背包·药分类（TornTools 深链表 items_drug）
  factionArmoury: 'https://www.torn.com/factions.php?step=your#/tab=armoury',  // 武器库整页（Rem4rk 脚本实测 + Torn 论坛官方 URL 指南）
  crimes: 'https://www.torn.com/crimes.php',                                   // 犯罪页（与 alarm.ts 神经回满提醒同款）
  gym: 'https://www.torn.com/gym.php',                                         // 锻炼页
  jail: 'https://www.torn.com/jailview.php',                                   // 监狱页（bust；TornTools 深链表 jailview）
  points: 'https://www.torn.com/page.php?sid=points',                          // 点数商店（2025-08 起官方导航即此 sid 形态；经典 points.php 仍可跳）
} as const;

/** 打开 Torn 页面（只跳转，不代玩家操作）：扩展环境 tabs.create（弹窗/全屏通用），本地预览 window.open 兜底 */
export function openTorn(url: string): void {
  try {
    if (browser?.tabs?.create) void browser.tabs.create({ url });
    else window.open(url, '_blank', 'noopener');
  } catch { window.open(url, '_blank', 'noopener'); }
}
