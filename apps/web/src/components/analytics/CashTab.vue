<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import type { AnalyticsReport, EmergencyFundSetting } from '../../stores/analytics';
import { currencyLabel, fmtMoney, fmtPercent, fmtPoints, fmtSignedPercent, toneOf } from '../../composables/useAnalyticsFormat';
import EmergencyFundModal from './EmergencyFundModal.vue';
import ExplainPanel from './ExplainPanel.vue';
import KpiTile from './KpiTile.vue';

const props = defineProps<{
  report: AnalyticsReport;
  currency: ReportCurrency;
  saveEmergencyFund: (setting: EmergencyFundSetting) => Promise<string | null>;
}>();

const cash = computed(() => props.report.cash);
const coverage = computed(() => cash.value.emergency.coverage);
const editing = ref(false);
const setting = computed(() => cash.value.emergency.setting);

const reportingName = computed(() => (props.currency === 'USD' ? 'dollars' : 'reais'));

function moveText(move: number | null, cashCurrency: 'BRL' | 'USD'): string {
  if (move == null) return 'n/a';
  const name = cashCurrency === 'BRL' ? 'Real' : 'Dollar';
  return `${name} ${move >= 0 ? 'rose' : 'fell'} ${fmtPercent(Math.abs(move), 1)}`;
}

const ratesNote = computed(() => {
  const { cdiAsOf, tbillAsOf } = props.report.rates;
  const estimated = props.report.performance?.benchmarks.estimatedDays ?? 0;
  const parts = [
    `CDI: Banco Central${cdiAsOf ? ` (latest ${cdiAsOf})` : ', not fetched yet'}`,
    `T-bill: 13-week US Treasury${tbillAsOf ? ` (latest ${tbillAsOf})` : ', not fetched yet'}`,
  ];
  const tail = estimated > 0 ? ` · ${estimated} recent day(s) assume the latest published rate` : '';
  return `Rates fetched daily · ${parts.join(' · ')}${tail}`;
});
</script>

<template>
  <div class="an-grid-4">
    <KpiTile label="Cash on hand" :value="fmtMoney(cash.total, currency)">
      <b>{{ fmtPercent(cash.pctOfPortfolio, 0) }}</b> of portfolio ·
      {{ cash.total > 0 ? fmtPercent(cash.brl / cash.total, 0) : '0%' }} in reais
    </KpiTile>

    <KpiTile label="Emergency fund" :value="fmtPercent(coverage, 0)">
      of {{ fmtMoney(setting.amount, setting.currency) }} target
      <template v-if="setting.currency !== currency">({{ fmtMoney(cash.emergency.target, currency) }} today)</template>
      ·
      <button type="button" class="an-link-btn" aria-haspopup="dialog" @click="editing = true">Change target</button>
      <template #extra>
        <div
          class="an-progress"
          role="progressbar"
          :aria-valuenow="Math.round(coverage * 100)"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div :class="coverage >= 1 ? 'good' : 'warn'" :style="{ width: Math.min(1, coverage) * 100 + '%' }"></div>
        </div>
      </template>
    </KpiTile>

    <KpiTile label="BRL cash yield" :value="fmtSignedPercent(cash.yield.brlReporting, 1)">
      <template v-if="cash.yield.brlReporting == null">needs a month of balance and interest history</template>
      <template v-else-if="currency === 'USD'">
        per year in US$ · <b>{{ fmtPercent(cash.yield.brlNative, 1) }}</b> in reais
      </template>
      <template v-else>per year in reais</template>
    </KpiTile>

    <KpiTile
      label="Effect of cash"
      :value="cash.effect ? fmtPoints(cash.effect.effect) : '—'"
      :tone="toneOf(cash.effect?.effect)"
    >
      <template v-if="!cash.effect">needs benchmark rates</template>
      <template v-else>{{ cash.effect.effect >= 0 ? 'cash beat your investments' : 'cash held your return back' }}</template>
    </KpiTile>
  </div>

  <div class="an-card">
    <h3>What cash earned this period</h3>
    <p class="an-sub">
      Each balance earns interest in its own currency; the exchange rate then decides what that is worth in {{ reportingName }}.
    </p>
    <table v-if="cash.earned.length" class="an-table">
      <thead>
        <tr>
          <th>Cash in</th>
          <th>Balance</th>
          <th>Interest (own currency)</th>
          <th>Currency move</th>
          <th>Result in {{ currencyLabel(currency) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in cash.earned" :key="row.currency">
          <td>
            <b>{{ row.currency === 'BRL' ? 'Reais' : 'Dollars' }}</b>
          </td>
          <td>{{ fmtMoney(row.balance, currency) }}</td>
          <td>
            {{ fmtSignedPercent(row.native) }} <span class="an-muted">{{ row.benchmark }}</span>
          </td>
          <td :class="row.currencyMove == null ? 'an-muted' : toneOf(row.currencyMove)">
            {{ moveText(row.currencyMove, row.currency) }}
          </td>
          <td>
            <b :class="toneOf(row.result)">{{ fmtSignedPercent(row.result) }}</b>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-else class="an-empty">
      {{
        report.performance
          ? 'No CDI or T-bill rates stored yet; they appear after the worker’s first fetch.'
          : report.unavailableReason
      }}
    </p>
    <p class="an-note">{{ ratesNote }}</p>
  </div>

  <ExplainPanel summary="How cash is calculated">
    <dl>
      <dt>Cash yield</dt>
      <dd>
        Interest recorded over the last year ÷ the average balance, annualized. In US$ it also includes the currency move: (1 +
        yield in reais) × (1 + change of the real) − 1.
      </dd>
      <dt>What cash earned</dt>
      <dd>
        What the same balance would have earned at CDI (reais) or the 13-week T-bill (dollars) over the selected period, then
        converted at the exchange rates at the start and end of it.
      </dd>
      <dt>Effect of cash</dt>
      <dd>
        <template v-if="cash.effect">
          <code
            >cash weight {{ fmtPercent(cash.effect.weight, 0) }} × (cash {{ fmtSignedPercent(cash.effect.cashReturn) }} − invested
            assets {{ fmtSignedPercent(cash.effect.assetsReturn) }}) = {{ fmtPoints(cash.effect.effect) }}</code
          ><br />
        </template>
        An estimate: the invested-asset return is backed out of the portfolio return, and today's cash weight stands in for the
        period. Positive means the cash helped the period return; negative means it was a drag.
      </dd>
      <dt>Emergency fund</dt>
      <dd>
        Cash above the target (<b>{{ fmtMoney(cash.emergency.deployable, currency) }}</b
        >) counts as deployable. The target is saved with your data, so it is the same in every browser and part of every backup.
        A target in reais stays fixed in reais.
      </dd>
    </dl>
  </ExplainPanel>

  <EmergencyFundModal
    :open="editing"
    :setting="setting"
    :cash-now="cash.total"
    :reporting-currency="currency"
    :save="saveEmergencyFund"
    @close="editing = false"
  />
</template>
