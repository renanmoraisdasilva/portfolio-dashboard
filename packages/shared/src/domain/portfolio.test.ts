import {
  availableCash,
  availableToSell,
  createPortfolioCalculator,
  lowestCashBalance,
  oversoldQty,
  type DatedTrade,
} from './portfolio';

const calculator = createPortfolioCalculator({
  BOVA11: { type: 'stock', denominatedInBRL: true },
  IVVB11: { type: 'stock', denominatedInBRL: true },
});

const { isBRLNonBond, replayFIFOLots, replayTradesWithRealized } = calculator;

describe('isBRLNonBond', () => {
  test('returns true for BRL-denominated stocks (BOVA11, IVVB11)', () => {
    expect(isBRLNonBond('BOVA11')).toBe(true);
    expect(isBRLNonBond('IVVB11')).toBe(true);
  });

  test('returns false for USD-denominated symbols', () => {
    expect(isBRLNonBond('BTC')).toBe(false);
    expect(isBRLNonBond('SPY')).toBe(false);
  });

  test('returns false for unknown symbol', () => {
    expect(isBRLNonBond('UNKNOWN')).toBe(false);
  });
});

describe('replayTradesWithRealized', () => {
  test('returns the same lots as replayFIFOLots', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 100 },
      { symbol: 'BTC', side: 'buy', qty: 1, price: 200 },
      { symbol: 'BTC', side: 'sell', qty: 1.5, price: 300 },
    ];
    expect(replayTradesWithRealized(trades).lots).toEqual(replayFIFOLots(trades));
  });

  test('books realized P/L as sells consume the oldest lots first', () => {
    const out = replayTradesWithRealized([
      { symbol: 'BTC', side: 'buy', qty: 1, price: 100 },
      { symbol: 'BTC', side: 'buy', qty: 1, price: 200 },
      { symbol: 'BTC', side: 'sell', qty: 1.5, price: 300 },
    ]);
    expect(out.realized).toBeCloseTo(250);
    expect(out.positions.BTC).toBeCloseTo(0.5);
    expect(out.lots.BTC).toEqual([{ qty: 0.5, price: 200 }]);
  });

  test('falls back to the market price when a trade has none', () => {
    const out = replayTradesWithRealized(
      [
        { symbol: 'BTC', side: 'buy', qty: 1 },
        { symbol: 'BTC', side: 'sell', qty: 1, price: 250 },
      ],
      { BTC: 100 },
    );
    expect(out.realized).toBeCloseTo(150);
    expect(out.positions.BTC).toBe(0);
  });

  test('ignores sells with no open lots', () => {
    const out = replayTradesWithRealized([{ symbol: 'ETH', side: 'sell', qty: 2, price: 50 }]);
    expect(out.realized).toBe(0);
    expect(out.positions.ETH).toBe(0);
  });
});

describe('replayFIFOLots', () => {
  test('empty trade list returns empty lots', () => {
    expect(replayFIFOLots([])).toEqual({});
  });

  test('single buy creates one lot', () => {
    const lots = replayFIFOLots([{ symbol: 'BTC', side: 'buy', qty: 1, price: 50000 }]);
    expect(lots['BTC']).toEqual([{ qty: 1, price: 50000 }]);
  });

  test('multiple buys accumulate lots in order', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 40000 },
      { symbol: 'BTC', side: 'buy', qty: 2, price: 50000 },
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['BTC']).toEqual([
      { qty: 1, price: 40000 },
      { qty: 2, price: 50000 },
    ]);
  });

  test('sell fully consumes oldest lot (FIFO)', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 40000 },
      { symbol: 'BTC', side: 'buy', qty: 2, price: 50000 },
      { symbol: 'BTC', side: 'sell', qty: 1, price: 60000 },
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['BTC']).toEqual([{ qty: 2, price: 50000 }]);
  });

  test('sell partially consumes oldest lot', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 3, price: 40000 },
      { symbol: 'BTC', side: 'sell', qty: 1, price: 60000 },
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['BTC']).toEqual([{ qty: 2, price: 40000 }]);
  });

  test('sell spanning multiple lots consumes them in order', () => {
    const trades = [
      { symbol: 'ETH', side: 'buy', qty: 2, price: 2000 },
      { symbol: 'ETH', side: 'buy', qty: 3, price: 3000 },
      { symbol: 'ETH', side: 'sell', qty: 3, price: 4000 }, // exhausts first lot + 1 from second
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['ETH']).toEqual([{ qty: 2, price: 3000 }]);
  });

  test('selling entire position leaves empty lot array', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 50000 },
      { symbol: 'BTC', side: 'sell', qty: 1, price: 60000 },
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['BTC']).toEqual([]);
  });

  test('oversell beyond lots does not throw and empties lots', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 50000 },
      { symbol: 'BTC', side: 'sell', qty: 5, price: 60000 }, // sell more than owned
    ];
    expect(() => replayFIFOLots(trades)).not.toThrow();
    expect(replayFIFOLots(trades)['BTC']).toEqual([]);
  });

  test('buy with null price uses fallbackPrices', () => {
    const trades = [{ symbol: 'SPY', side: 'buy', qty: 10, price: null }];
    const lots = replayFIFOLots(trades, { SPY: 500 });
    expect(lots['SPY']).toEqual([{ qty: 10, price: 500 }]);
  });

  test('buy with null price and no fallback defaults to 0', () => {
    const trades = [{ symbol: 'SPY', side: 'buy', qty: 10, price: null }];
    const lots = replayFIFOLots(trades, {});
    expect(lots['SPY']).toEqual([{ qty: 10, price: 0 }]);
  });

  test('multiple symbols are tracked independently', () => {
    const trades = [
      { symbol: 'BTC', side: 'buy', qty: 1, price: 50000 },
      { symbol: 'ETH', side: 'buy', qty: 5, price: 2000 },
    ];
    const lots = replayFIFOLots(trades);
    expect(lots['BTC']).toHaveLength(1);
    expect(lots['ETH']).toHaveLength(1);
  });
});

