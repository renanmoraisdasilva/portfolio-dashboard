// @vitest-environment node
// The resolver is pure; the backfill is tested against a real database, since it is all SQL.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-fx-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const db = await import('../db');
const { backfillFxRates, createFxResolver, interestFxTs, isSettlementRate, loadFxResolver, shouldReplace } =
  await import('./fxRates');

const DAY = 86_400_000;
const JAN5 = Date.UTC(2026, 0, 5); // a Monday

beforeAll(async () => {
  await db.init();
});

afterAll(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const t of ['trades', 'cash', 'interest', 'benchmark_rates', 'price_ticks', 'price_cache', 'portfolio_snapshots']) {
    db.runSync(`DELETE FROM ${t}`);
  }
});

describe('createFxResolver', () => {
  const empty = { ptax: [], ticks: [], snapshots: [], current: null };

  test('PTAX for the day wins over a quote at the same moment', () => {
    const resolve = createFxResolver({ ...empty, ptax: [{ ts: JAN5, rate: 0.2 }], ticks: [{ ts: JAN5 + 3600_000, rate: 0.25 }] });
    expect(resolve(JAN5 + 7200_000)).toEqual({ rate: 0.2, source: 'ptax' });
  });

  test('on a weekend, the last business day’s PTAX is used', () => {
    const resolve = createFxResolver({ ...empty, ptax: [{ ts: JAN5 + 4 * DAY, rate: 0.2 }] }); // Friday
    expect(resolve(JAN5 + 6 * DAY + 5000)).toEqual({ rate: 0.2, source: 'ptax' }); // Sunday
  });

  test('falls back to a recorded quote, then a snapshot, within a week', () => {
    const ticks = [{ ts: JAN5, rate: 0.21 }];
    const snapshots = [{ ts: JAN5, rate: 0.22 }];
    expect(createFxResolver({ ...empty, ticks, snapshots })(JAN5 + DAY)).toEqual({ rate: 0.21, source: 'tick' });
    expect(createFxResolver({ ...empty, snapshots })(JAN5 + DAY)).toEqual({ rate: 0.22, source: 'snapshot' });
  });

  test('further than a week from anything, the nearest known rate is an estimate', () => {
    const resolve = createFxResolver({
      ...empty,
      ptax: [{ ts: JAN5, rate: 0.2 }],
      snapshots: [{ ts: JAN5 + 60 * DAY, rate: 0.3 }],
    });
    expect(resolve(JAN5 - 30 * DAY)).toEqual({ rate: 0.2, source: 'estimate' });
    expect(resolve(JAN5 + 50 * DAY)).toEqual({ rate: 0.3, source: 'estimate' });
  });

  test('with nothing recorded, today’s rate; with no rate at all, nothing', () => {
    expect(createFxResolver({ ...empty, current: 0.19 })(JAN5)).toEqual({ rate: 0.19, source: 'current' });
    expect(createFxResolver(empty)(JAN5)).toBeNull();
  });
});

describe('helpers', () => {
  test('a better source replaces a weaker one, and an entered rate is never replaced', () => {
    expect(shouldReplace(null, 'current')).toBe(true);
    expect(shouldReplace('estimate', 'ptax')).toBe(true);
    expect(shouldReplace('ptax', 'tick')).toBe(false);
    expect(shouldReplace('entered', 'ptax')).toBe(false);
  });

  test('money is only converted at a rate from the record’s own week, never an estimate', () => {
    const now = JAN5;
    expect(isSettlementRate({ rate: 0.2, source: 'ptax' }, now, now)).toBe(true);
    expect(isSettlementRate({ rate: 0.2, source: 'snapshot' }, now, now)).toBe(true);
    expect(isSettlementRate({ rate: 0.2, source: 'estimate' }, now, now)).toBe(false);
    expect(isSettlementRate({ rate: 0.2, source: 'current' }, now - 2 * DAY, now)).toBe(true);
    expect(isSettlementRate({ rate: 0.2, source: 'current' }, now - 60 * DAY, now)).toBe(false);
    expect(isSettlementRate(null, now, now)).toBe(false);
  });

  test('interest is dated at its month end, never in the future', () => {
    expect(interestFxTs('2026-01', Date.UTC(2026, 5, 1))).toBe(Date.UTC(2026, 0, 31, 23, 59, 59, 999));
    expect(interestFxTs('2026-06', Date.UTC(2026, 5, 10))).toBe(Date.UTC(2026, 5, 10));
  });
});

describe('backfillFxRates', () => {
  test('PTAX is stored as R$ per US$ and read as US$ per R$', async () => {
    db.runSync("INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('PTAX', '2026-01-05', 5, 0)");
    expect((await loadFxResolver())(JAN5 + 1000)).toEqual({ rate: 0.2, source: 'ptax' });
  });

  test('dates every record without a rate, and interest at its month end', async () => {
    db.runSync(
      "INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('PTAX', '2026-01-05', 5, 0), ('PTAX', '2026-01-30', 4, 0)",
    );
    db.runSync(
      "INSERT INTO trades (id, symbol, side, qty, price, time) VALUES ('t', 'BTC', 'buy', 1, 1, '2026-01-05T15:00:00.000Z')",
    );
    db.runSync("INSERT INTO cash (id, currency, amount, description, ts) VALUES ('c', 'BRL', 10, '', ?)", [JAN5 + 1000]);
    db.runSync("INSERT INTO interest (month, currency, amount, created_at) VALUES ('2026-01', 'BRL', 5, 1)");

    const result = await backfillFxRates(undefined, Date.UTC(2026, 5, 1));

    expect(result).toEqual({ trades: 1, cash: 1, interest: 1 });
    expect(db.getSync('SELECT fx_rate, fx_source FROM trades')).toEqual({ fx_rate: 0.2, fx_source: 'ptax' });
    expect(db.getSync('SELECT fx_rate, fx_source FROM cash')).toEqual({ fx_rate: 0.2, fx_source: 'ptax' });
    // Jan 31 is a Saturday: the Friday 30th PTAX.
    expect(db.getSync('SELECT fx_rate, fx_source FROM interest')).toEqual({ fx_rate: 0.25, fx_source: 'ptax' });
  });

  test('upgrades an estimate once PTAX arrives, and leaves an entered rate alone', async () => {
    db.runSync(
      "INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES ('guess', 'BRL', 10, '', ?, 0.3, 'estimate')",
      [JAN5],
    );
    db.runSync(
      "INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES ('paid', 'BRL', 10, '', ?, 0.19, 'entered')",
      [JAN5],
    );
    db.runSync("INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('PTAX', '2026-01-05', 5, 0)");

    await backfillFxRates();

    expect(db.getSync("SELECT fx_rate, fx_source FROM cash WHERE id = 'guess'")).toEqual({ fx_rate: 0.2, fx_source: 'ptax' });
    expect(db.getSync("SELECT fx_rate, fx_source FROM cash WHERE id = 'paid'")).toEqual({ fx_rate: 0.19, fx_source: 'entered' });
  });

  test('a second run changes nothing', async () => {
    db.runSync("INSERT INTO benchmark_rates (series, date, rate, fetched_at) VALUES ('PTAX', '2026-01-05', 5, 0)");
    db.runSync("INSERT INTO cash (id, currency, amount, description, ts) VALUES ('c', 'BRL', 10, '', ?)", [JAN5]);
    await backfillFxRates();
    expect(await backfillFxRates()).toEqual({ trades: 0, cash: 0, interest: 0 });
  });
});
