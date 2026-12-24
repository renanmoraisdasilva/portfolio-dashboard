import { describe, expect, test } from 'vitest';
import { computeMoneySummary, type MoneySummaryInput, type SummaryCashEntry, type SummaryTrade } from './moneySummary';

const symbols = {
  BTC: { type: 'crypto' },
  ETH: { type: 'crypto' },
  BOVA11: { type: 'stock', denominatedInBRL: true },
  IVVB11: { type: 'stock', denominatedInBRL: true },
};

let seq = 0;
const at = (day: number) => Date.UTC(2026, 0, 1) + day * 86_400_000;
const cash = (currency: string, amount: number, fx_rate: number, day = 0): SummaryCashEntry => ({
  id: `c${++seq}`,
  currency,
  amount,
  ts: at(day),
  fx_rate,
});
/** A trade and the cash entry that paid for it, like POST /api/trades writes. */
function trade(
  symbol: string,
  side: 'buy' | 'sell',
  qty: number,
  price: number,
  fx_rate: number,
  day: number,
  paidIn?: { currency: string; amount: number },
): { trade: SummaryTrade; entry: SummaryCashEntry } {
  const own = symbol === 'BOVA11' || symbol === 'IVVB11' ? 'BRL' : 'USD';
  const settled = qty * price;
  const entry = cash(paidIn?.currency ?? own, paidIn?.amount ?? (side === 'buy' ? -settled : settled), fx_rate, day);
  return {
    trade: { id: `t${++seq}`, symbol, side, qty, price, time: new Date(at(day)).toISOString(), cash_entry_id: entry.id, fx_rate },
    entry,
  };
}

function build(
  parts: Array<{ trade: SummaryTrade; entry: SummaryCashEntry } | SummaryCashEntry>,
  rest: Partial<MoneySummaryInput>,
) {
  const trades: SummaryTrade[] = [];
  const entries: SummaryCashEntry[] = [];
  for (const p of parts) {
    if ('trade' in p) {
      trades.push(p.trade);
      entries.push(p.entry);
    } else entries.push(p);
  }
  return computeMoneySummary({ trades, cash: entries, interest: [], prices: {}, rateNow: 0.2, symbols, ...rest });
}

describe('the FU-1 case: R$1,000 deposited at 0.20, the real halves', () => {
  const s = build([cash('BRL', 1000, 0.2)], { rateNow: 0.1 });

  test('in dollars: deposits keep their value, and the loss is the currency effect', () => {
    expect(s.USD.value).toBeCloseTo(100, 10);
    expect(s.USD.netDeposits).toBeCloseTo(200, 10);
    expect(s.USD.market.total).toBeCloseTo(0, 10);
    expect(s.USD.currencyEffect.total).toBeCloseTo(-100, 10);
    expect(s.USD.currencyEffect.broughtIn).toEqual({ amount: 1000, avgRate: 0.2, effect: expect.closeTo(-100, 10) });
    expect(s.USD.unreconciled).toBeCloseTo(0, 10);
  });

  test('in reais: nothing happened', () => {
    expect(s.BRL.value).toBeCloseTo(1000, 10);
    expect(s.BRL.netDeposits).toBeCloseTo(1000, 10);
    expect(s.BRL.currencyEffect.total).toBeCloseTo(0, 10);
  });
});

describe('the example portfolio from the approved mockup', () => {
  // R$150.000 arrived at 0.195 on average; $30,000 at 0.19; today 0.18.
  const parts = [
    cash('BRL', 75_000, 0.19, 0),
    cash('BRL', 75_000, 0.2, 1),
    cash('USD', 30_000, 0.19, 2),
    trade('BOVA11', 'buy', 400, 100, 0.19, 3), // R$40.000
    trade('IVVB11', 'buy', 100, 200, 0.19, 3), // R$20.000
    trade('BTC', 'buy', 0.1, 100_000, 0.19, 4), // $10,000
    trade('ETH', 'buy', 2, 2_500, 0.19, 5), // $5,000
    trade('ETH', 'sell', 2, 2_900, 0.185, 6), // $5,800: +$800 realized
    cash('BRL', 6_000, 0.19, 30), // the month's interest, deposited into cash
    cash('USD', 200, 0.185, 30),
  ];
  const s = build(parts, {
    rateNow: 0.18,
    prices: { BOVA11: 110, IVVB11: 215, BTC: 120_000 },
    interest: [
      { month: '2026-01', currency: 'BRL', amount: 6_000, fx_rate: 0.19 },
      { month: '2026-01', currency: 'USD', amount: 200, fx_rate: 0.185 },
    ],
  });

  test('in US$, the cards read exactly as the mockup', () => {
    expect(s.USD.value).toBeCloseTo(62_070, 6);
    expect(s.USD.netDeposits).toBeCloseTo(59_250, 6);
    expect(s.USD.totalPnl).toBeCloseTo(2_820, 6);
    expect(s.USD.market).toEqual({
      total: expect.closeTo(5_130, 6),
      open: expect.closeTo(2_990, 6),
      realized: expect.closeTo(2_140, 6),
      sales: expect.closeTo(800, 6),
      interest: expect.closeTo(1_340, 6),
    });
    expect(s.USD.currencyEffect.total).toBeCloseTo(-2_310, 6);
    expect(s.USD.currencyEffect.broughtIn.amount).toBeCloseTo(150_000, 6);
    expect(s.USD.currencyEffect.broughtIn.avgRate).toBeCloseTo(0.195, 10);
    expect(s.USD.currencyEffect.broughtIn.effect).toBeCloseTo(-2_250, 6);
    expect(s.USD.currencyEffect.booked.effect).toBeCloseTo(-60, 6);
    expect(s.USD.unreconciled).toBeCloseTo(0, 6);
  });

  test('in R$, the mirror image', () => {
    expect(s.BRL.value).toBeCloseTo(344_833.33, 1);
    expect(s.BRL.netDeposits).toBeCloseTo(307_894.74, 1);
    expect(s.BRL.market.open).toBeCloseTo(16_611.11, 1);
    expect(s.BRL.market.sales).toBeCloseTo(4_324.32, 1);
    expect(s.BRL.market.interest).toBeCloseTo(7_081.08, 1);
    expect(s.BRL.currencyEffect.total).toBeCloseTo(8_922.08, 1);
    expect(s.BRL.unreconciled).toBeCloseTo(0, 6);
  });

  test('market P/L by source: each asset (a sold one too) and the interest, adding up to the card', () => {
    const bars = s.USD.bySource.map((b) => [b.key, Math.round(b.total)]);
    expect(bars).toEqual([
      ['BTC', 2_000],
      ['ETH', 800], // sold out, and still shows what it made
      ['BOVA11', 720], // +R$4.000 at today's 0.18
      ['IVVB11', 270],
      ['interest-BRL', 1_140], // R$6.000 at its month end's 0.19
      ['interest-USD', 200],
    ]);
    expect(s.USD.bySource.reduce((t, b) => t + b.total, 0)).toBeCloseTo(s.USD.market.total, 6);
    expect(s.USD.bySource.find((b) => b.key === 'ETH')).toMatchObject({ open: 0, realized: 800 });
    expect(s.USD.bySource.find((b) => b.key === 'interest-BRL')).toMatchObject({
      kind: 'interest',
      label: 'Reais cash (interest)',
    });
  });

  test('in R$, the same sources in reais, still adding up', () => {
    expect(s.BRL.bySource.find((b) => b.key === 'BOVA11')?.total).toBeCloseTo(4_000, 6);
    expect(s.BRL.bySource.find((b) => b.key === 'interest-BRL')?.total).toBeCloseTo(6_000, 6);
    expect(s.BRL.bySource.reduce((t, b) => t + b.total, 0)).toBeCloseTo(s.BRL.market.total, 6);
  });

  test('every record had a rate', () => {
    expect(s.undatedRecords).toBe(0);
  });
});

