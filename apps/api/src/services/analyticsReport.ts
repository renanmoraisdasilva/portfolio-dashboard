import {
  cashEffect,
  cashYield,
  computeContribution,
  computeExposure,
  computePerformance,
  computeValuation,
  netDepositsAt,
  readLedgerFlows,
  convertFlow,
  periodStartMs,
  selectPeriodCloses,
  toDailyCloses,
  type AnalyticsPeriod,
  type AmountEvent,
  type ContributionRow,
  type DatedFlow,
  type DailyClose,
  type ExposureResult,
  type PerformanceResult,
  type ReportCurrency,
} from '@portfolio-dashboard/shared';
import { SYMBOLS } from '../config/symbols';
import { all, get } from '../db';
import { loadBenchmarkRates } from './benchmarkRates';
import { getEmergencyFund, type EmergencyFundSetting } from './settings';
import { resolvePrices } from './resolvedPrices';

const DAY_MS = 86_400_000;

export interface AnalyticsReportQuery {
  period: AnalyticsPeriod;
  currency: ReportCurrency;
  now?: number;
}

export interface CashEarnedRow {
  currency: 'BRL' | 'USD';
  benchmark: 'CDI' | 'T-bill';
  balance: number;
  /** Return in the cash's own currency over the period. */
  native: number;
  /** How much the cash's own currency moved against the reporting one; null when they are the same. */
  currencyMove: number | null;
  /** `native` combined with `currencyMove`: what it earned in the reporting currency. */
  result: number;
}

export interface AnalyticsReport {
  period: AnalyticsPeriod;
  currency: ReportCurrency;
  asOf: number;
  /** Why there is no performance section, when there is none. */
  unavailableReason: string | null;
  performance: Omit<PerformanceResult, 'series'> | null;
  series: PerformanceResult['series'];
  rates: { cdiAsOf: string | null; tbillAsOf: string | null };
  exposure: ExposureResult;
  cash: {
    total: number;
    brl: number;
    usd: number;
    brlNative: number;
    usdNative: number;
    pctOfPortfolio: number;
    /** `target` and `deployable` are in the reporting currency; `setting` is the target as you entered it. */
    emergency: { target: number; coverage: number; deployable: number; setting: EmergencyFundSetting };
    yield: {
      brlNative: number | null;
      brlReporting: number | null;
      usdNative: number | null;
      usdReporting: number | null;
      windowDays: number | null;
    };
    earned: CashEarnedRow[];
    effect: { weight: number; cashReturn: number; assetsReturn: number; effect: number } | null;
  };
  holdings: ContributionRow[];
}

interface SnapshotRow {
  ts: number;
  v: number | null;
  i: number | null;
  brlusd_rate: number | null;
}
interface TradeRow {
  id: string;
  symbol: string;
  side: string;
  qty: number;
  price: number | null;
  time: string;
  cash_entry_id: string | null;
  fx_rate: number | null;
}
interface InterestRow {
  month: string;
  currency: string;
  amount: number | null;
  created_at: number | null;
  fx_rate: number | null;
}

/** USD per BRL at a time: the last daily close at or before it, else the first known, else `fallback`. */
function fxLookup(closes: readonly DailyClose[], fallback: number): (ts: number) => number {
  const known = closes.filter((c) => c.fx != null && c.fx > 0);
  return (ts) => {
    let fx: number | null = null;
    for (const c of known) {
      if (c.ts <= ts) fx = c.fx;
      else break;
    }
    return fx ?? known[0]?.fx ?? fallback;
  };
}

