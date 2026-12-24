import { describe, expect, test } from 'vitest';
import {
  DAY_MS,
  benchmarkIndex,
  cashEffect,
  cashYield,
  computeContribution,
  computeExposure,
  computePerformance,
  monthEndTs,
  periodStartMs,
  riskLevelFromVolatility,
  selectPeriodCloses,
  toDailyCloses,
  type DailyClose,
  type DailyRate,
  type PerformanceInput,
} from './performance';
import { netDepositsAt, readLedgerFlows } from './moneySummary';
import { computeValuation } from './valuation';

// 2026-01-05 is a Monday, which keeps the business-day arithmetic readable.
const T0 = Date.UTC(2026, 0, 5);
const day = (n: number) => T0 + n * DAY_MS;
const close = (n: number, v: number, i: number, fx: number | null = 0.2): DailyClose => ({ ts: day(n), v, i, fx });

/**
 * The fixtures give net deposits in dollars as `i`. In reais, a deposit keeps the rate of the day it
 * arrived, which these fixtures take to be the first close's rate (they only deposit before it, or in dollars).
 */
const depositsOf = (closes: DailyClose[], currency: 'USD' | 'BRL') =>
  closes.map((c) => (currency === 'USD' ? c.i : c.i / (closes[0].fx as number)));

function perf(closes: DailyClose[], over: Partial<PerformanceInput> = {}) {
  const result = computePerformance({
    closes,
    deposits: depositsOf(closes, over.currency ?? 'USD'),
    currency: 'USD',
    rates: { cdi: [], tbill: [] },
    interest: [],
    realized: [],
    ...over,
  });
  if (!result) throw new Error('expected a result');
  return result;
}

describe('toDailyCloses', () => {
  test('keeps the last snapshot of each UTC day, sorted', () => {
    const closes = toDailyCloses([
      { ts: day(1) + 1000, v: 12, i: 10, brlusd_rate: 0.2 },
      { ts: day(0) + 1000, v: 10, i: 10, brlusd_rate: 0.2 },
      { ts: day(0) + 5000, v: 11, i: 10, brlusd_rate: 0.2 },
    ]);
    expect(closes.map((c) => c.v)).toEqual([11, 12]);
  });

  test('carries a missing FX rate forward, and back-fills the first days from the first known one', () => {
    const closes = toDailyCloses([
      { ts: day(0), v: 1, i: 1, brlusd_rate: null },
      { ts: day(1), v: 1, i: 1, brlusd_rate: 0.19 },
      { ts: day(2), v: 1, i: 1 },
    ]);
    expect(closes.map((c) => c.fx)).toEqual([0.19, 0.19, 0.19]);
  });

  test('drops rows without a value or invested amount', () => {
    expect(toDailyCloses([{ ts: day(0), v: null, i: 1 }])).toEqual([]);
  });
});

describe('selectPeriodCloses', () => {
  const closes = [close(0, 1, 1), close(1, 1, 1), close(2, 1, 1), close(3, 1, 1)];
  test('starts at the last close at or before the period start', () => {
    expect(selectPeriodCloses(closes, day(1) + 10).map((c) => c.ts)).toEqual([day(1), day(2), day(3)]);
  });
  test('starts at the first close when history begins after the period start', () => {
    expect(selectPeriodCloses(closes, day(-10))).toHaveLength(4);
  });
});

describe('periodStartMs', () => {
  test('YTD starts on 1 January UTC', () => {
    expect(periodStartMs('YTD', Date.UTC(2026, 6, 10))).toBe(Date.UTC(2026, 0, 1));
  });
  test('ALL starts at the beginning', () => {
    expect(periodStartMs('ALL', 123)).toBe(0);
  });
});

