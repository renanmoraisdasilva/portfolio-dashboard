<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Chart, ChartConfiguration, TooltipModel } from 'chart.js';
import { formatMoney } from '@portfolio-dashboard/shared';
import ChartCanvas from '../ChartCanvas.vue';
import { useDashboardStore } from '../../stores/dashboard';
import { marketSourcePlugin, type MarketSourceLabelOptions } from './marketSourcePlugin';
import { renderSourceTooltip } from './marketSourceTooltip';
import { compactMoney, fitValueAxis } from './marketSourceAxis';

/**
 * Market P/L by source (FU-1), one bar per source: the solid part is realized (sold,
 * or interest received), the outlined part is open (still held). Gains extend one
 * way from zero and losses the other, so a sale's profit and a fall in what is still
 * held show side by side; the ◆ and the number at the end are the net. Interest is
 * always realized, and sits after a line. The bars add up to the Market P/L card.
 *
 * On a wide screen the bars are rows. On a phone they are columns in a strip that
 * scrolls sideways, with the value axis pinned to the left edge.
 */
const store = useDashboardStore();

const REALIZED = '#3987e5';
const OPEN_FILL = 'rgba(57, 135, 229, 0.16)';
/** The card's background: a border in this colour reads as a gap between two segments. */
const CARD_BG = '#121a2b';
const ROW_PX = 38;
/** Width of one column on a phone. About five fit on screen; the rest are a swipe away. */
const COLUMN_PX = 58;
const NARROW_BELOW = 560;
const FONT = 'Inter, system-ui, sans-serif';

const box = ref<HTMLElement | null>(null);
const strip = ref<HTMLElement | null>(null);
const narrow = ref(false);
let observer: ResizeObserver | null = null;

onMounted(() => {
  if (!box.value) return;
  const measure = (): void => {
    narrow.value = (box.value?.clientWidth ?? 1000) < NARROW_BELOW;
    updateFade();
  };
  measure();
  observer = new ResizeObserver(measure);
  observer.observe(box.value);
});
onBeforeUnmount(() => observer?.disconnect());

const rows = computed(() => store.marketBySource.bars);
const currency = computed(() => store.marketBySource.currency);

/** Size of the canvas: rows grow downwards; columns grow sideways and scroll. */
const canvasStyle = computed(() =>
  narrow.value
    ? { width: `${rows.value.length * COLUMN_PX + 8}px`, height: '340px' }
    : { height: `${Math.max(160, 40 + rows.value.length * ROW_PX)}px` },
);

/** The pinned value axis on phones: its labels, where the chart drew its ticks. */
const axisTicks = ref<Array<{ top: number; label: string }>>([]);
const axisWidth = ref(40);
function pinAxis(chart: Chart<'bar'>): void {
  const y = chart.scales.y;
  if (!y) return;
  const ticks = y.ticks.map((t) => ({ top: y.getPixelForValue(t.value), label: compactMoney(t.value, currency.value) }));
  if (JSON.stringify(ticks) === JSON.stringify(axisTicks.value)) return;
  axisTicks.value = ticks;
  chart.ctx.save();
  chart.ctx.font = `11px ${FONT}`;
  // As wide as its longest label, so "−R$10k" never loses its sign.
  axisWidth.value = Math.ceil(Math.max(28, ...ticks.map((t) => chart.ctx.measureText(t.label).width)) + 12);
  chart.ctx.restore();
}

/** The fade at the strip's edge says there is more to swipe to. */
const moreRight = ref(false);
const moreLeft = ref(false);
function updateFade(): void {
  const s = strip.value;
  if (!s || !narrow.value) {
    moreRight.value = moreLeft.value = false;
    return;
  }
  moreRight.value = s.scrollLeft + s.clientWidth < s.scrollWidth - 4;
  moreLeft.value = s.scrollLeft > 4;
}
function onScroll(): void {
  const tip = box.value?.querySelector<HTMLElement>('.pl-tip');
  if (tip) tip.style.opacity = '0';
  updateFade();
}