export async function buildAnalyticsReport(query: AnalyticsReportQuery): Promise<AnalyticsReport> {
  const now = query.now ?? Date.now();
  const { period, currency } = query;

  const [snapshots, trades, interestRows, cashRows, resolved, benchmarks, emergencySetting] = await Promise.all([
    all<SnapshotRow>('SELECT ts, v, i, brlusd_rate FROM portfolio_snapshots WHERE v IS NOT NULL ORDER BY ts ASC'),
    all<TradeRow>('SELECT id, symbol, side, qty, price, time, cash_entry_id, fx_rate FROM trades ORDER BY time ASC'),
    all<InterestRow>('SELECT month, currency, amount, created_at, fx_rate FROM interest'),
    all<{ id: string; ts: number; currency: string; amount: number; fx_rate: number | null }>(
      'SELECT id, ts, currency, amount, fx_rate FROM cash ORDER BY ts ASC',
    ),
    resolvePrices(),
    loadBenchmarkRates(),
    getEmergencyFund(),
  ]);

  const closes = toDailyCloses(snapshots);
  const fxNow = resolved.brlUsdRate ?? closes.at(-1)?.fx ?? 1;
  const fxAt = fxLookup(closes, fxNow);
  const toRep = (usd: number, fx = fxNow): number => (currency === 'USD' ? usd : usd / fx);

  // --- Performance ---------------------------------------------------------
  // Deposits, interest and sales come from the dated records, the same reading the dashboard
  // cards use, so a currency loss is a loss here too (FU-1). Snapshots supply only the value.
  const ledger = readLedgerFlows({
    trades,
    cash: cashRows,
    interest: interestRows,
    prices: resolved.prices,
    symbols: SYMBOLS,
    rateFallback: fxNow,
    now,
  });
  const events = (flows: readonly DatedFlow[]): AmountEvent[] =>
    flows.map((f) => ({ ts: f.ts, amount: convertFlow(f, currency) }));
  const tradesWithTs = trades.map((t) => ({ ...t, ts: Date.parse(t.time) }));

  const startTs = periodStartMs(period, now);
  const periodCloses = selectPeriodCloses(closes, startTs);
  const perf = computePerformance({
    closes: periodCloses,
    deposits: periodCloses.map((c) => netDepositsAt(ledger.deposits, c.ts, currency)),
    currency,
    rates: { cdi: benchmarks.cdi, tbill: benchmarks.tbill },
    interest: events(ledger.bookedInterest),
    realized: events(ledger.bookedSales),
  });
  let unavailableReason: string | null = null;
  if (!perf) {
    unavailableReason =
      periodCloses.length < 2
        ? 'Not enough history for this period yet: at least two daily snapshots are needed.'
        : 'No BRL/USD rate is recorded, so the history cannot be read in reais.';
  }

  // --- Today's positions, exposure and cash ---------------------------------
  const cash = await get<{ cashReais: number; cashDollars: number }>(`
    SELECT COALESCE(SUM(CASE WHEN currency='BRL' THEN amount ELSE 0 END), 0) AS cashReais,
           COALESCE(SUM(CASE WHEN currency='USD' THEN amount ELSE 0 END), 0) AS cashDollars
    FROM cash`);
  const cashReais = cash?.cashReais ?? 0;
  const cashDollars = cash?.cashDollars ?? 0;
  const valuation = computeValuation({
    trades,
    prices: resolved.prices,
    priceSources: resolved.sources,
    priceMeta: resolved.priceMeta,
    cash: { cashReais, cashDollars },
    realizedFromSells: 0,
    interest: { brlTotal: 0, usdTotal: 0 },
    brlUsdRate: fxNow,
    symbols: SYMBOLS,
    includeCashInAllocation: false,
  });
  const holdingsUSD = valuation.allocation.map((s) => ({ symbol: s.label, valueUSD: s.value }));
  const cashBRLinUSD = cashReais * fxNow;
  const exposure = computeExposure({
    holdings: holdingsUSD,
    cashBRLinUSD,
    cashUSD: cashDollars,
    symbols: SYMBOLS,
    currency,
    fx: fxNow,
  });

  const cashTotalUSD = Math.max(0, cashBRLinUSD) + Math.max(0, cashDollars);
  const totalUSD = holdingsUSD.reduce((s, h) => s + h.valueUSD, 0) + cashTotalUSD;
  const cashWeight = totalUSD > 0 ? cashTotalUSD / totalUSD : 0;

  // What each balance actually earned over the last year, from the interest ledger.
  const interestMonths = interestRows.map((r) => ({ month: r.month, currency: r.currency, amount: Number(r.amount) || 0 }));
  const brlYield = cashYield('BRL', cashRows, interestMonths, now);
  const usdYield = cashYield('USD', cashRows, interestMonths, now);
  const windowDays = brlYield?.windowDays ?? usdYield?.windowDays ?? null;
  const fxAnnual = windowDays ? Math.pow(fxNow / fxAt(now - windowDays * DAY_MS), 365 / windowDays) - 1 : 0;
  const yieldIn = (native: number | null, own: 'BRL' | 'USD'): number | null => {
    if (native == null) return null;
    if (own === currency) return native;
    return own === 'BRL' ? (1 + native) * (1 + fxAnnual) - 1 : (1 + native) / (1 + fxAnnual) - 1;
  };

  // What the same cash would have earned at the benchmarks over the period.
  const earned: CashEarnedRow[] = [];
  if (perf?.benchmarks.cdi) {
    earned.push({
      currency: 'BRL',
      benchmark: 'CDI',
      balance: toRep(cashBRLinUSD),
      native: perf.benchmarks.cdi.native,
      currencyMove: currency === 'USD' ? perf.fxChange : null,
      result: perf.benchmarks.cdi.reporting,
    });
  }
  if (perf?.benchmarks.tbill) {
    earned.push({
      currency: 'USD',
      benchmark: 'T-bill',
      balance: toRep(cashDollars),
      native: perf.benchmarks.tbill.native,
      currencyMove: currency === 'BRL' ? 1 / (1 + perf.fxChange) - 1 : null,
      result: perf.benchmarks.tbill.reporting,
    });
  }
  let effect: AnalyticsReport['cash']['effect'] = null;
  if (perf && perf.benchmarks.cdi && perf.benchmarks.tbill && cashTotalUSD > 0) {
    const cashReturn =
      (Math.max(0, cashBRLinUSD) * perf.benchmarks.cdi.reporting + Math.max(0, cashDollars) * perf.benchmarks.tbill.reporting) /
      cashTotalUSD;
    effect = cashEffect(perf.twr, cashWeight, cashReturn);
  }

  // --- Per-asset contribution ----------------------------------------------
  const tickStmt = (symbol: string, ts: number) =>
    get<{ price: number }>('SELECT price FROM price_ticks WHERE symbol = ? AND ts <= ? AND price > 0 ORDER BY ts DESC LIMIT 1', [
      symbol,
      ts,
    ]);
  const contributionStart = perf?.startTs ?? startTs;
  const startPrices: Record<string, number | null> = {};
  for (const symbol of new Set(trades.map((t) => t.symbol))) {
    startPrices[symbol] = (await tickStmt(symbol, contributionStart))?.price ?? null;
  }
  const holdings = computeContribution({
    trades: tradesWithTs,
    startTs: contributionStart,
    endTs: now,
    priceAt: (symbol) => startPrices[symbol] ?? null,
    endPrices: resolved.prices,
    fxAt: (ts) => (ts >= now ? fxNow : fxAt(ts)),
    currency,
    symbols: SYMBOLS,
  });

  // A target set in reais stays fixed in reais; its dollar value moves with the rate.
  const emergencyTarget = emergencySetting.currency === 'USD' ? emergencySetting.amount : emergencySetting.amount * fxNow;
  const { series = [], ...performance } = perf ?? {};
  return {
    period,
    currency,
    asOf: now,
    unavailableReason,
    performance: perf ? (performance as Omit<PerformanceResult, 'series'>) : null,
    series,
    rates: { cdiAsOf: benchmarks.latest.cdi, tbillAsOf: benchmarks.latest.tbill },
    exposure,
    cash: {
      total: toRep(cashTotalUSD),
      brl: toRep(cashBRLinUSD),
      usd: toRep(cashDollars),
      brlNative: cashReais,
      usdNative: cashDollars,
      pctOfPortfolio: cashWeight,
      emergency: {
        target: toRep(emergencyTarget),
        coverage: emergencyTarget > 0 ? cashTotalUSD / emergencyTarget : 0,
        deployable: toRep(Math.max(0, cashTotalUSD - emergencyTarget)),
        setting: emergencySetting,
      },
      yield: {
        brlNative: brlYield?.annual ?? null,
        brlReporting: yieldIn(brlYield?.annual ?? null, 'BRL'),
        usdNative: usdYield?.annual ?? null,
        usdReporting: yieldIn(usdYield?.annual ?? null, 'USD'),
        windowDays,
      },
      earned,
      effect,
    },
    holdings,
  };
}