describe('computePerformance — returns', () => {
  test('a deposit does not count as performance (time-weighted return)', () => {
    // +10%, then a 100 deposit, then +10% on the larger balance.
    const r = perf([close(0, 100, 100), close(1, 110, 100), close(2, 210, 200), close(3, 231, 200)]);
    expect(r.twr).toBeCloseTo(0.21, 10);
    expect(r.pnl).toBeCloseTo(31, 10);
    expect(r.netDeposits).toBeCloseTo(100, 10);
    expect(r.startValue).toBe(100);
    expect(r.endValue).toBe(231);
  });

  test('selling at a profit is not a loss: moving a gain from unrealized to realized leaves v − i alone', () => {
    const r = perf([close(0, 120, 100), close(1, 120, 100)], { realized: [{ ts: day(0) + 1, amount: 20 }] });
    expect(r.twr).toBe(0);
    expect(r.pnlBreakdown.realized).toBe(20);
    expect(r.pnlBreakdown.unrealized).toBe(-20);
  });

  test('interest is profit, not a deposit', () => {
    // 10 of interest arrives in cash: value rises by 10, and net deposits (cash minus interest) do not.
    const r = perf([close(0, 100, 100), close(1, 110, 100)], { interest: [{ ts: day(0) + 1, amount: 10 }] });
    expect(r.pnl).toBeCloseTo(10, 10);
    expect(r.pnlBreakdown.interest).toBeCloseTo(10, 10);
    expect(r.netDeposits).toBeCloseTo(0, 10);
  });

  test('in reais, a stronger real is a loss on a dollar portfolio', () => {
    // Flat in dollars; the real goes from 0.20 to 0.25 USD, so each dollar buys 20% fewer reais.
    const r = perf([close(0, 100, 100, 0.2), close(1, 100, 100, 0.25)], { currency: 'BRL' });
    expect(r.twr).toBeCloseTo(-0.2, 10);
    expect(r.startValue).toBeCloseTo(500, 10);
    expect(r.endValue).toBeCloseTo(400, 10);
    expect(r.fxChange).toBeCloseTo(0.25, 10);
  });

  test('cannot report in reais without an FX rate', () => {
    expect(
      computePerformance({
        closes: [close(0, 1, 1, null), close(1, 1, 1, null)],
        deposits: [1, 1],
        currency: 'BRL',
        rates: { cdi: [], tbill: [] },
        interest: [],
        realized: [],
      }),
    ).toBeNull();
  });

  test('deposits must line up with the closes', () => {
    expect(
      computePerformance({
        closes: [close(0, 1, 1), close(1, 1, 1)],
        deposits: [1],
        currency: 'USD',
        rates: { cdi: [], tbill: [] },
        interest: [],
        realized: [],
      }),
    ).toBeNull();
  });

  test('needs at least two closes', () => {
    expect(
      computePerformance({
        closes: [close(0, 1, 1)],
        deposits: [1],
        currency: 'USD',
        rates: { cdi: [], tbill: [] },
        interest: [],
        realized: [],
      }),
    ).toBeNull();
  });

  test('money-weighted return credits a deposit only for the time it was invested', () => {
    // 100 grows 10% over 2 days; 100 more arrives at the end and earns nothing.
    const r = perf([close(0, 100, 100), close(1, 105, 100), close(2, 210, 200)]);
    expect(r.pnl).toBeCloseTo(10, 10);
    expect(r.mwr).toBeCloseTo(0.1, 10);
  });

  test('annualizes only when the period covers a year', () => {
    expect(perf([close(0, 100, 100), close(30, 110, 100)]).annualized).toBeNull();
    expect(perf([close(0, 100, 100), close(730, 121, 100)]).annualized).toBeCloseTo(0.1, 10);
  });
});

describe('computePerformance — risk', () => {
  test('drawdown is measured on the return index, from the peak', () => {
    const r = perf([close(0, 100, 100), close(1, 120, 100), close(2, 90, 100), close(3, 100, 100)]);
    expect(r.risk.maxDrawdown?.pct).toBeCloseTo(0.25, 10);
    expect(r.risk.maxDrawdown?.peakTs).toBe(day(1));
    expect(r.risk.maxDrawdown?.troughTs).toBe(day(2));
    expect(r.risk.currentDrawdown).toBeCloseTo(100 / 120 - 1, 10);
  });

  test('a deposit does not hide a fall', () => {
    // −20%, then a deposit that lifts the value above the old peak.
    const r = perf([close(0, 100, 100), close(1, 80, 100), close(2, 180, 200)]);
    expect(r.risk.maxDrawdown?.pct).toBeCloseTo(0.2, 10);
  });

  test('Sharpe and Sortino need enough observations', () => {
    const few = Array.from({ length: 10 }, (_, k) => close(k, 100 + (k % 2), 100));
    expect(perf(few).risk.sharpe).toBeNull();
    const many = Array.from({ length: 40 }, (_, k) => close(k, 100 + (k % 3), 100));
    const r = perf(many);
    expect(r.risk.observations).toBe(39);
    expect(r.risk.sharpe).not.toBeNull();
    expect(r.risk.volatility).toBeGreaterThan(0);
  });

  test('risk level follows the SRRI volatility bands', () => {
    expect(riskLevelFromVolatility(0.001)).toBe(1);
    expect(riskLevelFromVolatility(0.08)).toBe(4);
    expect(riskLevelFromVolatility(0.1)).toBe(5);
    expect(riskLevelFromVolatility(0.6)).toBe(7);
  });
});