const config = computed<ChartConfiguration<'bar'> | null>(() => {
  const bars = rows.value;
  if (bars.length === 0) return null;
  const ccy = currency.value;
  const vertical = narrow.value;
  const money = (x: number): string => {
    const text = formatMoney(Math.abs(x), ccy, 0);
    return Math.round(Math.abs(x)) === 0 ? text : (x < 0 ? '−' : '+') + text;
  };
  const shortTotal = (x: number): string => (Math.round(x) === 0 ? '' : x > 0 ? '+' : '') + compactMoney(x, ccy);
  const firstInterest = bars.findIndex((b) => b.kind === 'interest');
  const labelOptions: MarketSourceLabelOptions = {
    totals: bars.map((b) => b.total),
    format: vertical ? shortTotal : money,
    separatorBefore: firstInterest > 0 ? firstInterest : null,
    upColor: '#34d399',
    flatColor: '#a3b1c6',
    separatorColor: '#243047',
    font: `700 ${vertical ? 11.5 : 13}px ${FONT}`,
    vertical,
    onDrawn: vertical ? pinAxis : undefined,
  };
  // Under a column there is only room for two short lines: "R$" / "interest".
  const label = (b: (typeof bars)[number]): string | string[] =>
    vertical && b.kind === 'interest' ? [b.currency === 'BRL' ? 'R$' : 'US$', 'interest'] : b.label;
  const axis = fitValueAxis(bars, vertical ? 5 : 8);

  const valueScale = {
    stacked: true,
    min: axis.min,
    max: axis.max,
    ticks: {
      stepSize: axis.step,
      color: '#6b7a92',
      maxRotation: 0,
      // On a phone the labels are drawn by the pinned axis instead.
      display: !vertical,
      callback: (v: string | number) => formatMoney(Number(v), ccy, 0).replace('-', '−'),
    },
    grid: { color: (c: { tick?: { value: number } }) => (c.tick?.value === 0 ? '#44557a' : 'rgba(36,48,71,0.6)') },
    border: { display: false },
  };
  const categoryScale = {
    stacked: true,
    ticks: { color: '#a3b1c6', maxRotation: 0, autoSkip: false, font: { size: vertical ? 12 : 13, family: FONT } },
    grid: { display: false },
    border: { display: false },
  };
  const thickness = vertical ? 22 : 18;

  return {
    type: 'bar',
    data: {
      labels: bars.map(label),
      datasets: [
        // Realized first, so it sits next to zero and the open part extends beyond it.
        {
          label: 'Realized',
          data: bars.map((b) => b.realized),
          backgroundColor: REALIZED,
          hoverBackgroundColor: REALIZED,
          // A 2px gap where the open segment starts: a border in the card's colour on the far side only.
          borderColor: CARD_BG,
          hoverBorderColor: CARD_BG,
          borderWidth: vertical ? { top: 2, bottom: 2, left: 0, right: 0 } : { top: 0, bottom: 0, left: 2, right: 2 },
          borderSkipped: 'start',
          stack: 'pl',
          borderRadius: 3,
          maxBarThickness: thickness,
          order: 2,
        },
        {
          label: 'Open',
          data: bars.map((b) => b.open),
          backgroundColor: OPEN_FILL,
          hoverBackgroundColor: OPEN_FILL,
          borderColor: REALIZED,
          hoverBorderColor: REALIZED,
          borderWidth: 1.5,
          stack: 'pl',
          borderRadius: 3,
          maxBarThickness: thickness,
          order: 2,
        },
        {
          // The ◆: the net of each bar, drawn over it and never stacked onto it.
          type: 'line' as const,
          label: 'Total',
          data: bars.map((b) => b.total),
          stack: 'total',
          showLine: false,
          pointStyle: 'rectRot',
          pointRadius: 7,
          pointHoverRadius: 7,
          pointBackgroundColor: '#f1f5f9',
          pointHoverBackgroundColor: '#f1f5f9',
          pointBorderColor: CARD_BG,
          pointHoverBorderColor: CARD_BG,
          pointBorderWidth: 2,
          pointHoverBorderWidth: 2,
          order: 1,
        } as never,
      ],
    },
    plugins: [marketSourcePlugin],
    options: {
      indexAxis: vertical ? 'x' : 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      layout: { padding: vertical ? { top: 28, left: 4, right: 4 } : { right: 96 } },
      interaction: { mode: 'index', axis: vertical ? 'x' : 'y', intersect: false },
      plugins: {
        legend: { display: false },
        marketSource: labelOptions,
        // The tooltip is HTML (see marketSourceTooltip.ts): values in a column, a divider, the total coloured by sign.
        tooltip: {
          enabled: false,
          external: ({ chart, tooltip }: { chart: Chart; tooltip: TooltipModel<'bar'> }) =>
            renderSourceTooltip(chart, tooltip, bars, money, { host: box.value, above: vertical }),
        },
      } as never,
      scales: (vertical ? { x: categoryScale, y: valueScale } : { x: valueScale, y: categoryScale }) as never,
    },
  } as ChartConfiguration<'bar'>;
});

// A new layout starts at the left of the strip.
watch(
  config,
  () => {
    if (strip.value) strip.value.scrollLeft = 0;
    updateFade();
  },
  { flush: 'post' },
);
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Market P/L by source</h2>
      <span class="db-card-hint">adds up to the Market P/L card · in {{ currency === 'USD' ? 'US$' : 'R$' }}</span>
      <div class="db-card-actions pl-legend">
        <span><i class="pl-sw realized"></i>Realized</span>
        <span><i class="pl-sw open"></i>Open</span>
        <span><i class="pl-sw total"></i>Total</span>
      </div>
    </header>
    <div class="db-card-body">
      <div ref="box" class="pl-box" :class="{ vertical: narrow, 'more-right': moreRight, 'more-left': moreLeft }">
        <div ref="strip" class="pl-strip" @scroll.passive="onScroll">
          <div v-if="narrow && config" class="pl-axis" :style="{ width: `${axisWidth}px` }" aria-hidden="true">
            <span v-for="t in axisTicks" :key="t.label" :style="{ top: `${t.top}px` }">{{ t.label }}</span>
          </div>
          <ChartCanvas class="pl-canvas" :style="canvasStyle" :config="config" empty-message="No profit or loss yet." />
        </div>
        <p v-if="narrow && config" class="pl-swipe">Swipe sideways to see every source</p>
      </div>
    </div>
  </section>
</template>
