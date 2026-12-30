// 提醒闹钟设置（视图状态；设置页「提醒闹钟」卡片用）
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { browser } from '#imports';
import { configureAlarmScan, deleteUserRing, DEFAULT_ALARM_SETTINGS, getAlarmSettings, listUserRings, saveAlarmSettings, saveUserRing, testAlarmRing, type UserRing } from '../app/alarm';
import { toast } from '../../components/toast';

export const useAlarmStore = defineStore('alarm', () => {
  const travelEnabled = ref(true);
  const leadSeconds = ref(30);
  const soundEnabled = ref(true);
  const autoStopSec = ref(60);
  const drugEnabled = ref(true);
  const medicalEnabled = ref(true);
  const boosterEnabled = ref(true);
  const energyEnabled = ref(true);
  const nerveEnabled = ref(true);
  const ringFile = ref(DEFAULT_ALARM_SETTINGS.ringFile);
  const volume = ref(DEFAULT_ALARM_SETTINGS.volume);
  const travelRingFile = ref('');
  const userRings = ref<UserRing[]>([]);
  const loading = ref(false);
  const saving = ref(false);
  const testing = ref(false);
  const uploading = ref(false);

  /** 内置铃声（下拉的固定项） */
  const builtinRingFile = DEFAULT_ALARM_SETTINGS.ringFile;

  async function refreshRings(): Promise<void> {
    try { userRings.value = await listUserRings(); } catch { userRings.value = []; }
  }

  async function init(): Promise<void> {
    loading.value = true;
    try {
      const s = await getAlarmSettings();
      travelEnabled.value = s.travelEnabled;
      leadSeconds.value = s.leadSeconds;
      soundEnabled.value = s.soundEnabled;
      autoStopSec.value = s.autoStopSec;
      drugEnabled.value = s.drugEnabled;
      medicalEnabled.value = s.medicalEnabled;
      boosterEnabled.value = s.boosterEnabled;
      energyEnabled.value = s.energyEnabled;
      nerveEnabled.value = s.nerveEnabled;
      ringFile.value = s.ringFile;
      volume.value = s.volume;
      travelRingFile.value = s.travelRingFile;
    } finally {
      loading.value = false;
    }
    await refreshRings();
  }

  async function save(): Promise<void> {
    saving.value = true;
    try {
      const s = await saveAlarmSettings({
        travelEnabled: travelEnabled.value,
        leadSeconds: leadSeconds.value,
        soundEnabled: soundEnabled.value,
        autoStopSec: autoStopSec.value,
        drugEnabled: drugEnabled.value,
        medicalEnabled: medicalEnabled.value,
        boosterEnabled: boosterEnabled.value,
        energyEnabled: energyEnabled.value,
        nerveEnabled: nerveEnabled.value,
        ringFile: ringFile.value,
        volume: volume.value,
        travelRingFile: travelRingFile.value,
      });
      travelEnabled.value = s.travelEnabled;
      leadSeconds.value = s.leadSeconds;
      soundEnabled.value = s.soundEnabled;
      autoStopSec.value = s.autoStopSec;
      drugEnabled.value = s.drugEnabled;
      medicalEnabled.value = s.medicalEnabled;
      boosterEnabled.value = s.boosterEnabled;
      energyEnabled.value = s.energyEnabled;
      nerveEnabled.value = s.nerveEnabled;
      ringFile.value = s.ringFile;
      volume.value = s.volume;
      travelRingFile.value = s.travelRingFile;
      await configureAlarmScan();
      toast('提醒设置已保存', 'success');
    } catch (e) {
      toast('保存提醒设置失败：' + (e as Error).message, 'error', 5000);
    } finally {
      saving.value = false;
    }
  }

  async function test(): Promise<void> {
    try {
      const ok = await testAlarmRing();
      toast(ok ? '已开始试听（请确认系统音量 / 未静音）' : '试听失败：浏览器未允许播放', ok ? 'success' : 'warning', 4000);
    } catch (e) {
      toast('试听失败：' + (e as Error).message, 'error', 4000);
    }
  }

  /** 测试闹钟（完整效果预演）：走 SW 的生产触发路径——循环铃声 + 系统通知（带停止按钮）+ 点击路由，非只响铃 */
  async function testFull(): Promise<void> {
    testing.value = true;
    try {
      const r: { ok?: boolean; fired?: boolean; error?: string } | null | undefined = await browser.runtime.sendMessage({ type: 'alarm:preview' });
      if (r?.ok && r.fired) {
        toast('测试闹钟已触发：留意循环铃声与右下角通知；点「停止响铃」（本页）、通知按钮或通知卡片即停', 'success', 6000);
      } else {
        toast('测试触发失败：' + (r?.error ?? '后台未响应（关掉设置页重开再试）'), 'error', 5000);
      }
    } catch (e) {
      toast('测试触发失败：' + (e as Error).message, 'error', 5000);
    } finally {
      testing.value = false;
    }
  }

  /** 上传铃声：成功后自动选中为全局铃声 */
  async function uploadRing(file: File): Promise<void> {
    uploading.value = true;
    try {
      const err = await saveUserRing(file);
      if (err) { toast('上传失败：' + err, 'error', 5000); return; }
      await refreshRings();
      ringFile.value = 'user:' + file.name;
      toast('铃声已上传并选中（记得保存提醒设置）', 'success');
    } catch (e) {
      toast('上传失败：' + (e as Error).message, 'error', 5000);
    } finally {
      uploading.value = false;
    }
  }

  /** 删除所选用户铃声（内置铃声不可删）；删后回退内置鸟鸣 */
  async function deleteCurrentRing(): Promise<void> {
    if (!ringFile.value.startsWith('user:')) { toast('内置铃声不可删除', 'warning', 3000); return; }
    try {
      await deleteUserRing(ringFile.value.slice('user:'.length));
      ringFile.value = DEFAULT_ALARM_SETTINGS.ringFile;
      await refreshRings();
      toast('已删除所选铃声（记得保存提醒设置）', 'success');
    } catch (e) {
      toast('删除失败：' + (e as Error).message, 'error', 5000);
    }
  }

  /** 停止响铃（SW 的 stopActiveAlarm：停铃 + 关闭闹钟通知）。真实闹钟 / 试听 / 测试触发通用，幂等。 */
  async function stop(): Promise<void> {
    try {
      const r: { ok?: boolean } | null | undefined = await browser.runtime.sendMessage({ type: 'alarm:stop' });
      toast(r?.ok ? '已停止铃声并关闭闹钟通知' : '停止失败：后台未响应（重开设置页再试）', r?.ok ? 'success' : 'error', 4000);
    } catch (e) {
      toast('停止失败：' + (e as Error).message, 'error', 4000);
    }
  }

  return {
    travelEnabled, leadSeconds, soundEnabled, autoStopSec,
    drugEnabled, medicalEnabled, boosterEnabled, energyEnabled, nerveEnabled,
    ringFile, volume, travelRingFile, userRings, builtinRingFile,
    loading, saving, testing, uploading,
    init, save, test, testFull, stop, uploadRing, deleteCurrentRing,
  };
});