describe('benchmarks', () => {
  const cdi: DailyRate[] = [
    { date: '2026-01-05', rate: 0.05 },
    { date: '2026-01-06', rate: 0.05 },
    { date: '2026-01-07', rate: 0.05 },
  ];

  test('CDI accrues once per published business day', () => {
    const idx = benchmarkIndex('cdi', cdi, [day(0), day(3)]);
    expect(idx?.factors[1]).toBeCloseTo(1.0005 ** 3, 12);
    expect(idx?.estimatedDays).toBe(0);
  });

  test('CDI past the last published day accrues on weekdays only, and says it estimated', () => {
    // Thu 8, Fri 9 are weekdays; Sat 10, Sun 11 are not.
    const idx = benchmarkIndex('cdi', cdi, [day(0), day(7)]);
    expect(idx?.factors[1]).toBeCloseTo(1.0005 ** 5, 12);
    expect(idx?.estimatedDays).toBe(2);
  });

  test('a gap inside the published CDI range is a holiday and accrues nothing', () => {
    const idx = benchmarkIndex('cdi', [cdi[0], cdi[2]], [day(0), day(3)]);
    expect(idx?.factors[1]).toBeCloseTo(1.0005 ** 2, 12);
  });

  test('T-bill accrues its annual yield on every calendar day', () => {
    const idx = benchmarkIndex('tbill', [{ date: '2026-01-05', rate: 5 }], [day(0), day(365)]);
    expect(idx?.factors[1]).toBeCloseTo(1.05, 10);
  });

  test('no rates, no benchmark', () => {
    expect(benchmarkIndex('cdi', [], [day(0), day(1)])).toBeNull();
  });

  test('BRL cash in dollars combines CDI with the currency move; USD cash in reais divides by it', () => {
    const tbill = [{ date: '2026-01-05', rate: 0 }];
    const closes = [close(0, 100, 100, 0.2), close(3, 100, 100, 0.22)];
    const usd = perf(closes, { rates: { cdi, tbill } });
    expect(usd.benchmarks.cdi?.native).toBeCloseTo(1.0005 ** 3 - 1, 12);
    expect(usd.benchmarks.cdi?.reporting).toBeCloseTo(1.0005 ** 3 * 1.1 - 1, 12);
    const brl = perf(closes, { currency: 'BRL', rates: { cdi, tbill } });
    expect(brl.benchmarks.cdi?.reporting).toBeCloseTo(1.0005 ** 3 - 1, 12);
    expect(brl.benchmarks.tbill?.reporting).toBeCloseTo(1 / 1.1 - 1, 12);
  });

  test('14% CDI with a 20% weaker real is a loss in dollars', () => {
    // A year of published weekday rates that compound to exactly 14% in reais.
    const weekdays = Array.from({ length: 365 }, (_, k) => day(k)).filter((ts) => ![0, 6].includes(new Date(ts).getUTCDay()));
    const daily = (Math.pow(1.14, 1 / weekdays.length) - 1) * 100;
    const yearOfCdi = weekdays.map((ts) => ({ date: new Date(ts).toISOString().slice(0, 10), rate: daily }));

    const r = perf([close(0, 100, 100, 0.2), close(365, 100, 100, 0.16)], { rates: { cdi: yearOfCdi, tbill: [] } });
    expect(r.benchmarks.cdi?.native).toBeCloseTo(0.14, 10);
    expect(r.benchmarks.cdi?.reporting).toBeCloseTo(1.14 * 0.8 - 1, 10); // −8.8%
    expect(r.fxChange).toBeCloseTo(-0.2, 10);
  });
});

