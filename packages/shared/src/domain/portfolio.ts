import { createSymbolClassifier, SymbolMap } from './money';

export interface LotEntry {
  qty: number;
  price: number;
}

export interface ReplayResult {
  lots: Record<string, LotEntry[]>;
  positions: Record<string, number>;
  realized: number;
  realizedByTradeIndex: number[];
}

export interface PortfolioCalculator {
  isBRLNonBond(this: void, symbol: string): boolean;
  replayFIFOLots(
    this: void,
    trades: Array<{ symbol: string; side: string; qty: number; price?: number | null }>,
    fallbackPrices?: Record<string, number>,
  ): Record<string, LotEntry[]>;
  replayTradesWithRealized(
    this: void,
    trades: Array<{ symbol: string; side: string; qty: number; price?: number | null }>,
    fallbackPrices?: Record<string, number>,
  ): ReplayResult;
}

/** Floating-point residue left by a sale, which must not keep a closed position open. */
const DUST_QTY = 1e-9;

export interface DatedTrade {
  symbol: string;
  side: string;
  qty: number;
  time: string;
}

/**
 * How much of `symbol` can be sold at `time`: the holding on that date, limited
 * by any later sale that still has to be covered afterwards.
 *
 * The balance before `time` stops at zero, as the FIFO replay does, so an old
 * oversold row does not block every sale after it.
 */
export function availableToSell(trades: readonly DatedTrade[], symbol: string, time: string): number {
  const at = Date.parse(time);
  const dated = trades
    .filter((t) => t.symbol === symbol)
    .map((t) => ({ ...t, ts: Date.parse(t.time) }))
    .sort((a, b) => a.ts - b.ts);
  const signed = (t: DatedTrade) => (t.side === 'buy' ? t.qty : t.side === 'sell' ? -t.qty : 0);

  let balance = 0;
  for (const t of dated) if (t.ts <= at) balance = Math.max(0, balance + signed(t));

  let available = balance;
  for (const t of dated) {
    if (t.ts > at) {
      balance += signed(t);
      available = Math.min(available, balance);
    }
  }
  return Math.max(0, available);
}

/**
 * A cash entry dated through the form sits at 12:00 local, but a trade keeps the
 * time of day it was entered. Twelve hours counts a deposit dated the same day as
 * the trade, whatever the hour, and never one dated the next day.
 */
const SAME_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * How much cash can be spent at `time`: the balance on that date, limited by any
 * later spending that still has to be covered afterwards. Pass entries for one
 * currency only. Unlike a holding, a cash balance may have been negative, so it
 * is not stopped at zero.
 */
export function availableCash(entries: ReadonlyArray<{ amount: number; ts: number | null }>, time: string): number {
  const cutoff = Date.parse(time) + SAME_DAY_MS;
  const dated = [...entries].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));

  let balance = 0;
  for (const entry of dated) if ((entry.ts ?? 0) <= cutoff) balance += entry.amount;

  let available = balance;
  for (const entry of dated) {
    if ((entry.ts ?? 0) > cutoff) {
      balance += entry.amount;
      available = Math.min(available, balance);
    }
  }
  return available;
}

/** How much of `symbol` was sold beyond what was held at the time, replaying trades by date. */
export function oversoldQty(trades: readonly DatedTrade[], symbol: string): number {
  const dated = trades.filter((t) => t.symbol === symbol).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  let balance = 0;
  let oversold = 0;
  for (const t of dated) {
    if (t.side === 'buy') balance += t.qty;
    if (t.side === 'sell') {
      oversold += Math.max(0, t.qty - balance);
      balance = Math.max(0, balance - t.qty);
    }
  }
  return oversold;
}

/** The lowest balance any spending leaves, with the same-day allowance a buy gets. Zero if never negative. */
export function lowestCashBalance(entries: ReadonlyArray<{ amount: number; ts: number | null }>): number {
  let lowest = 0;
  for (const spending of entries) {
    if (spending.amount >= 0) continue;
    const cutoff = (spending.ts ?? 0) + SAME_DAY_MS;
    const balance = entries.reduce((sum, e) => ((e.ts ?? 0) <= cutoff ? sum + e.amount : sum), 0);
    lowest = Math.min(lowest, balance);
  }
  return lowest;
}

export function createPortfolioCalculator(symbols: SymbolMap): PortfolioCalculator {
  const { isBRLNonBond } = createSymbolClassifier(symbols);

  function replayFIFOLots(
    trades: Array<{ symbol: string; side: string; qty: number; price?: number | null }>,
    fallbackPrices: Record<string, number> = {},
  ): Record<string, LotEntry[]> {
    const lots: Record<string, LotEntry[]> = {};
    for (const t of trades) {
      if (!lots[t.symbol]) lots[t.symbol] = [];
      if (t.side === 'buy') {
        lots[t.symbol].push({ qty: t.qty, price: t.price ?? fallbackPrices[t.symbol] ?? 0 });
      } else if (t.side === 'sell') {
        let qtyToSell = t.qty;
        while (qtyToSell > 0 && lots[t.symbol].length > 0) {
          const lot = lots[t.symbol][0];
          const used = Math.min(lot.qty, qtyToSell);
          lot.qty -= used;
          qtyToSell -= used;
          if (lot.qty <= DUST_QTY) lots[t.symbol].shift();
        }
      }
    }
    return lots;
  }

  function replayTradesWithRealized(
    trades: Array<{ symbol: string; side: string; qty: number; price?: number | null }>,
    fallbackPrices: Record<string, number> = {},
  ): ReplayResult {
    const lots: Record<string, LotEntry[]> = {};
    let realized = 0;
    const realizedByTradeIndex: number[] = new Array(trades.length).fill(0);
    for (let index = 0; index < trades.length; index++) {
      const t = trades[index];
      if (!lots[t.symbol]) lots[t.symbol] = [];
      if (t.side === 'buy') {
        lots[t.symbol].push({ qty: t.qty, price: t.price ?? fallbackPrices[t.symbol] ?? 0 });
      } else if (t.side === 'sell') {
        let qtyToSell = t.qty;
        const price = t.price ?? fallbackPrices[t.symbol] ?? 0;
        let booked = 0;
        while (qtyToSell > 0 && lots[t.symbol].length > 0) {
          const lot = lots[t.symbol][0];
          const used = Math.min(lot.qty, qtyToSell);
          const gain = used * (price - lot.price);
          realized += gain;
          booked += gain;
          lot.qty -= used;
          qtyToSell -= used;
          if (lot.qty <= DUST_QTY) lots[t.symbol].shift();
        }
        realizedByTradeIndex[index] = booked;
      }
    }
    const positions: Record<string, number> = {};
    for (const s of Object.keys(lots)) {
      positions[s] = lots[s].reduce((a, b) => a + b.qty, 0);
    }
    return { lots, positions, realized, realizedByTradeIndex };
  }

  return { isBRLNonBond, replayFIFOLots, replayTradesWithRealized };
}
