// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { ref } from 'vue';
import type { components } from '@portfolio-dashboard/shared';
import {
  computeProjection,
  createSymbolClassifier,
  formatMoney,
  formatSigned,
  type SymbolMap,
} from '@portfolio-dashboard/shared';
import { dayText, useDisplayComputeds, type DisplayComputedsDeps, type DisplayTrade } from './useDisplayComputeds';
import { assetColor } from '../components/dashboard/assetColors';

/**
 * Direct tests for the dashboard's view-models — the layer the store suite
 * reaches only through the assembled Pinia store. Everything here is a pure
 * computed behind eleven getters, so a test is a plain object literal: no
 * network harness, no Pinia, and the assertions describe rendered strings
 * rather than wiring.
 *
 * The composable hands back raw computed refs — Pinia unwraps them for the
 * store's consumers, so a direct call like this one reads `.value`.
 *
 * Three things this suite exists to pin:
 * - `tradeRows`' three currency branches — none of them is asserted anywhere
 *   else, and the bond branch is dormant in production (no `type: 'bond'`
 *   symbol is configured), so this is its only guard;
 * - the price-health derivations (`zeroPriceAssets`, `hasPriceError`), which
 *   the store suite only exercises as a pair;
 * - the getters contract itself: a computed reads live state, never a
 *   setup-time snapshot.
 */

type PortfolioValuation = components['schemas']['PortfolioValuation'];
type OhlcCandle = components['schemas']['OhlcCandle'];

const SYMBOLS: SymbolMap = {
  SPY: { type: 'stock' },
  BOVA11: { type: 'stock', denominatedInBRL: true },
  CDB: { type: 'bond', denominatedInBRL: true },
};

const VALUATION: PortfolioValuation = {
  total: 200,
  invested: 50,
  investedNet: 40,
  realized: 10,
  unrealized: 10,
  unrealizedPct: 25,
  tickerValue: 200,
  investedPct: 47.57,
  breakEven: false,
  rows: [],
  allocation: [],
  plByAsset: [],
  brlUsdRate: 0.25,
  salesCount: 0,
  summary: {
    USD: summaryView('USD', 200),
    BRL: summaryView('BRL', 800),
    undatedRecords: 0,
  },
};

function summaryView(currency: 'USD' | 'BRL', value: number): PortfolioValuation['summary']['USD'] {
  const part = { amount: 0, avgRate: null, effect: 0 };
  return {
    currency,
    value,
    netDeposits: value,
    totalPnl: 0,
    market: { total: 0, open: 0, realized: 0, sales: 0, interest: 0 },
    bySource: [],
    currencyEffect: { total: 0, rateNow: currency === 'USD' ? 0.25 : 4, broughtIn: part, booked: part },
    unreconciled: 0,
  };
}

const RATE = 0.25;
const TIME = '2026-01-02T12:00:00.000Z';

function makeVm(overrides: Partial<DisplayComputedsDeps> = {}) {
  return useDisplayComputeds({
    valuation: () => null,
    prices: () => ({}),
    priceError: () => null,
    trades: () => [],
    classifier: () => createSymbolClassifier(SYMBOLS),
    symbols: () => SYMBOLS,
    brlUsdRate: () => RATE,
    cardsCurrency: () => 'USD',
    activeMetric: () => 'value',
    historyOHLC: () => [],
    pnlOHLC: () => [],
    projectionEnabled: () => false,
    history: () => [],
    ...overrides,
  });
}

function trade(overrides: Partial<DisplayTrade> = {}): DisplayTrade {
  return { id: 't1', symbol: 'SPY', side: 'buy', qty: 1, price: 10, time: TIME, ...overrides };
}