describe('availableToSell', () => {
  const trade = (side: string, qty: number, day: string, symbol = 'BTC'): DatedTrade => ({
    symbol,
    side,
    qty,
    time: `2026-${day}T12:00:00.000Z`,
  });
  const on = (day: string) => `2026-${day}T12:00:00.000Z`;

  test('is what is held on that date, for that symbol only', () => {
    const trades = [trade('buy', 2, '01-10'), trade('sell', 0.5, '02-10'), trade('buy', 9, '01-10', 'ETH')];
    expect(availableToSell(trades, 'BTC', on('03-01'))).toBe(1.5);
    expect(availableToSell(trades, 'SPY', on('03-01'))).toBe(0);
  });

  test('a sale dated before the purchase has nothing to sell', () => {
    expect(availableToSell([trade('buy', 2, '03-10')], 'BTC', on('01-01'))).toBe(0);
  });

  test('a back-dated sale cannot take what a later sale still needs', () => {
    const trades = [trade('buy', 2, '01-10'), trade('sell', 1.5, '03-10')];
    expect(availableToSell(trades, 'BTC', on('02-01'))).toBe(0.5);
  });

  test('a later buy does not make an earlier sale possible', () => {
    const trades = [trade('buy', 1, '01-10'), trade('buy', 5, '03-10')];
    expect(availableToSell(trades, 'BTC', on('02-01'))).toBe(1);
  });

  test('an old oversold row does not block sales after it', () => {
    const trades = [trade('buy', 1, '01-10'), trade('sell', 1000, '02-10'), trade('buy', 3, '03-10')];
    expect(availableToSell(trades, 'BTC', on('04-01'))).toBe(3);
  });
});

describe('availableCash', () => {
  const ts = (date: string, time = '12:00:00') => Date.parse(`${date}T${time}.000Z`);
  const at = (date: string, time = '12:00:00') => `${date}T${time}.000Z`;

  test('is the balance on that date, not today', () => {
    const entries = [
      { amount: 1_000, ts: ts('2026-01-10') },
      { amount: 5_000, ts: ts('2026-03-10') },
    ];
    expect(availableCash(entries, at('2026-02-01'))).toBe(1_000);
    expect(availableCash(entries, at('2026-04-01'))).toBe(6_000);
    expect(availableCash(entries, at('2026-01-01'))).toBe(0);
  });

  test('a deposit dated the same day counts whatever hour the trade was entered, and the next day does not', () => {
    const noon = [{ amount: 1_000, ts: ts('2026-01-10') }];
    expect(availableCash(noon, at('2026-01-10', '00:00:00'))).toBe(1_000);
    expect(availableCash(noon, at('2026-01-09', '23:59:00'))).toBe(0);
  });

  test('a back-dated buy cannot spend what later spending still needs', () => {
    const entries = [
      { amount: 1_000, ts: ts('2026-01-10') },
      { amount: -800, ts: ts('2026-03-10') },
    ];
    expect(availableCash(entries, at('2026-02-01'))).toBe(200);
  });

  test('a balance that was already negative is not hidden', () => {
    expect(availableCash([{ amount: -50, ts: ts('2026-01-10') }], at('2026-02-01'))).toBe(-50);
  });

  test('an entry with no date counts as the earliest', () => {
    expect(availableCash([{ amount: 10, ts: null }], at('2026-01-01'))).toBe(10);
  });
});

describe('oversoldQty', () => {
  const trade = (side: string, qty: number, day: string, symbol = 'BTC'): DatedTrade => ({
    symbol,
    side,
    qty,
    time: `2026-${day}T12:00:00.000Z`,
  });

  test('is zero when every sale was covered at the time', () => {
    expect(oversoldQty([trade('sell', 1, '02-01'), trade('buy', 1, '01-01')], 'BTC')).toBe(0);
  });

  test('counts what a sale had no holding for, in date order', () => {
    expect(oversoldQty([trade('sell', 1, '01-01'), trade('buy', 5, '02-01')], 'BTC')).toBe(1);
    expect(oversoldQty([trade('buy', 1, '01-01'), trade('sell', 3, '02-01')], 'BTC')).toBe(2);
  });

  test('ignores other symbols', () => {
    expect(oversoldQty([trade('sell', 1, '01-01', 'ETH')], 'BTC')).toBe(0);
  });
});

describe('lowestCashBalance', () => {
  const day = (d: string, time = '12:00:00') => Date.parse(`2026-${d}T${time}.000Z`);

  test('is zero when spending was always covered', () => {
    expect(
      lowestCashBalance([
        { amount: 100, ts: day('01-01') },
        { amount: -100, ts: day('01-02') },
      ]),
    ).toBe(0);
  });

  test('finds how far spending went below zero, even if a later deposit repaid it', () => {
    const entries = [
      { amount: 100, ts: day('01-01') },
      { amount: -300, ts: day('01-02') },
      { amount: 1000, ts: day('01-10') },
    ];
    expect(lowestCashBalance(entries)).toBe(-200);
  });

  test('a deposit dated the same day covers spending entered earlier that day', () => {
    const entries = [
      { amount: -100, ts: day('01-01', '09:00:00') },
      { amount: 100, ts: day('01-01', '12:00:00') },
    ];
    expect(lowestCashBalance(entries)).toBe(0);
  });
});
