import { Router, Request, Response } from 'express';
import { fxRateAt } from '../services/fxRates';
import { randomUUID } from 'node:crypto';
import { formatMoney, lowestCashBalance } from '@portfolio-dashboard/shared';
import { get, run, all } from '../db';
import { computeAndInsertHistoryPoint } from '../services/historyManager';

export const cashRouter = Router();

// Half a cent, so floating-point residue in summed amounts is never a refusal.
const CASH_TOLERANCE = 0.005;

type LedgerEntry = { id: string; amount: number; ts: number | null };

/**
 * The balance this change would leave, if it makes the lowest point worse and
 * below zero. A ledger that is already negative can still be cleaned up.
 */
function newShortfall(before: LedgerEntry[], after: LedgerEntry[]): number | null {
  const lowest = lowestCashBalance(after);
  return lowest < lowestCashBalance(before) - CASH_TOLERANCE ? lowest : null;
}

const CASH_SUM_SQL = `
  SELECT
    COALESCE(SUM(CASE WHEN currency='BRL' THEN amount ELSE 0 END), 0) AS cashReais,
    COALESCE(SUM(CASE WHEN currency='USD' THEN amount ELSE 0 END), 0) AS cashDollars
  FROM cash
`;

cashRouter.get('/', async (req: Request, res: Response) => {
  try {
    const pos = await get(CASH_SUM_SQL);
    const brlInterest = await get<{ total: number }>(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?',
      ['BRL'],
    );
    const usdInterest = await get<{ total: number }>(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?',
      ['USD'],
    );
    res.json({
      cashReais: pos?.cashReais ?? 0,
      cashDollars: pos?.cashDollars ?? 0,
      interestReais: brlInterest?.total ?? 0,
      interestDollars: usdInterest?.total ?? 0,
    });
  } catch (err) {
    console.error('Error fetching cash', err);
    res.status(500).json({ error: 'Failed to fetch cash positions' });
  }
});

cashRouter.put('/', async (req: Request, res: Response) => {
  try {
    const pos = await get(CASH_SUM_SQL);
    const brlInterest = await get<{ total: number }>(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?',
      ['BRL'],
    );
    const usdInterest = await get<{ total: number }>(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?',
      ['USD'],
    );
    res.json({
      cashReais: pos?.cashReais ?? 0,
      cashDollars: pos?.cashDollars ?? 0,
      interestReais: brlInterest?.total ?? 0,
      interestDollars: usdInterest?.total ?? 0,
    });
  } catch (err) {
    console.error('Error updating cash', err);
    res.status(500).json({ error: 'Failed to update cash positions' });
  }
});

cashRouter.get('/entries', async (_req: Request, res: Response) => {
  try {
    const rows = await all('SELECT * FROM cash ORDER BY ts DESC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch cash entries' });
  }
});

cashRouter.post('/entries', async (req: Request, res: Response) => {
  try {
    const { currency, amount, description, ts } = req.body;
    if (!currency || !['BRL', 'USD'].includes(currency)) {
      return res.status(400).json({ error: 'currency must be BRL or USD' });
    }
    if (typeof amount !== 'number' || amount === 0) {
      return res.status(400).json({ error: 'amount must be a non-zero number' });
    }
    if (ts !== undefined && !(typeof ts === 'number' && Number.isFinite(ts) && ts >= 0)) {
      return res.status(400).json({ error: 'ts must be a timestamp' });
    }
    const id = randomUUID();
    const entryTs = ts ?? Date.now();
    const ledger = await all<LedgerEntry>('SELECT id, amount, ts FROM cash WHERE currency = ?', [currency]);
    const shortfall = newShortfall(ledger, [...ledger, { id, amount, ts: entryTs }]);
    if (shortfall !== null) {
      return res.status(409).json({
        error: `Not enough ${currency} cash on that date: this would leave ${formatMoney(shortfall, currency)}`,
      });
    }
    // The deposit keeps its dollar value from this day on, whatever the rate does later (FU-1).
    const fx = await fxRateAt(entryTs);
    await run('INSERT INTO cash (id, currency, amount, description, ts, fx_rate, fx_source) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id,
      currency,
      amount,
      description ?? '',
      entryTs,
      fx?.rate ?? null,
      fx?.source ?? null,
    ]);
    const row = await get('SELECT * FROM cash WHERE id = ?', [id]);
    const pos = await get(CASH_SUM_SQL);
    res.status(201).json({ entry: row, totals: pos });
    computeAndInsertHistoryPoint({ note: 'post-cash' }).catch((err) => console.error('[cash] post-cash snapshot failed:', err));
  } catch (err) {
    console.error('Error adding cash entry', err);
    res.status(500).json({ error: 'Failed to add cash entry' });
  }
});

cashRouter.delete('/entries/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const entry = await get<{ currency: 'USD' | 'BRL' }>('SELECT * FROM cash WHERE id = ?', [id]);
    if (entry) {
      const trade = await get<{ symbol: string }>('SELECT symbol FROM trades WHERE cash_entry_id = ?', [id]);
      if (trade) {
        return res.status(409).json({ error: `This entry belongs to a trade in ${trade.symbol}. Delete the trade instead.` });
      }
      const ledger = await all<LedgerEntry>('SELECT id, amount, ts FROM cash WHERE currency = ?', [entry.currency]);
      const shortfall = newShortfall(
        ledger,
        ledger.filter((e) => e.id !== id),
      );
      if (shortfall !== null) {
        return res.status(409).json({
          error: `Cannot delete this entry: later spending relies on it, and ${entry.currency} cash would fall to ${formatMoney(shortfall, entry.currency)}. To change its date, add the new entry first, then delete this one.`,
        });
      }
    }
    await run('DELETE FROM cash WHERE id = ?', [id]);
    const pos = await get(CASH_SUM_SQL);
    res.json({ ok: true, totals: pos });
    computeAndInsertHistoryPoint({ note: 'post-cash' }).catch((err) => console.error('[cash] post-cash snapshot failed:', err));
  } catch (err) {
    console.error('Error deleting cash entry', err);
    res.status(500).json({ error: 'Failed to delete cash entry' });
  }
});
