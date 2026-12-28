/**
 * The analytics page's numbers: performance, benchmarks, risk, per-asset
 * contribution, exposure and cash. Pure functions, so the API, the tests and
 * any future caller read the same arithmetic.
 *
 * Conventions
 * - Amounts are in US dollars unless a name says otherwise; `fx` is USD per BRL
 *   (the `brlusd_rate` stored on every history snapshot).
 * - "Reporting currency" is the currency the page is being read in. A figure in
 *   BRL is not a relabelled USD figure: a return in reais includes what the
 *   BRL/USD rate did over the same days.
 * - The history's cumulative P/L is `v − i`: total value minus net invested
 *   capital. It includes unrealized gains, realized gains and interest, and a
 *   deposit moves `v` and `i` together, so it does not move it.
 */
import { createSymbolClassifier, type SymbolMap } from './money';

export type ReportCurrency = 'USD' | 'BRL';
export type AnalyticsPeriod = '1W' | '1M' | '3M' | 'YTD' | '1Y' | 'ALL';
export const ANALYTICS_PERIODS: readonly AnalyticsPeriod[] = ['1W', '1M', '3M', 'YTD', '1Y', 'ALL'];

export const DAY_MS = 86_400_000;
/** Fewer daily returns than this and Sharpe/Sortino are noise, so they are not reported. */
export const MIN_RISK_OBSERVATIONS = 20;

export interface HistoryPointInput {
  ts: number;
  v: number | null | undefined;
  i: number | null | undefined;
  brlusd_rate?: number | null;
}

export interface DailyClose {
  ts: number;
  v: number;
  i: number;
  /** USD per BRL at this close, carried forward when the snapshot has none. */
  fx: number | null;
}

/** A benchmark rate on one day. `date` is `YYYY-MM-DD` (UTC). */
export interface DailyRate {
  date: string;
  rate: number;
}

/** An amount already in the reporting currency, converted at the rate of its own moment. */
export interface AmountEvent {
  ts: number;
  amount: number;
}

export function utcDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function dayNumber(ts: number): number {
  return Math.floor(ts / DAY_MS);
}

function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

export function periodStartMs(period: AnalyticsPeriod, now: number): number {
  switch (period) {
    case '1W':
      return now - 7 * DAY_MS;
    case '1M':
      return now - 30 * DAY_MS;
    case '3M':
      return now - 90 * DAY_MS;
    case 'YTD':
      return Date.UTC(new Date(now).getUTCFullYear(), 0, 1);
    case '1Y':
      return now - 365 * DAY_MS;
    default:
      return 0;
  }
}

/**
 * One point per UTC day — the last snapshot of the day — sorted, with unusable
 * rows dropped and a missing FX rate carried forward from the previous day.
 */
export function toDailyCloses(points: readonly HistoryPointInput[]): DailyClose[] {
  const sorted = points
    .filter((p) => isFiniteNumber(p.ts) && isFiniteNumber(p.v) && isFiniteNumber(p.i))
    .slice()
    .sort((a, b) => a.ts - b.ts);
  const byDay = new Map<number, HistoryPointInput>();
  for (const p of sorted) byDay.set(dayNumber(p.ts), p);

  const out: DailyClose[] = [];
  let lastFx: number | null = null;
  for (const p of byDay.values()) {
    if (isFiniteNumber(p.brlusd_rate) && p.brlusd_rate > 0) lastFx = p.brlusd_rate;
    out.push({ ts: p.ts, v: p.v as number, i: p.i as number, fx: lastFx });
  }
  // Back-fill the first days from the first known rate, so a history that
  // starts before rates were stored can still be read in reais.
  const firstFx = out.find((c) => c.fx != null)?.fx ?? null;
  for (const c of out) {
    if (c.fx != null) break;
    c.fx = firstFx;
  }
  return out;
}

/** The closes a period reads: the last close at or before its start (the baseline), then every close after it. */
export function selectPeriodCloses(closes: readonly DailyClose[], startTs: number): DailyClose[] {
  if (startTs <= 0) return closes.slice();
  let baseline = -1;
  for (let k = 0; k < closes.length; k++) {
    if (closes[k].ts <= startTs) baseline = k;
    else break;
  }
  return closes.slice(Math.max(0, baseline));
}

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------

