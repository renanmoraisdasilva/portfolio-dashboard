import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { components } from '@portfolio-dashboard/shared';
import { createSymbolClassifier, formatMoney, formatSigned, localDateString, type SymbolMap } from '@portfolio-dashboard/shared';
import { ApiError, request, useApi } from '../composables/useApi';
import { useAlerts } from '../composables/useAlerts';
import { useCashflow, type InterestMonth } from '../composables/useCashflow';
import { useDisplayComputeds } from '../composables/useDisplayComputeds';
import { useSettings } from '../composables/useSettings';
import { useTradeForm } from '../composables/useTradeForm';

export type Trade = components['schemas']['Trade'];

export interface TradeResult {
  ok: boolean;
  message: string;
}
export type CashEntry = components['schemas']['CashEntry'];
export type { Alert, TriggeredAlert } from '../composables/useAlerts';
export type OhlcCandle = components['schemas']['OhlcCandle'];
export type HistoryPoint = components['schemas']['HistoryPoint'];
export type SymbolMeta = components['schemas']['SymbolConfig'];
export type PortfolioValuation = components['schemas']['PortfolioValuation'];

export type Side = 'buy' | 'sell';
export type CashSource = 'USD' | 'BRL';
export type Currency = 'USD' | 'BRL';
export type Metric = 'value' | 'pnl';
export type Tab = 'dashboard' | 'assetCharts';

export type { InterestMonth };

export interface PriceMeta {
  priceBRL?: number;
  taxaCompra?: number;
  /** Set when this is not a current quote: the last recorded price, or the last trade's. */
  estimatedFrom?: 'history' | 'trade';
}

export interface DashboardTrade {
  id?: string;
  symbol: string;
  side: Side;
  qty: number;
  price?: number | null;
  profit?: number;
  time: string;
  /** The cash entry this trade created, when it moved cash. That entry can only be removed with the trade. */
  cashEntryId?: string | null;
  _tmpId?: string;
}

// The import formatter lives with the import tool; re-exported here because
// `dashboard.import.test.ts` has always imported it from this module.
export { importErrorMessage } from '../composables/useSettings';

const usd = (n: number): string => formatMoney(n, 'USD');
const brl = (n: number): string => formatMoney(n, 'BRL');
const signedUsd = (n: number): string => formatSigned(n, 'USD');

export const CHART_DAY_RANGES = [
  { days: 1825, label: '5Y', title: '5 Years' },
  { days: 730, label: '2Y', title: '2 Years' },
  { days: 365, label: '1Y', title: '1 Year' },
  { days: 180, label: '6M', title: '6 Months' },
  { days: 60, label: '60D', title: '60 Days' },
  { days: 30, label: '30D', title: '30 Days' },
  { days: 10, label: '10D', title: '10 Days' },
  { days: 5, label: '5D', title: '5 Days' },
] as const;

