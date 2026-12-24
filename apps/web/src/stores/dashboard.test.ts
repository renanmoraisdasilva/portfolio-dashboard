// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { network, stubNetwork, valuationCalls, type StubRoute } from '../test/networkHarness';
import { formatMoney } from '@portfolio-dashboard/shared';

const SYMBOLS = {
  BTC: { id: 'BTC', name: 'Bitcoin', type: 'crypto' },
  SPY: { id: 'SPY', name: 'S&P 500 ETF', type: 'stock' },
  BRLUSD: { id: 'BRLUSD', name: 'BRL to USD', type: 'currency' },
  BOVA11: { id: 'BOVA11', name: 'Ibovespa', type: 'stock', denominatedInBRL: true },
};

const VALUATION = {
  total: 42_635.13,
  invested: 42_507.89,
  investedNet: 38_548.88,
  realized: 3_959.01,
  unrealized: 127.25,
  unrealizedPct: 0.3,
  tickerValue: 20_283.13,
  investedPct: 47.57,
  breakEven: false,
  salesCount: 0,
  brlUsdRate: 0.196,
  lots: {},
  positions: { BTC: 0.05 },
  rows: [
    {
      symbol: 'BTC',
      kind: 'position',
      qty: 0.05,
      avgCost: 31_428,
      currentPrice: 64_002,
      value: 3_200.1,
      pl: 1_628.1,
      plPct: 103.6,
      valueCurrency: 'USD',
      plCurrency: 'USD',
    },
    {
      symbol: 'BRL (100% CDI)',
      kind: 'brl-cash',
      qty: 12_000,
      avgCost: 0.196,
      currentPrice: 0.196,
      value: 2_352,
      pl: 19_943.92,
      plPct: 166.2,
      valueCurrency: 'USD',
      plCurrency: 'BRL',
    },
  ],
  allocation: [{ label: 'BTC', value: 3_200.1, pct: 100 }],
  plByAsset: [{ symbol: 'BTC', pl: 1_628.1 }],
};

function defaultRoutes(): StubRoute[] {
  return [
    {
      match: (p) => p === '/api/config/symbols',
      body: { all: Object.keys(SYMBOLS), detailed: SYMBOLS, currencies: ['BRLUSD'] },
    },
    { match: (p) => p === '/api/prices', body: { BTC: 64_002, SPY: 500, BOVA11: 169.27, BRLUSD: 0.196 } },
    { match: (p) => p === '/api/portfolio/valuation', body: VALUATION },
    { match: (p) => p === '/api/trades', body: [] },
    {
      match: (p) => p === '/api/cash',
      body: { cashReais: 12_000, cashDollars: 20_000, interestReais: 19_943.92, interestDollars: 50 },
    },
    { match: (p) => p === '/api/interest/months', body: [] },
    { match: (p) => p === '/api/history', body: [] },
    { match: (p) => p === '/api/history/ohlc', body: [] },
    { match: (p) => p === '/api/alerts', body: [] },
    { match: (p) => p === '/api/cash/entries', body: [] },
  ];
}

