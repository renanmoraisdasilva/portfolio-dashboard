<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import Chart from 'chart.js/auto';
import type { ChartConfiguration } from 'chart.js';
import { formatMoney, type AssetClass } from '@portfolio-dashboard/shared';
import { useDashboardStore } from '../../stores/dashboard';
import { CLASS_ORDER, assetClassFor } from './assetColors';
import { allocationSliceLabels } from './allocationSliceLabels';

/**
 * The allocation doughnut: one slice per holding, grouped by asset class, with a
 * quiet legend under it. Amounts appear on demand — hover a slice or a legend row
 * and the centre shows that holding's share and value; otherwise it shows the total.
 */
const store = useDashboardStore();

const NAMES: Record<string, string> = { BRL: 'Reais cash', Dollar: 'Dollar cash' };

const rows = computed(() => {
  const a = store.allocation;
  const order = (cls: AssetClass): number => CLASS_ORDER.indexOf(cls);
  return a.labels
    .map((key, i) => ({
      key,
      label: NAMES[key] ?? key,
      value: a.values[i] ?? 0,
      pct: a.pcts[i] ?? 0,
      color: a.colors[i],
      cls: assetClassFor(key, store.symbolDetails),
    }))
    .filter((r) => r.value > 0)
    .sort((x, y) => order(x.cls) - order(y.cls) || y.value - x.value);
});

function money(usd: number): string {
  if (store.allocCurrency === 'USD') return formatMoney(usd, 'USD', 0);
  return formatMoney(store.brlUsdRate > 0 ? usd / store.brlUsdRate : 0, 'BRL', 0);
}

const hovered = ref(-1);
const centre = computed(() => {
  const r = rows.value[hovered.value];
  if (r) return { big: `${r.pct.toFixed(1)}%`, small: `${r.label} · ${money(r.value)}` };
  const total = rows.value.reduce((s, x) => s + x.value, 0);
  const n = rows.value.length;
  return {
    big: money(total),
    small: `${n} holding${n === 1 ? '' : 's'}${store.allocationShowCash ? '' : ', excl. cash'}`,
  };
});

const el = ref<HTMLCanvasElement | null>(null);
const chart = shallowRef<Chart<'doughnut'> | null>(null);

const config = computed<ChartConfiguration<'doughnut'>>(() => ({
  type: 'doughnut',
  data: {
    labels: rows.value.map((r) => r.label),
    datasets: [
      {
        data: rows.value.map((r) => r.value),
        backgroundColor: rows.value.map((r) => r.color),
        borderColor: '#121a2b',
        hoverBorderColor: '#121a2b',
        borderWidth: 2,
        hoverOffset: 6,
      },
    ],
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '62%',
    animation: false,
    layout: { padding: 6 },
    onHover: (_event, elements) => {
      hovered.value = elements[0]?.index ?? -1;
    },
    plugins: {
      legend: { display: false },
      tooltip: { enabled: false },
      allocationSliceLabels: { short: (label: string) => label.replace(' cash', '') },
    } as never,
  },
  plugins: [allocationSliceLabels],
}));

function render(): void {
  chart.value?.destroy();
  chart.value = el.value ? new Chart(el.value, config.value) : null;
}

onMounted(render);
watch(config, (next) => {
  if (!chart.value) return render();
  chart.value.data = next.data;
  chart.value.update();
});
onBeforeUnmount(() => chart.value?.destroy());

/** Hovering a legend row lights its slice, as hovering the slice lights the row. */
function highlight(index: number): void {
  hovered.value = index;
  if (!chart.value) return;
  chart.value.setActiveElements(index < 0 ? [] : [{ datasetIndex: 0, index }]);
  chart.value.update();
}

/** The legend fills down its two columns, so it reads in the slices' order. */
const legendRows = computed(() => `repeat(${Math.max(1, Math.ceil(rows.value.length / 2))}, auto)`);
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Allocation</h2>
      <div class="db-card-actions">
        <div class="ui-seg" role="group" aria-label="Include cash">
          <button
            type="button"
            :class="{ on: store.allocationShowCash }"
            :aria-pressed="store.allocationShowCash"
            @click="store.setAllocationMode('withCash')"
          >
            With cash
          </button>
          <button
            type="button"
            :class="{ on: !store.allocationShowCash }"
            :aria-pressed="!store.allocationShowCash"
            @click="store.setAllocationMode('investments')"
          >
            Investments
          </button>
        </div>
        <div class="ui-seg" role="group" aria-label="Allocation currency">
          <button
            v-for="c in ['USD', 'BRL'] as const"
            :key="c"
            type="button"
            :class="{ on: store.allocCurrency === c }"
            :aria-pressed="store.allocCurrency === c"
            @click="store.setAllocCurrency(c)"
          >
            {{ c === 'USD' ? 'US$' : 'R$' }}
          </button>
        </div>
      </div>
    </header>
    <div class="db-card-body">
      <div v-if="rows.length === 0" class="ui-empty"><b>No allocation yet</b>Add a trade or some cash to see it here.</div>
      <div v-show="rows.length > 0" class="alloc">
        <div class="alloc-donut">
          <canvas ref="el" role="img" aria-label="Allocation by holding" @mouseleave="highlight(-1)"></canvas>
          <div class="alloc-centre" aria-live="polite">
            <div class="alloc-centre-big">{{ centre.big }}</div>
            <div class="alloc-centre-small">{{ centre.small }}</div>
          </div>
        </div>
        <ul class="alloc-legend" :style="{ gridTemplateRows: legendRows }">
          <li
            v-for="(r, i) in rows"
            :key="r.key"
            class="alloc-row"
            :class="{ hl: hovered === i }"
            @mouseenter="highlight(i)"
            @mouseleave="highlight(-1)"
          >
            <i class="alloc-swatch" :style="{ background: r.color }"></i>
            <span class="alloc-name">{{ r.label }}</span>
            <span class="alloc-pct">{{ r.pct.toFixed(1) }}%</span>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
