<script setup lang="ts">
import { computed } from 'vue';
import { useDashboardStore } from '../../stores/dashboard';

const store = useDashboardStore();

const hint = computed(() => {
  const n = store.positionRows.length;
  const cash = store.cashPositionRows.length > 0 ? ' · cash below' : '';
  return `${n} position${n === 1 ? '' : 's'}${cash}`;
});
const tone = (positive: boolean): string => (positive ? 'positive' : 'negative');
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Positions</h2>
      <span class="db-card-hint">{{ hint }}</span>
    </header>
    <div class="db-table-wrap">
      <table class="db-table db-stack pos-table">
        <thead>
          <tr>
            <th>Asset</th>
            <th class="r">Quantity</th>
            <th class="r">Avg. cost</th>
            <th class="r">Price</th>
            <th class="r">Value</th>
            <th class="r">P/L</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="store.hasPriceError" class="db-empty-row">
            <td colspan="6"><div class="ui-empty">Could not load prices, so positions cannot be valued.</div></td>
          </tr>
          <tr v-else-if="store.positionRows.length === 0 && store.cashPositionRows.length === 0" class="db-empty-row">
            <td colspan="6">
              <div class="ui-empty"><b>No open positions yet</b>Add a trade below to start tracking one.</div>
            </td>
          </tr>
          <template v-else>
            <tr v-for="row in store.positionRows" :key="row.symbol">
              <td class="c-asset">
                <div class="db-asset">
                  <i class="db-dot" :style="{ background: row.color }"></i>
                  <div>
                    {{ row.symbol }} <span class="db-ccy">{{ row.currency }}</span>
                    <span v-if="row.name" class="db-sub d-only">{{ row.name }}</span>
                    <span class="db-sub m-only">{{ row.qty }} × {{ row.cur }}</span>
                    <span class="db-sub m-only">avg cost {{ row.avg }}</span>
                  </div>
                </div>
              </td>
              <td class="r d-only">{{ row.qty }}</td>
              <td class="r d-only">{{ row.avg }}</td>
              <td class="r d-only">{{ row.cur }}</td>
              <td class="r c-value">
                <b>{{ row.value }}</b>
              </td>
              <td class="r c-pl">
                <span :class="tone(row.positive)">{{ row.pl }}</span><span class="db-sub">{{ row.plPct }}</span>
              </td>
            </tr>
            <tr v-for="row in store.cashPositionRows" :key="row.symbol" class="db-cash-row">
              <td class="c-asset">
                <div class="db-asset">
                  <i class="db-dot" :style="{ background: row.color }"></i>
                  <div>
                    {{ row.label }} <span class="db-ccy">{{ row.currency }}</span>
                    <span class="db-sub">{{ row.sub }}</span>
                  </div>
                </div>
              </td>
              <td class="r d-only"><span class="db-muted">—</span></td>
              <td class="r d-only"><span class="db-muted">—</span></td>
              <td class="r d-only"><span class="db-muted">—</span></td>
              <td class="r c-value">
                <b>{{ row.balance }}</b>
                <span v-if="row.currency === 'BRL'" class="db-sub">{{ row.value }}</span>
              </td>
              <td class="r c-pl">
                <span :class="tone(row.positive)">{{ row.pl }}</span><span class="db-sub">interest</span>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>
