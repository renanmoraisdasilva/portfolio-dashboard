<script setup lang="ts">
import { computed } from 'vue';
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import type { AnalyticsReport } from '../../stores/analytics';
import { currencyLabel, fmtMoney, fmtPercent, fmtSignedMoney, toneOf } from '../../composables/useAnalyticsFormat';
import ExplainPanel from './ExplainPanel.vue';
import { NEGATIVE, POSITIVE } from './colors';

const props = defineProps<{ report: AnalyticsReport; currency: ReportCurrency; periodLabel: string }>();

const maxAbs = computed(() => Math.max(0, ...props.report.holdings.map((h) => Math.abs(h.contribution))) || 1);
const total = computed(() => props.report.holdings.reduce((s, h) => s + h.contribution, 0));
</script>

<template>
  <div class="an-card">
    <h3>What each asset added or lost</h3>
    <p class="an-sub">
      {{ periodLabel[0].toUpperCase() + periodLabel.slice(1) }} · in {{ currencyLabel(currency) }} · sorted by contribution
    </p>
    <table v-if="report.holdings.length" class="an-table an-holdings">
      <thead>
        <tr>
          <th>Asset</th>
          <th>Value</th>
          <th>Weight</th>
          <th>Contribution</th>
          <th class="an-bar-cell"><span class="an-visually-hidden">Contribution bar</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="h in report.holdings" :key="h.symbol">
          <td>
            <b>{{ h.symbol }}</b><span class="an-ccy">{{ h.nativeCurrency }}</span>
          </td>
          <td>{{ fmtMoney(h.value, currency) }}</td>
          <td class="an-muted">{{ h.value > 0 ? fmtPercent(h.weight, 0) : 'sold' }}</td>
          <td>
            <b :class="toneOf(h.contribution)">{{ fmtSignedMoney(h.contribution, currency) }}</b>
            <small v-if="Math.abs(h.fxEffect) >= 0.5" class="an-fx-note"
              >incl. FX {{ fmtSignedMoney(h.fxEffect, currency) }}</small
            >
          </td>
          <td class="an-bar-cell" aria-hidden="true">
            <span class="an-diverge">
              <span class="an-diverge-zero"></span>
              <span
                class="an-diverge-bar"
                :style="{
                  width: (Math.abs(h.contribution) / maxAbs) * 50 + '%',
                  left: h.contribution >= 0 ? '50%' : 50 - (Math.abs(h.contribution) / maxAbs) * 50 + '%',
                  background: h.contribution >= 0 ? POSITIVE : NEGATIVE,
                }"
              ></span>
            </span>
          </td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td colspan="3">Total from assets</td>
          <td>
            <b :class="toneOf(total)">{{ fmtSignedMoney(total, currency) }}</b>
          </td>
          <td></td>
        </tr>
      </tfoot>
    </table>
    <p v-else class="an-empty">No positions in this period.</p>
  </div>

  <ExplainPanel summary="How contribution is calculated">
    <p>
      Contribution = value at the end of the period − value at the start − net purchases during it, priced from the recorded price
      history. For an asset priced in the other currency, the part caused by the BRL/USD move is shown as <b>FX</b>, so price
      performance and currency luck stay separate.
    </p>
    <p>
      The total covers assets only. The portfolio P/L on the Overview tab also includes interest and what the exchange rate did to
      cash, so the two differ by those.
    </p>
  </ExplainPanel>
</template>
