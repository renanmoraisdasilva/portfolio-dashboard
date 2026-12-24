// @vitest-environment node
// Prices and snapshots, against a real database with only the network stubbed:
// what matters is what ends up stored, because it is what everything else reads.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-prices-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

vi.mock('./ntfyService', () => ({ sendAlertNotification: vi.fn().mockResolvedValue({ sent: true, status: 200 }) }));

const db = await import('../db');
const { refreshPrices, getPrices, fetchAndCacheAssetHistory } = await import('./priceFetcher');
const { computeAndInsertHistoryPoint, recomputeHistoryAt } = await import('./historyManager');
const { MIN_INTERVAL, ASSET_HISTORY_CACHE_TTL_MS } = await import('../config/priceFreshness');

type Reply = { status?: number; json?: unknown };

/** What each provider answers. Anything not listed fails, like an unreachable network. */
let replies: { coingecko?: Reply; exchange?: Reply; yahoo: Record<string, Reply> };
let fetched: string[];

const yahoo = (closes: Array<number | null>, currency?: string): Reply => ({
  json: {
    chart: {
      result: [
        {
          meta: currency ? { currency } : {},
          timestamp: closes.map((_, i) => 1_700_000_000 + i * 86_400),
          indicators: { quote: [{ close: closes }] },
        },
      ],
    },
  },
});
const empty: Reply = {
  json: { chart: { result: [{ meta: { currency: 'USD' }, timestamp: [], indicators: { quote: [{ close: [] }] } }] } },
};
const coingecko = (usd: number): Reply => ({
  json: { bitcoin: { usd }, ethereum: { usd: usd / 10 }, solana: { usd: usd / 100 } },
});

function reply(url: string): Reply | undefined {
  if (url.includes('coingecko')) return replies.coingecko;
  if (url.includes('exchangerate')) return replies.exchange;
  const ticker = /chart\/([^?]+)/.exec(url)?.[1];
  return ticker ? replies.yahoo[decodeURIComponent(ticker)] : undefined;
}

const allUp = () => {
  replies = {
    coingecko: coingecko(90_000),
    exchange: { json: { rates: { USD: 0.2 } } },
    yahoo: {
      SPY: yahoo([590], 'USD'),
      GLD: yahoo([330], 'USD'),
      IBIT: yahoo([52], 'USD'),
      IAU: yahoo([84], 'USD'),
      'BOVA11.SA': yahoo([182], 'BRL'),
      'IVVB11.SA': yahoo([425], 'BRL'),
    },
  };
};

const price = (symbol: string) =>
  db.getSync<{ price: number; ts: number }>('SELECT price, ts FROM price_cache WHERE symbol = ?', [symbol]);
const setPrice = (symbol: string, value: number, ts = Date.now()) =>
  db.runSync('INSERT OR REPLACE INTO price_cache (symbol, price, ts) VALUES (?, ?, ?)', [symbol, value, ts]);
const snapshots = () => db.allSync<Record<string, number>>('SELECT * FROM portfolio_snapshots ORDER BY ts ASC');
const addTrade = (symbol: string, qty: number, unitPrice: number, time = '2026-01-01T00:00:00.000Z', side = 'buy') =>
  db.runSync('INSERT INTO trades (id, symbol, side, qty, price, time) VALUES (?, ?, ?, ?, ?, ?)', [
    `${symbol}-${time}-${side}`,
    symbol,
    side,
    qty,
    unitPrice,
    time,
  ]);
const addCash = (currency: string, amount: number, ts = 1) =>
  db.runSync('INSERT INTO cash (id, currency, amount, description, ts) VALUES (?, ?, ?, ?, ?)', [
    `${currency}-${amount}-${ts}`,
    currency,
    amount,
    '',
    ts,
  ]);

beforeAll(async () => {
  await db.init();
});

