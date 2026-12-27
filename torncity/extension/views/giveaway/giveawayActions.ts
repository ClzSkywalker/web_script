// 普照助手 · 从配置页打开目标页（M3 执行端接入后才会真正走到 tabs.create；之前由 GIVEAWAY_EXEC_READY 挡住）
import { browser } from '#imports';
import { toast } from '../../components/toast';
import { GIVEAWAY_EXEC_READY, type GiveawayTask } from '../../lib/giveaway';

/** 现金 = 首位待发（优先非待确认）档案页；物品 = 物品页 */
export function targetUrlFor(task: GiveawayTask): string | null {
  if (task.form === 'item') return 'https://www.torn.com/item.php';
  const e = task.entries.find((x) => x.status === 'pending' && !x.confirmAt)
    ?? task.entries.find((x) => x.status === 'pending');
  return e ? `https://www.torn.com/profiles.php?XID=${e.uid}` : null;
}

export async function openTargetPage(task: GiveawayTask): Promise<void> {
  if (!GIVEAWAY_EXEC_READY || import.meta.env.MODE === 'pwa') {
    toast(import.meta.env.MODE === 'pwa' ? '发放需在浏览器扩展里执行（PWA 没有内容脚本）' : '执行端（Torn 页面浮窗 / 预填）暂未开放', 'warning');
    return;
  }
  const url = targetUrlFor(task);
  if (!url) {
    toast('没有待发目标', 'warning');
    return;
  }
  try {
    await browser.tabs.create({ url });
  } catch {
    toast('打开失败，请手动访问 ' + url, 'error', 5000);
  }
}
