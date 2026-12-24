vi.mock('../db', () => ({
  run: vi.fn(),
  get: vi.fn(),
  all: vi.fn(),
}));

import type { Mock } from 'vitest';
import * as db from '../db';
import { recomputeHistoryAt } from './historyManager';

const mockedDb = db as unknown as {
  run: Mock;
  get: Mock;
  all: Mock;
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedDb.run.mockResolvedValue(undefined);
  mockedDb.get.mockResolvedValue(undefined);
  mockedDb.all.mockResolvedValue([]);
});

const tick = (symbol: string, price: number) => ({ symbol, price });

describe('recomputeHistoryAt – error paths', () => {
  test('throws when price_ticks has no data at or before ts', async () => {
    const ts = Date.now();
    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve([]);
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockResolvedValue(undefined);

    await expect(recomputeHistoryAt(ts)).rejects.toThrow(/No price_ticks data/);
  });
});

describe('recomputeHistoryAt – cash resolution', () => {
  test('sums cash up to ts for BRL and USD', async () => {
    const ts = Date.now();
    const prices = { BTC: 50000, BRLUSD: 0.2 };

    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve(Object.entries(prices).map(([s, p]) => tick(s, p)));
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockImplementation((sql: string) => {
      if (sql.includes('FROM cash')) return Promise.resolve({ cashReais: 500, cashDollars: 100 });
      return Promise.resolve(undefined);
    });

    const result = await recomputeHistoryAt(ts);
    expect(result.v).toBeCloseTo(200);
  });

  test('returns zero cash when no cash rows exist before ts', async () => {
    const ts = Date.now();
    const prices = { BRLUSD: 0.2 };

    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve(Object.entries(prices).map(([s, p]) => tick(s, p)));
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockImplementation((sql: string) => {
      if (sql.includes('FROM cash')) return Promise.resolve({ cashReais: 0, cashDollars: 0 });
      return Promise.resolve(undefined);
    });

    const result = await recomputeHistoryAt(ts);
    expect(result.v).toBeCloseTo(0);
  });
});

describe('recomputeHistoryAt – result shape', () => {
  test('returns t (ISO string), ts, v, i, p, brlusd_rate', async () => {
    const ts = 1700000000000;
    const prices = { BRLUSD: 0.2 };

    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve(Object.entries(prices).map(([s, p]) => tick(s, p)));
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockResolvedValue(undefined);

    const result = await recomputeHistoryAt(ts);
    expect(result).toMatchObject({
      t: new Date(ts).toISOString(),
      ts,
      v: expect.any(Number),
      i: expect.any(Number),
      p: expect.any(Number),
      brlusd_rate: expect.any(Number),
    });
  });

  test('brlusd_rate in result matches BRLUSD tick price', async () => {
    const ts = Date.now();
    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve([tick('BRLUSD', 0.19)]);
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockResolvedValue(undefined);

    const result = await recomputeHistoryAt(ts);
    expect(result.brlusd_rate).toBeCloseTo(0.19);
  });

  test("i is net deposits at the rate of each one's day, less the interest the cash contains (FU-1)", async () => {
    const ts = Date.now();
    mockedDb.all.mockImplementation((sql: string) => {
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve([tick('BRLUSD', 0.2)]);
      // R$10.000 deposited when the real was at 0.25; R$1.500 of it was interest, booked at 0.20.
      if (sql.includes('FROM cash'))
        return Promise.resolve([{ id: 'd', currency: 'BRL', amount: 10_000, ts: ts - 1000, fx_rate: 0.25 }]);
      if (sql.includes('FROM interest'))
        return Promise.resolve([{ month: '2026-01', currency: 'BRL', amount: 1_500, fx_rate: 0.2 }]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockImplementation((sql: string) =>
      sql.includes('FROM cash') ? Promise.resolve({ cashReais: 10_000, cashDollars: 0 }) : Promise.resolve(undefined),
    );

    const point = await recomputeHistoryAt(ts);

    // Not 10,000 × today's 0.20: the deposit keeps its own day's rate.
    expect(point.i).toBeCloseTo(10_000 * 0.25 - 1_500 * 0.2, 8);
    expect(point.v).toBeCloseTo(10_000 * 0.2, 8);
    expect(point.p).toBeCloseTo(point.v - point.i, 8);
  });
});

describe('recomputeHistoryAt – trade cutoff', () => {
  test('passes ISO cutoff to trades query', async () => {
    const ts = 1700000000000;
    const cutoff = new Date(ts).toISOString();

    mockedDb.all.mockImplementation((sql: string, params?: any[]) => {
      // The valuation's query is cut off at the snapshot's time; the ledger is read whole and cut in memory.
      if (sql.includes('FROM trades') && sql.includes('time <=')) {
        expect(params).toContain(cutoff);
        return Promise.resolve([]);
      }
      if (sql.includes('FROM trades')) return Promise.resolve([]);
      if (sql.includes('FROM price_ticks')) return Promise.resolve([tick('BRLUSD', 0.2)]);
      if (sql.includes('FROM interest')) return Promise.resolve([]);
      return Promise.resolve([]);
    });
    mockedDb.get.mockResolvedValue(undefined);

    await recomputeHistoryAt(ts);
  });
});
