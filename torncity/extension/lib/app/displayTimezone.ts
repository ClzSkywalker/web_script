// 应用层：从 settings 表加载展示时区并注入格式化内核（IndexedDB IO 放这里，utils/timezone 保持纯）
import { getSetting } from '../core/db';
import {
  DEFAULT_DISPLAY_TZ, DISPLAY_TZ_KEY, isValidTimeZone, setDisplayTimezone,
} from '../utils/timezone';

/** 启动 / 配置导入后调用：读已存时区；缺值或非法值回退北京时间。返回实际生效的时区名 */
export async function loadDisplayTimezone(): Promise<string> {
  let zone = DEFAULT_DISPLAY_TZ;
  try {
    const saved = await getSetting<string>(DISPLAY_TZ_KEY);
    if (isValidTimeZone(saved)) zone = saved;
  } catch { /* DB 未就绪 / 读失败：用默认值，不阻塞首屏 */ }
  setDisplayTimezone(zone);
  return zone;
}
