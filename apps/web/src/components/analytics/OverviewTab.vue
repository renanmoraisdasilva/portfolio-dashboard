<script setup lang="ts">
import { computed } from 'vue';
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import type { AnalyticsReport, AnalyticsTab } from '../../stores/analytics';
import {
  RISK_LEVEL_LABELS,
  currencyLabel,
  fmtMoney,
  fmtAbsPoints,
  fmtPercent,
  fmtSignedMoney,
  fmtSignedPercent,
  toneOf,
} from '../../composables/useAnalyticsFormat';
import ReturnChart from './ReturnChart.vue';
import { SERIES_COLORS } from './colors';

const props = defineProps<{ report: AnalyticsReport; currency: ReportCurrency; periodLabel: string }>();
const emit = defineEmits<{ goto: [tab: AnalyticsTab] }>();

const perf = computed(() => props.report.performance);

/** Portfolio and the two cash options, drawn as bars from a shared zero. */
const comparison = computed(() => {
  const p = perf.value;
  if (!p) return null;
  interface Row {
    key: string;
    label: string;
    value: number;
    color: string;
    me: boolean;
  }
  const rows: Row[] = [{ key: 'portfolio', label: 'Your portfolio', value: p.twr, color: SERIES_COLORS.portfolio, me: true }];
  if (p.benchmarks.cdi)
    rows.push({ key: 'cdi', label: 'BRL cash · CDI', value: p.benchmarks.cdi.reporting, color: SERIES_COLORS.cdi, me: false });
  if (p.benchmarks.tbill) {
    rows.push({
      key: 'tbill',
      label: 'USD cash · T-bill',
      value: p.benchmarks.tbill.reporting,
      color: SERIES_COLORS.tbill,
      me: false,
    });
  }

  const lo = Math.min(0, ...rows.map((r) => r.value));
  const hi = Math.max(0, ...rows.map((r) => r.value));
  const span = hi - lo || 1;
  const zero = (-lo / span) * 100;
  const bars = rows.map((r) => {
    const width = (Math.abs(r.value) / span) * 100;
    return { ...r, left: r.value >= 0 ? zero : zero - width, width: Math.max(width, 0.6) };
  });

  const cash = rows.filter((r) => !r.me);
  const best = cash.length ? cash.reduce((a, b) => (b.value > a.value ? b : a)) : null;
  const gap = best ? p.twr - best.value : null;
  return { bars, zero, best, gap, allCash: cash.length === 2 };
});

const links = computed(() => {
  const r = props.report;
  const top = r.holdings.length ? r.holdings.reduce((a, b) => (b.contribution > a.contribution ? b : a)) : null;
  const level = r.performance?.risk.riskLevel ?? null;
  const worst = r.performance?.risk.maxDrawdown?.pct ?? 0;
  return [
    {
      tab: 'risk' as const,
      label: 'Risk level',
      value: level == null ? '—' : `${level}`,
      suffix: level == null ? '' : ' / 7',
      caption: level == null ? 'needs more history' : `${RISK_LEVEL_LABELS[level]} · worst drop ${fmtPercent(-worst, 1)}`,
      tone: '',
    },
    {
      tab: 'cash' as const,
      label: 'Cash',
      value: fmtPercent(r.cash.pctOfPortfolio, 0),
      suffix: '',
      caption: `of the portfolio · ${fmtMoney(r.cash.total, props.currency)}`,
      tone: '',
    },
    {
      tab: 'holdings' as const,
      label: 'Top contributor',
      value: top?.symbol ?? '—',
      suffix: '',
      caption: top ? `${fmtSignedMoney(top.contribution, props.currency)} this period` : 'no positions',
      tone: '',
    },
  ];
});
</script>

