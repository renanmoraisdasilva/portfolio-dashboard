<script setup lang="ts">
import { computed } from 'vue';
import type { ChartConfiguration } from 'chart.js';
import type { components } from '@portfolio-dashboard/shared';
import ChartCanvas from '../ChartCanvas.vue';
import { fmtLongDate, fmtPercent, fmtShortDate } from '../../composables/useAnalyticsFormat';
import { GRID, SERIES_COLORS, TICK } from './colors';

type SeriesPoint = components['schemas']['AnalyticsSeriesPoint'];

/** How far below its previous high the return line was, day by day. */
const props = defineProps<{ series: SeriesPoint[] }>();

const config = computed<ChartConfiguration<'line'> | null>(() => {
  if (props.series.length < 2) return null;
  return {
    type: 'line',
    data: {
      labels: props.series.map((p) => fmtShortDate(p.ts)),
      datasets: [
        {
          label: 'Below peak',
          data: props.series.map((p) => p.drawdown),
          borderColor: SERIES_COLORS.drawdown,
          backgroundColor: 'rgba(208, 59, 59, 0.18)',
          borderWidth: 1.5,
          pointRadius: 0,
          pointHoverRadius: 4,
          fill: 'origin',
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      // Redrawn on every tab and period switch; an entry animation each time is noise.
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => fmtLongDate(props.series[items[0].dataIndex]?.ts),
            label: (ctx) => ` Below peak: ${fmtPercent(ctx.parsed.y, 1)}`,
          },
        },
      },
      scales: {
        x: { ticks: { color: TICK, maxTicksLimit: 7, maxRotation: 0 }, grid: { display: false } },
        y: { max: 0, ticks: { color: TICK, callback: (v) => fmtPercent(Number(v), 0) }, grid: { color: GRID } },
      },
    },
  };
});
</script>

<template>
  <ChartCanvas :config="config" empty-message="Not enough history for this period" />
</template>
