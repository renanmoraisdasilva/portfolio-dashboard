import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import {
  availableCash,
  availableToSell,
  computeRealizedFromSales,
  createSymbolClassifier,
  formatMoney,
  lowestCashBalance,
  oversoldQty,
  type DatedTrade,
} from '@portfolio-dashboard/shared';
import { all, get, runSync, getSync, transaction } from '../db';
import { computeAndInsertHistoryPoint } from '../services/historyManager';
import { resolvePrices } from '../services/resolvedPrices';
import { fxRateAt, isSettlementRate, type FxRate } from '../services/fxRates';
import { SYMBOLS } from '../config/symbols';

export const tradesRouter = Router();

interface TradeRow {
  id: string;
  symbol: string;
  side: string;
  qty: number;
  price?: number | null;
}

function getAssetCurrency(symbol: string): 'USD' | 'BRL' {
  const asset = SYMBOLS[symbol];
  if (!asset) return 'USD';
  return asset.denominatedInBRL ? 'BRL' : 'USD';
}

const { cashSourcesFor } = createSymbolClassifier(SYMBOLS);

interface TradeValidationError {
  status: number;
  message: string;
}

// Room for floating-point residue in summed quantities, so selling a whole position is never refused.
const QTY_TOLERANCE = 1e-9;
// Half a cent, so a balance spent exactly is not refused over floating-point residue.
const CASH_TOLERANCE = 0.005;

function validateTradeRequest(
  symbol: string,
  side: string,
  qty: number,
  price: number | null,
  cashSource?: string,
  time?: string,
): TradeValidationError | null {
  if (!symbol || !side || !qty) {
    return { status: 400, message: 'Missing required fields' };
  }

  if (side !== 'buy' && side !== 'sell') {
    return { status: 400, message: "Side must be 'buy' or 'sell'" };
  }

  if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0) {
    return { status: 400, message: 'Quantity must be a positive number' };
  }

  if (time !== undefined && Number.isNaN(Date.parse(time))) {
    return { status: 400, message: 'Trade time is not a valid date' };
  }

  if (side === 'sell' && (price === undefined || price === null)) {
    return { status: 400, message: 'Price required for sell trades' };
  }

  // Zero stays allowed: it records a worthless position being written off.
  if (side === 'sell' && !(typeof price === 'number' && Number.isFinite(price) && price >= 0)) {
    return { status: 400, message: 'A sale price cannot be negative' };
  }

  // A buy spends cash, so without a positive price it would be stored with no
  // cost basis and move nothing out of the balance.
  if (side === 'buy' && !(typeof price === 'number' && Number.isFinite(price) && price > 0)) {
    return { status: 400, message: 'A positive price is required for buy trades' };
  }

  const assetCurrency = getAssetCurrency(symbol);
  if (cashSource && !cashSourcesFor(symbol).includes(cashSource as 'USD' | 'BRL')) {
    return {
      status: 409,
      message: `Asset ${symbol} uses ${assetCurrency}, but ${cashSource} selected as cash source`,
    };
  }

  return null;
}

function createAutoCashEntry(
  symbol: string,
  side: string,
  qty: number,
  price: number | null,
  time: string,
  settlement: { currency: string; amount: number; rate: number | null },
  fx: FxRate | null,
) {
  const amount = side === 'buy' ? -settlement.amount : settlement.amount;
  const paidIn = settlement.rate === null ? '' : ` (paid in ${settlement.currency} at ${settlement.rate})`;
  const desc = `Trade: ${side.toUpperCase()} ${qty} ${symbol} @ ${price}${paidIn}`;
  const cashEntryId = randomUUID();
  const tradeTs = new Date(time).getTime();

  runSync('INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    cashEntryId,
    settlement.currency,
    amount,
    desc,
    tradeTs,
    fx?.rate ?? null,
    fx?.source ?? null,
  ]);
  return getSync('SELECT * FROM cash WHERE id = ?', [cashEntryId]);
}

tradesRouter.get('/', async (req: Request, res: Response) => {
  try {
    const rows = await all('SELECT * FROM trades ORDER BY time ASC');
    const { prices, brlUsdRate } = await resolvePrices();

    const { nativeByTradeId } = computeRealizedFromSales(rows as TradeRow[], SYMBOLS, brlUsdRate ?? 1, prices);
    res.json(rows.map((row) => (row.side === 'sell' ? { ...row, profit: nativeByTradeId[(row as TradeRow).id] ?? 0 } : row)));
  } catch (err) {
    console.error('Error fetching trades', err);
    res.status(500).json({ error: 'Failed to fetch trades' });
  }
});

