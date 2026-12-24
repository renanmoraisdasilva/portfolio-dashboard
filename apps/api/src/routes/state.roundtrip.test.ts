// @vitest-environment node
// Against a real database, because a mock cannot show that an exported column
// comes back: the question here is whether a backup can actually restore the data.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-state-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const db = await import('../db');
const { stateRouter } = await import('./state');

const TABLES = [
  'trades',
  'portfolio_snapshots',
  'interest',
  'cash',
  'alerts',
  'scenarios',
  'price_cache',
  'asset_chart_cache',
  'analytics_snapshots',
  'settings',
];

function seed(): void {
  db.transaction(() => {
    db.runSync(
      "INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES ('c1', 'USD', -100, 'Trade', 1000, 0.2, 'ptax'), ('c2', 'BRL', 500, 'Deposit', 2000, 0.21, 'entered')",
    );
    db.runSync(
      "INSERT INTO trades (id, symbol, side, qty, price, time, cash_entry_id, fx_rate, fx_source) VALUES ('t1', 'BTC', 'buy', 0.5, 200, '2026-01-01T00:00:00.000Z', 'c1', 0.2, 'ptax'), ('t2', 'SOL', 'buy', 1, NULL, '2026-01-02T00:00:00.000Z', NULL, 0.19, 'tick')",
    );
    db.runSync(
      "INSERT INTO portfolio_snapshots (id, t, ts, v, i, p, manual, note, brlusd_rate) VALUES ('s1', '2026-01-01T00:00:00.000Z', 1000, 10, 9, 1, 1, 'note', 0.19)",
    );
    db.runSync(
      "INSERT INTO interest (month, currency, amount, created_at, fx_rate, fx_source) VALUES ('2026-01', 'BRL', 12.5, 1, 0.2, 'ptax'), ('2026-02', 'USD', 3.5, 1, 0.19, 'ptax')",
    );
    db.runSync(
      "INSERT INTO alerts (id, symbol, alert_type, threshold, condition, reference_price, is_active, created_at, current_price, previous_price, percentage_change, triggered_at, dismissed_at, is_dismissed) VALUES ('a1', 'BTC', 'value', 50, 'below', 60, 0, 5, 45, 70, -35.7, 6, 7, 1)",
    );
    db.runSync("INSERT INTO scenarios (id, name, data, created_at, updated_at) VALUES ('sc1', 'Plan', '{\"x\":1}', 5, 6)");
    db.runSync('INSERT INTO price_cache (symbol, price, ts, meta) VALUES (\'BTC\', 90000, 5, \'{"source":"coingecko"}\')');
    db.runSync("INSERT INTO asset_chart_cache (symbol, days, interval, ts, data) VALUES ('BTC', 60, '1d', 5, '[1,2]')");
    db.runSync(
      "INSERT INTO analytics_snapshots (id, computed_at, period, return_pct, max_drawdown_pct, max_drawdown_start, max_drawdown_end, sharpe_ratio, allocation_json, cost_vs_market_json) VALUES ('an1', 5, '1M', 1.5, -2.5, 1, 2, 0.7, '{}', '{}')",
    );
    db.runSync(`INSERT INTO settings (key, value, updated_at) VALUES ('emergencyFund', '{"amount":120000,"currency":"BRL"}', 9)`);
  });
}

function wipe(): void {
  db.transaction(() => {
    for (const table of TABLES) db.runSync(`DELETE FROM ${table}`);
  });
}

/** Every row of every table, so a lost column or row shows up in one comparison. */
function contents(): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const rows = db.allSync<Record<string, unknown>>(`SELECT * FROM ${table}`);
    // Every column, interest's `created_at` included: it is when the interest entered the books,
    // which the analytics and `recomputeHistoryAt` date it by (bug 22).
    out[table] = rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

let server: ReturnType<ReturnType<typeof express>['listen']>;
let base: string;

beforeAll(async () => {
  await db.init();
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/state', stateRouter);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/state`;
});

