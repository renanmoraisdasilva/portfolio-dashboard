import type { DailyRate } from '@portfolio-dashboard/shared';
import { all, get, run } from '../db';

/**
 * The two cash benchmarks the analytics page compares against, fetched daily
 * by the worker and stored in `benchmark_rates`:
 *
 * - CDI — Banco Central SGS series 12, the daily CDI rate in % per business day.
 *   Public, no API key. The API refuses daily ranges longer than 10 years, so
 *   long backfills are fetched in chunks.
 * - T-bill — the 13-week US Treasury bill yield (annual %), from the Yahoo chart
 *   endpoint the price fetcher already uses (ticker `^IRX`).
 * - PTAX — Banco Central SGS series 1, the official daily R$ per US$ selling rate.
 *   Not a benchmark: it dates every trade, deposit and interest month in both
 *   currencies (FU-1; see fxRates.ts).
 */
export type BenchmarkSeries = 'CDI' | 'TBILL' | 'PTAX';

const DAY_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 15_000;
/** How far back to fill when there is no history to anchor on. */
const DEFAULT_BACKFILL_DAYS = 400;
const SGS_MAX_CHUNK_DAYS = 5 * 365;

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function isoDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** `DD/MM/YYYY`, the date format the SGS API takes and returns. */
function sgsDate(ts: number): string {
  const [y, m, d] = isoDay(ts).split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Parses the SGS reply: `[{ "data": "02/01/2025", "valor": "0.045513" }, …]`. Rows that are
 * malformed or outside `bounds` are skipped (the default suits CDI: over 1% a day is not a CDI rate).
 */
export function parseSgsResponse(body: unknown, bounds: { min: number; max: number } = { min: 0, max: 1 }): DailyRate[] {
  if (!Array.isArray(body)) return [];
  const out: DailyRate[] = [];
  for (const row of body) {
    const data = (row as { data?: unknown })?.data;
    const valor = (row as { valor?: unknown })?.valor;
    if (typeof data !== 'string') continue;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data);
    const rate = typeof valor === 'number' ? valor : typeof valor === 'string' ? Number(valor.replace(',', '.')) : NaN;
    if (!m || !Number.isFinite(rate) || rate < bounds.min || rate > bounds.max) continue;
    out.push({ date: `${m[3]}-${m[2]}-${m[1]}`, rate });
  }
  return out;
}

/** Parses a Yahoo chart reply for `^IRX`: one annual yield (%) per trading day. */
export function parseYahooYieldResponse(body: unknown): DailyRate[] {
  const result = (body as { chart?: { result?: unknown[] } })?.chart?.result?.[0] as
    { timestamp?: unknown[]; indicators?: { quote?: Array<{ close?: unknown[] }> } } | undefined;
  const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const byDate = new Map<string, number>();
  timestamps.forEach((t, k) => {
    const close = closes[k];
    if (typeof t !== 'number' || typeof close !== 'number' || !Number.isFinite(close) || close < 0 || close > 25) return;
    byDate.set(isoDay(t * 1000), close);
  });
  return [...byDate].map(([date, rate]) => ({ date, rate }));
}

async function fetchJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    // SGS answers 404 for a range with no business days (e.g. a weekend); that is not an error.
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSgs(
  series: number,
  bounds: { min: number; max: number },
  fromTs: number,
  toTs: number,
  fetchImpl: FetchLike,
): Promise<DailyRate[]> {
  const out: DailyRate[] = [];
  for (let start = fromTs; start <= toTs; start += SGS_MAX_CHUNK_DAYS * DAY_MS) {
    const end = Math.min(toTs, start + (SGS_MAX_CHUNK_DAYS - 1) * DAY_MS);
    const url = `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${series}/dados?formato=json&dataInicial=${sgsDate(start)}&dataFinal=${sgsDate(end)}`;
    out.push(...parseSgsResponse(await fetchJson(fetchImpl, url), bounds));
  }
  return out;
}

export function fetchCdi(fromTs: number, toTs: number, fetchImpl: FetchLike = fetch): Promise<DailyRate[]> {
  return fetchSgs(12, { min: 0, max: 1 }, fromTs, toTs, fetchImpl);
}

/** R$ per US$. The bounds only reject garbage: the real has traded between roughly 0.5 and 7 since 1994. */
export function fetchPtax(fromTs: number, toTs: number, fetchImpl: FetchLike = fetch): Promise<DailyRate[]> {
  return fetchSgs(1, { min: 0.5, max: 50 }, fromTs, toTs, fetchImpl);
}