afterAll(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const table of [
    'price_cache',
    'price_ticks',
    'trades',
    'cash',
    'interest',
    'portfolio_snapshots',
    'asset_chart_cache',
    'alerts',
  ]) {
    db.runSync(`DELETE FROM ${table}`);
  }
  fetched = [];
  allUp();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      fetched.push(url);
      const r = reply(url);
      if (!r) return Promise.reject(new TypeError('fetch failed'));
      return Promise.resolve(new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 }));
    }),
  );
});

describe('refreshing prices', () => {
  test('stores every provider, and records each as a tick with its source', async () => {
    await refreshPrices(true);

    expect(price('BTC')?.price).toBe(90_000);
    expect(price('SPY')?.price).toBe(590);
    expect(price('BOVA11')?.price).toBe(182);
    expect(price('BRLUSD')?.price).toBe(0.2);
    const sources = db.allSync<{ symbol: string; source: string }>('SELECT symbol, source FROM price_ticks');
    expect(sources).toEqual(
      expect.arrayContaining([
        { symbol: 'BTC', source: 'coingecko' },
        { symbol: 'SPY', source: 'yahoo' },
        { symbol: 'BRLUSD', source: 'exchangerate' },
      ]),
    );
  });

  test('getPrices reads what was stored', async () => {
    await refreshPrices(true);
    expect(await getPrices()).toMatchObject({ BTC: 90_000, SPY: 590 });
  });

  test('with every provider down, the last good prices stay', async () => {
    setPrice('BTC', 80_000, 1);
    setPrice('SPY', 500, 1);
    replies = { yahoo: {} };

    await refreshPrices(true);

    expect(price('BTC')).toMatchObject({ price: 80_000, ts: 1 });
    expect(price('SPY')).toMatchObject({ price: 500, ts: 1 });
  });

  test('one symbol failing does not stop the others', async () => {
    delete replies.yahoo.SPY;
    delete replies.coingecko;

    await refreshPrices(true);

    expect(price('SPY')).toBeUndefined();
    expect(price('GLD')?.price).toBe(330);
    expect(price('BRLUSD')?.price).toBe(0.2);
  });

  test('a failure does not leave it stuck, so the next refresh still runs', async () => {
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementationOnce(() => {
      throw new Error('disk gone');
    });
    await expect(refreshPrices(true)).rejects.toThrow('disk gone');
    spy.mockRestore();

    await refreshPrices(true);
    expect(price('SPY')?.price).toBe(590);
  });

  test('a second refresh while one is running does nothing', async () => {
    const first = refreshPrices(true);
    await refreshPrices(true);
    const during = fetched.filter((u) => u.includes('coingecko')).length;
    await first;
    expect(during).toBeLessThanOrEqual(1);
    expect(fetched.filter((u) => u.includes('coingecko'))).toHaveLength(1);
  });

  test('prices fetched moments ago are not fetched again, for any provider', async () => {
    await refreshPrices(true);
    fetched.length = 0;

    await refreshPrices();

    expect(fetched).toEqual([]);
  });

  test('once they are old enough, they are', async () => {
    await refreshPrices(true);
    db.runSync('UPDATE price_cache SET ts = ?', [Date.now() - MIN_INTERVAL - 1_000]);
    fetched.length = 0;

    await refreshPrices();

    expect(fetched.some((u) => u.includes('coingecko'))).toBe(true);
    expect(fetched.some((u) => u.includes('/SPY'))).toBe(true);
    expect(fetched.some((u) => u.includes('exchangerate'))).toBe(true);
  });

  test('force fetches regardless', async () => {
    await refreshPrices(true);
    fetched.length = 0;

    await refreshPrices(true);

    expect(fetched.some((u) => u.includes('coingecko'))).toBe(true);
    expect(fetched.some((u) => u.includes('/SPY'))).toBe(true);
  });
});

