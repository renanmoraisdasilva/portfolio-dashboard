import { all, get } from '../db';
import { resolvePrices } from './resolvedPrices';

vi.mock('../db', () => ({ all: vi.fn(), get: vi.fn() }));

const mockedAll = all as unknown as ReturnType<typeof vi.fn>;
const mockedGet = get as unknown as ReturnType<typeof vi.fn>;

let cache: unknown[];
let ticks: unknown[];
let trades: unknown[];
let snapshotRate: number | undefined;

beforeEach(() => {
  cache = [];
  ticks = [];
  trades = [];
  snapshotRate = undefined;
  mockedAll.mockImplementation((sql: string) => {
    if (sql.includes('price_cache')) return Promise.resolve(cache);
    if (sql.includes('price_ticks')) return Promise.resolve(ticks);
    return Promise.resolve(trades);
  });
  mockedGet.mockImplementation(() => Promise.resolve(snapshotRate ? { brlusd_rate: snapshotRate } : undefined));
});

describe('resolvePrices', () => {
  test('a current quote wins', async () => {
    cache = [{ symbol: 'BTC', price: 100, ts: 5, meta: null }];
    ticks = [{ symbol: 'BTC', price: 90, ts: 4 }];
    trades = [{ symbol: 'BTC', price: 80, time: '2026-01-01T00:00:00.000Z' }];

    const { prices, sources, timestamps } = await resolvePrices();

    expect(prices.BTC).toBe(100);
    expect(sources.BTC).toBe('live');
    expect(timestamps.BTC).toBe(5);
  });

  test('with no quote, the last recorded price is used', async () => {
    ticks = [{ symbol: 'BTC', price: 90, ts: 4 }];
    trades = [{ symbol: 'BTC', price: 80, time: '2026-01-01T00:00:00.000Z' }];

    const { prices, sources } = await resolvePrices();

    expect(prices.BTC).toBe(90);
    expect(sources.BTC).toBe('history');
  });

  test('with no history either, the last trade is used', async () => {
    trades = [
      { symbol: 'BTC', price: 80, time: '2026-01-01T00:00:00.000Z' },
      { symbol: 'BTC', price: 85, time: '2026-02-01T00:00:00.000Z' },
    ];

    const { prices, sources, timestamps } = await resolvePrices();

    expect(prices.BTC).toBe(85);
    expect(sources.BTC).toBe('trade');
    expect(timestamps.BTC).toBe(Date.parse('2026-02-01T00:00:00.000Z'));
  });

  test.each([0, -5, null])('a stored quote of %s counts as no quote', async (price) => {
    cache = [{ symbol: 'BTC', price, ts: 5, meta: null }];
    ticks = [{ symbol: 'BTC', price: 90, ts: 4 }];

    const { prices, sources } = await resolvePrices();

    expect(prices.BTC).toBe(90);
    expect(sources.BTC).toBe('history');
  });

  test('with nothing known, a symbol is absent rather than zero', async () => {
    cache = [{ symbol: 'BTC', price: 0, ts: 5, meta: null }];
    expect((await resolvePrices()).prices).toEqual({});
  });

  test('a malformed meta is ignored', async () => {
    cache = [{ symbol: 'BOVA11', price: 10, ts: 5, meta: '{not json' }];
    expect((await resolvePrices()).priceMeta).toEqual({});
  });

  describe('the BRL/USD rate', () => {
    test('uses the current quote', async () => {
      cache = [{ symbol: 'BRLUSD', price: 0.2, ts: 5, meta: null }];
      expect(await resolvePrices()).toMatchObject({ brlUsdRate: 0.2, rateSource: 'live' });
    });

    test('exposes USDBRL as the reciprocal quote, the reais price of a dollar', async () => {
      cache = [{ symbol: 'BRLUSD', price: 0.2, ts: 5, meta: null }];
      const resolved = await resolvePrices();
      expect(resolved.prices.USDBRL).toBe(5);
      expect(resolved.sources.USDBRL).toBe('live');
    });

    test('a live rate beats an older USDBRL trade price', async () => {
      cache = [{ symbol: 'BRLUSD', price: 0.2, ts: 5, meta: null }];
      trades = [{ symbol: 'USDBRL', price: 4.5, time: '2026-01-01T00:00:00.000Z' }];
      expect((await resolvePrices()).prices.USDBRL).toBe(5);
    });

    test('falls back to the last recorded rate', async () => {
      ticks = [{ symbol: 'BRLUSD', price: 0.19, ts: 4 }];
      snapshotRate = 0.18;
      expect(await resolvePrices()).toMatchObject({ brlUsdRate: 0.19, rateSource: 'history' });
    });

    test('then to the most recent snapshot', async () => {
      snapshotRate = 0.18;
      expect(await resolvePrices()).toMatchObject({ brlUsdRate: 0.18, rateSource: 'snapshot' });
    });

    test('and says so when there is none at all', async () => {
      expect(await resolvePrices()).toMatchObject({ brlUsdRate: null, rateSource: 'none' });
    });
  });
});