export async function fetchTbill(fromTs: number, toTs: number, fetchImpl: FetchLike = fetch): Promise<DailyRate[]> {
  const p1 = Math.floor(fromTs / 1000);
  const p2 = Math.floor(toTs / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5EIRX?period1=${p1}&period2=${p2}&interval=1d`;
  return parseYahooYieldResponse(await fetchJson(fetchImpl, url));
}

/**
 * The earliest date a series must cover. Benchmarks start at the first history snapshot;
 * PTAX at the first trade, cash entry or interest month, since each of those is dated in both currencies.
 */
async function neededFrom(series: BenchmarkSeries, now: number): Promise<number> {
  const row =
    series === 'PTAX'
      ? await get<{ ts: number | null }>(`
          SELECT MIN(ts) AS ts FROM (
            SELECT MIN(CAST(strftime('%s', time) AS INTEGER) * 1000) AS ts FROM trades
            UNION ALL SELECT MIN(ts) FROM cash
            UNION ALL SELECT MIN(CAST(strftime('%s', month || '-01') AS INTEGER) * 1000) FROM interest
          )`)
      : await get<{ ts: number | null }>('SELECT MIN(ts) AS ts FROM portfolio_snapshots');
  const anchor = typeof row?.ts === 'number' ? row.ts : now - DEFAULT_BACKFILL_DAYS * DAY_MS;
  // A week of margin, so the first day has a published rate on or before it.
  return anchor - 7 * DAY_MS;
}

/**
 * The date ranges a refresh should fetch: whatever is missing before the first stored rate
 * (a back-dated record can need an older one) and everything after the last.
 */
async function missingRanges(series: BenchmarkSeries, now: number): Promise<Array<[number, number]>> {
  const need = await neededFrom(series, now);
  const stored = await get<{ first: string | null; last: string | null }>(
    'SELECT MIN(date) AS first, MAX(date) AS last FROM benchmark_rates WHERE series = ?',
    [series],
  );
  if (!stored?.first || !stored.last) return [[need, now]];
  const first = Date.parse(stored.first + 'T00:00:00Z');
  const last = Date.parse(stored.last + 'T00:00:00Z');
  const ranges: Array<[number, number]> = [];
  // Only a gap longer than a weekend plus a holiday: a shorter one may simply have no published
  // rate, and would otherwise be asked for again on every run.
  if (need < first - 4 * DAY_MS) ranges.push([need, first - DAY_MS]);
  if (last + DAY_MS <= now) ranges.push([last + DAY_MS, now]);
  return ranges;
}

async function store(series: BenchmarkSeries, rates: DailyRate[], now: number): Promise<void> {
  for (const r of rates) {
    await run('INSERT OR REPLACE INTO benchmark_rates (series, date, rate, fetched_at) VALUES (?, ?, ?, ?)', [
      series,
      r.date,
      r.rate,
      now,
    ]);
  }
}

export interface RefreshResult {
  series: BenchmarkSeries;
  stored: number;
  error?: string;
}

/**
 * Fetches whatever is missing for both series. One source failing does not
 * stop the other; the page then reads the last stored rate and says how old it is.
 */
export async function refreshBenchmarkRates(now = Date.now(), fetchImpl: FetchLike = fetch): Promise<RefreshResult[]> {
  const jobs: Array<[BenchmarkSeries, (a: number, b: number, f: FetchLike) => Promise<DailyRate[]>]> = [
    ['CDI', fetchCdi],
    ['TBILL', fetchTbill],
    ['PTAX', fetchPtax],
  ];
  const results: RefreshResult[] = [];
  for (const [series, fetcher] of jobs) {
    try {
      let stored = 0;
      for (const [from, to] of await missingRanges(series, now)) {
        const rates = await fetcher(from, to, fetchImpl);
        await store(series, rates, now);
        stored += rates.length;
      }
      results.push({ series, stored });
    } catch (err) {
      results.push({ series, stored: 0, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

export interface StoredBenchmarks {
  cdi: DailyRate[];
  tbill: DailyRate[];
  /** Date of the latest stored rate per series, or null when there is none. */
  latest: { cdi: string | null; tbill: string | null };
}

export async function loadBenchmarkRates(): Promise<StoredBenchmarks> {
  const rows = await all<{ series: string; date: string; rate: number }>(
    'SELECT series, date, rate FROM benchmark_rates ORDER BY date ASC',
  );
  const cdi = rows.filter((r) => r.series === 'CDI').map(({ date, rate }) => ({ date, rate }));
  const tbill = rows.filter((r) => r.series === 'TBILL').map(({ date, rate }) => ({ date, rate }));
  return { cdi, tbill, latest: { cdi: cdi.at(-1)?.date ?? null, tbill: tbill.at(-1)?.date ?? null } };
}
