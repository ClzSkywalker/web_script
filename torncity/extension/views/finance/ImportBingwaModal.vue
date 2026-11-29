<template>
  <AppModal :open="open" width="680px" @close="close">
    <div class="panel-title">导入冰蛙宝鉴历史</div>
    <div class="dim" style="font-size:12px;line-height:1.7">
      冰蛙宝鉴在 torn.com 页面本地保存最近 31 天的每日经营记录（字段与本页 11 列一致）。导入步骤：
      <ol style="margin:6px 0 0;padding-left:18px">
        <li>打开 torn.com 任意页面 → 按 F12 打开控制台（Console）</li>
        <li>粘贴执行：<code class="imp-code">copy(localStorage.getItem('company-history-items'))</code><br />
          <span class="dim">（内容已复制进剪贴板；若提示 copy 不可用，先执行
          <code class="imp-code">console.log(localStorage.getItem('company-history-items'))</code> 再手动复制输出）</span></li>
        <li>回到本窗口，粘贴到下方输入框 → 校验并导入</li>
      </ol>
    </div>
    <textarea v-model="text" class="imp-textarea" rows="7" spellcheck="false"
      placeholder='{"2026-11-27": {"Date": "2026-11-27", "Income": 54426350, "Wages": 19660000, ...}}'></textarea>
    <label class="chk dim" style="display:block;margin-top:8px;font-size:12px">
      <input v-model="overwrite" type="checkbox" />
      覆盖已有记录（默认仅填充缺失日期、保留扩展采集值；重新导入修正历史数据时勾选）
    </label>
    <div v-if="result" class="banner" :class="result.imported || result.overwritten ? 'info' : 'warn'" style="margin-top:8px">
      新增 {{ result.imported }} 天 · 覆盖 {{ result.overwritten }} 天 · 跳过冲突 {{ result.skipped }} 天
      <template v-if="result.invalid"> · 无法识别 {{ result.invalid }} 项<span v-if="result.invalidDates.length">（{{ result.invalidDates.join('、') }}…）</span></template>
    </div>
    <div class="form-row" style="justify-content:flex-end;margin-top:10px">
      <button class="btn" @click="close">关闭</button>
      <button class="btn btn-pri" :disabled="importing || !text.trim()" @click="doImport">
        {{ importing ? '导入中…' : '校验并导入' }}
      </button>
    </div>
    <div class="dim" style="font-size:11px;margin-top:6px">
      仅本地处理：内容只写入本扩展 IndexedDB，不发送到任何服务器。冲突策略：默认保留扩展记录，勾选覆盖时以冰蛙数据为准（需求 §5.1）。
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 冰蛙历史导入弹窗（需求 §5.1）：用户在 torn.com 控制台自行导出 JSON → 粘贴 → 校验合并。
// 扩展不读取 torn.com 页面、不读取 Tampermonkey 存储（合规 §0：纯用户手动操作）。
import { ref } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { toast } from '../../components/toast';
import { useFinanceStore } from '../../lib/stores/finance';
import type { BingwaImportResult } from '../../lib/finance/bingwa';

// open 只由模板消费（AppModal :open），script 内无需显式引用
defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [v: boolean]; imported: [] }>();

const finance = useFinanceStore();
const text = ref('');
const importing = ref(false);
const overwrite = ref(false);
const result = ref<BingwaImportResult | null>(null);

function close() {
  emit('update:open', false);
}

async function doImport() {
  importing.value = true;
  try {
    const r = await finance.importBingwaHistory(text.value, overwrite.value);
    result.value = r;
    if (r.imported || r.overwritten) {
      toast(`冰蛙历史导入成功：新增 ${r.imported} 天${r.overwritten ? `，覆盖 ${r.overwritten} 天` : ''}${r.skipped ? `，跳过冲突 ${r.skipped} 天` : ''}`, 'success');
      emit('imported');
    } else {
      toast('没有导入任何记录：' + (r.skipped ? '全部与已有记录冲突（可勾选覆盖）' : '内容无法识别'), 'warning', 4500);
    }
  } catch (e) {
    toast('导入失败：' + (e as Error).message, 'error', 5000);
  } finally {
    importing.value = false;
  }
}
</script>

<style scoped>
.imp-code { background: #10131a; border: 1px solid #2a2f36; border-radius: 4px; padding: 1px 6px; font-family: Consolas, monospace; font-size: 11px; color: #9fd0ff; }
.imp-textarea { width: 100%; background: #10131a; color: var(--c-text); border: 1px solid #3d444d; border-radius: 6px; padding: 8px; font-family: Consolas, monospace; font-size: 11px; margin-top: 8px; resize: vertical; }
</style>
