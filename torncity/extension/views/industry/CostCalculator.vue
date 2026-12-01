<template>
  <div class="ind-card">
    <h4>
      置办成本
      <span class="chip est">估算</span>
      <span class="dim" style="font-weight: 400">启动成本取自官方静态资料，与 tornstats 同名同值</span>
      <span style="flex:1"></span>
      <button class="btn" @click="open = !open">{{ open ? '收起计算器' : '展开计算器' }}</button>
    </h4>

    <div class="cost-blocks">
      <div>
        <div class="k">裸开（启动成本）</div>
        <div class="v">{{ fmtMoney(type.cost) }}</div>
        <div class="dim" style="font-size:11px">默认规模 {{ type.employees }} 人 · 无升级</div>
      </div>
      <div>
        <div class="k">配置升满</div>
        <div class="v">{{ fmtMoney(fullCost(type.cost)) }}</div>
        <div class="dim" style="font-size:11px">规模 250% + Colossal + Huge 仓库（不含股票）</div>
      </div>
      <div>
        <div class="k">含股票加成 <span class="chip est">浮动</span></div>
        <div class="v dim">{{ fmtMoney(fullCost(type.cost) + allStocks) }}</div>
        <div class="dim" style="font-size:11px">{{ pricesLabel }}</div>
      </div>
      <div></div>
    </div>

    <div v-if="open" style="border-top:1px solid #262b31;margin-top:8px;padding-top:8px">
      <div class="calc-row">
        <span class="lbl">规模</span>
        <span class="seg">
          <button v-for="(label, i) in SIZE_LABELS" :key="i" :class="{ on: cfg.size === i }"
            :disabled="needEdu('size', i)" :title="needEdu('size', i) ? '需完成 BUS3130' : ''"
            @click="emit('patch', { size: i })">
            {{ label }}<span class="fee">{{ i === 0 ? '含' : `${tierEmployees(type.employees, i)}人 · ${fmtMoney(tierCost(type.cost, 'size', i))}` }}</span>
          </button>
        </span>
      </div>
      <div class="calc-row">
        <span class="lbl">休息室</span>
        <span class="seg">
          <button v-for="(label, i) in STAFF_LABELS" :key="i" :class="{ on: cfg.staff === i }"
            :disabled="needEdu('staff', i)" :title="needEdu('staff', i) ? '需完成 BUS3130' : ''"
            @click="emit('patch', { staff: i })">
            {{ label }}<span class="fee">{{ i === 0 ? '含' : fmtMoney(tierCost(type.cost, 'staff', i)) }}</span>
          </button>
        </span>
      </div>
      <div class="calc-row">
        <span class="lbl">仓库</span>
        <span class="seg">
          <button v-for="(label, i) in WH_LABELS" :key="i" :class="{ on: cfg.wh === i }"
            :disabled="needEdu('wh', i)" @click="emit('patch', { wh: i })">
            {{ label }}<span class="fee">{{ i === 0 ? '含' : fmtMoney(tierCost(type.cost, 'wh', i)) }}</span>
          </button>
        </span>
      </div>
      <div class="calc-row">
        <span class="lbl">股票</span>
        <label v-for="k in STOCK_KEYS" :key="k" style="display:flex;align-items:center;gap:5px;font-size:11.5px">
          <input type="checkbox" :checked="cfg[k]" @change="emit('patch', { [k]: !cfg[k] } as Partial<CostConfig>)">
          {{ k.toUpperCase() }}
          <span class="dim">{{ priceText(k) }}</span>
        </label>
        <label style="margin-left:auto;display:flex;align-items:center;gap:5px;font-size:11.5px">
          <input type="checkbox" :checked="cfg.eduDone" @change="emit('patch', { eduDone: !cfg.eduDone })">
          已完成 BUS3130
        </label>
      </div>

      <div style="display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap;margin-top:8px">
        <div>
          <div class="dim" style="font-size:11px">当前配置合计</div>
          <div class="v" style="font-size:20px;font-weight:700">{{ fmtMoney(breakdown.total) }}</div>
        </div>
        <div style="flex:1;min-width:200px">
          <div class="share">
            <i v-for="p in parts" :key="p.label" :style="{ width: `${(p.value / breakdown.total) * 100}%`, background: p.color }"></i>
          </div>
          <div class="legend">
            <span v-for="p in parts" :key="p.label">
              <i :style="{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '2px', background: p.color, marginRight: '4px' }"></i>
              {{ p.label }} <b>{{ fmtMoney(p.value) }}</b>
            </span>
          </div>
        </div>
      </div>
      <div class="dim" style="font-size:11px;margin-top:6px">
        按 wiki 规则卖回系统约返 <b style="color:var(--c-text)">{{ fmtMoney((breakdown.base + breakdown.size + breakdown.staff + breakdown.wh) * 0.75) }}</b>
        （75% 投入，另加 5% 终身营收）· 未含运营资金（首周工资 / 广告 / 库存）
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { fmtMoney } from '../../lib/utils/format';
import {
  EDU_GATED, STOCK_SHARES, costBreakdown, fullCost, tierCost, tierEmployees,
  type CostConfig, type IndustryType, type StockPrices,
} from '../../lib/industry';

const props = defineProps<{ type: IndustryType; cfg: CostConfig; prices: StockPrices | null }>();
const emit = defineEmits<{ patch: [Partial<CostConfig>] }>();

const open = ref(false);
const SIZE_LABELS = ['Startup', '125%', '150%', '175%', '200%', '225%', '250%'];
const STAFF_LABELS = ['无', 'Small', 'Standard', 'Large', 'Very large', 'Huge', 'Colossal'];
const WH_LABELS = ['Small', 'Standard', 'Large', 'Huge', 'Warehouse', 'Large WH', 'Huge WH'];
const STOCK_KEYS = ['tgp', 'tcp', 'sys'] as const;

const breakdown = computed(() => costBreakdown(props.cfg, props.type.cost, props.prices));

const allStocks = computed(() => {
  const p = props.prices;
  if (!p) return 0;
  return (p.TGP ? STOCK_SHARES.TGP * p.TGP : 0) + (p.TCP ? STOCK_SHARES.TCP * p.TCP : 0) + (p.SYS ? STOCK_SHARES.SYS * p.SYS : 0);
});

const pricesLabel = computed(() => {
  const p = props.prices;
  if (!p || (!p.TGP && !p.TCP && !p.SYS)) return '股价未取到（点击刷新）';
  const d = new Date(p.ts);
  return `股价截至 ${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
});

const parts = computed(() => [
  { label: '启动', value: breakdown.value.base, color: '#e94560' },
  { label: '规模', value: breakdown.value.size, color: '#38bdf8' },
  { label: '休息室', value: breakdown.value.staff, color: '#c084fc' },
  { label: '仓库', value: breakdown.value.wh, color: '#4ade80' },
  { label: '股票', value: breakdown.value.stocks, color: '#facc15' },
]);

function needEdu(track: 'size' | 'staff' | 'wh', idx: number): boolean {
  return !props.cfg.eduDone && EDU_GATED[track].includes(idx);
}

function priceText(k: 'tgp' | 'tcp' | 'sys'): string {
  const p = props.prices;
  const price = p ? p[k.toUpperCase() as 'TGP' | 'TCP' | 'SYS'] : null;
  if (!price) return '—';
  const shares = STOCK_SHARES[k.toUpperCase() as 'TGP' | 'TCP' | 'SYS'];
  return fmtMoney(shares * price);
}
</script>
