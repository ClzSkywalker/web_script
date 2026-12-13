<template>
  <div class="page-section card">
    <div class="panel-title">配置同步（电脑 ↔ 手机）</div>
    <div class="dim" style="font-size:12px;margin-bottom:8px;line-height:1.8">
      把本机的<b>偏好与阈值、API key 等凭据、监视目标、经济收益配置</b>打成一个包，搬到另一台设备的「Torn 工作台」（电脑扩展或手机 PWA 都行）。
      只搬配置，不搬经营数据（那些走「备份与恢复」）。<br>
      <b class="c-yellow">包内含 API key（明文）：请只通过你自己的设备或私聊传输，勿发群聊、勿贴公开处。</b>
    </div>

    <!-- 导出：这台设备 → 另一台（需求 §4.2 粘贴 / §4.3 文件） -->
    <div class="cfg-sub">导出（这台设备 → 另一台）</div>
    <div class="cfg-checks">
      <label v-for="id in CONFIG_DOMAIN_IDS" :key="id" class="cfg-check">
        <input v-model="cs.exportDomains" type="checkbox" :value="id"> {{ configDomainLabel(id) }}
      </label>
      <label class="cfg-check">
        <input v-model="cs.includeCredentials" type="checkbox"> 含 API key / FF key / 飞花 token / WebDAV 配置
      </label>
    </div>
    <div class="form-row" style="gap:8px;flex-wrap:wrap">
      <button class="btn btn-pri" :disabled="cs.exporting || !cs.exportDomains.length" @click="cs.exportCopy()">导出并复制</button>
      <button class="btn" :disabled="cs.exporting || !cs.exportDomains.length" @click="cs.exportFile()">下载配置文件</button>
      <span v-if="cs.exportNote" class="dim" style="font-size:12px">{{ cs.exportNote }}</span>
    </div>
    <textarea v-if="cs.showExportText" class="cfg-text" :value="cs.exportText" rows="4" readonly spellcheck="false" @focus="selectAll" />

    <!-- 导入：另一台设备 → 这台设备 -->
    <div class="cfg-sub">导入（另一台设备 → 这台设备）</div>
    <textarea v-model="cs.importInput" class="cfg-text" rows="4" spellcheck="false" autocomplete="off"
      placeholder="把另一台设备点「导出并复制」得到的文本粘到这里（TCMCFG1.… 开头）" />
    <div class="form-row" style="gap:8px;flex-wrap:wrap">
      <button class="btn btn-pri" :disabled="cs.planning || !cs.importInput.trim()" @click="cs.parseInput()">预览</button>
      <button class="btn" :disabled="cs.planning" @click="fileInput?.click()">改为选择配置文件</button>
      <input ref="fileInput" type="file" accept=".json,application/json" style="display:none" @change="onPick">
    </div>
    <div class="cfg-checks">
      <label class="cfg-check"><input v-model="cs.strategy" type="radio" value="fill"> 补缺（推荐：只补本机没有的，已有的不动）</label>
      <label class="cfg-check"><input v-model="cs.strategy" type="radio" value="overwrite"> 覆盖（以包为准，按下面勾选的域回滚）</label>
    </div>
    <div v-if="cs.strategy === 'overwrite'" class="cfg-checks">
      <span class="dim">覆盖哪些：</span>
      <label v-for="id in CONFIG_DOMAIN_IDS" :key="id" class="cfg-check">
        <input v-model="cs.overwriteDomains" type="checkbox" :value="id"> {{ configDomainLabel(id) }}
      </label>
    </div>

    <!-- 预览（需求 §5.4）：写入范围、按域计数、凭据、覆盖模式的逐键差异 -->
    <AppModal :open="cs.preview !== null" width="620px" @close="cs.closePreview()">
      <template v-if="cs.preview">
        <div class="panel-title">导入预览</div>
        <div v-for="(notice, i) in cs.preview.notices" :key="i" class="banner warn">{{ notice }}</div>
        <div class="dim" style="font-size:12px">
          来自{{ cs.preview.exportedBy === 'extension' ? '电脑扩展' : '手机 PWA' }}（v{{ cs.preview.appVersion || 'dev' }}）· 导出于 {{ fmtDateTimeAuto(cs.preview.createdAt) }}
        </div>
        <div style="margin:8px 0;font-size:13px">
          将写入 {{ cs.preview.total.applied }} 项
          <template v-if="cs.strategy === 'overwrite'"> · 覆盖 {{ cs.preview.total.overwritten }} 项</template>
          · 跳过 {{ cs.preview.total.skipped }} 项（本机已有或相同）
          <template v-if="cs.preview.total.unknown"> · 无法识别 {{ cs.preview.total.unknown }} 项</template>
        </div>
        <div class="dim" style="font-size:12px">按域：{{ domainSummary }}</div>
        <div class="dim" style="font-size:12px">凭据：{{ describeCredentials(cs.preview.credentials) }}</div>
        <div v-if="cs.strategy === 'overwrite' && cs.writeCount > 0" class="banner warn" style="margin-top:8px">
          覆盖后本机原有的值会被包里的值替换，<b>当前版本无法撤销</b>（「撤销上次覆盖」在后续版本）。请先核对下面的逐键差异；不确定就改用「补缺」。
        </div>
        <template v-if="cs.strategy === 'overwrite' && hasChanges">
          <div class="cfg-sub">逐键差异（旧值 → 新值）</div>
          <div class="cfg-changes">
            <template v-for="d in cs.preview.domains" :key="d.domain">
              <div v-for="c in d.changes" :key="c.key" class="cfg-change">
                <span class="cfg-key">{{ d.label }} / {{ c.key }}</span>
                <span class="c-green">{{ c.kind === 'add' ? '新增' : '变更' }}</span>
                <span v-if="c.secret" class="c-yellow">凭据将写入（不显示值）</span>
                <template v-else>
                  <span class="cfg-val">{{ c.before }}</span><span class="dim"> → </span><span class="cfg-val">{{ c.after }}</span>
                </template>
                <span v-if="c.fields.length" class="dim">（{{ c.fields.join('、') }}）</span>
              </div>
            </template>
          </div>
        </template>
        <label v-if="cs.preview.fromNewerApp" class="cfg-check" style="margin-top:10px">
          <input v-model="cs.acknowledged" type="checkbox"> 我知道这个包来自更新的版本，可能出现本机不认识的键，继续导入
        </label>
        <div v-if="cs.writeCount === 0" class="banner info" style="margin-top:10px">没有需要写入的内容：本机已经有了，或者包里是空的。</div>
        <div class="form-row" style="justify-content:flex-end;margin-top:12px">
          <button class="btn" @click="cs.closePreview()">取消</button>
          <button :class="cs.strategy === 'overwrite' ? 'btn btn-danger' : 'btn btn-pri'" :disabled="cs.applying || !cs.canConfirm" @click="cs.confirm()">
            {{ cs.applying ? '导入中…' : (cs.strategy === 'overwrite' ? `确认覆盖（${cs.writeCount} 项）` : `确认导入（${cs.writeCount} 项）`) }}
          </button>
        </div>
      </template>
    </AppModal>

    <!-- 结果（需求 §5.4 结果态 / §5.5 写入后重载） -->
    <AppModal :open="cs.applyResult !== null" width="560px" @close="cs.closeResult()">
      <template v-if="cs.applyResult">
        <div class="panel-title">导入完成</div>
        <div style="font-size:13px">已写入 {{ cs.applyResult.written }} 项</div>
        <div v-if="cs.applyResult.credentials.length" class="dim" style="font-size:12px;margin-top:4px">
          凭据已生效：{{ cs.applyResult.credentials.map((name) => CONFIG_CRED_LABELS[name]).join('、') }}
        </div>
        <div v-if="cs.applyResult.webdav" class="dim" style="font-size:12px;margin-top:4px">
          WebDAV 云备份配置已写入：浏览器授权不随配置走，首次使用前请到「WebDAV 云备份」点一次「保存并测试」。
        </div>
        <div v-if="cs.applyResult.failed.length" class="banner error" style="margin-top:8px">
          <div v-for="f in cs.applyResult.failed" :key="f.domain">{{ configDomainLabel(f.domain) }}：{{ f.error }}</div>
        </div>
        <div v-if="cs.applyResult.reloadNeeded" class="dim" style="font-size:12px;margin-top:8px">点下面的按钮重新加载页面，所有页面才会用上新配置。</div>
        <div class="form-row" style="justify-content:flex-end;margin-top:12px">
          <button class="btn btn-pri" @click="cs.closeResult()">{{ cs.applyResult.reloadNeeded ? '重新加载页面' : '关闭' }}</button>
        </div>
      </template>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 配置同步面板（需求 docs/common/配置同步-需求文档.md §3 / §4.2 / §4.3 / §5.4 / §6）：粘贴与文件两条通道（P0）。
