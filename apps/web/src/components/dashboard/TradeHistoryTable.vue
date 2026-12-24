<script setup lang="ts">
import { computed } from 'vue';
import { useDashboardStore } from '../../stores/dashboard';
import UiIcon from '../ui/UiIcon.vue';

const store = useDashboardStore();

/**
 * Newest first. The store keeps trades oldest first and deletes by that index, so
 * each row carries its index in the store's list, not its position on screen.
 */
const rows = computed(() =>
  store.tradeRows
    .map((row, index) => ({ row, index }))
    .reverse()
    .map(({ row, index }) => ({ ...row, index })),
);
const hint = computed(() => {
  const n = rows.value.length;
  return n === 0 ? '' : `${n} trade${n === 1 ? '' : 's'} · newest first`;
});
const tone = (positive: boolean | null): string => (positive === null ? 'neutral' : positive ? 'positive' : 'negative');
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Trade history</h2>
      <span class="db-card-hint">{{ hint }}</span>
    </header>
    <div class="db-table-wrap db-scroll">
      <table class="db-table db-stack trade-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Asset</th>
            <th>Side</th>
            <th class="r">Quantity</th>
            <th class="r">Price</th>
            <th class="r">Total</th>
            <th class="r">Profit</th>
            <th class="c-act-head"><span class="db-sr">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="rows.length === 0" class="db-empty-row">
            <td colspan="8">
              <div class="ui-empty"><b>No trades yet</b>Trades you add appear here, newest first.</div>
            </td>
          </tr>
          <tr v-for="row in rows" :key="row.id ?? row.index">
            <td class="c-date">
              {{ row.date }}<span class="db-sub d-only">{{ row.clock }}</span
              ><span class="db-sub m-only">{{ row.qtyText }} @ {{ row.price }}</span>
            </td>
            <td class="c-asset">
              <div class="db-asset">
                <i class="db-dot" :style="{ background: row.color }"></i>{{ row.symbol }}
                <span class="ui-badge m-only" :class="row.isBuy ? 'buy' : 'sell'">{{ row.isBuy ? 'Buy' : 'Sell' }}</span>
              </div>
            </td>
            <td class="d-only">
              <span class="ui-badge" :class="row.isBuy ? 'buy' : 'sell'">{{ row.isBuy ? 'Buy' : 'Sell' }}</span>
            </td>
            <td class="r d-only">{{ row.qtyText }}</td>
            <td class="r d-only">{{ row.price }}</td>
            <td class="r c-total">{{ row.total }}</td>
            <td class="r c-profit" :class="{ none: row.profit.positive === null }">
              <span v-if="row.profit.positive === null" class="db-muted">—</span>
              <span v-else :class="tone(row.profit.positive)">{{ row.profit.text }}</span>
            </td>
            <td class="r c-act">
              <button
                type="button"
                class="ui-icon-btn danger"
                :aria-label="`Delete the ${row.isBuy ? 'buy' : 'sale'} of ${row.qtyText} ${row.symbol} on ${row.date}`"
                title="Delete"
                @click="store.requestDeleteTrade(row.index)"
              >
                <UiIcon name="trash" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