export const useDashboardStore = defineStore(
  'dashboard',
  () => {
    const api = useApi();

    const prices = ref<Record<string, number>>({});
    const priceMeta = ref<Record<string, PriceMeta>>({});
    const priceTimestamps = ref<Record<string, number>>({});
    const cacheTtlMs = ref(1_440_000);
    const trades = ref<DashboardTrade[]>([]);
    const history = ref<HistoryPoint[]>([]);
    const historyOHLC = ref<OhlcCandle[]>([]);
    const pnlOHLC = ref<OhlcCandle[]>([]);
    const brlUsdRate = ref(0);
    const symbolList = ref<string[]>([]);
    const symbolDetails = ref<SymbolMap>({});
    const currencySymbols = ref<string[]>([]);

    const allocationShowCash = ref(true);
    const allocCurrency = ref<Currency>('USD');
    /** Which currency the top cards read in, and whether their breakdown is open: view preferences, kept per browser. */
    const cardsCurrency = ref<Currency>('USD');
    const cardsBreakdownOpen = ref(false);

    const tab = ref<Tab>('dashboard');
    const activeSeries = ref<'all' | 'value' | 'pnl'>('value');
    const activeMetric = computed<Metric>(() => (activeSeries.value === 'pnl' ? 'pnl' : 'value'));
    const projectionEnabled = ref(false);
    const selectedDays = ref(60);
    const priceError = ref<string | null>(null);
    const staleWarning = ref<string | null>(null);
    /**
     * The same price problems as `staleWarning`, split for the notice: the symbols
     * whose cached price is past its TTL (with how old), and every other warning.
     */
    const stalePrices = ref<Array<{ symbol: string; ageMs: number }>>([]);
    const priceWarnings = ref<string[]>([]);
    const deleteTradeIndex = ref<number | null>(null);
    const loading = ref(false);

    const classifier = computed(() => createSymbolClassifier(symbolDetails.value));
    const isBRLAsset = (s: string): boolean => classifier.value.isBRLAsset(s);
    const isBRLNonBond = (s: string): boolean => classifier.value.isBRLNonBond(s);
    const isBRLBond = (s: string): boolean => classifier.value.isBRLBond(s);

    const positionQty = (symbol: string): number => valuation.value?.positions?.[symbol] ?? 0;

    const tradeableSymbols = computed(() =>
      symbolList.value.filter((s) => symbolDetails.value[s] && symbolDetails.value[s]?.type !== 'currency'),
    );

    /**
     * The trade form — state, setters and the delegation to the shared
     * arithmetic in `packages/shared/src/domain/tradeForm.ts`. Destructured
     * so the rest of this store (and its return block) refers to these names
     * exactly as before; the refs are the same objects the components bind.
     */
    const {
      formSide,
      formSymbol,
      formTradeSymbol,
      formCashSource,
      formCashSources,
      qtyInput,
      priceInput,
      tradeDate,
      totalInput,
      qtyPct,
      totalFromQty,
      qtyFromTotal,
      qtyFromPct,
      pctFromQty,
      setQty,
      setQtyPct,
      setPrice,
      setTotal,
      formatTotal,
      syncPriceToSymbol,
      setFormSide,
      setCashSource,
      resolvedTradePrice,
      resolvedCashAmount,
      resolvedTradeTime,
      setTradeDate,
      captureTradeForm,
      resetTradeForm,
    } = useTradeForm({
      classifier: () => classifier.value,
      brlUsdRate: () => brlUsdRate.value,
      cashUsd: () => cashDollars.value,
      cashBrl: () => cashReais.value,
      positionQty,
      prices: () => prices.value,
      priceMeta: () => priceMeta.value,
    });

    /**
     * Alerts and the settings modal's three tools — the second 4.1 slice,
     * the same shape as the trade form above: state and actions defined in
     * their own composable, destructured under the old names so nothing
     * downstream changes.
     */
    const {
      alerts,
      triggeredAlerts,
      alertRows,
      triggeredRows,
      loadAlerts,
      loadTriggeredAlerts,
      createAlert,
      deleteAlert,
      dismissAlert,
    } = useAlerts({ classifier: () => classifier.value });

    const { settingsOpen, exportData, importData, testNotify } = useSettings({
      fallbackSnapshot: () => ({
        trades: trades.value,
        history: history.value,
        cashReais: cashReais.value,
        cashDollars: cashDollars.value,
        interestReais: interestReais.value,
        interestDollars: interestDollars.value,
        interestReaisMonths: interestReaisMonths.value,
      }),
      afterImport: () => reloadAfterWrite(),
    });

    /**
     * Cash balances, the interest ledgers and the cash-entry log — the third
     * 4.1 slice. `reloadState` and `fetchPrices` keep writing into these refs
     * (they come back from the same destructure), and only the post-write
     * reload crosses back into this store.
     */
    const {
      cashReais,
      cashDollars,
      interestReais,
      interestDollars,
      interestReaisMonths,
      interestDollarsMonths,
      cdiRate,
      interestMonthsCollapsed,
      interestUSDMonthsCollapsed,
      entryCurrency,
      cashEntries,
      cashEntriesPage,
      cashEntriesPages,
      cashEntryRows,
      loadCashEntries,
      addCashEntry,
      deleteCashEntry,
      addInterestMonth,
      deleteInterestMonth,
    } = useCashflow({ afterWrite: () => reloadAfterWrite() });

    const priceOf = (s: string): number => prices.value[s] ?? 0;

    function normalizeTrade(t: Trade): DashboardTrade {
      return {
        id: t.id,
        symbol: t.symbol as string,
        side: (t.side ?? 'buy') as Side,
        qty: t.qty as number,
        price: t.price ?? null,
        profit: t.profit,
        time: t.time ?? new Date().toISOString(),
        cashEntryId: t.cash_entry_id ?? null,
      };
    }

    const valuation = ref<PortfolioValuation | null>(null);

    async function loadValuation(): Promise<void> {
      valuation.value = await request(
        api.GET('/portfolio/valuation', {
          params: { query: { cash: allocationShowCash.value ? 'with-cash' : 'investments' } },
        }),
        'GET',
        '/portfolio/valuation',
      );
    }

    /**
     * The view-models — metrics, the position/cash tables, the allocation and
     * P/L chart data, the trade-history rows, the candles and the projection.
     * Every member is a pure computed, so the only coupling is the eleven
     * getters below; the names come back unchanged for the return block.
     */
    const {
      metrics,
      moneySummary,
      zeroPriceAssets,
      hasPriceError,
      positionRows,
      cashPositionRows,
      allocation,
      marketBySource,
      projection,
      tradeRows,
      valueCandles,
    } = useDisplayComputeds({
      valuation: () => valuation.value,
      prices: () => prices.value,
      priceError: () => priceError.value,
      trades: () => trades.value,
      classifier: () => classifier.value,
      symbols: () => symbolDetails.value,
      brlUsdRate: () => brlUsdRate.value,
      cardsCurrency: () => cardsCurrency.value,
      activeMetric: () => activeMetric.value,
      historyOHLC: () => historyOHLC.value,
      pnlOHLC: () => pnlOHLC.value,
      projectionEnabled: () => projectionEnabled.value,
      history: () => history.value,
    });

    /** A sale at no price: allowed, for writing off a worthless position, but rare enough to confirm. */
    function isZeroPriceSale(): boolean {
      return formSide.value === 'sell' && parseFloat(qtyInput.value) > 0 && resolvedTradePrice() === 0;
    }

    async function addTrade(): Promise<TradeResult> {
      const qty = parseFloat(qtyInput.value);
      const price = resolvedTradePrice();
      // Checked before the form is reset, so a rejected trade keeps what was typed.
      if (!(qty > 0)) return { ok: false, message: 'Enter a quantity greater than zero' };
      if (price === null) return { ok: false, message: `Enter a price: there is no market quote for ${formSymbol.value}` };
      if (price < 0) return { ok: false, message: 'The price cannot be negative' };
      if (formSide.value === 'buy' && price === 0) return { ok: false, message: 'A buy needs a price above zero' };

      const time = resolvedTradeTime();
      if (!time) return { ok: false, message: 'The trade date cannot be in the future' };
      // A currency pair stores its direction under the matching symbol.
      const symbol = formTradeSymbol.value;

      const trade: DashboardTrade = {
        symbol,
        side: formSide.value,
        qty,
        price,
        time,
        _tmpId: `tmp-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      };
      trades.value.push(trade);
      // Read before the reset, which puts the asset back to BTC and so the source to USD.
      const cashSource = formCashSource.value;
      const cashAmount = resolvedCashAmount();
      const restoreForm = captureTradeForm();
      resetTradeForm();

      try {
        const data = await request(
          api.POST('/trades', {
            body: {
              symbol: trade.symbol,
              side: trade.side,
              qty: trade.qty,
              price,
              time: trade.time,
              cashSource,
              cashAmount,
            },
          }),
          'POST',
          '/trades',
        );
        if (!data) throw new ApiError('POST', '/trades', 200, 'Server rejected trade');

        const idx = trades.value.findIndex((t) => t._tmpId === trade._tmpId);
        if (idx >= 0 && data.trade) {
          trades.value[idx] = normalizeTrade(data.trade);
          // The trade is saved from here on. A failed refresh must not report it as
          // failed, or it would be submitted again.
          await Promise.all([loadCashEntries(1), reloadAfterWrite(), loadTriggeredAlerts()]).catch((err) =>
            console.warn('[dashboard] reload after trade failed:', err),
          );
          if (data.cashEntry) {
            const entry = data.cashEntry;
            const amount = Math.abs(entry.amount ?? 0);
            const formatted =
              entry.currency === 'BRL'
                ? amount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            return {
              ok: true,
              message: `Trade recorded. Cash ${trade.side === 'buy' ? 'deducted' : 'added'}: ${entry.currency === 'BRL' ? 'R$ ' : '$'}${formatted} ${entry.currency}`,
            };
          }
        }
        return { ok: true, message: 'Trade recorded' };
      } catch (err) {
        console.warn('[dashboard] add trade failed:', err);
        restoreForm();
        await reloadState().catch(() => undefined);
        return { ok: false, message: err instanceof ApiError ? err.message : `Error: ${String(err)}` };
      }
    }

    function requestDeleteTrade(index: number): void {
      deleteTradeIndex.value = index;
    }

    /** Returns why the trade could not be deleted, or null. A refused trade stays in the list. */
    async function confirmDeleteTrade(): Promise<string | null> {
      const idx = deleteTradeIndex.value;
      if (idx === null) return null;
      const t = trades.value[idx];
      deleteTradeIndex.value = null;
      if (t?.id) {
        try {
          await request(api.DELETE('/trades/{id}', { params: { path: { id: t.id } } }), 'DELETE', '/trades/{id}');
        } catch (err) {
          console.warn('[dashboard] delete trade failed:', err);
          return err instanceof ApiError ? err.message : 'Failed to delete trade';
        }
      }
      trades.value.splice(idx, 1);
      await reloadAfterWrite().catch((err) => console.warn('[dashboard] reload after delete failed:', err));
      return null;
    }

    async function loadSymbols(): Promise<void> {
      if (symbolList.value.length > 0) return;
      const data = await request(api.GET('/config/symbols'), 'GET', '/config/symbols');
      if (data) {
        symbolList.value = data.all ?? [];
        symbolDetails.value = (data.detailed ?? {}) as SymbolMap;
        currencySymbols.value = data.currencies ?? [];
      } else {
        symbolList.value = ['BTC', 'ETH', 'SOL', 'SPY', 'GLD', 'IBIT', 'BRLUSD'];
        symbolDetails.value = {};
        currencySymbols.value = ['BRLUSD'];
      }
    }

    async function fetchPrices(): Promise<void> {
      priceError.value = null;
      const data = await request(api.GET('/prices'), 'GET', '/prices');
      const nextPrices: Record<string, number> = {};
      const nextMeta: Record<string, PriceMeta> = {};
      const nextTs: Record<string, number> = {};
      let ttl = 1_440_000;

      for (const [key, value] of Object.entries(data ?? {})) {
        if (key === 'cacheTTLms') {
          ttl = Number(value) || ttl;
          continue;
        }
        if (key.endsWith('_meta')) {
          nextMeta[key.slice(0, -5)] = value as PriceMeta;
          continue;
        }
        if (key.endsWith('_ts')) {
          nextTs[key.slice(0, -3)] = Number(value);
          continue;
        }
        nextPrices[key] = value as number;
      }

      prices.value = nextPrices;
      priceMeta.value = nextMeta;
      priceTimestamps.value = nextTs;
      cacheTtlMs.value = ttl;
      if (typeof nextPrices.BRLUSD === 'number') brlUsdRate.value = nextPrices.BRLUSD;
      if (typeof nextPrices.CDI === 'number') cdiRate.value = nextPrices.CDI;

      const held = new Set(trades.value.map((t) => t.symbol));
      const estimated = Object.keys(nextMeta).filter((s) => nextMeta[s].estimatedFrom && s !== 'BRLUSD');
      const unpriced = [...held].filter((s) => !(nextPrices[s] > 0));
      const stale = Object.keys(nextPrices).filter((s) => {
        const ts = nextTs[s];
        return !nextMeta[s]?.estimatedFrom && typeof ts === 'number' && Date.now() - ts > ttl;
      });

      const warnings: string[] = [];
      if (estimated.length > 0) {
        const label = (s: string): string =>
          `${s} (${nextMeta[s].estimatedFrom === 'trade' ? 'last trade' : 'last recorded price'})`;
        warnings.push(`No current price for ${estimated.map(label).join(', ')}. Values marked ≈ are estimates.`);
      }
      if (unpriced.length > 0) warnings.push(`No price has ever been recorded for ${unpriced.join(', ')}.`);
      if (stale.length > 0) {
        const age = (s: string): string => `${s} (${Math.round((Date.now() - nextTs[s]) / 60000)}m)`;
        warnings.push(`Price may be stale for: ${stale.map(age).join(', ')}. Displaying cached values.`);
      }
      if (!(nextPrices.BRLUSD > 0))
        warnings.push('No BRL/USD rate has ever been recorded, so BRL amounts are counted 1:1 in USD totals.');
      else if (nextMeta.BRLUSD?.estimatedFrom) warnings.push('No current BRL/USD rate. Using the last one recorded.');
      staleWarning.value = warnings.length > 0 ? warnings.join(' ') : null;
      stalePrices.value = stale.map((s) => ({ symbol: s, ageMs: Date.now() - nextTs[s] })).sort((a, b) => b.ageMs - a.ageMs);
      priceWarnings.value = warnings.filter((w) => !w.startsWith('Price may be stale'));

      const zeroed = Object.keys(nextPrices).filter((k) => nextPrices[k] == null || nextPrices[k] === 0);
      if (zeroed.length > 0) {
        priceError.value = `Price for ${zeroed.join(', ')} is 0. This usually means the price could not be fetched.`;
      }
    }

    /** After anything that changes trades or cash: the cards and positions come from the valuation. */
    async function reloadAfterWrite(): Promise<void> {
      await Promise.all([reloadState(), loadValuation()]);
    }

    async function reloadState(): Promise<void> {
      const [tradeRows, cash, brlMonths, usdMonths] = await Promise.all([
        request(api.GET('/trades'), 'GET', '/trades'),
        request(api.GET('/cash'), 'GET', '/cash'),
        request(api.GET('/interest/months', { params: { query: { currency: 'BRL' } } }), 'GET', '/interest/months'),
        request(api.GET('/interest/months', { params: { query: { currency: 'USD' } } }), 'GET', '/interest/months'),
      ]);

      trades.value = (tradeRows ?? []).filter((t) => Boolean(t.symbol) && typeof t.qty === 'number').map(normalizeTrade);

      cashReais.value = Number(cash?.cashReais) || 0;
      cashDollars.value = Number(cash?.cashDollars) || 0;
      interestReais.value = Number(cash?.interestReais) || 0;
      interestDollars.value = Number(cash?.interestDollars) || 0;
      interestReaisMonths.value = (brlMonths ?? []) as InterestMonth[];
      interestDollarsMonths.value = (usdMonths ?? []) as InterestMonth[];
    }

    async function loadHistorySeries(): Promise<void> {
      const rows = await request(api.GET('/history', { params: { query: { range: 'all' } } }), 'GET', '/history');
      if (Array.isArray(rows)) history.value = rows;

      const [valueCandles, pnlCandles] = await Promise.all([
        request(api.GET('/history/ohlc', { params: { query: { range: 'all', metric: 'value' } } }), 'GET', '/history/ohlc'),
        request(api.GET('/history/ohlc', { params: { query: { range: 'all', metric: 'pnl' } } }), 'GET', '/history/ohlc'),
      ]);

      if (Array.isArray(valueCandles) && valueCandles.length > 0) historyOHLC.value = valueCandles;
      else if (history.value.length > 0) {
        historyOHLC.value = history.value.map((h) => ({
          ts: h.ts ?? 0,
          open: h.v ?? 0,
          high: h.v ?? 0,
          low: h.v ?? 0,
          close: h.v ?? 0,
        }));
      }
      if (Array.isArray(pnlCandles) && pnlCandles.length > 0) pnlOHLC.value = pnlCandles;
    }

    async function refresh(): Promise<void> {
      await loadSymbols();
      await fetchPrices();
      await loadHistorySeries();
      await loadValuation();
    }

    async function load(): Promise<void> {
      loading.value = true;
      try {
        await Promise.all([reloadState(), loadSymbols()]);
        await refresh();
        await Promise.all([loadAlerts(), loadTriggeredAlerts(), loadCashEntries()]);
        if (!tradeDate.value) tradeDate.value = localDateString();
      } catch (err) {
        console.warn('[dashboard] load failed:', err);
        priceError.value = err instanceof ApiError ? err.message : 'Could not load the dashboard';
      } finally {
        loading.value = false;
      }
    }

    function setTab(next: Tab): void {
      tab.value = next;
    }

    function setAllocationMode(mode: 'withCash' | 'investments'): void {
      if (allocationShowCash.value === (mode === 'withCash')) return;
      allocationShowCash.value = mode === 'withCash';
      loadValuation().catch((err) => console.warn('[dashboard] allocation valuation failed:', err));
    }

    function setAllocCurrency(next: Currency): void {
      allocCurrency.value = next;
    }

    function setMetric(series: 'all' | 'value' | 'pnl'): void {
      activeSeries.value = series;
    }

    function toggleProjection(): void {
      projectionEnabled.value = !projectionEnabled.value;
    }

    function setChartDays(days: number): void {
      selectedDays.value = days;
    }

    return {
      prices,
      priceMeta,
      trades,
      history,
      historyOHLC,
      pnlOHLC,
      cashReais,
      cashDollars,
      interestReais,
      interestDollars,
      interestReaisMonths,
      interestDollarsMonths,
      cdiRate,
      brlUsdRate,
      symbolList,
      symbolDetails,
      currencySymbols,
      allocationShowCash,
      allocCurrency,
      cardsCurrency,
      cardsBreakdownOpen,
      interestMonthsCollapsed,
      interestUSDMonthsCollapsed,
      tab,
      activeSeries,
      activeMetric,
      projectionEnabled,
      selectedDays,
      entryCurrency,
      cashEntries,
      cashEntriesPage,
      cashEntriesPages,
      cashEntryRows,
      alerts,
      triggeredAlerts,
      alertRows,
      triggeredRows,
      priceError,
      staleWarning,
      stalePrices,
      priceWarnings,
      settingsOpen,
      deleteTradeIndex,
      loading,
      formSide,
      formSymbol,
      formTradeSymbol,
      formCashSource,
      formCashSources,
      qtyInput,
      priceInput,
      tradeDate,
      totalInput,
      qtyPct,
      tradeableSymbols,
      metrics,
      moneySummary,
      hasPriceError,
      zeroPriceAssets,
      positionRows,
      cashPositionRows,
      tradeRows,
      allocation,
      marketBySource,
      projection,
      valueCandles,
      isBRLAsset,
      isBRLNonBond,
      isBRLBond,
      priceOf,
      usd,
      brl,
      signedUsd,
      totalFromQty,
      qtyFromTotal,
      qtyFromPct,
      pctFromQty,
      resolvedTradePrice,
      resolvedCashAmount,
      resolvedTradeTime,
      setTradeDate,
      captureTradeForm,
      load,
      refresh,
      reloadState,
      fetchPrices,
      addTrade,
      isZeroPriceSale,
      requestDeleteTrade,
      confirmDeleteTrade,
      addInterestMonth,
      deleteInterestMonth,
      loadCashEntries,
      addCashEntry,
      deleteCashEntry,
      loadAlerts,
      loadTriggeredAlerts,
      createAlert,
      deleteAlert,
      dismissAlert,
      exportData,
      importData,
      testNotify,
      setTab,
      setAllocationMode,
      setAllocCurrency,
      setMetric,
      toggleProjection,
      setChartDays,
      setQty,
      setQtyPct,
      setPrice,
      setTotal,
      formatTotal,
      syncPriceToSymbol,
      setFormSide,
      setCashSource,
      resetTradeForm,
    };
  },
  {
    persist: [
      'allocationShowCash',
      'allocCurrency',
      'cardsCurrency',
      'cardsBreakdownOpen',
      'interestMonthsCollapsed',
      'interestUSDMonthsCollapsed',
    ],
  },
);