export type BenchmarkKind = 'cdi' | 'tbill';

export interface BenchmarkIndex {
  /** Growth of 1 unit from the first date to each date (1 at the first). */
  factors: number[];
  /** Days whose rate was not published yet (or not fetched) and was assumed from the nearest known one. */
  estimatedDays: number;
}

function isWeekday(day: number): boolean {
  const dow = new Date(day * DAY_MS).getUTCDay();
  return dow !== 0 && dow !== 6;
}

/**
 * Compounds a benchmark from the first to the last of `timestamps`.
 *
 * - `cdi`: `rate` is the CDI in % **per business day** (Banco Central series 12),
 *   so each published day accrues once. A weekday past the last published rate
 *   (or before the first) accrues at the nearest known rate, and is counted in
 *   `estimatedDays`; a gap inside the published range is a holiday and accrues nothing.
 * - `tbill`: `rate` is an annual yield in %, accrued on every calendar day at
 *   the latest known rate.
 *
 * Returns null when there are no rates at all.
 */
export function benchmarkIndex(
  kind: BenchmarkKind,
  rates: readonly DailyRate[],
  timestamps: readonly number[],
): BenchmarkIndex | null {
  const usable = rates.filter((r) => isFiniteNumber(r.rate) && /^\d{4}-\d{2}-\d{2}$/.test(r.date));
  if (usable.length === 0 || timestamps.length === 0) return null;
  const sorted = usable.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const byDay = new Map<number, number>();
  for (const r of sorted) byDay.set(dayNumber(Date.parse(r.date + 'T00:00:00Z')), r.rate);
  const firstDay = dayNumber(Date.parse(sorted[0].date + 'T00:00:00Z'));
  const lastDay = dayNumber(Date.parse(sorted[sorted.length - 1].date + 'T00:00:00Z'));
  const firstRate = sorted[0].rate;
  const lastRate = sorted[sorted.length - 1].rate;

  const days = timestamps.map(dayNumber);
  const start = days[0];
  const end = days[days.length - 1];
  const cumulative = new Map<number, number>();
  let factor = 1;
  let estimatedDays = 0;
  let carried = firstRate;
  cumulative.set(start, 1);

  for (let d = start; d < end; d++) {
    if (kind === 'cdi') {
      const published = byDay.get(d);
      if (published != null) {
        factor *= 1 + published / 100;
      } else if ((d > lastDay || d < firstDay) && isWeekday(d)) {
        factor *= 1 + (d > lastDay ? lastRate : firstRate) / 100;
        estimatedDays++;
      }
    } else {
      const published = byDay.get(d);
      if (published != null) carried = published;
      else if (d < firstDay || d > lastDay) estimatedDays++;
      factor *= Math.pow(1 + carried / 100, 1 / 365);
    }
    cumulative.set(d + 1, factor);
  }
  return { factors: days.map((d) => cumulative.get(d) ?? 1), estimatedDays };
}

// ---------------------------------------------------------------------------
// Performance
// ---------------------------------------------------------------------------

export interface PerformanceInput {
  /** Daily closes for the period, baseline first (see `selectPeriodCloses`). */
  closes: readonly DailyClose[];
  /**
   * Net deposits as of each close, in the reporting currency: each deposit at the rate of its
   * own day (see `readLedgerFlows` / `netDepositsAt`). Read from the records, not from the
   * snapshots' stored `i`, so it matches the dashboard cards whatever the history holds (FU-1).
   */
  deposits: readonly number[];
  currency: ReportCurrency;
  rates: { cdi: readonly DailyRate[]; tbill: readonly DailyRate[] };
  /** Interest, at its month end. */
  interest: readonly AmountEvent[];
  /** Realized P/L of each sale. */
  realized: readonly AmountEvent[];
}

export interface SeriesPoint {
  ts: number;
  /** Cumulative return, 0 = start. */
  portfolio: number;
  cdi: number | null;
  tbill: number | null;
  /** 0 at a high, negative below it. */
  drawdown: number;
}

