// @vitest-environment node
// Against a real database: the report is mostly SQL feeding the shared
// functions, and a mock could not show that the queries and the arithmetic agree.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AnalyticsReport } from '../services/analyticsReport';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-analytics-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const db = await import('../db');
const { default: analyticsRouter } = await import('./analytics');
const { invalidateResponseCaches } = await import('../services/responseCache');
const { parseSgsResponse, parseYahooYieldResponse, refreshBenchmarkRates, loadBenchmarkRates } =
  await import('../services/benchmarkRates');

const DAY = 86_400_000;
const NOW = Date.now();
const dayAgo = (n: number) => NOW - n * DAY;
const iso = (ts: number) => new Date(ts).toISOString().slice(0, 10);

let server: ReturnType<express.Express['listen']>;
let base: string;

beforeAll(async () => {
  await db.init();
  const app = express();
  app.use('/api/analytics', analyticsRouter);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/analytics`;
});

afterAll(() => {
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function clearTables(): void {
  for (const t of [
    'portfolio_snapshots',
    'trades',
    'cash',
    'interest',
    'price_cache',
    'price_ticks',
    'benchmark_rates',
    'settings',
  ]) {
    db.runSync(`DELETE FROM ${t}`);
  }
  invalidateResponseCaches();
}

beforeEach(() => {
  clearTables();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('benchmark rate parsing', () => {
  test('SGS rows become ISO dates; bad rows are skipped', () => {
    expect(
      parseSgsResponse([
        { data: '02/01/2025', valor: '0.045513' },
        { data: '2025-01-03', valor: '0.04' },
        { data: '06/01/2025', valor: 'n/a' },
        { data: '07/01/2025', valor: '5' },
      ]),
    ).toEqual([{ date: '2025-01-02', rate: 0.045513 }]);
    expect(parseSgsResponse({ erro: 'x' })).toEqual([]);
  });

  test('Yahoo ^IRX closes become one yield per day; nulls are skipped', () => {
    const body = {
      chart: {
        result: [
          {
            timestamp: [Date.UTC(2026, 0, 5, 14) / 1000, Date.UTC(2026, 0, 6, 14) / 1000, Date.UTC(2026, 0, 7, 14) / 1000],
            indicators: { quote: [{ close: [4.2, null, 4.25] }] },
          },
        ],
      },
    };
    expect(parseYahooYieldResponse(body)).toEqual([
      { date: '2026-01-05', rate: 4.2 },
      { date: '2026-01-07', rate: 4.25 },
    ]);
    expect(parseYahooYieldResponse({})).toEqual([]);
  });
});

describe('refreshBenchmarkRates', () => {
  const reply = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

  test('stores every series, and the next run starts after the last stored day', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes('sgs.12/')) return reply([{ data: '05/01/2026', valor: '0.05' }]);
      if (url.includes('sgs.1/')) return reply([{ data: '05/01/2026', valor: '5.3' }]);
      return reply({
        chart: { result: [{ timestamp: [Date.UTC(2026, 0, 5, 14) / 1000], indicators: { quote: [{ close: [4.1] }] } }] },
      });
    });

    const first = await refreshBenchmarkRates(Date.UTC(2026, 0, 6), fetchImpl);
    expect(first).toEqual([
      { series: 'CDI', stored: 1 },
      { series: 'TBILL', stored: 1 },
      { series: 'PTAX', stored: 1 },
    ]);
    const stored = await loadBenchmarkRates();
    expect(stored.cdi).toEqual([{ date: '2026-01-05', rate: 0.05 }]);
    expect(stored.latest).toEqual({ cdi: '2026-01-05', tbill: '2026-01-05' });

    urls.length = 0;
    await refreshBenchmarkRates(Date.UTC(2026, 0, 8), fetchImpl);
    expect(urls.some((u) => u.includes('sgs.12/') && u.includes('dataInicial=06/01/2026'))).toBe(true);
  });

  test('a record dated before every stored PTAX rate makes the next run fetch that older gap', async () => {
    db.runSync("INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('PTAX', '2026-03-02', 5.2, 0)");
    db.runSync("INSERT INTO cash (id, currency, amount, description, ts) VALUES ('old', 'BRL', 1, '', ?)", [
      Date.UTC(2026, 0, 20),
    ]);
    const urls: string[] = [];
    const fetchImpl = vi.fn((url: string) => {
      urls.push(url);
      return reply([]);
    });

    await refreshBenchmarkRates(Date.UTC(2026, 2, 3), fetchImpl);

    const ptax = urls.filter((u) => u.includes('sgs.1/'));
    // The gap before the first stored day (from a week before the record), then the days after the last.
    expect(ptax[0]).toContain('dataInicial=13/01/2026');
    expect(ptax[0]).toContain('dataFinal=01/03/2026');
    expect(ptax[1]).toContain('dataInicial=03/03/2026');
  });

  test('PTAX outside any plausible rate is rejected', () => {
    expect(parseSgsResponse([{ data: '05/01/2026', valor: '5,31' }], { min: 0.5, max: 50 })).toEqual([
      { date: '2026-01-05', rate: 5.31 },
    ]);
    expect(parseSgsResponse([{ data: '05/01/2026', valor: '0.05' }], { min: 0.5, max: 50 })).toEqual([]);
  });

  test('one source failing does not stop the other', async () => {
    const fetchImpl = vi.fn((url: string) =>
      url.includes('bcb.gov.br')
        ? reply({}, 503)
        : reply({ chart: { result: [{ timestamp: [Date.UTC(2026, 0, 5) / 1000], indicators: { quote: [{ close: [4] }] } }] } }),
    );
    const results = await refreshBenchmarkRates(Date.UTC(2026, 0, 6), fetchImpl);
    expect(results[0]).toMatchObject({ series: 'CDI', stored: 0, error: 'HTTP 503' });
    expect(results[1]).toMatchObject({ series: 'TBILL', stored: 1 });
  });

  test('a 404 from SGS (no business days in range) is an empty answer, not an error', async () => {
    const fetchImpl = vi.fn(() => reply(null, 404));
    const results = await refreshBenchmarkRates(Date.UTC(2026, 0, 6), fetchImpl);
    expect(results.every((r) => !r.error)).toBe(true);
  });
});

describe('GET /api/analytics', () => {
  function seed(): void {
    // +10%, then a 100 deposit, then +10% again: a 21% time-weighted return.
    const points: Array<[number, number, number]> = [
      [dayAgo(3), 100, 100],
      [dayAgo(2), 110, 100],
      [dayAgo(1), 210, 200],
      [dayAgo(0) - 60_000, 231, 200],
    ];
    points.forEach(([ts, v, i], k) =>
      db.runSync('INSERT INTO portfolio_snapshots (id, t, ts, v, i, p, brlusd_rate) VALUES (?, ?, ?, ?, ?, 0, 0.2)', [
        `s${k}`,
        new Date(ts).toISOString(),
        ts,
        v,
        i,
      ]),
    );
    db.runSync("INSERT INTO trades (id, symbol, side, qty, price, time) VALUES ('t1', 'BTC', 'buy', 1, 100, ?)", [
      new Date(dayAgo(10)).toISOString(),
    ]);
    db.runSync("INSERT INTO price_ticks (id, symbol, price, ts) VALUES ('p1', 'BTC', 110, ?)", [dayAgo(4)]);
    db.runSync("INSERT INTO price_cache (symbol, price, ts) VALUES ('BTC', 130, ?), ('BRLUSD', 0.2, ?)", [NOW, NOW]);
    db.runSync(
      "INSERT INTO cash (id, currency, amount, description, ts) VALUES ('c1', 'USD', 50, '', ?), ('c2', 'BRL', 500, '', ?)",
      [dayAgo(400), dayAgo(400)],
    );
    // The $100 deposit the snapshots show between the second and third day: deposits are read from the records.
    db.runSync(
      "INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES ('c3', 'USD', 100, '', ?, 0.2, 'ptax')",
      [dayAgo(1) - 3_600_000],
    );
    for (let k = 5; k >= 0; k--) {
      db.runSync(
        "INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('CDI', ?, 0.05, 0), ('TBILL', ?, 4.5, 0)",
        [iso(dayAgo(k)), iso(dayAgo(k))],
      );
    }
  }

  const getJson = async (query: string) => {
    const res = await fetch(`${base}${query}`);
    return { status: res.status, body: (await res.json()) as AnalyticsReport & { error?: string } };
  };

  test.each([
    ['?period=2Y', 'period must be one of'],
    ['?currency=EUR', 'currency must be USD or BRL'],
  ])('%s is refused', async (query, message) => {
    const { status, body } = await getJson(query);
    expect(status).toBe(400);
    expect(body.error).toContain(message);
  });

  test('reports the time-weighted return, P/L and deposits from the history', async () => {
    seed();
    const { status, body } = await getJson('?period=1W&currency=USD');
    expect(status).toBe(200);
    expect(body.unavailableReason).toBeNull();
    expect(body.performance.twr).toBeCloseTo(0.21, 10);
    expect(body.performance.pnl).toBeCloseTo(31, 10);
    expect(body.performance.netDeposits).toBeCloseTo(100, 10);
    expect(body.series).toHaveLength(4);
    expect(body.performance.benchmarks.cdi.native).toBeGreaterThan(0);
    expect(body.rates.cdiAsOf).toBe(iso(NOW));
  });

  test('reads the same history in reais', async () => {
    seed();
    const { body } = await getJson('?period=1W&currency=BRL');
    // The rate did not move, so the return is the same and amounts are ×5.
    expect(body.performance.twr).toBeCloseTo(0.21, 10);
    expect(body.performance.endValue).toBeCloseTo(231 / 0.2, 6);
    expect(body.cash.brlNative).toBe(500);
    expect(body.cash.brl).toBeCloseTo(500, 6);
  });

  test('shows each asset’s contribution, exposure and cash', async () => {
    seed();
    db.runSync(`INSERT INTO settings (key, value, updated_at) VALUES ('emergencyFund', '{"amount":300,"currency":"USD"}', 1)`);
    const { body } = await getJson('?period=1W&currency=USD');
    expect(body.holdings).toEqual([
      expect.objectContaining({ symbol: 'BTC', value: 130, contribution: 20, fxEffect: 0, weight: 1 }),
    ]);
    expect(body.exposure.total).toBeCloseTo(130 + 150 + 100, 6);
    expect(body.exposure.byClass.map((s: { key: string }) => s.key)).toEqual(['crypto', 'cash']);
    expect(body.cash.total).toBeCloseTo(250, 6);
    expect(body.cash.emergency).toEqual({
      target: 300,
      coverage: 250 / 300,
      deployable: 0,
      setting: { amount: 300, currency: 'USD' },
    });
  });

  test('a target set in reais stays in reais, and its dollar value follows the rate', async () => {
    seed();
    db.runSync(`INSERT INTO settings (key, value, updated_at) VALUES ('emergencyFund', '{"amount":1000,"currency":"BRL"}', 1)`);
    const usd = (await getJson('?period=1W&currency=USD')).body;
    // R$1,000 at 0.2 USD per real is $200, against $250 of cash.
    expect(usd.cash.emergency).toMatchObject({
      target: 200,
      coverage: 1.25,
      deployable: 50,
      setting: { amount: 1000, currency: 'BRL' },
    });
    const brl = (await getJson('?period=1W&currency=BRL')).body;
    expect(brl.cash.emergency.target).toBeCloseTo(1000, 6);
  });

  test('without a saved target, the default is $50,000', async () => {
    seed();
    const { body } = await getJson('?period=1W&currency=USD');
    expect(body.cash.emergency.setting).toEqual({ amount: 50_000, currency: 'USD' });
  });

  test('says why there is no performance when history is too short', async () => {
    const { status, body } = await getJson('?period=1M');
    expect(status).toBe(200);
    expect(body.performance).toBeNull();
    expect(body.unavailableReason).toMatch(/Not enough history/);
    expect(body.series).toEqual([]);
  });
});
