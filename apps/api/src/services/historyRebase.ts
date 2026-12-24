import path from 'node:path';
import { all, sqlite, transaction, runSync } from '../db';
import { backfillFxRates } from './fxRates';
import { loadLedgerRecords, netDepositsFromRecords } from './historyManager';

/**
 * Rewrites stored history snapshots to the FU-1 meaning:
 *   i = net deposits as of the snapshot, each deposit at the rate of its own day
 *   p = v − i, total P/L with the currency effect included
 * `v` — the market value recorded at the time — is never touched.
 *
 * Snapshots written before FU-1 hold `i` converted at that day's rate, so a currency
 * move showed up as a deposit or withdrawal. The analytics no longer read `i` (they take
 * deposits from the records), so this only matters for the dashboard's history chart.
 */
export interface RebaseChange {
  id: string;
  ts: number;
  oldI: number | null;
  newI: number;
  oldP: number | null;
  newP: number;
}

export interface RebasePlan {
  snapshots: number;
  changes: RebaseChange[];
  maxChange: number;
}

const CENT = 0.005;

export async function planHistoryRebase(): Promise<RebasePlan> {
  // Make sure every record has a rate before reading them (a no-op when they all do).
  await backfillFxRates();
  const [records, snapshots, priceRows, current] = await Promise.all([
    loadLedgerRecords(),
    all<{ id: string; ts: number; v: number; i: number | null; p: number | null; brlusd_rate: number | null }>(
      'SELECT id, ts, v, i, p, brlusd_rate FROM portfolio_snapshots WHERE v IS NOT NULL ORDER BY ts ASC',
    ),
    all<{ symbol: string; price: number }>('SELECT symbol, price FROM price_cache WHERE price > 0'),
    all<{ price: number }>("SELECT price FROM price_cache WHERE symbol = 'BRLUSD' AND price > 0"),
  ]);
  // Current prices only value trades recorded without one, as the snapshot writer does.
  const prices: Record<string, number> = {};
  for (const r of priceRows) prices[r.symbol] = r.price;
  const fallbackRate = current[0]?.price ?? 1;

  const changes: RebaseChange[] = [];
  let maxChange = 0;
  for (const s of snapshots) {
    const newI = netDepositsFromRecords(records, prices, s.brlusd_rate ?? fallbackRate, s.ts);
    const newP = s.v - newI;
    const delta = Math.max(Math.abs((s.i ?? 0) - newI), Math.abs((s.p ?? 0) - newP));
    if (s.i == null || s.p == null || delta > CENT) {
      changes.push({ id: s.id, ts: s.ts, oldI: s.i, newI, oldP: s.p, newP });
      maxChange = Math.max(maxChange, Math.abs((s.i ?? 0) - newI));
    }
  }
  return { snapshots: snapshots.length, changes, maxChange };
}

/** Copies the database to a file next to it before anything is written. Returns its path. */
export async function backupDatabase(now = Date.now()): Promise<string> {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const target = path.join(path.dirname(sqlite.name), `portfolio.before-history-rebase-${stamp}.db`);
  await sqlite.backup(target);
  return target;
}

export function applyHistoryRebase(plan: RebasePlan): number {
  transaction(() => {
    for (const c of plan.changes) runSync('UPDATE portfolio_snapshots SET i = ?, p = ? WHERE id = ?', [c.newI, c.newP, c.id]);
  });
  return plan.changes.length;
}