export interface PerformanceResult {
  startTs: number;
  endTs: number;
  days: number;
  /** Time-weighted return: how the portfolio did, independent of deposits. */
  twr: number;
  /** Only when the period is at least a year. */
  annualized: number | null;
  /** Money-weighted return (Modified Dietz): how your money did, including deposit timing. */
  mwr: number | null;
  pnl: number;
  pnlBreakdown: { unrealized: number; realized: number; interest: number };
  netDeposits: number;
  startValue: number;
  endValue: number;
  /** USD-per-BRL change over the period (positive = the real strengthened). */
  fxChange: number;
  benchmarks: {
    cdi: { native: number; reporting: number } | null;
    tbill: { native: number; reporting: number } | null;
    estimatedDays: number;
  };
  risk: {
    observations: number;
    volatility: number | null;
    sharpe: number | null;
    sortino: number | null;
    riskLevel: number | null;
    maxDrawdown: { pct: number; peakTs: number; troughTs: number } | null;
    currentDrawdown: number;
  };
  series: SeriesPoint[];
}

/** Which fraction of each close-to-close interval an event falls in: (prev.ts, curr.ts]. */
function bucketEvents(closes: readonly DailyClose[], events: readonly AmountEvent[]): number[] {
  const buckets = new Array<number>(closes.length).fill(0);
  for (const e of events) {
    if (!isFiniteNumber(e.ts) || !isFiniteNumber(e.amount)) continue;
    for (let k = 1; k < closes.length; k++) {
      if (e.ts > closes[k - 1].ts && e.ts <= closes[k].ts) {
        buckets[k] += e.amount;
        break;
      }
    }
  }
  return buckets;
}

/** The 1–7 scale (SRRI) EU funds print on their factsheets, from annualized volatility alone. */
export function riskLevelFromVolatility(vol: number): number {
  const bands = [0.005, 0.02, 0.05, 0.1, 0.15, 0.25];
  let level = 1;
  for (const b of bands) if (vol >= b) level++;
  return level;
}

