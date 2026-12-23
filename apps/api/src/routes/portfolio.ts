import { Router, Request, Response } from 'express';
import { all, get } from '../db';
import { resolvePrices } from '../services/resolvedPrices';
import { SYMBOLS } from '../config/symbols';
import { computeValuation, computeRealizedFromSales, type ValuationInput } from '@portfolio-dashboard/shared';

export const portfolioRouter = Router();

const CASH_SUM_SQL = `
  SELECT
    COALESCE(SUM(CASE WHEN currency='BRL' THEN amount ELSE 0 END), 0) AS cashReais,
    COALESCE(SUM(CASE WHEN currency='USD' THEN amount ELSE 0 END), 0) AS cashDollars
  FROM cash
`;

portfolioRouter.get('/valuation', async (req: Request, res: Response) => {
  try {
    const includeCashInAllocation = req.query.cash !== 'investments';

    const [trades, resolved, cash, brlInterest, usdInterest] = await Promise.all([
      all<{ symbol: string; side: string; qty: number; price: number | null }>(
        'SELECT symbol, side, qty, price FROM trades ORDER BY time ASC',
      ),
      resolvePrices(),
      get<{ cashReais: number; cashDollars: number }>(CASH_SUM_SQL),
      get<{ total: number }>('SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?', ['BRL']),
      get<{ total: number }>('SELECT COALESCE(SUM(amount), 0) AS total FROM interest WHERE currency = ?', ['USD']),
    ]);

    const { prices, priceMeta, sources: priceSources } = resolved;
    const brlUsdRate = resolved.brlUsdRate ?? 1;
    const realizedFromSales = computeRealizedFromSales(trades ?? [], SYMBOLS, brlUsdRate);
    const input: ValuationInput = {
      trades: trades ?? [],
      prices,
      priceSources,
      priceMeta,
      cash: { cashReais: cash?.cashReais ?? 0, cashDollars: cash?.cashDollars ?? 0 },
      realizedFromSells: realizedFromSales.totalUsd,
      interest: { brlTotal: brlInterest?.total ?? 0, usdTotal: usdInterest?.total ?? 0 },
      brlUsdRate,
      symbols: SYMBOLS,
      includeCashRows: true,
      includeCashInAllocation,
    };

    const valuation = computeValuation(input);
    res.json({
      ...valuation,
      brlUsdRate,
      rateSource: resolved.rateSource,
      salesCount: (trades ?? []).filter((t) => t.side === 'sell').length,
    });
  } catch (err) {
    console.error('Error computing portfolio valuation', err);
    res.status(500).json({ error: 'Failed to compute portfolio valuation' });
  }
});
