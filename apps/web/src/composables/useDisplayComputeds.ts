import { computed } from 'vue';
import type { components } from '@portfolio-dashboard/shared';
import {
  computeProjection,
  formatMoney,
  formatSigned,
  type Currency,
  type SymbolClassifier,
  type SymbolMap,
} from '@portfolio-dashboard/shared';
import { assetColor } from '../components/dashboard/assetColors';

/**
 * The dashboard's view-models: the computeds that turn stored server state
 * into what the components render — the metric cards, the position and cash
 * tables, the allocation and P/L chart data, the trade-history rows, the
 * chart candles and the trend projection. Extracted from
 * `stores/dashboard.ts` as the follow-up cut after 4.1.
 *
 * Every member here is a pure `computed`: no API call, no reload, no write to
 * any ref. The only coupling to the owning store is the eleven getters below,
 * so this is the lowest-risk slice of the file — and the store destructures
 * the results under the exact names its return block (and the `.vue`
 * consumers) already used, so nothing downstream moves.
 *
 * The trade rows keep the bond branch exactly as it shipped, including its
 * `/ rate` conversion: no `type: 'bond'` symbol is configured, so the branch
 * is dormant, and a move must not change behaviour. `dashboard.test.ts`
 * drives the valuation view-models through the store; this slice's own
 * suite, `useDisplayComputeds.test.ts`, pins the row, candle and projection
 * derivations directly — that dormant branch included.
 */

type PortfolioValuation = components['schemas']['PortfolioValuation'];
type OhlcCandle = components['schemas']['OhlcCandle'];
type HistoryPoint = components['schemas']['HistoryPoint'];

/** The trade shape the history rows read — a structural subset of the store's `DashboardTrade`. */
export interface DisplayTrade {
  id?: string;
  symbol: string;
  side: string;
  qty: number;
  price?: number | null;
  profit?: number;
  time: string;
  cashEntryId?: string | null;
}

/** Everything the view-models derive from. All getters, so a computed never holds a setup-time snapshot. */
export interface DisplayComputedsDeps {
  /** The server's valuation payload — the single input of the five valuation view-models. */
  readonly valuation: () => PortfolioValuation | null;
  /** Spot price map as the server sent it; a missing symbol reads as `0`. */
  readonly prices: () => Record<string, number>;
  /** The store's price-load error, when the last load failed. */
  readonly priceError: () => string | null;
  /** Trades in time order, as the store holds them. */
  readonly trades: () => DisplayTrade[];
  /** Classifier deciding a symbol's display currency (`isBRLNonBond` etc.). */
  readonly classifier: () => SymbolClassifier;
  /** Symbol metadata (name, asset class): the tables' names and every asset's colour. */
  readonly symbols: () => SymbolMap;
  /** BRLUSD — one BRL in USD (~0.196). `0` means unknown, not parity. */
  readonly brlUsdRate: () => number;
  /** Which currency the cards (and the Market P/L chart) read in. */
  readonly cardsCurrency: () => Currency;
  /** Which chart series is selected; picks the candle source. */
  readonly activeMetric: () => 'value' | 'pnl';
  /** Portfolio-value OHLC candles. */
  readonly historyOHLC: () => OhlcCandle[];
  /** Profit/loss OHLC candles. */
  readonly pnlOHLC: () => OhlcCandle[];
  /** Whether the trend projection is switched on. */
  readonly projectionEnabled: () => boolean;
  /** Portfolio-value history points. */
  readonly history: () => HistoryPoint[];
}

/** Money for the tables: the app's one formatter, with a true minus sign. */
export function tableMoney(amount: number, currency: Currency): string {
  return formatMoney(amount, currency).replace('-', '−');
}

/** Signed money for P/L columns: `+$1,628.10`, `−R$ 364,00`. */
export function tableSigned(amount: number, currency: Currency): string {
  return formatSigned(amount, currency).replace(/^-/, '−');
}

/** A quantity without trailing zeros: 95, 0.47, 0.0762, 1,250.5. Six decimals below one unit, four above. */
export function formatQty(qty: number): string {
  const digits = Math.abs(qty) >= 1000 ? 2 : Math.abs(qty) >= 1 ? 4 : 6;
  return Number(qty.toFixed(digits)).toLocaleString('en-US', { maximumFractionDigits: digits });
}