describe('the metric and chart view-models on an absent valuation', () => {
  test('a missing valuation reads as zeroes, not as undefined', () => {
    const vm = makeVm();
    expect(vm.metrics.value.total).toBe(0);
    expect(vm.metrics.value.investedShareOfTotal).toBe(0);
    expect(vm.metrics.value.breakEven).toBe(true); // the server's default when it sends nothing
    expect(vm.allocation.value.labels).toEqual([]);
    expect(vm.allocation.value.colors).toEqual([]);
    expect(vm.marketBySource.value.values).toEqual([]);
  });

  test('the cards read the money summary as the server sent it, and nothing before it arrives (FU-1)', () => {
    expect(makeVm().moneySummary.value).toBeNull();
    expect(makeVm({ valuation: () => VALUATION }).moneySummary.value).toBe(VALUATION.summary);
  });

  test('investedShareOfTotal is a share of the total, not the server investedPct', () => {
    const vm = makeVm({ valuation: () => VALUATION });
    expect(vm.metrics.value.investedShareOfTotal).toBe(25); // 50 of 200
    expect(vm.metrics.value.investedPct).toBe(47.57);
  });

  describe('a position row, by where its price came from', () => {
    const row = (priceSource?: string, extra: object = {}) =>
      makeVm({
        valuation: () =>
          ({
            ...VALUATION,
            rows: [
              {
                symbol: 'BTC',
                kind: 'position',
                qty: 1,
                avgCost: 50,
                currentPrice: 60,
                value: 60,
                pl: 10,
                plPct: 20,
                valueCurrency: 'USD',
                plCurrency: 'USD',
                priceSource,
                ...extra,
              },
            ],
          }) as never,
      }).positionRows.value[0];

    test.each([undefined, 'live'])('%s is shown plainly', (source) => {
      expect(row(source).value).not.toContain('≈');
      expect(row(source).cur).not.toContain('≈');
    });

    test.each(['history', 'trade', 'cost'])('%s is marked as an estimate', (source) => {
      const shown = row(source);
      for (const text of [shown.cur, shown.value, shown.pl, shown.plPct]) expect(text).toContain('≈');
      expect(shown.avg).not.toContain('≈');
    });

    test('with no price at all it shows a dash, never a zero', () => {
      const shown = row('none', { avgCost: 0, currentPrice: 0, value: 0, pl: 0, plPct: 0 });
      expect([shown.avg, shown.cur, shown.value, shown.pl, shown.plPct]).toEqual(['—', '—', '—', '—', '—']);
    });
  });

  test('allocation colours follow each asset, not its position in the list', () => {
    const vm = makeVm({
      valuation: () => ({
        ...VALUATION,
        allocation: [
          { label: 'A', value: 1, pct: 60 },
          { label: 'B', value: 1, pct: 40 },
          { label: 'C', value: 1, pct: 0 },
        ],
      }),
    });
    expect(vm.allocation.value.colors).toEqual(['A', 'B', 'C'].map((s) => assetColor(s, SYMBOLS)));
    const reordered = makeVm({
      valuation: () => ({
        ...VALUATION,
        allocation: [
          { label: 'C', value: 1, pct: 50 },
          { label: 'A', value: 1, pct: 50 },
        ],
      }),
    });
    expect(reordered.allocation.value.colors).toEqual([assetColor('C', SYMBOLS), assetColor('A', SYMBOLS)]);
  });
});

describe('market P/L by source (FU-1)', () => {
  const bar = (key: string, total: number, currency: 'USD' | 'BRL' = 'USD') => ({
    key,
    label: key,
    kind: 'asset' as const,
    currency,
    open: total,
    realized: 0,
    total,
  });
  const withBars = (usd: ReturnType<typeof bar>[], brl: ReturnType<typeof bar>[]): PortfolioValuation => ({
    ...VALUATION,
    summary: {
      ...VALUATION.summary,
      USD: { ...VALUATION.summary.USD, bySource: usd },
      BRL: { ...VALUATION.summary.BRL, bySource: brl },
    },
  });

  test('reads the bars of the currency the cards are in, green for a gain and red for a loss', () => {
    const valuation = withBars([bar('WIN', 5), bar('LOSE', -5)], [bar('WIN', 25), bar('LOSE', -25)]);
    const usd = makeVm({ valuation: () => valuation }).marketBySource.value;
    expect(usd.values).toEqual([5, -5]);
    expect(usd.colors).toEqual(['#10b981', '#ef4444']);

    const brl = makeVm({ valuation: () => valuation, cardsCurrency: () => 'BRL' }).marketBySource.value;
    expect(brl.values).toEqual([25, -25]);
    expect(brl.currency).toBe('BRL');
  });
});

describe('price health', () => {
  test('a zero price is a load error even when nothing failed', () => {
    const vm = makeVm({ prices: () => ({ BTC: 100, BROKEN: 0 }) });
    expect(vm.zeroPriceAssets.value).toEqual(['BROKEN']);
    expect(vm.hasPriceError.value).toBe(true);
  });

  test('a failed load is an error even when no price is zero', () => {
    const vm = makeVm({ priceError: () => 'Could not load prices' });
    expect(vm.zeroPriceAssets.value).toEqual([]);
    expect(vm.hasPriceError.value).toBe(true);
  });

  test('a clean load with real prices is not an error', () => {
    const vm = makeVm({ prices: () => ({ BTC: 100 }) });
    expect(vm.hasPriceError.value).toBe(false);
  });
});