export function computePerformance(input: PerformanceInput): PerformanceResult | null {
  const { closes, currency } = input;
  if (closes.length < 2 || input.deposits.length !== closes.length) return null;
  if (currency === 'BRL' && closes.some((c) => !(c.fx != null && c.fx > 0))) return null;

  const toRep = (usd: number, fx: number | null): number => (currency === 'USD' ? usd : usd / (fx as number));
  const interestBuckets = bucketEvents(closes, input.interest);
  const realizedBuckets = bucketEvents(closes, input.realized);

  const first = closes[0];
  const last = closes[closes.length - 1];
  const days = (last.ts - first.ts) / DAY_MS;

  const returns: number[] = [];
  const index: number[] = [1];
  let level = 1;
  let pnl = 0;
  let netDeposits = 0;
  let interest = 0;
  let realized = 0;
  let weightedFlows = 0;

  for (let k = 1; k < closes.length; k++) {
    const prev = closes[k - 1];
    const curr = closes[k];
    const prevValue = toRep(prev.v, prev.fx);
    const currValue = toRep(curr.v, curr.fx);
    const deposit = (input.deposits[k] ?? 0) - (input.deposits[k - 1] ?? 0);
    const gain = currValue - prevValue - deposit;

    pnl += gain;
    netDeposits += deposit;
    interest += interestBuckets[k];
    realized += realizedBuckets[k];
    weightedFlows += deposit * ((last.ts - curr.ts) / (last.ts - first.ts || 1));

    if (prevValue > 0) {
      const r = gain / prevValue;
      returns.push(r);
      level *= 1 + r;
    }
    index.push(level);
  }

  const startValue = toRep(first.v, first.fx);
  const endValue = toRep(last.v, last.fx);
  const mwrBase = startValue + weightedFlows;
  const twr = level - 1;

  // Drawdown on the return index, so a deposit cannot hide a fall.
  let peak = 1;
  let peakTs = first.ts;
  let maxDd = 0;
  let ddPeak = first.ts;
  let ddTrough = first.ts;
  const drawdowns = index.map((value, k) => {
    if (value >= peak) {
      peak = value;
      peakTs = closes[k].ts;
    }
    const dd = value / peak - 1;
    if (-dd > maxDd) {
      maxDd = -dd;
      ddPeak = peakTs;
      ddTrough = closes[k].ts;
    }
    return dd;
  });

  // Benchmarks: each compounds in its own currency; the FX move converts it.
  const timestamps = closes.map((c) => c.ts);
  const cdiIdx = benchmarkIndex('cdi', input.rates.cdi, timestamps);
  const tbillIdx = benchmarkIndex('tbill', input.rates.tbill, timestamps);
  const fxRatio = (k: number): number => (first.fx && closes[k].fx ? (closes[k].fx as number) / first.fx : 1);
  const cdiRep = (k: number): number | null => {
    if (!cdiIdx) return null;
    return currency === 'USD' ? cdiIdx.factors[k] * fxRatio(k) - 1 : cdiIdx.factors[k] - 1;
  };
  const tbillRep = (k: number): number | null => {
    if (!tbillIdx) return null;
    return currency === 'USD' ? tbillIdx.factors[k] - 1 : tbillIdx.factors[k] / fxRatio(k) - 1;
  };
  const n = closes.length - 1;

  // Risk: daily returns, annualized by how many observations a year of this spacing holds.
  const obs = returns.length;
  let volatility: number | null = null;
  let sharpe: number | null = null;
  let sortino: number | null = null;
  if (obs >= 2 && days > 0) {
    const perYear = (obs / days) * 365;
    const mean = returns.reduce((s, r) => s + r, 0) / obs;
    const sd = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (obs - 1));
    volatility = sd * Math.sqrt(perYear);
    // The risk-free rate is cash in the reporting currency: T-bill for dollars, CDI for reais.
    const rfIdx = currency === 'USD' ? tbillIdx : cdiIdx;
    const rfPerObs = rfIdx ? Math.pow(rfIdx.factors[n], 1 / obs) - 1 : 0;
    if (obs >= MIN_RISK_OBSERVATIONS && sd > 1e-12) {
      sharpe = ((mean - rfPerObs) / sd) * Math.sqrt(perYear);
      const downside = Math.sqrt(returns.reduce((s, r) => s + Math.min(0, r - rfPerObs) ** 2, 0) / obs);
      sortino = downside > 1e-12 ? ((mean - rfPerObs) / downside) * Math.sqrt(perYear) : null;
    }
  }

  return {
    startTs: first.ts,
    endTs: last.ts,
    days,
    twr,
    annualized: days >= 365 ? Math.pow(level, 365 / days) - 1 : null,
    mwr: mwrBase > 0 ? pnl / mwrBase : null,
    pnl,
    pnlBreakdown: { unrealized: pnl - realized - interest, realized, interest },
    netDeposits,
    startValue,
    endValue,
    fxChange: first.fx && last.fx ? last.fx / first.fx - 1 : 0,
    benchmarks: {
      cdi: cdiIdx ? { native: cdiIdx.factors[n] - 1, reporting: cdiRep(n) as number } : null,
      tbill: tbillIdx ? { native: tbillIdx.factors[n] - 1, reporting: tbillRep(n) as number } : null,
      estimatedDays: Math.max(cdiIdx?.estimatedDays ?? 0, tbillIdx?.estimatedDays ?? 0),
    },
    risk: {
      observations: obs,
      volatility,
      sharpe,
      sortino,
      riskLevel: volatility == null ? null : riskLevelFromVolatility(volatility),
      maxDrawdown: maxDd > 0 ? { pct: maxDd, peakTs: ddPeak, troughTs: ddTrough } : null,
      currentDrawdown: drawdowns[drawdowns.length - 1],
    },
    series: closes.map((c, k) => ({
      ts: c.ts,
      portfolio: index[k] - 1,
      cdi: cdiRep(k),
      tbill: tbillRep(k),
      drawdown: drawdowns[k],
    })),
  };
}

// ---------------------------------------------------------------------------
// Per-asset contribution
// ---------------------------------------------------------------------------

export interface ContributionTrade {
  symbol: string;
  side: string;
  qty: number;
  price?: number | null;
  /** Epoch ms. */
  ts: number;
}

export interface ContributionInput {
  trades: readonly ContributionTrade[];
  startTs: number;
  endTs: number;
  /** Native price (the asset's own currency) at or before a time; null when unknown. */
  priceAt: (symbol: string, ts: number) => number | null;
  /** Native prices now. */
  endPrices: Record<string, number>;
  /** USD per BRL at a time. */
  fxAt: (ts: number) => number;
  currency: ReportCurrency;
  symbols: SymbolMap;
}