tradesRouter.post('/', async (req, res) => {
  try {
    const { symbol, side, qty, price, time, cashSource, cashAmount } = req.body;

    const validationError = validateTradeRequest(symbol, side, qty, price, cashSource, time);
    if (validationError) {
      return res.status(validationError.status).json({ error: validationError.message });
    }

    const id = randomUUID();
    const t = time || new Date().toISOString();

    if (side === 'sell') {
      const existing = await all<DatedTrade>('SELECT symbol, side, qty, time FROM trades WHERE symbol = ?', [symbol]);
      const available = availableToSell(existing, symbol, t);
      if (qty > available + QTY_TOLERANCE) {
        return res.status(409).json({ error: `Cannot sell ${qty} ${symbol}: only ${available} available on that date` });
      }
    }

    // Crypto is priced in USD whichever balance pays for it, so its cost basis does
    // not change. Only the cash movement is converted.
    const currency = cashSource ?? getAssetCurrency(symbol);
    const needsRate = currency !== getAssetCurrency(symbol);
    if (cashAmount !== undefined && !(typeof cashAmount === 'number' && Number.isFinite(cashAmount) && cashAmount > 0)) {
      return res.status(400).json({ error: 'Cash amount must be a positive number' });
    }
    const settled = qty * (price || 0);
    // The amount actually paid, when the form knows it. Otherwise the rate on that date.
    // A sale at zero moves no cash, so it needs no rate.
    const convertsAtRate = needsRate && cashAmount === undefined && settled > 0;
    // The rate of the trade's date (PTAX first, see fxRates.ts). A cross-currency trade settles at it
    // unless the form sent the amount actually paid, whose rate is then the one recorded.
    const dated = await fxRateAt(Date.parse(t));
    // Dating the trade may use an estimate; converting its cash may not (see isSettlementRate).
    const rate = convertsAtRate && isSettlementRate(dated, Date.parse(t)) ? dated.rate : null;
    if (convertsAtRate && rate === null) {
      return res.status(409).json({
        error: `No BRL/USD rate is available near ${t.slice(0, 10)} to settle ${symbol} in ${currency}. Enter the amount actually paid instead.`,
      });
    }
    const amount = needsRate && settled > 0 ? (cashAmount ?? settled / (rate as number)) : settled;
    const paidAt = needsRate && settled > 0 ? (rate ?? +(settled / amount).toFixed(6)) : null;
    const fx: FxRate | null =
      needsRate && settled > 0 && cashAmount !== undefined ? { rate: paidAt as number, source: 'entered' } : dated;

    if (side === 'buy') {
      const entries = await all<{ amount: number; ts: number | null }>('SELECT amount, ts FROM cash WHERE currency = ?', [
        currency,
      ]);
      const available = availableCash(entries, t);
      if (amount > available + CASH_TOLERANCE) {
        return res.status(409).json({
          error: `Not enough ${currency} cash on that date: this buy costs ${formatMoney(amount, currency)}, only ${formatMoney(Math.max(0, available), currency)} available`,
        });
      }
    }

    const { trade: row, cashEntry } = transaction(() => {
      const cashEntry = createAutoCashEntry(symbol, side, qty, price, t, { currency, amount, rate: paidAt }, fx);

      runSync(
        'INSERT INTO trades (id, symbol, side, qty, price, time, cash_entry_id, fx_rate, fx_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, symbol, side, qty, price ?? null, t, cashEntry?.id ?? null, fx?.rate ?? null, fx?.source ?? null],
      );
      return { trade: getSync('SELECT * FROM trades WHERE id = ?', [id]), cashEntry };
    });

    res.status(201).json({ trade: row, cashEntry });

    computeAndInsertHistoryPoint({ note: 'post-trade' }).catch((err) =>
      console.error('History snapshot after trade insert failed', err),
    );
  } catch (err) {
    console.error('Error adding trade', err);
    res.status(500).json({ error: 'Failed to add trade' });
  }
});

/**
 * Why this trade cannot be deleted, if it would leave a later sale without the
 * holding it sold, or later spending without the cash. Only a change for the worse
 * counts, so a record that is already wrong can still be cleaned up.
 */
async function deleteRefusal(id: string): Promise<string | null> {
  const trade = await get<DatedTrade & { cash_entry_id: string | null }>('SELECT * FROM trades WHERE id = ?', [id]);
  if (!trade) return null;

  const trades = await all<DatedTrade & { id: string }>('SELECT id, symbol, side, qty, time FROM trades WHERE symbol = ?', [
    trade.symbol,
  ]);
  const remaining = trades.filter((t) => t.id !== id);
  if (oversoldQty(remaining, trade.symbol) > oversoldQty(trades, trade.symbol) + QTY_TOLERANCE) {
    return `Cannot delete this ${trade.symbol} buy: a later sale needs it. Delete that sale first.`;
  }

  if (!trade.cash_entry_id) return null;
  const entry = await get<{ currency: string }>('SELECT * FROM cash WHERE id = ?', [trade.cash_entry_id]);
  if (!entry) return null;
  const entries = await all<{ id: string; amount: number; ts: number | null }>(
    'SELECT id, amount, ts FROM cash WHERE currency = ?',
    [entry.currency],
  );
  const after = lowestCashBalance(entries.filter((e) => e.id !== trade.cash_entry_id));
  if (after < lowestCashBalance(entries) - CASH_TOLERANCE) {
    return `Cannot delete this ${trade.symbol} sale: its proceeds were spent, and ${entry.currency} cash would fall to ${formatMoney(after, entry.currency as 'USD' | 'BRL')}.`;
  }
  return null;
}

tradesRouter.delete('/:id', async (req, res) => {
  try {
    const id = req.params.id;
    const refusal = await deleteRefusal(id);
    if (refusal) return res.status(409).json({ error: refusal });

    transaction(() => {
      const trade = getSync<{ cash_entry_id: string | null }>('SELECT cash_entry_id FROM trades WHERE id = ?', [id]);
      runSync('DELETE FROM trades WHERE id = ?', [id]);
      if (trade?.cash_entry_id) {
        runSync('DELETE FROM cash WHERE id = ?', [trade.cash_entry_id]);
      }
    });

    res.status(204).send();
    computeAndInsertHistoryPoint({ note: 'post-trade-delete' }).catch((err) =>
      console.error('History snapshot after trade delete failed', err),
    );
  } catch (err) {
    console.error('Error deleting trade', err);
    res.status(500).json({ error: 'Failed to delete trade' });
  }
});
