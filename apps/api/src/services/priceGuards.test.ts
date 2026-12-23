import { all, get, run } from '../db';
import { computeAndInsertHistoryPoint } from './historyManager';
import { checkAndTriggerAlerts, refreshPrices } from './priceFetcher';

vi.mock('../db', () => ({ all: vi.fn(), get: vi.fn(), run: vi.fn(), runSync: vi.fn(), getSync: vi.fn(), transaction: vi.fn() }));
vi.mock('./ntfyService', () => ({ sendAlertNotification: vi.fn() }));

const mockedAll = all as unknown as ReturnType<typeof vi.fn>;
const mockedGet = get as unknown as ReturnType<typeof vi.fn>;
const mockedRun = run as unknown as ReturnType<typeof vi.fn>;

let tables: { alerts: unknown[]; trades: unknown[] };

const priceWrites = () =>
  mockedRun.mock.calls
    .filter(([sql]) => /INTO (price_cache|price_ticks)/.test(String(sql)))
    .map(([, params]) => params as unknown[]);

beforeEach(() => {
  tables = { alerts: [], trades: [] };
  mockedRun.mockReset();
  mockedRun.mockResolvedValue(undefined);
  mockedGet.mockReset();
  mockedGet.mockResolvedValue(undefined);
  mockedAll.mockReset();
  mockedAll.mockImplementation((sql: string) => {
    if (sql.includes('FROM alerts')) return Promise.resolve(tables.alerts);
    if (sql.includes('FROM trades')) return Promise.resolve(tables.trades);
    return Promise.resolve([]);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const json = url.includes('coingecko')
        ? { bitcoin: { usd: 0 }, ethereum: { usd: -1 }, solana: { usd: 150 } }
        : url.includes('yahoo')
          ? { chart: { result: [{ indicators: { quote: [{ close: [100, 0, null] }] } }] } }
          : { rates: { USD: -1 } };
      return Promise.resolve(new Response(JSON.stringify(json), { status: 200 }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a bad quote never reaches the database', () => {
  test('zero and negative prices from a provider are not stored', async () => {
    await refreshPrices(true);

    const writes = priceWrites();
    expect(writes.length).toBeGreaterThan(0);
    const prices = writes.map((params) => params.find((value) => typeof value === 'number'));
    for (const price of prices) expect(price).toBeGreaterThan(0);
  });

  test('a zero in a close series falls back to the last real close', async () => {
    await refreshPrices(true);
    const spy = priceWrites().find((params) => params.includes('SPY'));
    expect(spy).toContain(100);
  });
});

describe('estimates are never acted on as fact', () => {
  test('an alert does not fire on a stored zero', async () => {
    tables.alerts = [
      {
        id: 'a',
        symbol: 'BTC',
        alert_type: 'value',
        condition: 'below',
        threshold: 50,
        reference_price: 100,
        is_active: 1,
        is_dismissed: 0,
      },
    ];
    mockedGet.mockResolvedValue({ price: 0 });

    await checkAndTriggerAlerts();

    expect(mockedRun.mock.calls.filter(([sql]) => /UPDATE alerts/.test(String(sql)))).toEqual([]);
  });

  test('no history snapshot is saved while a held asset has no real quote', async () => {
    tables.trades = [{ symbol: 'BTC', side: 'buy', qty: 1, price: 100, time: '2026-01-01T00:00:00.000Z' }];

    await expect(computeAndInsertHistoryPoint({ note: 'test' })).rejects.toThrow('Missing price for BTC');

    expect(mockedRun.mock.calls.filter(([sql]) => /portfolio_snapshots/.test(String(sql)))).toEqual([]);
  });
});