export interface ContributionRow {
  symbol: string;
  /** The asset's own currency. */
  nativeCurrency: ReportCurrency;
  value: number;
  weight: number;
  contribution: number;
  priceEffect: number;
  /** The part caused by BRL/USD moving; 0 for an asset in the reporting currency. */
  fxEffect: number;
}

/**
 * What each asset added or lost over the period, in the reporting currency:
 * end value − start value − net purchases. For an asset priced in the other
 * currency the total is split into the price move (at the starting rate) and
 * the FX effect (the rest), so price performance and currency luck stay apart.
 */
export function computeContribution(input: ContributionInput): ContributionRow[] {
  const { isBRLNonBond, isCurrencyPair } = createSymbolClassifier(input.symbols);
  const bySymbol = new Map<string, ContributionTrade[]>();
  for (const t of input.trades) {
    if (isCurrencyPair(t.symbol) || !isFiniteNumber(t.ts)) continue;
    const list = bySymbol.get(t.symbol) ?? [];
    list.push(t);
    bySymbol.set(t.symbol, list);
  }

  const fx0 = input.fxAt(input.startTs);
  const fx1 = input.fxAt(input.endTs);
  const rows: Omit<ContributionRow, 'weight'>[] = [];

  for (const [symbol, trades] of bySymbol) {
    const native: ReportCurrency = isBRLNonBond(symbol) ? 'BRL' : 'USD';
    // Factor turning a native amount into the reporting currency at a rate.
    const conv = (fx: number): number => (native === input.currency ? 1 : native === 'BRL' ? fx : 1 / fx);
    const signed = (t: ContributionTrade): number => (t.side === 'sell' ? -t.qty : t.qty);

    const q0 = trades.filter((t) => t.ts <= input.startTs).reduce((s, t) => s + signed(t), 0);
    const q1 = trades.filter((t) => t.ts <= input.endTs).reduce((s, t) => s + signed(t), 0);
    const inPeriod = trades.filter((t) => t.ts > input.startTs && t.ts <= input.endTs);
    if (Math.abs(q0) < 1e-12 && Math.abs(q1) < 1e-12 && inPeriod.length === 0) continue;

    const lastTradePrice = (ts: number): number =>
      trades.filter((t) => t.ts <= ts && isFiniteNumber(t.price)).slice(-1)[0]?.price ?? 0;
    const p0 = Math.abs(q0) > 1e-12 ? (input.priceAt(symbol, input.startTs) ?? lastTradePrice(input.startTs)) : 0;
    const p1 = input.endPrices[symbol] > 0 ? input.endPrices[symbol] : lastTradePrice(input.endTs);

    const flowsNative = inPeriod.reduce((s, t) => s + signed(t) * (t.price ?? 0), 0);
    const nativePnl = q1 * p1 - q0 * p0 - flowsNative;
    const flowsRep = inPeriod.reduce((s, t) => s + signed(t) * (t.price ?? 0) * conv(input.fxAt(t.ts)), 0);
    const contribution = q1 * p1 * conv(fx1) - q0 * p0 * conv(fx0) - flowsRep;
    const priceEffect = native === input.currency ? contribution : nativePnl * conv(fx0);

    rows.push({
      symbol,
      nativeCurrency: native,
      value: Math.max(0, q1) * p1 * conv(fx1),
      contribution,
      priceEffect,
      fxEffect: contribution - priceEffect,
    });
  }

  const total = rows.reduce((s, r) => s + r.value, 0);
  return rows
    .filter((r) => r.value > 0 || Math.abs(r.contribution) >= 0.005)
    .map((r) => ({ ...r, weight: total > 0 ? r.value / total : 0 }))
    .sort((a, b) => b.contribution - a.contribution);
}

// ---------------------------------------------------------------------------
// Exposure and stress tests
// ---------------------------------------------------------------------------

export type AssetClass = 'crypto' | 'us_equity' | 'br_equity' | 'gold' | 'bond' | 'other' | 'cash';

export interface ExposureSymbolMeta {
  readonly type?: string;
  readonly denominatedInBRL?: boolean;
  readonly assetClass?: string;
  readonly exposureCurrency?: string;
}

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  crypto: 'Crypto',
  us_equity: 'US stocks',
  br_equity: 'Brazil stocks',
  gold: 'Gold',
  bond: 'Bonds',
  other: 'Other',
  cash: 'Cash',
};

