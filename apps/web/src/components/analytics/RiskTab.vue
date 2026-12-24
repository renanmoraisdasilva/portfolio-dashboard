<script setup lang="ts">
import { computed } from 'vue';
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import type { AnalyticsReport } from '../../stores/analytics';
import {
  RISK_LEVEL_LABELS,
  currencyLabel,
  fmtLongDate,
  fmtPercent,
  fmtShortDate,
  fmtSignedMoney,
  fmtSignedPercent,
  toneOf,
} from '../../composables/useAnalyticsFormat';
import DrawdownChart from './DrawdownChart.vue';
import ExplainPanel from './ExplainPanel.vue';
import KpiTile from './KpiTile.vue';
import ShareBar from './ShareBar.vue';
import { CLASS_COLORS, CURRENCY_COLORS, NEGATIVE, POSITIVE } from './colors';

const props = defineProps<{ report: AnalyticsReport; currency: ReportCurrency }>();

const risk = computed(() => props.report.performance?.risk ?? null);
const level = computed(() => risk.value?.riskLevel ?? null);
const worst = computed(() => risk.value?.maxDrawdown ?? null);
const stressMax = computed(() => Math.max(0, ...props.report.exposure.stress.map((s) => Math.abs(s.impact))) || 1);
const rfName = computed(() => (props.currency === 'USD' ? 'the T-bill' : 'CDI'));
</script>

<template>
  <div class="an-grid-4">
    <KpiTile label="Risk level" :value="level == null ? '—' : String(level)">
      <template #value> {{ level ?? '—' }}<span v-if="level != null" class="an-muted an-suffix"> / 7</span> </template>
      {{ level == null ? 'needs more history' : RISK_LEVEL_LABELS[level] }}
      <template #extra>
        <div class="an-meter" role="img" :aria-label="`Risk level ${level ?? 'unknown'} of 7`">
          <i v-for="k in 7" :key="k" :class="{ on: level != null && k < level, cur: k === level }"></i>
        </div>
      </template>
    </KpiTile>
    <KpiTile label="Volatility" :value="fmtPercent(risk?.volatility, 1)">typical yearly swing</KpiTile>
    <KpiTile label="Worst drop" :value="worst ? fmtPercent(-worst.pct, 1) : '0.0%'">
      <template v-if="risk && risk.currentDrawdown < 0">
        now <b>{{ fmtPercent(risk.currentDrawdown, 1) }}</b> below peak
      </template>
      <template v-else>now at a new high</template>
    </KpiTile>
    <KpiTile label="Sharpe ratio" :value="risk?.sharpe == null ? '—' : risk.sharpe.toFixed(2)">
      {{ risk?.sharpe == null ? 'needs 20+ days of data' : 'return per unit of risk' }}
    </KpiTile>
  </div>

  <div class="an-card an-chart-card">
    <div class="an-chart-head"><h3>Drawdown from peak</h3></div>
    <p class="an-sub">
      How far below its previous high the portfolio was.
      <template v-if="worst">
        Worst: <b>{{ fmtPercent(-worst.pct, 1) }}</b> ({{ fmtShortDate(worst.peakTs) }} → {{ fmtShortDate(worst.troughTs) }}).
      </template>
    </p>
    <DrawdownChart :series="report.series" />
  </div>

  <div class="an-grid-2">
    <div class="an-card">
      <h3>What you're exposed to</h3>
      <p class="an-sub">Share of the total portfolio today</p>
      <ShareBar :slices="report.exposure.byClass" :colors="CLASS_COLORS" :currency="currency" label="Exposure by asset class" />
      <div class="an-section-label">Currency</div>
      <ShareBar
        :slices="report.exposure.byCurrency"
        :colors="CURRENCY_COLORS"
        :currency="currency"
        label="Exposure by currency"
      />
    </div>

    <div class="an-card">
      <h3>If this happened tomorrow</h3>
      <p class="an-sub">Estimated effect on the portfolio, in {{ currencyLabel(currency) }}</p>
      <div v-if="report.exposure.stress.length" class="an-stress">
        <template v-for="s in report.exposure.stress" :key="s.key">
          <span class="an-stress-name" :title="s.detail">{{ s.label }}</span>
          <span class="an-stress-track">
            <span
              class="an-stress-bar"
              :class="{ gain: s.impact > 0 }"
              :style="{ width: (Math.abs(s.impact) / stressMax) * 100 + '%', background: s.impact > 0 ? POSITIVE : NEGATIVE }"
            ></span>
          </span>
          <span class="an-stress-value">
            <b :class="toneOf(s.impact)">{{ fmtSignedMoney(s.impact, currency) }}</b>
            <small>{{ fmtSignedPercent(s.pct, 1) }}</small>
          </span>
        </template>
      </div>
      <p v-else class="an-empty">Nothing is exposed to these scenarios.</p>
    </div>
  </div>

  <ExplainPanel summary="How risk is calculated">
    <dl>
      <dt>Risk level (1–7)</dt>
      <dd>
        The scale EU funds print on their factsheets (SRRI), based only on volatility: 1 &lt;0.5%, 2 &lt;2%, 3 &lt;5%, 4 &lt;10%,
        5 &lt;15%, 6 &lt;25%, 7 ≥25%.
      </dd>
      <dt>Volatility</dt>
      <dd>Standard deviation of daily returns, annualized. Measured on the return line, so deposits do not count as movement.</dd>
      <dt>Worst drop</dt>
      <dd>
        Largest fall from a previous high<template v-if="worst"
          >: from {{ fmtLongDate(worst.peakTs) }} to {{ fmtLongDate(worst.troughTs) }}</template
        >.
      </dd>
      <dt>Sharpe ratio</dt>
      <dd>
        (Return − cash rate) ÷ volatility, annualized from daily returns, against {{ rfName }} — the cash rate of the currency you
        are reading in. Sortino, which counts only falls as risk:
        <b>{{ risk?.sortino == null ? '—' : risk.sortino.toFixed(2) }}</b>. Both need at least 20 daily returns (this period has
        {{ risk?.observations ?? 0 }}).
      </dd>
      <dt>Concentration</dt>
      <dd>
        <template v-if="report.exposure.largest">
          Largest holding <b>{{ report.exposure.largest.symbol }} {{ fmtPercent(report.exposure.largest.pct, 1) }}</b> of invested
          assets · <b>{{ report.exposure.effectiveHoldings?.toFixed(1) }}</b> effective holdings (1 ÷ Σ weight²: eight equal
          positions = 8).
        </template>
        <template v-else>No open positions.</template>
      </dd>
      <dt>Currency exposure</dt>
      <dd>
        What each asset's value depends on, not where it is listed: IVVB11 trades in reais but tracks the S&amp;P 500, so it
        counts as dollars.
      </dd>
      <dt>Scenarios</dt>
      <dd>Each shock is applied to today's exposure and nothing else moves. They show size, not likelihood.</dd>
    </dl>
  </ExplainPanel>
</template>