describe('what is and is not a currency event', () => {
  test('buying BOVA11 with reais is not: its result stays in reais', () => {
    const s = build([cash('BRL', 10_000, 0.2), trade('BOVA11', 'buy', 100, 100, 0.18, 1)], {
      rateNow: 0.16,
      prices: { BOVA11: 110 },
    });
    // +R$1.000 on BOVA11, at today's 0.16; R$10.000 brought in at 0.20, now 0.16.
    expect(s.USD.market.open).toBeCloseTo(160, 10);
    expect(s.USD.currencyEffect.total).toBeCloseTo(-400, 10);
    expect(s.USD.value).toBeCloseTo(1_760, 10);
    expect(s.BRL.market.open).toBeCloseTo(1_000, 10);
    expect(s.BRL.currencyEffect.total).toBeCloseTo(0, 10);
  });

  test('buying BTC with reais is: the currency effect stops at that trade', () => {
    // R$1.000 at 0.20 turned into $200 of BTC at 0.20. The real then halves; BTC is unchanged.
    const s = build([cash('BRL', 1_000, 0.2), trade('BTC', 'buy', 0.002, 100_000, 0.2, 1, { currency: 'BRL', amount: -1_000 })], {
      rateNow: 0.1,
      prices: { BTC: 100_000 },
    });
    expect(s.USD.value).toBeCloseTo(200, 10);
    expect(s.USD.currencyEffect.total).toBeCloseTo(0, 10);
    expect(s.USD.unreconciled).toBeCloseTo(0, 10);
    // Read in reais, the same BTC is now worth R$2.000: the dollar's move is the effect there.
    expect(s.BRL.currencyEffect.total).toBeCloseTo(1_000, 10);
  });
});

describe('records that do not add up are reported, not hidden', () => {
  test('a trade with no cash entry counts as funded from outside', () => {
    const s = computeMoneySummary({
      trades: [
        { id: 'legacy', symbol: 'BTC', side: 'buy', qty: 1, price: 100, time: new Date(at(0)).toISOString(), fx_rate: 0.2 },
      ],
      cash: [],
      interest: [],
      prices: { BTC: 150 },
      rateNow: 0.2,
      symbols,
    });
    expect(s.USD.netDeposits).toBeCloseTo(100, 10);
    expect(s.USD.market.open).toBeCloseTo(50, 10);
    expect(s.USD.unreconciled).toBeCloseTo(0, 10);
  });

  test('interest is assumed to be inside a cash entry: if it never was, it lowers net deposits instead', () => {
    // Interest is recorded in the Interest tab *and* deposited with the month's cash entry, so a
    // deposit is cash minus interest. Recorded without its cash, $10 of interest makes deposits read
    // $990 for $1,000 put in. The totals still balance, so this cannot be detected from the books.
    const s = build([cash('USD', 1_000, 0.2)], { interest: [{ month: '2026-01', currency: 'USD', amount: 10, fx_rate: 0.2 }] });
    expect(s.USD.netDeposits).toBeCloseTo(990, 10);
    expect(s.USD.market.interest).toBeCloseTo(10, 10);
    expect(s.USD.unreconciled).toBeCloseTo(0, 10);
  });

  test('a record without a rate is valued at today’s, and counted', () => {
    const s = computeMoneySummary({
      trades: [],
      cash: [{ id: 'x', currency: 'BRL', amount: 100, ts: 0 }],
      interest: [],
      prices: {},
      rateNow: 0.2,
      symbols,
    });
    expect(s.undatedRecords).toBe(1);
    expect(s.USD.netDeposits).toBeCloseTo(20, 10);
  });
});
