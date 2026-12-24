import { monthEndTs } from '@portfolio-dashboard/shared';
import { all, get, runSync, transaction } from '../db';
import { FX_SOURCE_NAMES, type FxSource } from './fxSources';

export { FX_SOURCE_NAMES, type FxSource };

/**
 * The BRL/USD rate on the date of each money movement (FU-1). Every trade, cash
 * entry and interest month stores `fx_rate` (USD per BRL) and `fx_source`, so a
 * deposit keeps the dollar value it had on its day instead of moving with today's rate.
 *
 * Sources, best first:
 *   entered  — the rate the trade actually settled at (the form's paid amount); never replaced
 *   ptax     — Banco Central's official rate for that day, or the last business day before it
 *   tick     — a BRLUSD quote this app recorded near that time
 *   snapshot — the rate saved on a history snapshot near that time
 *   estimate — the nearest known rate, further away than a week
 *   current  — today's rate, when nothing else is known
 * A record with a weaker source is re-resolved when a better one becomes available,
 * which is how the first PTAX fetch upgrades the rates guessed before it.
 */

const RANK: Record<FxSource, number> = { entered: 0, ptax: 1, tick: 2, snapshot: 3, estimate: 4, current: 5 };
const DAY_MS = 86_400_000;
/** How far back a rate may be and still count as that day's (weekends, holidays, gaps in quotes). */
const NEAR_MS = 7 * DAY_MS;

export interface FxRate {
  rate: number;
  source: FxSource;
}

export type FxResolver = (ts: number) => FxRate | null;

interface Point {
  ts: number;
  rate: number;
}

/** Index of the last point at or before `ts` in a sorted list (binary search), or -1. */
function indexAtOrBefore(points: readonly Point[], ts: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].ts <= ts) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function lastAtOrBefore(points: readonly Point[], ts: number): Point | null {
  const i = indexAtOrBefore(points, ts);
  return i < 0 ? null : points[i];
}

function nearest(points: readonly Point[], ts: number): Point | null {
  const i = indexAtOrBefore(points, ts);
  const before = i < 0 ? null : points[i];
  const after = points[i + 1] ?? null;
  if (!before) return after;
  if (!after) return before;
  return ts - before.ts <= after.ts - ts ? before : after;
}

/** Builds a resolver over everything the database knows. Pure once built, so one can date thousands of rows. */
export async function loadFxResolver(): Promise<FxResolver> {
  const [ptaxRows, tickRows, snapRows, current] = await Promise.all([
    all<{ date: string; rate: number }>(
      "SELECT date, rate FROM benchmark_rates WHERE series = 'PTAX' AND rate > 0 ORDER BY date ASC",
    ),
    all<{ ts: number; price: number }>("SELECT ts, price FROM price_ticks WHERE symbol = 'BRLUSD' AND price > 0 ORDER BY ts ASC"),
    all<{ ts: number; rate: number }>(
      'SELECT ts, brlusd_rate AS rate FROM portfolio_snapshots WHERE brlusd_rate > 0 ORDER BY ts ASC',
    ),
    get<{ price: number }>("SELECT price FROM price_cache WHERE symbol = 'BRLUSD' AND price > 0"),
  ]);
  // PTAX is published as R$ per US$; everything here is US$ per R$.
  const ptax = ptaxRows.map((r) => ({ ts: Date.parse(r.date + 'T00:00:00Z'), rate: 1 / r.rate }));
  const ticks = tickRows.map((r) => ({ ts: r.ts, rate: r.price }));
  const snaps = snapRows.map((r) => ({ ts: r.ts, rate: r.rate }));
  return createFxResolver({ ptax, ticks, snapshots: snaps, current: current?.price ?? null });
}

