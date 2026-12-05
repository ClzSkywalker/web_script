// 配置同步面板状态与动作（设置页）——编排 lib/app/configSync.ts，无业务规则
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { toast } from '../../components/toast';
import { createConfigSync, type ConfigApplyResult, type ConfigExportResult } from '../app/configSync';
import {
  CONFIG_DOMAIN_IDS, ConfigTextError, DEFAULT_OVERWRITE_DOMAINS, configDomainLabel, configWriteCount,
  type ConfigDomainId, type ConfigImportPlan, type ImportStrategy,
} from '../core/configSync/model';

export const useConfigSyncStore = defineStore('configSync', () => {
  // —— 导出（本机 → 另一台设备） ——
  const exportDomains = ref<ConfigDomainId[]>([...CONFIG_DOMAIN_IDS]);
  const includeCredentials = ref(true);          // 默认带凭据（D1）
  const exporting = ref(false);
  const exportText = ref('');                    // 空串 = 还没导出
  const exportNote = ref('');                    // 导出结果说明（体积、各域行数）
  const showExportText = ref(false);             // 剪贴板不可用 / 超出粘贴上限时展开，让用户手动全选复制

  // —— 导入（另一台设备 → 本机） ——
  const importInput = ref('');
  const strategy = ref<ImportStrategy>('fill');  // 默认补缺（需求 §5.3）
  const overwriteDomains = ref<string[]>([...DEFAULT_OVERWRITE_DOMAINS]);
  const planning = ref(false);
  const applying = ref(false);
  const preview = ref<ConfigImportPlan | null>(null);
  const applyResult = ref<ConfigApplyResult | null>(null);
  /** 「包来自更新的版本」的二次确认（需求 §5.1） */
  const acknowledged = ref(false);

  const sync = createConfigSync();
  /** PWA 构建恒为全屏，没有弹窗形态；扩展构建里是编译期常量 false */
  const IS_PWA = import.meta.env.MODE === 'pwa';
  const writeCount = computed(() => (preview.value ? configWriteCount(preview.value) : 0));
  const canConfirm = computed(() => !!preview.value && writeCount.value > 0 && (!preview.value.fromNewerApp || acknowledged.value));

  async function runExport(): Promise<ConfigExportResult | null> {
    exporting.value = true;
    try {
      const r = await sync.exportConfig({ domains: exportDomains.value, includeCredentials: includeCredentials.value });
      exportText.value = r.text;
      const parts = CONFIG_DOMAIN_IDS
        .filter((id) => r.counts[id] !== undefined)
        .map((id) => `${configDomainLabel(id)} ${r.counts[id]}`);
      exportNote.value = `${Math.ceil(r.bytes / 1024)} KB · ${parts.join(' / ')}`;
      return r;
    } catch (e) {
      toast('导出失败：' + (e as Error).message, 'error', 5000);
      return null;
    } finally {
      exporting.value = false;
    }
  }

  /** 导出并复制：写剪贴板。不自动复制，必须用户点这个按钮（需求 §6）；不可用时展开文本框让用户手动复制（§7） */
  async function exportCopy(): Promise<void> {
    const r = await runExport();
    if (!r) return;
    showExportText.value = false;
    if (r.tooBigForPaste) {
      showExportText.value = true;
      toast(`配置较大（${Math.ceil(r.bytes / 1024)} KB），超出粘贴通道上限：请改用「下载配置文件」`, 'warning', 6000);
      return;
    }
    if (await sync.copyText(r.text)) {
      toast('配置已复制：发给自己（如微信「文件传输助手」），到另一台设备的设置页粘贴导入', 'success', 6000);
    } else {
      showExportText.value = true;
      toast('无法自动复制：请在下方文本框里全选复制', 'warning', 6000);
    }
  }

  /** 下载配置文件：每次重新导出，保证文件就是此刻本机的配置。
   *  扩展弹窗里不直接下载：chrome.downloads 的下载 UI 会抢焦点顶掉弹窗（备份模块踩过，那边是转发后台处理的），
   *  这里不另开消息通道，直接提示改走全屏页或粘贴通道。 */
  async function exportFile(): Promise<void> {
    if (IS_PWA !== true && !document.body.classList.contains('is-full')) {
      toast('弹窗里下载会被浏览器的下载提示打断：请先点顶栏「⛶ 全屏」再下载，或改用「导出并复制」', 'warning', 6000);
      return;
    }
    const r = await runExport();
    if (!r) return;
    try {
      await sync.saveFile(r.json);
      toast(`配置文件已下载（${exportNote.value}）`, 'success', 5000);
    } catch (e) {
      toast('下载失败：' + (e as Error).message, 'error', 5000);
    }
  }

  async function parse(text: string, file?: Blob): Promise<void> {
    planning.value = true;
    try {
      const options = { strategy: strategy.value, selectedDomains: overwriteDomains.value };
      preview.value = file ? await sync.planImportFile(file, options) : await sync.planImport(text, options);
      applyResult.value = null;
      acknowledged.value = false;
    } catch (e) {
      preview.value = null;
      toast(e instanceof ConfigTextError ? e.message : '读取配置失败：' + (e as Error).message, 'error', 6000);
    } finally {
      planning.value = false;
    }
  }

  /** 选文件导入时留底：输入框里只回显文件名，再点「预览」仍然读这个文件，而不是把文件名当成配置文本去解析 */
  const importFile = ref<File | null>(null);
  const fileLabel = (file: File): string => `（来自文件：${file.name}）`;

  async function parseInput(): Promise<void> {
    const file = importFile.value;
    if (file && importInput.value === fileLabel(file)) return parseFileEntry(file);
    importFile.value = null;                    // 用户改动了输入框：按文本处理
    return parse(importInput.value);
  }

  /** 选文件导入：内容直接从文件读，不进输入框 */
  function parseFile(file: File): Promise<void> {
    importFile.value = file;
    importInput.value = fileLabel(file);
    return parseFileEntry(file);
  }

  function parseFileEntry(file: File): Promise<void> {
    return parse('', file);
  }

  async function confirm(): Promise<void> {
    if (!preview.value || !canConfirm.value) return;
    applying.value = true;
    try {
      const r = await sync.apply(preview.value);
      applyResult.value = r;
      if (r.reloadNeeded) toast(`已写入 ${r.written} 项`, r.failed.length ? 'warning' : 'success', 4000);
      else toast('没有需要写入的内容', 'info');
    } catch (e) {
      toast('导入失败：' + (e as Error).message, 'error', 6000);
    } finally {
      applying.value = false;
    }
  }

  function closePreview(): void {
    preview.value = null;
    acknowledged.value = false;
  }

  /** 结果弹窗关闭时才重载，让用户先看完结果；直接关掉弹窗同样会重载（需求 §5.5） */
  function closeResult(): void {
    const r = applyResult.value;
    applyResult.value = null;
    preview.value = null;
    importInput.value = '';                      // 配置文本含凭据，用完即清
    importFile.value = null;
    if (r?.reloadNeeded) location.reload();
  }

  return {
    exportDomains, includeCredentials, exporting, exportText, exportNote, showExportText,
    importInput, strategy, overwriteDomains, planning, applying, preview, applyResult, acknowledged,
    writeCount, canConfirm,
    exportCopy, exportFile, parseInput, parseFile, confirm, closePreview, closeResult,
  };
});
