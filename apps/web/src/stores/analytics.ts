import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { ANALYTICS_PERIODS, type AnalyticsPeriod, type ReportCurrency, type components } from '@portfolio-dashboard/shared';
import { ApiError, request, useApi } from '../composables/useApi';

export type AnalyticsReport = components['schemas']['AnalyticsReport'];
export type AnalyticsPerformance = components['schemas']['AnalyticsPerformance'];
export type EmergencyFundSetting = components['schemas']['EmergencyFundSetting'];

export const PERIODS = ANALYTICS_PERIODS;
export const TABS = ['overview', 'risk', 'cash', 'holdings'] as const;
export type AnalyticsTab = (typeof TABS)[number];

export const PERIOD_LABELS: Record<AnalyticsPeriod, string> = {
  '1W': 'past week',
  '1M': 'past month',
  '3M': 'past 3 months',
  YTD: 'this year',
  '1Y': 'past year',
  ALL: 'since you started',
};

/**
 * The analytics page reads one server-computed report per period and currency.
 * Nothing here does arithmetic on it: the store only chooses what to ask for,
 * and drops a reply that a newer request has overtaken. The emergency-fund
 * target is a server setting (it travels with the data and the backup), read
 * back through the report.
 */
export const useAnalyticsStore = defineStore(
  'analytics',
  () => {
    const api = useApi();

    // View preferences only, persisted per browser under names distinct from other stores' keys.
    const analyticsPeriod = ref<AnalyticsPeriod>('ALL');
    const analyticsCurrency = ref<ReportCurrency>('USD');

    const report = ref<AnalyticsReport | null>(null);
    const loading = ref(false);
    const error = ref<string | null>(null);
    let latestRequest = 0;

    async function load(): Promise<void> {
      // Values restored from localStorage are not trusted to still be valid.
      if (!PERIODS.includes(analyticsPeriod.value)) analyticsPeriod.value = 'ALL';
      if (analyticsCurrency.value !== 'USD' && analyticsCurrency.value !== 'BRL') analyticsCurrency.value = 'USD';

      const requestId = ++latestRequest;
      loading.value = true;
      error.value = null;
      try {
        const data = await request(
          api.GET('/analytics', {
            params: {
              query: { period: analyticsPeriod.value, currency: analyticsCurrency.value },
            },
          }),
          'GET',
          '/analytics',
        );
        if (requestId !== latestRequest) return;
        report.value = data;
      } catch (err) {
        if (requestId !== latestRequest) return;
        error.value = err instanceof ApiError ? err.message : 'Could not load analytics';
        console.warn('[analytics] load failed:', err);
      } finally {
        if (requestId === latestRequest) loading.value = false;
      }
    }

    function setPeriod(period: AnalyticsPeriod): void {
      if (PERIODS.includes(period)) analyticsPeriod.value = period;
    }

    function setCurrency(currency: ReportCurrency): void {
      analyticsCurrency.value = currency;
    }

    /** Saves the target on the server, then reloads the report. Returns an error message, or null on success. */
    async function saveEmergencyFund(setting: EmergencyFundSetting): Promise<string | null> {
      try {
        await request(api.PUT('/settings/emergency-fund', { body: setting }), 'PUT', '/settings/emergency-fund');
      } catch (err) {
        return err instanceof ApiError ? err.message : 'Could not save the emergency fund target';
      }
      await load();
      return null;
    }

    watch([analyticsPeriod, analyticsCurrency], () => void load());

    return {
      analyticsPeriod,
      analyticsCurrency,
      report,
      loading,
      error,
      load,
      setPeriod,
      setCurrency,
      saveEmergencyFund,
    };
  },
  { persist: ['analyticsPeriod', 'analyticsCurrency'] },
);