export function createFxResolver(data: {
  ptax: readonly Point[];
  ticks: readonly Point[];
  snapshots: readonly Point[];
  current: number | null;
}): FxResolver {
  const everything = [...data.ptax, ...data.ticks, ...data.snapshots].sort((a, b) => a.ts - b.ts);
  return (ts) => {
    // PTAX is dated by day: the rate published for the record's own day, or the last business day before it.
    const day = Math.floor(ts / DAY_MS) * DAY_MS;
    const ptax = lastAtOrBefore(data.ptax, day);
    if (ptax && day - ptax.ts <= NEAR_MS) return { rate: ptax.rate, source: 'ptax' };
    const tick = lastAtOrBefore(data.ticks, ts);
    if (tick && ts - tick.ts <= NEAR_MS) return { rate: tick.rate, source: 'tick' };
    const snap = lastAtOrBefore(data.snapshots, ts);
    if (snap && ts - snap.ts <= NEAR_MS) return { rate: snap.rate, source: 'snapshot' };
    const any = nearest(everything, ts);
    if (any) return { rate: any.rate, source: 'estimate' };
    return data.current && data.current > 0 ? { rate: data.current, source: 'current' } : null;
  };
}

/** The moment an interest month is dated at: its month end, never later than `now`. */
export function interestFxTs(month: string, now = Date.now()): number {
  const end = monthEndTs(month);
  return end == null ? now : Math.min(end, now);
}

export function shouldReplace(existing: string | null | undefined, next: FxSource): boolean {
  if (!existing || !(existing in RANK)) return true;
  return RANK[next] < RANK[existing as FxSource];
}

export interface BackfillResult {
  trades: number;
  cash: number;
  interest: number;
}

/**
 * Dates every record that has no rate, or only a weaker one than is now available.
 * Runs after each benchmark refresh (so the first PTAX fetch upgrades earlier guesses),
 * at startup, and after a restore. Never touches an `entered` rate.
 */
export async function backfillFxRates(resolver?: FxResolver, now = Date.now()): Promise<BackfillResult> {
  const resolve = resolver ?? (await loadFxResolver());
  const weak = "fx_rate IS NULL OR fx_source IS NULL OR fx_source <> 'entered'";
  const [trades, cash, interest] = await Promise.all([
    all<{ id: string; time: string; fx_source: string | null }>(`SELECT id, time, fx_source FROM trades WHERE ${weak}`),
    all<{ id: string; ts: number; fx_source: string | null }>(`SELECT id, ts, fx_source FROM cash WHERE ${weak}`),
    all<{ month: string; currency: string; fx_source: string | null }>(
      `SELECT month, currency, fx_source FROM interest WHERE ${weak}`,
    ),
  ]);

  const result: BackfillResult = { trades: 0, cash: 0, interest: 0 };
  transaction(() => {
    for (const t of trades) {
      const fx = resolve(Date.parse(t.time));
      if (fx && shouldReplace(t.fx_source, fx.source)) {
        runSync('UPDATE trades SET fx_rate = ?, fx_source = ? WHERE id = ?', [fx.rate, fx.source, t.id]);
        result.trades++;
      }
    }
    for (const c of cash) {
      const fx = resolve(c.ts);
      if (fx && shouldReplace(c.fx_source, fx.source)) {
        runSync('UPDATE cash SET fx_rate = ?, fx_source = ? WHERE id = ?', [fx.rate, fx.source, c.id]);
        result.cash++;
      }
    }
    for (const m of interest) {
      const fx = resolve(interestFxTs(m.month, now));
      if (fx && shouldReplace(m.fx_source, fx.source)) {
        runSync('UPDATE interest SET fx_rate = ?, fx_source = ? WHERE month = ? AND currency = ?', [
          fx.rate,
          fx.source,
          m.month,
          m.currency,
        ]);
        result.interest++;
      }
    }
  });
  return result;
}

/**
 * Whether a rate may be used to convert real money on a date: a trade paid from the
 * other balance. Dating a record can live with an estimate (it is marked, and upgraded
 * later); moving money cannot. So only a rate from the record's own week counts —
 * PTAX, a recorded quote or a snapshot (the resolver only returns those within a week),
 * or today's rate for a trade dated within a week of today. Never the nearest rate from
 * months away.
 */
export function isSettlementRate(fx: FxRate | null, ts: number, now = Date.now()): fx is FxRate {
  if (!fx) return false;
  if (fx.source === 'ptax' || fx.source === 'tick' || fx.source === 'snapshot' || fx.source === 'entered') return true;
  return fx.source === 'current' && Math.abs(now - ts) <= NEAR_MS;
}

/** The rate for one new record. */
export async function fxRateAt(ts: number): Promise<FxRate | null> {
  return (await loadFxResolver())(ts);
}
