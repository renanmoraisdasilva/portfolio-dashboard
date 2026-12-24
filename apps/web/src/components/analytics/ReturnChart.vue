<script setup lang="ts">
import { computed } from 'vue';
import type { ChartConfiguration } from 'chart.js';
import type { components } from '@portfolio-dashboard/shared';
import ChartCanvas from '../ChartCanvas.vue';
import { fmtLongDate, fmtPercent, fmtShortDate, fmtSignedPercent } from '../../composables/useAnalyticsFormat';
import { GRID, SERIES_COLORS, TICK } from './colors';

type SeriesPoint = components['schemas']['AnalyticsSeriesPoint'];

/** Cumulative return of the portfolio against the two cash benchmarks, on one percent axis. */
const props = defineProps<{ series: SeriesPoint[] }>();

const config = computed<ChartConfiguration<'line'> | null>(() => {
  if (props.series.length < 2) return null;
  const line = (label: string, data: Array<number | null>, color: string, width: number) => ({
    label,
    data,
    borderColor: color,
    backgroundColor: color,
    borderWidth: width,
    pointRadius: 0,
    pointHoverRadius: 4,
    pointHoverBorderWidth: 2,
    pointHoverBorderColor: '#121a2b',
    tension: 0.2,
    spanGaps: true,
  });
  return {
    type: 'line',
    data: {
      labels: props.series.map((p) => fmtShortDate(p.ts)),
      datasets: [
        line(
          'Portfolio',
          props.series.map((p) => p.portfolio),
          SERIES_COLORS.portfolio,
          2.25,
        ),
        line(
          'BRL cash · CDI',
          props.series.map((p) => p.cdi),
          SERIES_COLORS.cdi,
          1.5,
        ),
        line(
          'USD cash · T-bill',
          props.series.map((p) => p.tbill),
          SERIES_COLORS.tbill,
          1.5,
        ),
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
          itemSort: (a, b) => Number(b.parsed.y) - Number(a.parsed.y),
          callbacks: {
            title: (items) => fmtLongDate(props.series[items[0].dataIndex]?.ts),
            label: (ctx) => ` ${ctx.dataset.label}: ${fmtSignedPercent(ctx.parsed.y)}`,
          },
        },
      },
      scales: {
        x: { ticks: { color: TICK, maxTicksLimit: 7, maxRotation: 0 }, grid: { display: false } },
        y: { ticks: { color: TICK, callback: (v) => fmtPercent(Number(v), 0) }, grid: { color: GRID } },
      },
    },
  };
});
</script>

<template>
  <ChartCanvas :config="config" empty-message="Not enough history for this period" />
</template>
