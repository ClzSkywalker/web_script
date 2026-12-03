<template>
  <span class="pos-dd">
    <button ref="btnEl" class="btn pos-dd-btn" title="选择岗位：每项展示数值要求与职责" @click.stop="toggle">
      {{ selLabel }} ▾
    </button>
    <Teleport to="body">
      <div v-if="open" ref="panelEl" class="pos-dd-panel" :style="panelStyle">
        <template v-for="it in items" :key="it.key">
          <div v-if="it.sep" class="pos-dd-sep"></div>
          <div v-else :class="['pos-dd-item', { sel: modelValue === it.key }]" @click.stop="onSelect(it)">
            <div class="pos-dd-l1" v-html="it.l1"></div>
            <div v-if="it.l2" class="pos-dd-l2" v-html="it.l2"></div>
            <div v-if="it.l3" class="pos-dd-l3">{{ it.l3 }}</div>
          </div>
        </template>
      </div>
    </Teleport>
  </span>
</template>

<script setup lang="ts">
// 岗位过滤下拉（自定义面板：每岗位一行，展示人数/数值要求/职责，需求 §8.3）
// 旧版手写 portal（appendChild 到 body + fixed 锚定）→ Vue Teleport + 生命周期化 document 监听（修复旧版监听泄漏）
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { esc, kfmt } from '../../lib/utils/format';
import type { CompanyAdapter, PositionDef } from '../../lib/employees';

interface Item {
  key: string;
  sep?: boolean;
  l1?: string;
  l2?: string;
  l3?: string;
}

const props = defineProps<{
  modelValue: string;
  positions: Record<string, PositionDef> | null;
  adapter: CompanyAdapter | null;
  /** 岗位 → 当前在岗人数 */
  counts: Record<string, number>;
  /** 岗位 → 编制目标（可缺省） */
  targets: Record<string, number> | null;
}>();
const emit = defineEmits<{ 'update:modelValue': [v: string] }>();

const open = ref(false);
const btnEl = ref<HTMLButtonElement | null>(null);
const panelEl = ref<HTMLDivElement | null>(null);
const panelStyle = ref<Record<string, string>>({});

const selLabel = computed(() => props.modelValue === 'all' ? '全部岗位'
  : props.modelValue === '__special__' ? '⚑ 特效岗'
  : props.modelValue === '__prod__' ? '生产岗'
  : props.modelValue);

const items = computed<Item[]>(() => {
  const specialNames = Object.values(props.positions || {})
    .filter((p) => !!p.special)
    .map((p) => p.name + (p.special && p.special !== p.name ? `（${p.special}）` : '')).join('、');
  const prodNames = Object.values(props.positions || {})
    .filter((p) => !p.special)
    .map((p) => p.name).join('、');
  const out: Item[] = [
    { key: 'all', l1: '<b>全部岗位</b>', l2: '不做岗位过滤' },
    { key: '__special__', l1: '<span class="flag">⚑</span> <b>特效岗</b>', l2: specialNames ? `自带特效：${esc(specialNames)}` : '' },
    { key: '__prod__', l1: '<b>生产岗</b>', l2: prodNames ? esc(prodNames) : '', l3: '分配算法可全局优化的岗位' },
    { key: '__sep__', sep: true },
  ];
  const list = Object.values(props.positions || {})
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((p) => {
      const t = props.targets?.[p.name];
      const reqBits: string[] = [];
      if (p.req) reqBits.push(`${p.primary} ≥ ${kfmt(p.req)}`);
      if (p.req2) reqBits.push(`${p.secondary} ≥ ${kfmt(p.req2)}`);
      const gainTxt = Object.entries(p.gain || {}).map(([k, v]) => `${k}+${v}`).join('/');
      const l1 = `${p.special ? '<span class="flag">⚑</span> ' : ''}<b>${esc(p.name)}</b>`
        + ` <span class="dim">×${props.counts[p.name] || 0}${t != null ? '/' + t : ''}</span>`
        + (p.special && p.special !== p.name ? ` <span class="badge b-purple" style="font-size:10px;padding:0 4px">${esc(p.special)}</span>` : '');
      const l2 = `${reqBits.join(' · ')}${gainTxt ? `　训练增益 ${gainTxt}` : ''}`;
      return { key: p.name, l1, l2, l3: props.adapter?.positionNotes?.[p.name] || '' };
    });
  if (!props.positions) out.push({ key: '__loading__', l1: '<span class="dim">岗位定义加载中…</span>' });
  return [...out, ...list];
});

function toggle() {
  open.value = !open.value;
  if (open.value) positionPanel();
}

function positionPanel() {
  void nextTick(() => {
    const btn = btnEl.value, panel = panelEl.value;
    if (!btn || !panel) return;
    const r = btn.getBoundingClientRect();
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    let top = r.bottom + 4;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
    panelStyle.value = { left: `${left}px`, top: `${top}px` };
  });
}

function onSelect(it: Item) {
  if (it.sep || it.key.startsWith('__loading')) return;
  emit('update:modelValue', it.key);
  open.value = false;
}

// 面板外点击 / 滚动 / 缩放关闭（原生下拉行为；监听随组件生命周期卸载）
const onDocClick = (e: MouseEvent) => {
  const t = e.target as HTMLElement;
  if (!t.closest('.pos-dd') && !t.closest('.pos-dd-panel')) open.value = false;
};
const onClose = () => { open.value = false; };

watch(open, (v) => {
  if (v) {
    document.addEventListener('click', onDocClick);
    document.querySelector('.content')?.addEventListener('scroll', onClose, { passive: true });
    window.addEventListener('resize', onClose);
  } else {
    document.removeEventListener('click', onDocClick);
    document.querySelector('.content')?.removeEventListener('scroll', onClose);
    window.removeEventListener('resize', onClose);
  }
});
onBeforeUnmount(() => onClose());
</script>

<style scoped>
/* 岗位下拉样式（自旧 css/style.css pos-dd 组迁入；面板 Teleport 到 body + fixed 定位） */
.pos-dd { position: relative; display: inline-block; }
.pos-dd-btn { min-width: 96px; text-align: left; }
.pos-dd-panel { position: fixed; z-index: var(--z-dd); width: 420px; max-width: 90vw;
  max-height: 62vh; overflow-y: auto; background: var(--c-card); border: 1px solid var(--c-border);
  border-radius: 8px; padding: 6px; box-shadow: 0 8px 24px #000b; }
.pos-dd-item { padding: 6px 9px; border-radius: 6px; cursor: pointer; }
.pos-dd-item:hover { background: #23272e; }
.pos-dd-item.sel { background: #23272e; outline: 1px solid var(--c-accent); }
.pos-dd-l1 { font-size: 12px; color: #fff; }
.pos-dd-l2 { font-size: 11px; color: var(--c-dim); margin-top: 2px; }
.pos-dd-l3 { font-size: 11px; color: var(--c-dim); margin-top: 1px; opacity: .85; }
.pos-dd-sep { height: 1px; background: var(--c-border); margin: 5px 3px; }
</style>