describe('a price in the wrong currency', () => {
  test('a fallback ticker priced in reais is never stored as a dollar price', async () => {
    setPrice('GLD', 330, 1);
    delete replies.yahoo.GLD;
    replies.yahoo['GLD.SA'] = yahoo([1_700], 'BRL');
    replies.yahoo['GLD11.SA'] = yahoo([1_700], 'BRL');

    await refreshPrices(true);

    expect(price('GLD')).toMatchObject({ price: 330, ts: 1 });
  });

  test('it moves on to the ticker in the right currency', async () => {
    delete replies.yahoo.GLD;
    replies.yahoo['GLD.SA'] = yahoo([1_700], 'BRL');
    replies.yahoo['GLD11.SA'] = yahoo([331], 'USD');

    await refreshPrices(true);

    expect(price('GLD')?.price).toBe(331);
  });

  test('IBIT is a USD asset, so its US listing is asked for first', async () => {
    await refreshPrices(true);

    expect(price('IBIT')?.price).toBe(52);
    expect(fetched.some((u) => u.includes('IBIT.SA'))).toBe(false);
  });

  test('a BRL asset takes a BRL price', async () => {
    await refreshPrices(true);
    expect(price('IVVB11')?.price).toBe(425);
  });

  test('a BRL asset refuses a dollar price', async () => {
    replies.yahoo['BOVA11.SA'] = yahoo([33], 'USD');
    replies.yahoo.BOVA11 = yahoo([33], 'USD');

    await refreshPrices(true);

    expect(price('BOVA11')).toBeUndefined();
  });

  test('a reply that does not state its currency is still used', async () => {
    replies.yahoo.SPY = yahoo([591]);
    await refreshPrices(true);
    expect(price('SPY')?.price).toBe(591);
  });

  test('the chart history makes the same check', async () => {
    delete replies.yahoo.GLD;
    replies.yahoo['GLD.SA'] = yahoo([1_700], 'BRL');
    replies.yahoo['GLD11.SA'] = yahoo([1_700], 'BRL');

    expect((await fetchAndCacheAssetHistory('GLD')).prices).toEqual([]);
  });
});

