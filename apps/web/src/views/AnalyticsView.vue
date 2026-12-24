<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { ReportCurrency } from '@portfolio-dashboard/shared';
import PageHeader from '../components/PageHeader.vue';
import OverviewTab from '../components/analytics/OverviewTab.vue';
import RiskTab from '../components/analytics/RiskTab.vue';
import CashTab from '../components/analytics/CashTab.vue';
import HoldingsTab from '../components/analytics/HoldingsTab.vue';
import { PERIODS, PERIOD_LABELS, TABS, useAnalyticsStore, type AnalyticsTab } from '../stores/analytics';
import { useDocumentTitle } from '../composables/useDocumentTitle';

import '../../../../static/css/analytics.css';

const store = useAnalyticsStore();
const route = useRoute();
const router = useRouter();

useDocumentTitle('Analytics');

const TAB_LABELS: Record<AnalyticsTab, string> = { overview: 'Overview', risk: 'Risk', cash: 'Cash', holdings: 'Holdings' };
const CURRENCIES: ReportCurrency[] = ['USD', 'BRL'];

// The tab lives in the query string (not the hash, which the router would treat as a scroll target),
// so a tab can be bookmarked and survives a reload.
const tab = computed<AnalyticsTab>(() => {
  const q = route.query.tab;
  return typeof q === 'string' && (TABS as readonly string[]).includes(q) ? (q as AnalyticsTab) : 'overview';
});
const tabButtons = ref<HTMLButtonElement[]>([]);

function selectTab(next: AnalyticsTab, focus = false): void {
  void router.replace({ query: { ...route.query, tab: next === 'overview' ? undefined : next } });
  if (focus) void nextTick(() => tabButtons.value[TABS.indexOf(next)]?.focus());
}

function onTabKey(event: KeyboardEvent): void {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  const edge = { Home: 0, End: TABS.length - 1 }[event.key];
  if (step == null && edge == null) return;
  event.preventDefault();
  const index = edge ?? (TABS.indexOf(tab.value) + (step as number) + TABS.length) % TABS.length;
  selectTab(TABS[index], true);
}

function gotoTab(next: AnalyticsTab): void {
  selectTab(next);
  window.scrollTo({ top: 0 });
}

// From the report, so the label never runs ahead of the numbers while a new period loads.
const periodLabel = computed(() => PERIOD_LABELS[store.report?.period ?? store.analyticsPeriod]);
const asOf = computed(() =>
  store.report ? new Date(store.report.asOf).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : null,
);

onMounted(() => void store.load());
</script>

<template>
  <div class="analytics-page">
    <PageHeader title="Analytics" :subtitle="asOf ? `Updated ${asOf} · from daily closes` : 'Performance, risk and cash'" />

    <div class="an-tabbar">
      <div class="an-tabs" role="tablist" aria-label="Analytics sections" @keydown="onTabKey">
        <button
          v-for="t in TABS"
          :id="`an-tab-${t}`"
          :key="t"
          ref="tabButtons"
          type="button"
          role="tab"
          :aria-selected="tab === t"
          :aria-controls="`an-panel-${t}`"
          :tabindex="tab === t ? 0 : -1"
          @click="selectTab(t)"
        >
          {{ TAB_LABELS[t] }}
        </button>
      </div>
      <div class="an-controls">
        <div class="an-seg" role="group" aria-label="Period">
          <button
            v-for="p in PERIODS"
            :key="p"
            type="button"
            :class="{ active: store.analyticsPeriod === p }"
            :aria-pressed="store.analyticsPeriod === p"
            @click="store.setPeriod(p)"
          >
            {{ p }}
          </button>
        </div>
        <div class="an-seg" role="group" aria-label="Currency">
          <button
            v-for="c in CURRENCIES"
            :key="c"
            type="button"
            :class="{ active: store.analyticsCurrency === c }"
            :aria-pressed="store.analyticsCurrency === c"
            @click="store.setCurrency(c)"
          >
            {{ c === 'USD' ? 'US$' : 'R$' }}
          </button>
        </div>
      </div>
    </div>

    <p v-if="store.error" class="an-error" role="alert">{{ store.error }}</p>
    <p v-else-if="!store.report" class="an-empty an-loading">Loading analytics…</p>

    <div
      v-if="store.report"
      :id="`an-panel-${tab}`"
      role="tabpanel"
      :aria-labelledby="`an-tab-${tab}`"
      class="an-panel"
      :class="{ 'is-loading': store.loading }"
    >
      <OverviewTab
        v-if="tab === 'overview'"
        :report="store.report"
        :currency="store.report.currency"
        :period-label="periodLabel"
        @goto="gotoTab"
      />
      <RiskTab v-else-if="tab === 'risk'" :report="store.report" :currency="store.report.currency" />
      <CashTab
        v-else-if="tab === 'cash'"
        :report="store.report"
        :currency="store.report.currency"
        :save-emergency-fund="store.saveEmergencyFund"
      />
      <HoldingsTab v-else :report="store.report" :currency="store.report.currency" :period-label="periodLabel" />
    </div>
  </div>
</template>
