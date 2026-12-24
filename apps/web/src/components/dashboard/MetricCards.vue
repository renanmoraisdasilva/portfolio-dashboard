<script setup lang="ts">
import { computed } from 'vue';
import { formatMoney, type Currency } from '@portfolio-dashboard/shared';
import { useDashboardStore } from '../../stores/dashboard';
import UiIcon from '../ui/UiIcon.vue';

/**
 * The top cards (FU-1): value = net deposits + market P/L + currency effect.
 * Every figure comes from the server's money summary; this only picks the
 * currency to read it in and formats it.
 */
const store = useDashboardStore();

const ccy = computed<Currency>(() => store.cardsCurrency);
const view = computed(() => store.moneySummary?.[ccy.value] ?? null);

const money = (x: number): string => formatMoney(x, ccy.value, 0).replace('-', '−');
function signed(x: number): string {
  const text = formatMoney(Math.abs(x), ccy.value, 0);
  return Math.round(Math.abs(x)) === 0 ? text : (x < 0 ? '−' : '+') + text;
}
const tone = (x: number): string => (Math.round(x) === 0 ? 'neutral' : x > 0 ? 'positive' : 'negative');
const pctOfDeposits = (x: number): string => {
  const d = view.value?.netDeposits ?? 0;
  if (!(d > 0)) return '';
  const p = (x / d) * 100;
  return `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(2)}%`;
};

/** The other currency's amounts, and its rate as "reporting units per unit of it". */
const otherCcy = computed<Currency>(() => (ccy.value === 'USD' ? 'BRL' : 'USD'));
const otherMoney = (x: number): string => formatMoney(x, otherCcy.value, 0);
const rateText = (rate: number | null): string => (rate == null ? '—' : rate.toFixed(ccy.value === 'USD' ? 4 : 3));
const rateUnit = computed(() => (ccy.value === 'USD' ? 'US$ per R$' : 'R$ per US$'));
const movedBy = computed(() => (ccy.value === 'USD' ? "the real's move" : "the dollar's move"));

const fxParts = computed(() => {
  const fx = view.value?.currencyEffect;
  if (!fx) return [];
  const heldIn = ccy.value === 'USD' ? 'reais' : 'dollars';
  return [
    { key: 'in', label: `${ccy.value === 'USD' ? 'Reais' : 'Dollars'} you brought in`, part: fx.broughtIn },
    { key: 'booked', label: `Gains booked in ${heldIn} (sales, interest)`, part: fx.booked },
  ].filter((p) => Math.abs(p.part.amount) >= 0.5 || Math.abs(p.part.effect) >= 0.5);
});

const unreconciled = computed(() => {
  const u = view.value?.unreconciled ?? 0;
  return Math.abs(u) >= 1 ? u : 0;
});
</script>

<template>
  <div class="metrics-grid">
    <div class="metric-card">
      <div class="metric-label">Current value</div>
      <div class="metric-value">{{ view ? money(view.value) : '—' }}</div>
      <div v-if="view" class="metric-change">
        <span :class="tone(view.totalPnl)">{{ signed(view.totalPnl) }}</span> total · {{ pctOfDeposits(view.totalPnl) || '—' }}
      </div>
    </div>

    <div class="metric-card">
      <div class="metric-label">Net deposits</div>
      <div class="metric-value">{{ view ? money(view.netDeposits) : '—' }}</div>
      <div class="metric-change">money put in, at each day's rate</div>
    </div>

    <div class="metric-card">
      <div class="metric-label">Market P/L</div>
      <div class="metric-value" :class="view ? tone(view.market.total) : ''">{{ view ? signed(view.market.total) : '—' }}</div>
      <div v-if="view" class="metric-change">
        <b>{{ signed(view.market.open) }}</b> open · <b>{{ signed(view.market.realized) }}</b> realized
      </div>
    </div>

    <div class="metric-card metric-card-fx">
      <div class="metric-label">Currency effect</div>
      <div class="metric-value" :class="view ? tone(view.currencyEffect.total) : ''">
        {{ view ? signed(view.currencyEffect.total) : '—' }}
      </div>
      <div v-if="view" class="metric-change">{{ pctOfDeposits(view.currencyEffect.total) }} · what {{ movedBy }} did</div>
    </div>
  </div>

  <div v-if="view" class="cards-breakdown">
    <button
      type="button"
      class="cards-breakdown-toggle"
      :aria-expanded="store.cardsBreakdownOpen"
      aria-controls="cards-breakdown-body"
      @click="store.cardsBreakdownOpen = !store.cardsBreakdownOpen"
    >
      <UiIcon name="chevron" class="chevron" :class="{ open: store.cardsBreakdownOpen }" />
      How this adds up
    </button>
    <p v-if="unreconciled" class="cards-warning" role="status">
      {{ signed(unreconciled) }} does not reconcile: some records disagree with each other. Run <code>npm run audit:data</code> to
      find them.
    </p>
    <p v-if="store.moneySummary?.undatedRecords" class="cards-warning" role="status">
      {{ store.moneySummary.undatedRecords }} record(s) have no exchange rate yet and are valued at today's rate until the rates
      are fetched.
    </p>

    <div v-show="store.cardsBreakdownOpen" id="cards-breakdown-body" class="cards-breakdown-body">
      <section class="cards-panel">
        <h3>How your result adds up</h3>
        <div class="sum-grid">
          <span>Net deposits</span><span>{{ money(view.netDeposits) }}</span> <span>+ Market P/L</span
          ><span>{{ signed(view.market.total) }}</span> <span class="minor">open positions</span
          ><span class="minor">{{ signed(view.market.open) }}</span> <span class="minor">sales</span
          ><span class="minor">{{ signed(view.market.sales) }}</span> <span class="minor">interest</span
          ><span class="minor">{{ signed(view.market.interest) }}</span> <span>+ Currency effect</span
          ><span>{{ signed(view.currencyEffect.total) }}</span>
          <template v-if="unreconciled">
            <span>+ Unreconciled</span><span>{{ signed(unreconciled) }}</span>
          </template>
          <span class="total">= Current value</span><span class="total">{{ money(view.value) }}</span>
        </div>
        <p class="panel-note">
          Each asset's result is in its own currency (BOVA11 in reais, BTC in dollars), converted at today's rate. Everything the
          exchange rate did is in one place: the currency effect.
        </p>
      </section>

      <section class="cards-panel">
        <h3>Where the currency effect comes from</h3>
        <p class="panel-hint">
          {{ ccy === 'USD' ? 'Money held in reais, measured in dollars' : 'Money held in dollars, measured in reais' }}
        </p>
        <div v-for="p in fxParts" :key="p.key" class="fx-line">
          <b>{{ p.label }}</b>: {{ otherMoney(p.part.amount) }}
          <div class="fx-eq">
            <template v-if="p.part.avgRate != null">
              came in at {{ rateText(p.part.avgRate) }} → now {{ rateText(view.currencyEffect.rateNow) }} {{ rateUnit }} =
            </template>
            <b :class="tone(p.part.effect)">{{ signed(p.part.effect) }}</b>
          </div>
        </div>
        <p v-if="fxParts.length === 0" class="panel-hint">Nothing is held in the other currency.</p>
        <p class="panel-note">
          Buying BOVA11 with reais, or selling it back to reais, is not a currency event. The effect is only locked in when money
          changes currency: converting cash, or buying a dollar asset like BTC with reais.
        </p>
      </section>
    </div>
  </div>
</template>