const pctText = (pct: number): string => `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `24 Dec 2026`: the same on every machine, whatever its locale. */
export function dayText(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
const clockText = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function useDisplayComputeds(deps: DisplayComputedsDeps) {
  const priceOf = (s: string): number => deps.prices()[s] ?? 0;

  const metrics = computed(() => {
    const v = deps.valuation();
    const total = v?.total ?? 0;
    const invested = v?.invested ?? 0;
    return {
      total,
      invested,
      investedNet: v?.investedNet ?? 0,
      realized: v?.realized ?? 0,
      unrealized: v?.unrealized ?? 0,
      unrealizedPct: v?.unrealizedPct ?? 0,
      tickerValue: v?.tickerValue ?? 0,
      investedPct: v?.investedPct ?? 0,
      investedShareOfTotal: total > 0 ? (invested / total) * 100 : 0,
      breakEven: v?.breakEven ?? true,
      salesCount: v?.salesCount ?? 0,
    };
  });

  /** The cards' figures in both currencies, computed by the server (FU-1). */
  const moneySummary = computed(() => deps.valuation()?.summary ?? null);

  const zeroPriceAssets = computed(() => {
    const prices = deps.prices();
    return Object.keys(prices).filter((k) => prices[k] == null || prices[k] === 0);
  });
  const hasPriceError = computed(() => deps.priceError() !== null || zeroPriceAssets.value.length > 0);

  const positionRows = computed(() =>
    (deps.valuation()?.rows ?? [])
      .filter((row) => row.kind === 'position')
      .map((row) => {
        const currency: Currency = row.valueCurrency === 'BRL' ? 'BRL' : 'USD';
        const unknown = row.priceSource === 'none';
        const estimated = row.priceSource === 'history' || row.priceSource === 'trade' || row.priceSource === 'cost';
        const estimate = estimated ? '≈ ' : '';
        return {
          symbol: row.symbol,
          name: deps.symbols()[row.symbol]?.name ?? '',
          currency,
          color: assetColor(row.symbol, deps.symbols()),
          qty: formatQty(row.qty),
          avg: row.avgCost > 0 ? tableMoney(row.avgCost, currency) : '—',
          cur: unknown ? '—' : `${estimate}${tableMoney(row.currentPrice, currency)}`,
          value: unknown ? '—' : `${estimate}${tableMoney(row.value, currency)}`,
          pl: unknown ? '—' : `${estimate}${tableSigned(row.pl, row.plCurrency)}`,
          plPct: unknown ? '—' : `${estimate}${pctText(row.plPct)}`,
          estimated,
          positive: row.pl >= 0,
        };
      }),
  );

  /**
   * The two cash rows. Each shows its balance in its own currency (R$ for reais), with
   * the US$ value it adds to the portfolio beside it, and the interest it has earned.
   */
  const cashPositionRows = computed(() =>
    (deps.valuation()?.rows ?? [])
      .filter((row) => row.kind !== 'position')
      .map((row) => {
        const reais = row.kind === 'brl-cash';
        const detail = /\(([^)]+)\)/.exec(row.symbol)?.[1] ?? '';
        return {
          symbol: row.symbol,
          label: reais ? 'Reais cash' : 'Dollar cash',
          sub: reais ? detail || 'in reais' : 'interest-bearing',
          currency: (reais ? 'BRL' : 'USD') as Currency,
          color: assetColor(reais ? 'BRL' : 'Dollar', deps.symbols()),
          balance: reais ? tableMoney(row.qty, 'BRL') : tableMoney(row.value, 'USD'),
          value: tableMoney(row.value, 'USD'),
          pl: tableSigned(row.pl, row.plCurrency),
          plPct: pctText(row.plPct),
          positive: row.pl >= 0,
        };
      }),
  );

  const allocation = computed(() => {
    const slices = deps.valuation()?.allocation ?? [];
    return {
      labels: slices.map((slice) => slice.label),
      values: slices.map((slice) => slice.value),
      pcts: slices.map((slice) => slice.pct),
      colors: slices.map((slice) => assetColor(slice.label, deps.symbols())),
    };
  });

  /**
   * "Market P/L by source": each asset (open + what its sales realized) and the interest in each
   * currency, in the cards' currency. The server's figures, so the bars add up to the Market P/L card.
   */
  const marketBySource = computed(() => {
    const currency = deps.cardsCurrency();
    const bars = deps.valuation()?.summary?.[currency]?.bySource ?? [];
    return {
      currency,
      bars,
      labels: bars.map((b) => b.label),
      values: bars.map((b) => b.total),
      colors: bars.map((b) => (b.total >= 0 ? '#10b981' : '#ef4444')),
    };
  });

  const projection = computed(() => (deps.projectionEnabled() ? computeProjection(deps.history()) : []));

  const tradeRows = computed(() => {
    const rate = deps.brlUsdRate() || 1;
    const classifier = deps.classifier();
    return deps.trades().map((t) => {
      const symbol = t.symbol;
      const bond = classifier.isBRLBond(symbol);
      const currency: Currency = classifier.isBRLAsset(symbol) ? 'BRL' : 'USD';
      // A BRL bond's price is stored in US$, and shown in reais (dormant: no bond is configured).
      const toShown = (x: number): number => (bond ? x / rate : x);
      const raw = toShown(t.price || priceOf(symbol));
      const hasPrice = t.price !== null && t.price !== undefined;
      const sold = t.side === 'sell' && typeof t.profit === 'number';
      const profitShown = sold ? toShown(t.profit as number) : 0;
      const ms = new Date(t.time).getTime();
      return {
        id: t.id,
        time: new Date(t.time).toLocaleString(),
        date: dayText(ms),
        clock: clockText(ms),
        symbol,
        currency,
        color: assetColor(symbol, deps.symbols()),
        side: String(t.side).toUpperCase(),
        isBuy: t.side === 'buy',
        qty: t.qty,
        qtyText: formatQty(t.qty),
        price: hasPrice ? tableMoney(raw, currency) : '-',
        total: tableMoney(t.qty * raw, currency),
        profit: sold ? { text: tableSigned(profitShown, currency), positive: profitShown >= 0 } : { text: '-', positive: null },
        cashEntryId: t.cashEntryId ?? null,
      };
    });
  });

  const valueCandles = computed(() => {
    const source = deps.activeMetric() === 'pnl' ? deps.pnlOHLC() : deps.historyOHLC();
    return source.map((c) => ({
      time: Math.floor((c.ts ?? 0) / 1000),
      open: c.open ?? 0,
      high: c.high ?? 0,
      low: c.low ?? 0,
      close: c.close ?? 0,
    }));
  });

  return {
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
  };
}