describe('computeContribution', () => {
  const symbols = { BTC: { type: 'crypto' }, BOVA11: { type: 'stock', denominatedInBRL: true } };
  const base = {
    startTs: day(0),
    endTs: day(10),
    fxAt: (ts: number) => (ts <= day(0) ? 0.2 : 0.25),
    symbols,
  };

  test('is end value − start value − net purchases', () => {
    const rows = computeContribution({
      ...base,
      currency: 'USD',
      trades: [
        { symbol: 'BTC', side: 'buy', qty: 1, price: 100, ts: day(-5) },
        { symbol: 'BTC', side: 'buy', qty: 1, price: 120, ts: day(5) },
      ],
      priceAt: () => 110,
      endPrices: { BTC: 130 },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].contribution).toBeCloseTo(2 * 130 - 110 - 120, 10);
    expect(rows[0].fxEffect).toBe(0);
    expect(rows[0].weight).toBe(1);
  });

  test('splits a reais asset into price effect and FX effect when read in dollars', () => {
    const rows = computeContribution({
      ...base,
      currency: 'USD',
      trades: [{ symbol: 'BOVA11', side: 'buy', qty: 10, price: 9, ts: day(-5) }],
      priceAt: () => 10,
      endPrices: { BOVA11: 11 },
    });
    expect(rows[0].contribution).toBeCloseTo(10 * 11 * 0.25 - 10 * 10 * 0.2, 10);
    expect(rows[0].priceEffect).toBeCloseTo(10 * 1 * 0.2, 10);
    expect(rows[0].fxEffect).toBeCloseTo(5.5, 10);
    expect(rows[0].nativeCurrency).toBe('BRL');
  });

  test('a position sold off during the period still shows what it made', () => {
    const rows = computeContribution({
      ...base,
      currency: 'USD',
      trades: [
        { symbol: 'BTC', side: 'buy', qty: 1, price: 100, ts: day(-5) },
        { symbol: 'BTC', side: 'sell', qty: 1, price: 150, ts: day(5) },
      ],
      priceAt: () => 100,
      endPrices: { BTC: 200 },
    });
    expect(rows[0].contribution).toBeCloseTo(50, 10);
    expect(rows[0].value).toBe(0);
  });

  test('falls back to the last trade price when there is no price at the start', () => {
    const rows = computeContribution({
      ...base,
      currency: 'USD',
      trades: [{ symbol: 'BTC', side: 'buy', qty: 1, price: 100, ts: day(-5) }],
      priceAt: () => null,
      endPrices: { BTC: 100 },
    });
    expect(rows[0].contribution).toBe(0);
  });
});

describe('computeExposure', () => {
  const symbols = {
    BTC: { type: 'crypto', assetClass: 'crypto' },
    IVVB11: { type: 'stock', denominatedInBRL: true, assetClass: 'us_equity', exposureCurrency: 'USD' },
    BOVA11: { type: 'stock', denominatedInBRL: true, assetClass: 'br_equity' },
  };
  const input = {
    holdings: [
      { symbol: 'BTC', valueUSD: 500 },
      { symbol: 'IVVB11', valueUSD: 200 },
      { symbol: 'BOVA11', valueUSD: 100 },
    ],
    cashBRLinUSD: 150,
    cashUSD: 50,
    symbols,
    currency: 'USD' as const,
    fx: 0.2,
  };

  test('groups by asset class and by the currency the value depends on', () => {
    const e = computeExposure(input);
    expect(e.total).toBe(1000);
    expect(e.byClass.map((s) => [s.key, s.pct])).toEqual([
      ['crypto', 0.5],
      ['us_equity', 0.2],
      ['br_equity', 0.1],
      ['cash', 0.2],
    ]);
    // IVVB11 is listed in reais but counts as dollar exposure.
    expect(e.byCurrency).toEqual([
      { key: 'USD', label: 'US dollar', value: 750, pct: 0.75 },
      { key: 'BRL', label: 'Brazilian real', value: 250, pct: 0.25 },
    ]);
    expect(e.largest).toEqual({ symbol: 'BTC', pct: 0.625 });
    expect(e.effectiveHoldings).toBeCloseTo(1 / (0.625 ** 2 + 0.25 ** 2 + 0.125 ** 2), 10);
  });

  test('stress tests size each shock by the exposure it hits', () => {
    const byKey = Object.fromEntries(computeExposure(input).stress.map((s) => [s.key, s.impact]));
    expect(byKey.crypto).toBeCloseTo(-150, 10);
    expect(byKey.stocks).toBeCloseTo(-60, 10);
    expect(byKey.fx).toBeCloseTo(-50, 10);
    expect(byKey.gold).toBeUndefined();
  });

  test('in reais, a weaker real lifts what depends on the dollar', () => {
    const fx = computeExposure({ ...input, currency: 'BRL' }).stress.find((s) => s.key === 'fx');
    expect(fx?.impact).toBeCloseTo((0.25 * 750) / 0.2, 10);
  });
});

