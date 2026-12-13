<template>
  <div class="page-shell">
    <div class="page-head">
      <div>
        <div class="panel-title" style="font-size:15px;margin:0">按公司 ID 查询</div>
        <div class="dim" style="font-size:11.5px">输入 torn.com 公司页地址里的 ID；只读官方 v2 接口，不做任何游戏内操作</div>
      </div>
    </div>

    <div class="ind-card">
      <form class="lookup-form" @submit.prevent="submit">
        <input v-model.trim="raw" class="in" inputmode="numeric" autocomplete="off"
          placeholder="例如 128398" :aria-invalid="!!hint" @input="hint = ''">
        <button class="btn btn-pri" type="submit" :disabled="!raw">查看公司 →</button>
        <span v-if="hint" class="c-yellow">{{ hint }}</span>
      </form>
      <div class="dim" style="font-size:11px;margin-top:6px">
        ID 取自 <code>https://www.torn.com/joblist.php#/p=corpinfo&amp;ID=128398</code> 的 <code>ID=</code> 后面那串数字。
      </div>

      <div v-if="recent.length" style="margin-top:14px">
        <div class="cd-comp-t" style="display:flex;align-items:center;gap:8px">
          最近查询
          <button class="btn" style="margin-left:auto;padding:1px 7px;font-size:11px" @click="clearRecent">清空</button>
        </div>
        <div class="cd-fbar">
          <button v-for="r in recent" :key="r.id" class="cd-fchip" @click="open(r.id)">
            {{ r.name || `#${r.id}` }}
          </button>
        </div>
        <div class="dim" style="font-size:11px">仅存本机浏览器，不进备份、不上传。</div>
      </div>
    </div>

    <div class="ind-card">
      <h4>能看到什么</h4>
      <div class="dim" style="font-size:12px;line-height:1.8">
        · <b>他司</b>：公开档案（星级 / 类型 / 收入 / 客户 / 在职 / 总监）+ 员工名单骨架（岗位 / 入职天数 / 最后动作 / 状态）；每人属性总量需点「补全 WS」，逐人 1 次请求、可中断。<br>
        · <b>我司</b>：同一端点自动返回 Extended / Full（资金 / 三指标 / 分项 / 效能 / 工资），冷启动 2 次请求，页面不做操作入口。<br>
        · <b>拿不到</b>：他司资金 / 三指标、员工工资 / 三项分项 / 效能分量 —— 官方不提供，不是权限问题。<br>
        · 公司资料缓存 6 小时，名单与 WS 复用排班调研的 7 天缓存；「与我司编制差异」只在同行业时显示。
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { findIndustryCompany } from '../../lib/industry';

interface Recent { id: number; name: string }
const KEY = 'companyDetail.recentIds';
const router = useRouter();
const raw = ref('');
const hint = ref('');
const recent = ref<Recent[]>([]);

function loadRecent(): void {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) || '[]');
    recent.value = (Array.isArray(ids) ? ids : [])
      .filter((x): x is number => Number.isInteger(x) && x > 0).slice(0, 8)
      .map((id) => ({ id, name: '' }));
  } catch { recent.value = []; }
  // 名字只查本地名录，0 请求；没有快照就显示 #id
  void Promise.all(recent.value.map(async (r) => {
    const hit = await findIndustryCompany(r.id).catch(() => null);
    if (hit?.name) r.name = hit.name;
  }));
}

function remember(id: number): void {
  const ids = [id, ...recent.value.map((r) => r.id).filter((x) => x !== id)].slice(0, 8);
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* 无痕模式等场景忽略 */ }
  recent.value = ids.map((x) => ({ id: x, name: recent.value.find((r) => r.id === x)?.name || '' }));
}

function open(id: number): void { remember(id); void router.push(`/company/${id}`); }

function submit(): void {
  const id = Number(raw.value);
  if (!Number.isInteger(id) || id <= 0) { hint.value = '请输入正整数公司 ID'; return; }
  open(id);
}

function clearRecent(): void {
  try { localStorage.removeItem(KEY); } catch { /* 忽略 */ }
  recent.value = [];
}

onMounted(loadRecent);
</script>