describe('trade rows', () => {
  test('a USD buy shows its price, its total and no profit', () => {
    const vm = makeVm({ trades: () => [trade({ qty: 2, price: 125.5 })] });
    const t = vm.tradeRows.value[0];
    expect(t.price).toBe('$125.50');
    expect(t.total).toBe('$251.00');
    expect(t.profit).toEqual({ text: '-', positive: null });
    expect(t.side).toBe('BUY');
    expect(t.isBuy).toBe(true);
    expect(t.time).toBe(new Date(TIME).toLocaleString());
  });

  test('a USD sell shows its profit signed, like a BRL one', () => {
    const vm = makeVm({ trades: () => [trade({ side: 'sell', profit: 12.5 })] });
    const t = vm.tradeRows.value[0];
    expect(t.isBuy).toBe(false);
    expect(t.profit).toEqual({ text: '+$12.50', positive: true });
  });

  test('a row carries what the table shows beside the figures', () => {
    const vm = makeVm({ trades: () => [trade({ qty: 0.5, price: 100, cashEntryId: 'c1' })] });
    const t = vm.tradeRows.value[0];
    expect(t.date).toBe(dayText(new Date(TIME).getTime()));
    expect(t.clock).toMatch(/^\d{2}:\d{2}$/);
    expect(t.qtyText).toBe('0.5');
    expect(t.currency).toBe('USD');
    expect(t.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(t.cashEntryId).toBe('c1');
  });

  test('a BRL non-bond trade formats price, total and profit in reais', () => {
    const vm = makeVm({
      trades: () => [trade({ symbol: 'BOVA11', qty: 10, price: 169.27, side: 'sell', profit: -30 })],
    });
    const t = vm.tradeRows.value[0];
    expect(t.price).toBe(formatMoney(169.27, 'BRL'));
    expect(t.total).toBe(formatMoney(1_692.7, 'BRL'));
    expect(t.profit).toEqual({ text: `−${formatMoney(30, 'BRL')}`, positive: false });
  });

  test('a trade with no stored price falls back to the live price for its total', () => {
    const vm = makeVm({ trades: () => [trade({ price: null })], prices: () => ({ SPY: 500 }) });
    const t = vm.tradeRows.value[0];
    expect(t.price).toBe('-');
    expect(t.total).toBe('$500.00');
  });

  test('the dormant bond branch converts dollars to reais at the shipped rate', () => {
    // Shipped behaviour, pinned as-is: the branch divides by the rate
    // (100 / 0.25 = 400), and no `type: 'bond'` symbol is configured, so this
    // test is the only thing that will notice the day one is. Changing the
    // arithmetic is a product decision, not a refactor.
    const vm = makeVm({ trades: () => [trade({ symbol: 'CDB', qty: 1, price: 100 })] });
    const t = vm.tradeRows.value[0];
    expect(t.price).toBe(formatMoney(400, 'BRL'));
    expect(t.total).toBe(formatMoney(400, 'BRL'));
  });

  test('a bond sell converts its profit at the same rate', () => {
    const vm = makeVm({ trades: () => [trade({ symbol: 'CDB', side: 'sell', price: 100, profit: 8 })] });
    expect(vm.tradeRows.value[0].profit).toEqual({ text: formatSigned(32, 'BRL'), positive: true });
  });

  test('an unknown bond rate reads as parity, not as a division by zero', () => {
    const vm = makeVm({ trades: () => [trade({ symbol: 'CDB', price: 100 })], brlUsdRate: () => 0 });
    expect(vm.tradeRows.value[0].price).toBe(formatMoney(100, 'BRL'));
  });
});

describe('candles and projection', () => {
  test('the candle series follows the selected metric and converts ms to s', () => {
    const valueCandles: OhlcCandle[] = [{ ts: 1_700_000_000_000, open: 10, high: 12, low: 9, close: 11 }];
    const pnlCandles: OhlcCandle[] = [{ ts: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5 }];
    const deps = { historyOHLC: () => valueCandles, pnlOHLC: () => pnlCandles };

    expect(makeVm(deps).valueCandles.value).toEqual([{ time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11 }]);
    expect(makeVm({ ...deps, activeMetric: () => 'pnl' as const }).valueCandles.value[0].close).toBe(1.5);
  });

  test('a candle with missing fields renders as zeroes, not undefined', () => {
    const vm = makeVm({ historyOHLC: () => [{ ts: 2000 }] });
    expect(vm.valueCandles.value).toEqual([{ time: 2, open: 0, high: 0, low: 0, close: 0 }]);
  });

  test('the projection is off by default and equals the shared calculator when on', () => {
    const history = [
      { ts: 1_700_000_000_000, v: 100 },
      { ts: 1_700_086_400_000, v: 110 },
    ];
    expect(makeVm({ history: () => history }).projection.value).toEqual([]);
    expect(makeVm({ history: () => history, projectionEnabled: () => true }).projection.value).toEqual(
      computeProjection(history),
    );
  });
});

describe('the getters contract', () => {
  test('a computed reads live state, never a setup-time snapshot', () => {
    const trades = ref<DisplayTrade[]>([trade({ id: 'first' })]);
    const vm = makeVm({ trades: () => trades.value });
    expect(vm.tradeRows.value.map((t) => t.id)).toEqual(['first']);

    trades.value = [...trades.value, trade({ id: 'second' })];
    expect(vm.tradeRows.value.map((t) => t.id)).toEqual(['first', 'second']);
  });
});
