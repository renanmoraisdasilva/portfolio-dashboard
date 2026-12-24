// @vitest-environment node
// Against a real database: the command rewrites stored rows and copies the file first.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-rebase-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const db = await import('../db');
const { applyHistoryRebase, backupDatabase, planHistoryRebase } = await import('./historyRebase');

const JAN5 = Date.UTC(2026, 0, 5);

beforeAll(async () => {
  await db.init();
});

afterAll(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const t of ['trades', 'cash', 'interest', 'portfolio_snapshots', 'price_cache', 'benchmark_rates', 'price_ticks']) {
    db.runSync(`DELETE FROM ${t}`);
  }
  // R$1.000 deposited at 0.25. Ten days later the real is at 0.20: it is worth $200, but $250 went in.
  db.runSync(
    "INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES ('d', 'BRL', 1000, '', ?, 0.25, 'ptax')",
    [JAN5],
  );
  // The old writer stored i at that day's rate, so the $50 loss vanished into "deposits".
  db.runSync("INSERT INTO portfolio_snapshots (id, t, ts, v, i, p, brlusd_rate) VALUES ('s', 't', ?, 200, 200, 0, 0.2)", [
    JAN5 + 10 * 86_400_000,
  ]);
});

describe('history rebase', () => {
  test('a dry run reports what would change and writes nothing', async () => {
    const plan = await planHistoryRebase();

    expect(plan.snapshots).toBe(1);
    expect(plan.changes).toEqual([{ id: 's', ts: JAN5 + 10 * 86_400_000, oldI: 200, newI: 250, oldP: 0, newP: -50 }]);
    expect(db.getSync('SELECT i, p FROM portfolio_snapshots')).toEqual({ i: 200, p: 0 });
  });

  test('applying rewrites net deposits and P/L, never the market value', async () => {
    applyHistoryRebase(await planHistoryRebase());

    expect(db.getSync('SELECT v, i, p FROM portfolio_snapshots')).toEqual({ v: 200, i: 250, p: -50 });
  });

  test('a second run finds nothing to do', async () => {
    applyHistoryRebase(await planHistoryRebase());
    expect((await planHistoryRebase()).changes).toEqual([]);
  });

  test('the backup is a full copy of the database, written next to it', async () => {
    const file = await backupDatabase(Date.UTC(2026, 11, 24, 10, 0, 0));
    try {
      expect(path.dirname(file)).toBe(dataDir);
      expect(path.basename(file)).toBe('portfolio.before-history-rebase-2026-12-24T10-00-00-000Z.db');
      const Database = (await import('better-sqlite3')).default;
      const copy = new Database(file, { readonly: true });
      expect(copy.prepare('SELECT v, i, p FROM portfolio_snapshots').get()).toEqual({ v: 200, i: 200, p: 0 });
      copy.close();
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});