describe('saving a portfolio snapshot', () => {
  beforeEach(async () => {
    await refreshPrices(true);
    replies = { yahoo: {} };
  });

  test('saves the value, the amount invested, the gain and the rate', async () => {
    addTrade('BTC', 1, 80_000);
    addCash('USD', 1_000);
    addCash('BRL', 500);

    await computeAndInsertHistoryPoint({ note: 'test' });

    // 90,000 position + 1,000 + R$500 at 0.2 = 91,100; cost 80,000 + 1,100 cash = 81,100.
    expect(snapshots()[0]).toMatchObject({ v: 91_100, i: 81_100, p: 10_000, brlusd_rate: 0.2, note: 'test', manual: 0 });
  });

  test('a BRL asset is converted, with the rate', async () => {
    addTrade('BOVA11', 10, 100);

    await computeAndInsertHistoryPoint();

    expect(snapshots()[0].v).toBeCloseTo(10 * 182 * 0.2, 6);
  });

  test('is not saved while a held asset has no real quote', async () => {
    addTrade('NOPE', 1, 100);

    await expect(computeAndInsertHistoryPoint()).rejects.toThrow('Missing price for NOPE');

    expect(snapshots()).toEqual([]);
  });

  test.each([
    ['missing', () => db.runSync("DELETE FROM price_cache WHERE symbol = 'BRLUSD'")],
    ['zero', () => setPrice('BRLUSD', 0)],
  ])('is not saved with a BRL balance and the rate %s, which would count reais as dollars', async (_label, breakRate) => {
    addCash('BRL', 95_000);
    breakRate();

    await expect(computeAndInsertHistoryPoint()).rejects.toThrow('BRL/USD');

    expect(snapshots()).toEqual([]);
  });

  test('is not saved holding a BRL asset with no rate', async () => {
    addTrade('BOVA11', 10, 100);
    db.runSync("DELETE FROM price_cache WHERE symbol = 'BRLUSD'");

    await expect(computeAndInsertHistoryPoint()).rejects.toThrow('BRL/USD');
  });

  test('with nothing in BRL, the rate is not needed', async () => {
    addTrade('SPY', 1, 500);
    db.runSync("DELETE FROM price_cache WHERE symbol = 'BRLUSD'");

    await computeAndInsertHistoryPoint();

    expect(snapshots()[0]).toMatchObject({ v: 590, brlusd_rate: null });
  });

  test('a second one within 25 minutes is skipped, and returns the last', async () => {
    addTrade('SPY', 1, 500);
    const first = await computeAndInsertHistoryPoint();

    const second = await computeAndInsertHistoryPoint();

    expect(snapshots()).toHaveLength(1);
    expect(second?.id).toBe(first?.id);
  });

  test('after 25 minutes, another is saved', async () => {
    addTrade('SPY', 1, 500);
    await computeAndInsertHistoryPoint();
    db.runSync('UPDATE portfolio_snapshots SET ts = ?', [Date.now() - 26 * 60 * 1000]);

    await computeAndInsertHistoryPoint();

    expect(snapshots()).toHaveLength(2);
  });

  test('a manual one is always saved, and marked', async () => {
    addTrade('SPY', 1, 500);
    await computeAndInsertHistoryPoint();

    await computeAndInsertHistoryPoint({ manual: true });

    expect(snapshots()).toHaveLength(2);
    expect(snapshots()[1].manual).toBe(1);
  });

  test('a sold position counts its realized gain, not its old value', async () => {
    addTrade('SPY', 2, 500, '2026-01-01T00:00:00.000Z');
    addTrade('SPY', 1, 600, '2026-02-01T00:00:00.000Z', 'sell');

    await computeAndInsertHistoryPoint();

    // 1 SPY left at 590. No cash entries, so the buy was funded from outside ($1,000 in) and the
    // sale's $600 left the portfolio: net deposits $400. P/L is the total (FU-1): 90 open + 100 realized.
    expect(snapshots()[0]).toMatchObject({ v: 590, i: 400, p: 190 });
  });

  test('interest counts as realized', async () => {
    addTrade('SPY', 1, 500);
    db.runSync(
      "INSERT INTO interest (month, currency, amount, created_at) VALUES ('2026-01', 'USD', 10, 1), ('2026-01', 'BRL', 100, 1)",
    );

    await computeAndInsertHistoryPoint();

    expect(snapshots()[0].i).toBeCloseTo(500 - 10 - 100 * 0.2, 6);
  });
});

describe('a snapshot of a past date', () => {
  const at = (date: string) => Date.parse(`${date}T12:00:00.000Z`);
  const tick = (symbol: string, value: number, ts: number) =>
    db.runSync('INSERT INTO price_ticks (id, symbol, price, ts, source) VALUES (?, ?, ?, ?, ?)', [
      `${symbol}${ts}`,
      symbol,
      value,
      ts,
      'test',
    ]);

  beforeEach(() => {
    tick('SPY', 100, at('2026-01-01'));
    tick('SPY', 200, at('2026-02-01'));
    tick('BRLUSD', 0.2, at('2026-01-01'));
    tick('BRLUSD', 0.1, at('2026-02-01'));
  });

  test('uses the prices, trades and cash as they were then', async () => {
    addTrade('SPY', 1, 100, '2026-01-01T00:00:00.000Z');
    addTrade('SPY', 5, 200, '2026-02-15T00:00:00.000Z');
    addCash('USD', 10, at('2026-01-01'));
    addCash('USD', 999, at('2026-03-01'));

    expect(await recomputeHistoryAt(at('2026-01-15'))).toMatchObject({ v: 110, brlusd_rate: 0.2 });
  });

  test('with no prices that far back, it refuses', async () => {
    await expect(recomputeHistoryAt(at('2020-01-01'))).rejects.toThrow('No price_ticks');
  });

  test('with no rate by then and a BRL balance, it refuses', async () => {
    db.runSync("DELETE FROM price_ticks WHERE symbol = 'BRLUSD'");
    addCash('BRL', 100, at('2026-01-01'));

    await expect(recomputeHistoryAt(at('2026-01-15'))).rejects.toThrow('BRL/USD');
  });

  test('an asset with no price by then refuses, rather than valuing it at cost', async () => {
    addTrade('GLD', 1, 100, '2026-01-01T00:00:00.000Z');

    await expect(recomputeHistoryAt(at('2026-01-15'))).rejects.toThrow('Missing price for GLD');
  });
});