describe('cash', () => {
  test('monthEndTs is the last millisecond of the month', () => {
    expect(monthEndTs('2026-02')).toBe(Date.UTC(2026, 1, 28, 23, 59, 59, 999));
    expect(monthEndTs('nope')).toBeNull();
  });

  test('yield is interest ÷ average balance, annualized', () => {
    const asOf = Date.UTC(2027, 0, 1);
    const y = cashYield(
      'BRL',
      [{ ts: Date.UTC(2026, 0, 1), currency: 'BRL', amount: 1000 }],
      Array.from({ length: 12 }, (_, m) => ({
        month: `2026-${String(m + 1).padStart(2, '0')}`,
        currency: 'BRL',
        amount: 100 / 12,
      })),
      asOf,
    );
    expect(y?.annual).toBeCloseTo(0.1, 3);
  });

  test('no balance or no interest, no yield', () => {
    expect(cashYield('USD', [], [], Date.now())).toBeNull();
    expect(cashYield('USD', [{ ts: 0, currency: 'USD', amount: 10 }], [], 400 * DAY_MS)).toBeNull();
  });

  test('cash effect backs the invested-asset return out of the portfolio return', () => {
    // Half cash at 6%, portfolio 3% → assets made 0%, so cash added 3 pp.
    const e = cashEffect(0.03, 0.5, 0.06);
    expect(e?.assetsReturn).toBeCloseTo(0, 12);
    expect(e?.effect).toBeCloseTo(0.03, 12);
    expect(cashEffect(0.03, 1, 0.06)).toBeNull();
  });
});

describe('currency losses reach the analytics (FU-1)', () => {
  // R$1,000 of cash, no trades, no deposits after it; the real falls 20% against the dollar.
  // Built through the real valuation and ledger reading, which is how the old code hid this:
  // its net invested moved with the rate, so the loss cancelled out.
  const cash = [{ id: 'd', currency: 'BRL', amount: 1_000, ts: day(-1), fx_rate: 0.2 }];
  const valueAt = (rate: number) =>
    computeValuation({
      trades: [],
      prices: {},
      cash: { cashReais: 1_000, cashDollars: 0 },
      realizedFromSells: 0,
      interest: { brlTotal: 0, usdTotal: 0 },
      brlUsdRate: rate,
      symbols: {},
    }).total;
  const closes: DailyClose[] = [
    { ts: day(0), v: valueAt(0.2), i: 0, fx: 0.2 },
    { ts: day(1), v: valueAt(0.16), i: 0, fx: 0.16 },
  ];
  const { deposits } = readLedgerFlows({ trades: [], cash, interest: [], prices: {}, symbols: {}, rateFallback: 0.16 });
  const run = (currency: 'USD' | 'BRL') =>
    computePerformance({
      closes,
      deposits: closes.map((c) => netDepositsAt(deposits, c.ts, currency)),
      currency,
      rates: { cdi: [], tbill: [] },
      interest: [],
      realized: [],
    });

  test('in US$ the cash lost 20%', () => {
    const r = run('USD');
    expect(r?.twr).toBeCloseTo(-0.2, 10);
    expect(r?.pnl).toBeCloseTo(-40, 10);
    expect(r?.netDeposits).toBeCloseTo(0, 10);
  });

  test('in R$ nothing happened', () => {
    const r = run('BRL');
    expect(r?.twr).toBeCloseTo(0, 10);
    expect(r?.pnl).toBeCloseTo(0, 10);
  });
});