export interface ExposureInput {
  holdings: readonly { symbol: string; valueUSD: number }[];
  cashBRLinUSD: number;
  cashUSD: number;
  symbols: Record<string, ExposureSymbolMeta | undefined>;
  currency: ReportCurrency;
  /** USD per BRL now. */
  fx: number;
}

export interface ExposureSlice {
  key: string;
  label: string;
  value: number;
  pct: number;
}

export interface StressScenario {
  key: 'crypto' | 'stocks' | 'gold' | 'fx';
  label: string;
  detail: string;
  impact: number;
  pct: number;
}

export interface ExposureResult {
  total: number;
  byClass: ExposureSlice[];
  byCurrency: ExposureSlice[];
  largest: { symbol: string; pct: number } | null;
  /** 1 ÷ Σ weight² over invested assets: 8 equal positions = 8, one dominant position → close to 1. */
  effectiveHoldings: number | null;
  stress: StressScenario[];
}

export function assetClassOf(symbol: string, meta: ExposureSymbolMeta | undefined): AssetClass {
  const declared = meta?.assetClass as AssetClass | undefined;
  if (declared && declared in ASSET_CLASS_LABELS) return declared;
  if (meta?.type === 'crypto') return 'crypto';
  if (meta?.type === 'bond') return 'bond';
  return 'other';
}

export function exposureCurrencyOf(meta: ExposureSymbolMeta | undefined): ReportCurrency {
  if (meta?.exposureCurrency === 'USD' || meta?.exposureCurrency === 'BRL') return meta.exposureCurrency;
  return meta?.denominatedInBRL ? 'BRL' : 'USD';
}

const CLASS_ORDER: AssetClass[] = ['crypto', 'us_equity', 'br_equity', 'gold', 'bond', 'other', 'cash'];

export function computeExposure(input: ExposureInput): ExposureResult {
  const toRep = (usd: number): number => (input.currency === 'USD' ? usd : usd / input.fx);
  const holdings = input.holdings.filter((h) => h.valueUSD > 0);
  const invested = holdings.reduce((s, h) => s + h.valueUSD, 0);
  const cash = Math.max(0, input.cashBRLinUSD) + Math.max(0, input.cashUSD);
  const totalUSD = invested + cash;

  const classUSD = new Map<AssetClass, number>();
  const ccyUSD: Record<ReportCurrency, number> = { USD: Math.max(0, input.cashUSD), BRL: Math.max(0, input.cashBRLinUSD) };
  for (const h of holdings) {
    const meta = input.symbols[h.symbol];
    const cls = assetClassOf(h.symbol, meta);
    classUSD.set(cls, (classUSD.get(cls) ?? 0) + h.valueUSD);
    ccyUSD[exposureCurrencyOf(meta)] += h.valueUSD;
  }
  if (cash > 0) classUSD.set('cash', cash);

  const slice = (key: string, label: string, usd: number): ExposureSlice => ({
    key,
    label,
    value: toRep(usd),
    pct: totalUSD > 0 ? usd / totalUSD : 0,
  });
  const byClass = CLASS_ORDER.filter((c) => (classUSD.get(c) ?? 0) > 0).map((c) =>
    slice(c, ASSET_CLASS_LABELS[c], classUSD.get(c) as number),
  );
  const byCurrency = (['USD', 'BRL'] as const)
    .filter((c) => ccyUSD[c] > 0)
    .map((c) => slice(c, c === 'USD' ? 'US dollar' : 'Brazilian real', ccyUSD[c]));

  const top = holdings.slice().sort((a, b) => b.valueUSD - a.valueUSD)[0];
  const hhi = invested > 0 ? holdings.reduce((s, h) => s + (h.valueUSD / invested) ** 2, 0) : 0;

  const stress: StressScenario[] = [];
  const add = (key: StressScenario['key'], label: string, detail: string, impactUSD: number): void => {
    if (Math.abs(impactUSD) < 0.005) return;
    stress.push({ key, label, detail, impact: toRep(impactUSD), pct: totalUSD > 0 ? impactUSD / totalUSD : 0 });
  };
  add('crypto', 'Crypto falls 30%', 'Every crypto holding, including ETFs', -0.3 * (classUSD.get('crypto') ?? 0));
  add(
    'stocks',
    'Stocks fall 20%',
    'US and Brazilian stocks',
    -0.2 * ((classUSD.get('us_equity') ?? 0) + (classUSD.get('br_equity') ?? 0)),
  );
  add('gold', 'Gold falls 15%', 'Gold holdings', -0.15 * (classUSD.get('gold') ?? 0));
  // A 20% weaker real: what is worth reais loses 20% in dollars; in reais, what is worth dollars gains 25%.
  if (input.currency === 'USD') add('fx', 'Real weakens 20%', 'Assets and cash that depend on the real', -0.2 * ccyUSD.BRL);
  else add('fx', 'Real weakens 20%', 'Assets and cash that depend on the dollar gain in reais', 0.25 * ccyUSD.USD);

  return {
    total: toRep(totalUSD),
    byClass,
    byCurrency,
    largest: top && invested > 0 ? { symbol: top.symbol, pct: top.valueUSD / invested } : null,
    effectiveHoldings: hhi > 0 ? 1 / hhi : null,
    stress,
  };
}