// 规则在 lib/core/configSync/model.ts，跨域编排（凭据镜像与写回）在 lib/app/configSync.ts，本文件只做接线。
import { computed, ref } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { useConfigSyncStore } from '../../lib/stores/configSync';
import {
  CONFIG_CRED_LABELS, CONFIG_DOMAIN_IDS, configDomainLabel, describeCredentials,
} from '../../lib/core/configSync/model';
import { fmtDateTimeAuto } from '../../lib/utils/format';

const cs = useConfigSyncStore();
const fileInput = ref<HTMLInputElement | null>(null);

const domainSummary = computed(() => {
  const plan = cs.preview;
  if (!plan) return '';
  const parts = plan.domains
    .filter((d) => d.status === 'ok')
    .map((d) => `${d.label} ${d.applied + d.overwritten}`);
  for (const d of plan.domains) {
    if (d.status === 'unknown') parts.push(`${d.domain} 无法识别`);
    else if (d.status === 'newer') parts.push(`${d.label} 版本较新`);
    else if (d.status === 'not-selected') parts.push(`${d.label} 未勾选`);
  }
  return parts.join(' / ');
});
const hasChanges = computed(() => !!cs.preview && cs.preview.domains.some((d) => d.changes.length > 0));

function onPick(e: Event): void {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';                             // 允许重选同一个文件
  if (file) void cs.parseFile(file);
}

function selectAll(e: FocusEvent): void {
  (e.target as HTMLTextAreaElement).select();   // 导出文本框点一下就全选，方便手动复制
}
</script>

<style scoped>
.cfg-sub { font-size: 12px; font-weight: 700; color: var(--c-blue); margin: 12px 0 6px; }
.cfg-checks { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; font-size: 12px; margin-bottom: 6px; }
.cfg-check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.cfg-text { width: 100%; box-sizing: border-box; background: #10131a; color: var(--c-text); border: 1px solid #3d444d; border-radius: 6px; padding: 8px;
  font-family: Consolas, monospace; font-size: 11px; margin: 6px 0; resize: vertical; }
.cfg-text:focus { outline: none; border-color: var(--c-accent); }
.cfg-changes { max-height: var(--list-max-h-sm); overflow: auto; border: 1px solid var(--c-border); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.cfg-change { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; padding: 3px 0; border-bottom: 1px solid var(--c-border); }
.cfg-key { color: var(--c-blue); min-width: 160px; word-break: break-all; }
.cfg-val { word-break: break-all; }
</style>