afterAll(() => {
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  wipe();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const exportBackup = async () => (await fetch(`${base}/export`)).json() as Promise<Record<string, unknown>>;
const importBackup = async (body: unknown) =>
  fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('a backup, end to end', () => {
  test('restoring an export into an empty database gives back every table, row and column', async () => {
    seed();
    const before = contents();
    for (const table of TABLES) expect(before[table].length, `${table} is seeded`).toBeGreaterThan(0);
    const backup = await exportBackup();

    wipe();
    const response = await importBackup(backup);

    expect(response.status).toBe(200);
    expect(contents()).toEqual(before);
  });

  test('interest keeps the time it was recorded through a restore (bug 22)', async () => {
    db.runSync("INSERT INTO interest (month, currency, amount, created_at) VALUES ('2026-01', 'BRL', 12.5, 1767300000000)");
    const backup = await exportBackup();
    expect((backup.interestReaisMonths as Array<Record<string, unknown>>)[0]).toMatchObject({
      month: '2026-01',
      created_at: 1767300000000,
    });

    wipe();
    await importBackup(backup);

    expect(db.getSync('SELECT created_at FROM interest')).toEqual({ created_at: 1767300000000 });
  });

  test('an older backup without recording times dates each month at its end, never in the future (bug 22)', async () => {
    const response = await importBackup({
      interestReaisMonths: [{ month: '2026-01', amount: 10 }],
      interestDollarsMonths: [{ month: '2999-01', amount: 1 }],
    });
    expect(response.status).toBe(200);

    const rows = db.allSync<{ month: string; created_at: number }>('SELECT month, created_at FROM interest ORDER BY month');
    expect(rows[0]).toEqual({ month: '2026-01', created_at: Date.UTC(2026, 0, 31, 23, 59, 59, 999) });
    // A month that has not ended yet is dated now, not in the future.
    expect(rows[1].created_at).toBeLessThanOrEqual(Date.now());
    expect(rows[1].created_at).toBeGreaterThan(Date.now() - 60_000);
  });

  test('an older backup without rates has its records dated after the restore (FU-1)', async () => {
    db.runSync(
      "INSERT INTO portfolio_snapshots (id, t, ts, v, i, p, brlusd_rate) VALUES ('r', 't', 1767225600000, 1, 1, 0, 0.18)",
    );
    const response = await importBackup({
      trades: [{ id: 'old', symbol: 'BTC', side: 'buy', qty: 1, price: 1, time: '2026-01-01T12:00:00.000Z' }],
      cashEntries: [{ id: 'dep', currency: 'BRL', amount: 100, ts: Date.parse('2026-01-01T12:00:00.000Z') }],
    });
    expect(response.status).toBe(200);

    expect(db.getSync('SELECT fx_rate, fx_source FROM trades')).toEqual({ fx_rate: 0.18, fx_source: 'snapshot' });
    expect(db.getSync('SELECT fx_rate, fx_source FROM cash')).toEqual({ fx_rate: 0.18, fx_source: 'snapshot' });
  });

  test('restoring over existing data removes what the backup does not have', async () => {
    seed();
    const backup = await exportBackup();
    db.runSync(
      "INSERT INTO trades (id, symbol, side, qty, price, time) VALUES ('later', 'ETH', 'buy', 1, 1, '2026-06-01T00:00:00.000Z')",
    );
    db.runSync("INSERT INTO cash (id, currency, amount, description, ts) VALUES ('laterc', 'USD', 1, '', 1)");

    await importBackup(backup);

    const ids = db.allSync<{ id: string }>('SELECT id FROM trades').map((t) => t.id);
    expect(ids.sort()).toEqual(['t1', 't2']);
    expect(db.allSync('SELECT id FROM cash')).toHaveLength(2);
  });

  test('a restored trade can still be reversed through its cash entry', async () => {
    seed();
    const backup = await exportBackup();
    wipe();
    await importBackup(backup);

    const trade = db.getSync<{ cash_entry_id: string }>("SELECT cash_entry_id FROM trades WHERE id = 't1'");
    expect(db.getSync('SELECT * FROM cash WHERE id = ?', [trade?.cash_entry_id])).toBeTruthy();
  });

  test('exporting twice gives the same backup, so nothing drifts', async () => {
    seed();
    const first = await exportBackup();
    await importBackup(first);
    expect(await exportBackup()).toEqual(first);
  });

  test('a failure part-way through changes nothing at all', async () => {
    seed();
    const before = contents();
    const backup = await exportBackup();
    // The trades are replaced before the analytics, so this fails after real writes, past validation.
    db.runSync('ALTER TABLE analytics_snapshots RENAME TO analytics_hidden');

    const response = await importBackup({ ...backup, trades: [] });

    db.runSync('ALTER TABLE analytics_hidden RENAME TO analytics_snapshots');
    expect(response.status).toBe(500);
    expect(contents()).toEqual(before);
  });

  test('a malformed backup changes nothing', async () => {
    seed();
    const before = contents();

    const response = await importBackup({ trades: [{ id: 'x', symbol: 'BTC', side: 'buy', time: 't' }] });

    expect(response.status).toBe(400);
    expect(contents()).toEqual(before);
  });
});

describe('older backups', () => {
  test('totals with no entries become one opening entry per currency', async () => {
    await importBackup({ cashReais: 100, cashDollars: 50 });

    const rows = db.allSync<{ currency: string; amount: number; description: string }>(
      'SELECT currency, amount, description FROM cash ORDER BY currency',
    );
    expect(rows).toEqual([
      { currency: 'BRL', amount: 100, description: 'Imported Balance' },
      { currency: 'USD', amount: 50, description: 'Imported Balance' },
    ]);
  });

  test('a cash entry with no id or date is refused, since its place in the ledger would be a guess', async () => {
    const response = await importBackup({ cashEntries: [{ currency: 'USD', amount: 1 }] });
    expect(response.status).toBe(400);
    expect(db.allSync('SELECT * FROM cash')).toEqual([]);
  });

  test('a zero total creates no entry', async () => {
    await importBackup({ cashReais: 0, cashDollars: 50 });
    expect(db.allSync('SELECT * FROM cash')).toHaveLength(1);
  });

  test('entries win over totals when a backup has both', async () => {
    await importBackup({ cashEntries: [{ id: 'e', currency: 'USD', amount: 7, ts: 1 }], cashDollars: 999 });
    expect(db.allSync<{ amount: number }>('SELECT amount FROM cash')).toEqual([expect.objectContaining({ amount: 7 })]);
  });

  test('missing optional fields get defaults rather than failing', async () => {
    const response = await importBackup({
      alerts: [{ symbol: 'BTC', alert_type: 'value', threshold: 1, condition: 'below' }],
      scenarios: [{ name: 'A', data: '{}' }],
      analyticsSnapshots: [{ period: '1M', computed_at: 5 }],
    });

    expect(await response.json()).toEqual({ ok: true });
    const alert = db.getSync<{ is_active: number; is_dismissed: number }>('SELECT * FROM alerts');
    expect(alert).toMatchObject({ is_active: 1, is_dismissed: 0 });
    expect(db.getSync<{ created_at: number }>('SELECT created_at FROM scenarios')?.created_at).toBeGreaterThan(0);
    expect(db.getSync<{ id: string }>('SELECT id FROM analytics_snapshots')?.id).toBeTruthy();
    expect(db.getSync<{ id: string }>('SELECT id FROM alerts')?.id).toBeTruthy();
  });
});

describe('when the database fails', () => {
  test('an export answers 500 instead of sending a partial backup', async () => {
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation(() => {
      throw new Error('disk gone');
    });
    const response = await fetch(`${base}/export`);
    spy.mockRestore();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to export state' });
  });
});