<template>
  <div class="an-card an-hero">
    <div class="an-hero-main">
      <div class="an-eyebrow">Return · {{ periodLabel }}</div>
      <template v-if="perf">
        <div class="an-hero-value" :class="toneOf(perf.twr)">{{ fmtSignedPercent(perf.twr) }}</div>
        <div class="an-hero-pl">
          <b :class="toneOf(perf.pnl)">{{ fmtSignedMoney(perf.pnl, currency) }}</b> profit ·
          {{ fmtMoney(perf.startValue, currency) }} → {{ fmtMoney(perf.endValue, currency) }}
        </div>
        <div class="an-chips">
          <span class="an-chip" title="Money-weighted return: weights each deposit by how long it was invested">
            Your return <b>{{ fmtSignedPercent(perf.mwr) }}</b>
          </span>
          <span class="an-chip"
            >Net deposits <b>{{ fmtSignedMoney(perf.netDeposits, currency) }}</b></span
          >
          <span v-if="perf.annualized != null" class="an-chip"
            >Annualized <b>{{ fmtSignedPercent(perf.annualized) }}</b></span
          >
        </div>
      </template>
      <p v-else class="an-empty">{{ report.unavailableReason }}</p>
    </div>

    <div class="an-hero-side">
      <div class="an-eyebrow">Compared with holding cash</div>
      <template v-if="comparison && comparison.bars.length > 1">
        <div class="an-compare">
          <template v-for="bar in comparison.bars" :key="bar.key">
            <span class="an-compare-name" :class="{ me: bar.me }">{{ bar.label }}</span>
            <span class="an-compare-track">
              <span class="an-compare-zero" :style="{ left: comparison.zero + '%' }"></span>
              <span
                class="an-compare-bar"
                :style="{ left: bar.left + '%', width: bar.width + '%', background: bar.color }"
              ></span>
            </span>
            <span class="an-compare-value">{{ fmtSignedPercent(bar.value, 1) }}</span>
          </template>
        </div>
        <div v-if="comparison.gap != null && comparison.best">
          <span v-if="comparison.gap >= 0" class="an-pill good">
            ▲ Ahead of {{ comparison.allCash ? 'both cash options' : comparison.best.label }} by
            {{ fmtAbsPoints(comparison.gap) }}
          </span>
          <span v-else class="an-pill bad">▼ {{ fmtAbsPoints(comparison.gap) }} behind {{ comparison.best.label }}</span>
        </div>
        <p class="an-xlink">
          Currency moves change what cash earns in {{ currencyLabel(currency) }}.
          <a href="?tab=cash" @click.prevent="emit('goto', 'cash')">See the Cash tab →</a>
        </p>
      </template>
      <p v-else-if="perf" class="an-empty">
        No CDI or T-bill rates stored yet. The worker fetches them daily; the comparison appears after the first fetch.
      </p>
    </div>
  </div>

  <div class="an-card an-chart-card">
    <div class="an-chart-head">
      <h3>Cumulative return vs. cash</h3>
      <div class="an-legend">
        <span><i :style="{ background: SERIES_COLORS.portfolio }"></i>Portfolio</span>
        <span><i :style="{ background: SERIES_COLORS.cdi }"></i>BRL cash · CDI</span>
        <span><i :style="{ background: SERIES_COLORS.tbill }"></i>USD cash · T-bill</span>
      </div>
    </div>
    <p class="an-sub">In {{ currencyLabel(currency) }}. Deposits are excluded, so this shows performance, not contributions.</p>
    <ReturnChart :series="report.series" />
  </div>

  <div class="an-grid-3">
    <a
      v-for="link in links"
      :key="link.label"
      class="an-card an-kpi an-link-tile"
      :href="`?tab=${link.tab}`"
      @click.prevent="emit('goto', link.tab)"
    >
      <div class="an-eyebrow">{{ link.label }}</div>
      <div class="an-kpi-value">
        {{ link.value }}<span v-if="link.suffix" class="an-muted an-suffix">{{ link.suffix }}</span>
      </div>
      <div class="an-kpi-caption">{{ link.caption }}</div>
      <div class="an-go">Open {{ link.tab[0].toUpperCase() + link.tab.slice(1) }} →</div>
    </a>
  </div>
</template>
