<script setup lang="ts">
import { computed, ref } from 'vue';
import UiIcon from '../ui/UiIcon.vue';
import { ageText } from './priceAge';
import { useDashboardStore } from '../../stores/dashboard';

/**
 * What is wrong with the prices, in one place: a failed load (red), prices past
 * their refresh time (how old, and for which assets), and anything else the
 * store flagged, such as estimated prices or a missing exchange rate.
 */
const store = useDashboardStore();
const showAll = ref(false);

const stale = computed(() => store.stalePrices);
const staleSummary = computed(() => {
  const list = stale.value;
  if (list.length === 0) return null;
  const names = list.map((p) => p.symbol);
  const shown = names.slice(0, 3).join(', ');
  const rest = names.length - 3;
  return { age: ageText(list[0].ageMs), assets: rest > 0 ? `${shown} and ${rest} more` : shown };
});
</script>

<template>
  <div v-if="store.priceError" class="ui-notice danger price-notice" role="alert">
    <UiIcon name="alert" />
    <span>{{ store.priceError }}</span>
  </div>
  <div v-if="staleSummary" class="ui-notice price-notice" role="status">
    <UiIcon name="warn" />
    <div class="price-notice-text">
      <span>
        <b>Prices are up to {{ staleSummary.age }} old</b> for {{ staleSummary.assets }}. The last known values are shown.
      </span>
      <ul v-if="showAll" class="price-notice-list">
        <li v-for="p in stale" :key="p.symbol">
          {{ p.symbol }} <span>{{ ageText(p.ageMs) }}</span>
        </li>
      </ul>
    </div>
    <button v-if="stale.length > 0" type="button" class="price-notice-more" :aria-expanded="showAll" @click="showAll = !showAll">
      {{ showAll ? 'Hide' : 'Which ones' }}
    </button>
  </div>
  <div v-for="w in store.priceWarnings" :key="w" class="ui-notice price-notice" role="status">
    <UiIcon name="warn" />
    <span>{{ w }}</span>
  </div>
</template>
