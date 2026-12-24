<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '../components/PageHeader.vue';
import { useDashboardStore } from '../stores/dashboard';
import { useDocumentTitle } from '../composables/useDocumentTitle';
import { useToast } from '../composables/useToast';
import AddTradeForm from '../components/dashboard/AddTradeForm.vue';
import AlertsPanel from '../components/dashboard/AlertsPanel.vue';
import AllocationPanel from '../components/dashboard/AllocationPanel.vue';
import AssetChartsSection from '../components/dashboard/AssetChartsSection.vue';
import CashPanel from '../components/dashboard/CashPanel.vue';
import MetricCards from '../components/dashboard/MetricCards.vue';
import PriceNotice from '../components/dashboard/PriceNotice.vue';
import UiIcon from '../components/ui/UiIcon.vue';
import PlByAssetChart from '../components/dashboard/PlByAssetChart.vue';
import PositionsTable from '../components/dashboard/PositionsTable.vue';
import TradeHistoryTable from '../components/dashboard/TradeHistoryTable.vue';
import ValueChart from '../components/dashboard/ValueChart.vue';

import '../../../../static/css/dashboard.css';

const store = useDashboardStore();
const { toasts } = useToast();
const route = useRoute();

useDocumentTitle('Portfolio Dashboard');

function tabFromUrl(): 'dashboard' | 'assetCharts' {
  return route.query.tab === 'assetCharts' ? 'assetCharts' : 'dashboard';
}

watch(
  tabFromUrl,
  (tab) => {
    if (store.tab !== tab) store.setTab(tab);
  },
  { immediate: true },
);

const REFRESH_MS = 60_000;
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(async () => {
  await store.load();
  timer = setInterval(async () => {
    await store.refresh();
    await store.loadTriggeredAlerts();
  }, REFRESH_MS);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div class="dashboard-page">
    <PageHeader title="Holdings" subtitle="Cash, positions, trades and alerts in one view">
      <template v-if="store.tab === 'dashboard'" #actions>
        <span class="db-ccy-label">Show figures in</span>
        <div class="ui-seg cards-seg" role="group" aria-label="Currency for the cards">
          <button
            v-for="c in ['USD', 'BRL'] as const"
            :key="c"
            type="button"
            :class="{ on: store.cardsCurrency === c }"
            :aria-pressed="store.cardsCurrency === c"
            @click="store.cardsCurrency = c"
          >
            {{ c === 'USD' ? 'US$' : 'R$' }}
          </button>
        </div>
      </template>
    </PageHeader>

    <div v-if="store.tab === 'dashboard'" class="db-stack-page">
      <PriceNotice />

      <MetricCards />

      <div class="db-row db-row-main">
        <section class="db-card">
          <header class="db-card-head">
            <h2 class="db-card-title">Portfolio value</h2>
            <div class="db-card-actions">
              <div class="ui-seg" role="group" aria-label="Series">
                <button
                  v-for="s in [
                    ['all', 'All'],
                    ['value', 'Value'],
                    ['pnl', 'P/L'],
                  ] as const"
                  :key="s[0]"
                  type="button"
                  :class="{ on: store.activeSeries === s[0] }"
                  :aria-pressed="store.activeSeries === s[0]"
                  @click="store.setMetric(s[0])"
                >
                  {{ s[1] }}
                </button>
              </div>
              <button
                type="button"
                class="ui-btn ui-btn-ghost ui-btn-sm"
                title="Show the trend projection"
                :aria-pressed="store.projectionEnabled"
                @click="store.toggleProjection()"
              >
                <UiIcon name="trend" />Projection
              </button>
            </div>
          </header>
          <div class="db-value-chart"><ValueChart /></div>
        </section>

        <AllocationPanel />
      </div>

      <PlByAssetChart />

      <PositionsTable />

      <div class="db-row db-row-half">
        <AddTradeForm />
        <CashPanel />
      </div>

      <TradeHistoryTable />

      <AlertsPanel />
    </div>

    <div v-show="store.tab === 'assetCharts'" class="card">
      <AssetChartsSection />
    </div>

    <div class="ui-toast-host" aria-live="polite">
      <div v-for="toast in toasts" :key="toast.id" class="ui-toast toast" :class="toast.kind" role="status">
        <UiIcon :name="toast.kind === 'error' ? 'alert' : 'check'" />
        <span>{{ toast.text }}</span>
      </div>
    </div>
  </div>
</template>