const loadStore = async () => (await import('./dashboard')).useDashboardStore();

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  stubNetwork(defaultRoutes());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('dashboard store — a healthy server', () => {
  test('renders the server-owned valuation rather than deriving it', async () => {
    const store = await loadStore();
    await store.load();

    expect(store.metrics.total).toBe(42_635.13);
    expect(store.metrics.investedNet).toBe(38_548.88);
    expect(store.metrics.realized).toBe(3_959.01);
    expect(store.metrics.salesCount).toBe(0);
    expect(store.metrics.invested).toBe(42_507.89);
    expect(store.metrics.invested - store.metrics.investedNet).toBeCloseTo(store.metrics.realized, 6);
    expect(store.metrics.investedShareOfTotal).toBeCloseTo((42_507.89 / 42_635.13) * 100, 6);
    expect(store.metrics.investedPct).toBe(47.57);
    expect(store.metrics.investedShareOfTotal).not.toBeCloseTo(store.metrics.investedPct, 1);
    expect(store.positionRows).toEqual([
      expect.objectContaining({ symbol: 'BTC', value: '$3,200.10', pl: '+$1,628.10', plPct: '+103.60%' }),
    ]);
  });

  test('the BRL cash row shows its balance in reais, its US$ value beside it, and its interest in reais', async () => {
    const store = await loadStore();
    await store.load();

    const row = store.cashPositionRows[0];
    expect(row.symbol).toBe('BRL (100% CDI)');
    expect(row.label).toBe('Reais cash');
    expect(row.sub).toBe('100% CDI');
    expect(row.balance).toBe(formatMoney(12_000, 'BRL'));
    expect(row.value).toBe('$2,352.00');
    expect(row.pl).toBe(`+${formatMoney(19_943.92, 'BRL')}`);
  });

  test('a losing position signs its P/L with a minus, not a doubled sign', async () => {
    const losing = {
      ...VALUATION,
      rows: VALUATION.rows.map((row) => (row.symbol === 'BTC' ? { ...row, pl: -1_234.56, plPct: -39.28 } : row)),
    };
    stubNetwork(defaultRoutes().map((r) => (r.match('/api/portfolio/valuation') ? { ...r, body: losing } : r)));

    const store = await loadStore();
    await store.load();

    const row = store.positionRows[0];
    expect(row.pl).toBe('−$1,234.56');
    expect(row.pl.startsWith('+')).toBe(false);
    expect(row.positive).toBe(false);
    expect(row.plPct).toBe('−39.28%');
  });

  test('positions and cash rows are separate lists, as the table renders them', async () => {
    const store = await loadStore();
    await store.load();
    expect(store.positionRows.map((r) => r.symbol)).toEqual(['BTC']);
    expect(store.cashPositionRows.map((r) => r.symbol)).toEqual(['BRL (100% CDI)']);
  });

  test('the allocation slices carry the server percentages, not a local share', async () => {
    const store = await loadStore();
    await store.load();
    expect(store.allocation.labels).toEqual(['BTC']);
    expect(store.allocation.pcts).toEqual([100]);
    expect(store.allocation.colors).toHaveLength(1);
  });

  test('asks for the allocation variant the toggle is set to', async () => {
    const store = await loadStore();
    await store.load();
    expect(valuationCalls()[0]).toContain('cash=with-cash');

    store.setAllocationMode('investments');
    await vi.waitFor(() => expect(valuationCalls()).toHaveLength(2));
    expect(valuationCalls()[1]).toContain('cash=investments');
  });

  test('a second click on the same mode does not refetch', async () => {
    const store = await loadStore();
    await store.load();

    store.setAllocationMode('withCash');
    await new Promise((r) => setTimeout(r, 50));

    expect(valuationCalls()).toHaveLength(1);
  });
});

describe('dashboard store — where prices came from', () => {
  const withPrices = (body: Record<string, unknown>): StubRoute[] => [
    { match: (p) => p === '/api/prices', body: { cacheTTLms: 60_000, ...body } },
    ...defaultRoutes(),
  ];
  const loaded = async (body: Record<string, unknown>) => {
    stubNetwork(withPrices(body));
    const { useDashboardStore } = await import('./dashboard');
    const store = useDashboardStore();
    await store.load();
    return store;
  };

  test('a live quote with a provider in its meta is not called an estimate', async () => {
    const store = await loaded({
      BTC: 1,
      BTC_ts: Date.now(),
      BTC_meta: { source: 'coingecko' },
      BRLUSD: 0.2,
      BRLUSD_ts: Date.now(),
    });
    expect(store.staleWarning).toBeNull();
  });

  test('an estimate is named, with where it came from', async () => {
    const store = await loaded({ BTC: 1, BTC_ts: 1, BTC_meta: { estimatedFrom: 'trade' }, BRLUSD: 0.2, BRLUSD_ts: Date.now() });
    expect(store.staleWarning).toContain('No current price for BTC (last trade)');
  });

  test('a missing BRL/USD rate is stated, because totals are then unreliable', async () => {
    const store = await loaded({ BTC: 1, BTC_ts: Date.now() });
    expect(store.staleWarning).toContain('BRL amounts are counted 1:1');
  });
});

describe('dashboard store — a failing server', () => {
  test('keeps whatever loaded and names the endpoint that failed', async () => {
    stubNetwork(
      defaultRoutes().map((r) =>
        r.match('/api/prices') ? { ...r, status: 500, body: { error: 'price cache unavailable' } } : r,
      ),
    );

    const store = await loadStore();
    await store.load();

    expect(store.priceError).toContain('GET /prices');
    expect(valuationCalls()).toHaveLength(0);
  });

  test('a rejected request (server down) is an ApiError naming the path', async () => {
    network.offline = true;

    const store = await loadStore();
    await store.load();

    expect(store.priceError).toMatch(/\/(config\/symbols|trades|cash|prices)/);
  });
});
