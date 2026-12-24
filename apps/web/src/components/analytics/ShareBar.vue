<script setup lang="ts">
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import { fmtMoney, fmtPercent } from '../../composables/useAnalyticsFormat';

export interface ShareSlice {
  key: string;
  label: string;
  value: number;
  pct: number;
}

/**
 * A part-to-whole bar with a legend that names every segment, so identity never
 * rests on color alone. Colors follow the slice key, never its position.
 */
defineProps<{ slices: ShareSlice[]; colors: Record<string, string>; currency: ReportCurrency; label: string }>();
</script>

<template>
  <div class="an-share">
    <div
      class="an-share-bar"
      role="img"
      :aria-label="label + ': ' + slices.map((s) => `${s.label} ${fmtPercent(s.pct, 0)}`).join(', ')"
    >
      <div
        v-for="s in slices"
        :key="s.key"
        :style="{ flexGrow: s.pct, background: colors[s.key] ?? '#64748b' }"
        :title="`${s.label}: ${fmtPercent(s.pct, 1)}`"
      ></div>
    </div>
    <div class="an-share-legend">
      <div v-for="s in slices" :key="s.key" class="an-share-item">
        <i class="an-swatch" :style="{ background: colors[s.key] ?? '#64748b' }"></i>
        <span>{{ s.label }}</span>
        <b>{{ fmtPercent(s.pct, 0) }}</b>
        <em>{{ fmtMoney(s.value, currency) }}</em>
      </div>
    </div>
  </div>
</template>