describe('chart history', () => {
  const cached = (data: string, ts: number, days = 60, interval = '1d') =>
    db.runSync('INSERT OR REPLACE INTO asset_chart_cache (symbol, days, interval, ts, data) VALUES (?, ?, ?, ?, ?)', [
      'SPY',
      days,
      interval,
      ts,
      data,
    ]);
  const series = JSON.stringify({ labels: ['old'], prices: [500] });

  test('a fresh copy is used without fetching', async () => {
    cached(series, Date.now());
    expect((await fetchAndCacheAssetHistory('SPY')).prices).toEqual([500]);
    expect(fetched).toEqual([]);
  });

  test('an expired copy is fetched again, and replaced', async () => {
    cached(series, Date.now() - ASSET_HISTORY_CACHE_TTL_MS['1d'] - 1_000);

    expect((await fetchAndCacheAssetHistory('SPY')).prices).toEqual([590]);

    const row = db.getSync<{ data: string }>("SELECT data FROM asset_chart_cache WHERE symbol = 'SPY'");
    expect(JSON.parse(row?.data ?? '{}').prices).toEqual([590]);
  });

  test('when the fetch fails, an expired copy is better than a blank chart', async () => {
    cached(series, 1);
    replies = { yahoo: {} };

    const result = await fetchAndCacheAssetHistory('SPY');

    expect(result.prices).toEqual([500]);
    expect(result.ts).toBe(1);
  });

  test('a corrupt copy is ignored, even if it is fresh', async () => {
    cached('{not json', Date.now());
    expect((await fetchAndCacheAssetHistory('SPY')).prices).toEqual([590]);
  });

  test('a corrupt copy is not used as the fallback either', async () => {
    cached('{not json', 1);
    replies = { yahoo: {} };
    expect((await fetchAndCacheAssetHistory('SPY')).prices).toEqual([]);
  });

  test('an empty reply is not cached, and the next ticker is tried', async () => {
    replies.yahoo.GLD = empty;
    replies.yahoo['GLD.SA'] = yahoo([331], 'USD');

    expect((await fetchAndCacheAssetHistory('GLD')).prices).toEqual([331]);
  });

  test('only empty replies cache nothing, so the next request tries again', async () => {
    replies.yahoo = { GLD: empty, 'GLD.SA': empty, 'GLD11.SA': empty };

    expect((await fetchAndCacheAssetHistory('GLD')).prices).toEqual([]);

    expect(db.allSync("SELECT * FROM asset_chart_cache WHERE symbol = 'GLD'")).toEqual([]);
  });

  test('a gap in the closes stays a gap, rather than a zero', async () => {
    replies.yahoo.SPY = yahoo([590, null, 592], 'USD');
    expect((await fetchAndCacheAssetHistory('SPY')).prices).toEqual([590, null, 592]);
  });

  test('a short range uses hourly data, cached separately', async () => {
    await fetchAndCacheAssetHistory('SPY', 5);
    await fetchAndCacheAssetHistory('SPY', 60);

    expect(fetched.filter((u) => u.includes('interval=1h'))).toHaveLength(1);
    expect(db.allSync("SELECT interval FROM asset_chart_cache WHERE symbol = 'SPY'")).toHaveLength(2);
  });

  test('an unknown symbol is empty, and fetches nothing', async () => {
    expect((await fetchAndCacheAssetHistory('NOPE')).prices).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