// ---------------------------------------------------------------------------
// Cash
// ---------------------------------------------------------------------------

export interface CashLedgerEntry {
  ts: number;
  currency: string;
  amount: number;
}

export interface InterestMonth {
  /** `YYYY-MM`. */
  month: string;
  currency: string;
  amount: number;
}

/** The instant a month's interest is considered earned: the last millisecond of the month (UTC). */
export function monthEndTs(month: string): number | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month.trim());
  if (!m) return null;
  const mon = Number(m[2]);
  if (mon < 1 || mon > 12) return null;
  return Date.UTC(Number(m[1]), mon, 0, 23, 59, 59, 999);
}

/**
 * Annualized yield a cash balance actually earned in its own currency: interest
 * received in the window ÷ the time-weighted average balance, compounded to a
 * year. Null when there was no balance or no interest to measure.
 */
export function cashYield(
  currency: 'BRL' | 'USD',
  entries: readonly CashLedgerEntry[],
  interest: readonly InterestMonth[],
  asOf: number,
  windowDays = 365,
): { annual: number; windowDays: number } | null {
  const own = entries.filter((e) => e.currency === currency && isFiniteNumber(e.ts) && isFiniteNumber(e.amount));
  if (own.length === 0) return null;
  const sorted = own.slice().sort((a, b) => a.ts - b.ts);
  const start = Math.max(asOf - windowDays * DAY_MS, sorted[0].ts);
  const span = asOf - start;
  if (span < 28 * DAY_MS) return null;

  let balance = 0;
  let idx = 0;
  while (idx < sorted.length && sorted[idx].ts <= start) balance += sorted[idx++].amount;
  let area = 0;
  let cursor = start;
  for (; idx < sorted.length && sorted[idx].ts <= asOf; idx++) {
    area += balance * (sorted[idx].ts - cursor);
    cursor = sorted[idx].ts;
    balance += sorted[idx].amount;
  }
  area += balance * (asOf - cursor);
  const average = area / span;
  if (!(average > 0)) return null;

  const earned = interest
    .filter((m) => m.currency === currency)
    .filter((m) => {
      const ts = monthEndTs(m.month);
      return ts != null && ts > start && ts <= asOf;
    })
    .reduce((s, m) => s + (Number(m.amount) || 0), 0);
  if (earned === 0) return null;
  return { annual: Math.pow(1 + earned / average, 365 / (span / DAY_MS)) - 1, windowDays: span / DAY_MS };
}

export interface CashEffect {
  weight: number;
  cashReturn: number;
  assetsReturn: number;
  /** Percentage points the cash added to (+) or took from (−) the period return. */
  effect: number;
}

/**
 * Estimated effect of holding cash on the period return:
 * cash weight × (cash return − invested-asset return), where the invested-asset
 * return is backed out of the portfolio return. Null when the portfolio is all cash.
 */
export function cashEffect(portfolioReturn: number, cashWeight: number, cashReturn: number): CashEffect | null {
  if (!(cashWeight >= 0) || cashWeight >= 1) return null;
  const assetsReturn = (portfolioReturn - cashWeight * cashReturn) / (1 - cashWeight);
  return { weight: cashWeight, cashReturn, assetsReturn, effect: cashWeight * (cashReturn - assetsReturn) };
}
