import { randomUUID } from 'node:crypto';
import { computeRealizedFromSales, computeValuation } from '@portfolio-dashboard/shared';
import { SYMBOLS } from '../config/symbols';
import { all, get, run } from '../db';
import { refreshPrices } from './priceFetcher';

/**
 * The rate to convert at, refusing if there is BRL to convert and no rate. The
 * valuation counts BRL 1:1 without one, which is tolerable on a screen with a
 * warning, but not saved into the history as if it were true.
 */
function requireBrlRate(rate: number | undefined, trades: Array<{ symbol: string }>, brlAmounts: number[]): number | null {
  if (typeof rate === 'number' && rate > 0) return rate;
  const holdsBrl = brlAmounts.some((amount) => amount !== 0) || trades.some((t) => SYMBOLS[t.symbol]?.denominatedInBRL);
  if (holdsBrl) throw new Error('Missing BRL/USD rate; skipping history point');
  return null;
}

export async function computeAndInsertHistoryPoint(options: { manual?: boolean; note?: string } = {}) {
  await refreshPrices();

  const priceRows: any[] = await all('SELECT symbol, price FROM price_cache');
  const prices: Record<string, number> = {};
  for (const r of priceRows) prices[r.symbol] = r.price;

  const trades: any[] = await all('SELECT * FROM trades ORDER BY time ASC');
  const cashRow: any = await get(`
    SELECT
      COALESCE(SUM(CASE WHEN currency='BRL' THEN amount ELSE 0 END), 0) AS cashReais,
      COALESCE(SUM(CASE WHEN currency='USD' THEN amount ELSE 0 END), 0) AS cashDollars
    FROM cash
  `);
  const cash = {
    cashReais: cashRow?.cashReais ?? 0,
    cashDollars: cashRow?.cashDollars ?? 0,
  };

  const brlMonths: any[] = await all("SELECT amount FROM interest WHERE currency = 'BRL'");
  const usdMonths: any[] = await all("SELECT amount FROM interest WHERE currency = 'USD'");
  const interestBRLMonthsTotal = brlMonths.reduce((s, m) => s + (m.amount || 0), 0);
  const interestUSDMonthsTotal = usdMonths.reduce((s, m) => s + (m.amount || 0), 0);

  const savedRate = requireBrlRate(prices['BRLUSD'], trades, [cash.cashReais, interestBRLMonthsTotal]);
  const brlUsdRate = savedRate ?? 1;
  const realizedFromSells = computeRealizedFromSales(trades, SYMBOLS, brlUsdRate, prices).totalUsd;

  const {
    total,
    investedNet,
    unrealized: p,
  } = computeValuation({
    trades,
    prices,
    cash,
    realizedFromSells,
    interest: { brlTotal: interestBRLMonthsTotal, usdTotal: interestUSDMonthsTotal },
    brlUsdRate,
    symbols: SYMBOLS,
    requirePrices: true,
  });

  const last: any = await get('SELECT * FROM portfolio_snapshots ORDER BY ts DESC LIMIT 1');
  const now = Date.now();
  if (!options.manual && last && now - (last.ts || 0) < 25 * 60 * 1000) {
    console.log('Skipping scheduled history insertion; recent point exists', last.ts);
    return last;
  }

  const id = randomUUID();
  const ts = now;
  const t = new Date(ts).toISOString();
  await run(
    'INSERT INTO portfolio_snapshots (id, t, ts, v, i, p, manual, note, brlusd_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, t, ts, total, investedNet, p, options.manual ? 1 : 0, options.note ?? null, savedRate],
  );
  return await get('SELECT * FROM portfolio_snapshots WHERE id = ?', [id]);
}

export async function recomputeHistoryAt(ts: number) {
  const cutoff = new Date(ts).toISOString();
  const trades: any[] = await all('SELECT * FROM trades WHERE time <= ? ORDER BY time ASC', [cutoff]);

  const tickRows: any[] = await all(
    `
    SELECT p.symbol, p.price
    FROM price_ticks p
    INNER JOIN (
      SELECT symbol, MAX(ts) AS max_ts
      FROM price_ticks
      WHERE ts <= ?
      GROUP BY symbol
    ) latest ON p.symbol = latest.symbol AND p.ts = latest.max_ts
  `,
    [ts],
  );

  if (tickRows.length === 0) {
    throw new Error(`No price_ticks data at or before ts=${ts}. Run npm run migrate:backfill-prices first.`);
  }

  const prices: Record<string, number> = {};
  for (const r of tickRows) prices[r.symbol] = r.price;

  const cashRow: any = await get(
    `
    SELECT
      COALESCE(SUM(CASE WHEN currency='BRL' THEN amount ELSE 0 END), 0) AS cashReais,
      COALESCE(SUM(CASE WHEN currency='USD' THEN amount ELSE 0 END), 0) AS cashDollars
    FROM cash
    WHERE ts <= ?
  `,
    [ts],
  );
  const cash = {
    cashReais: cashRow?.cashReais ?? 0,
    cashDollars: cashRow?.cashDollars ?? 0,
  };

  const brlMonthsAt: any[] = await all("SELECT amount FROM interest WHERE currency = 'BRL' AND created_at <= ?", [ts]);
  const usdMonthsAt: any[] = await all("SELECT amount FROM interest WHERE currency = 'USD' AND created_at <= ?", [ts]);
  const interestBRLMonthsTotal = brlMonthsAt.reduce((s, m) => s + (m.amount || 0), 0);
  const interestUSDMonthsTotal = usdMonthsAt.reduce((s, m) => s + (m.amount || 0), 0);

  const savedRate = requireBrlRate(prices['BRLUSD'], trades, [cash.cashReais, interestBRLMonthsTotal]);
  const brlUsdRate = savedRate ?? 1;
  const {
    total,
    investedNet,
    unrealized: p,
  } = computeValuation({
    trades,
    prices,
    lotFallbackPrices: {},
    cash,
    realizedFromSells: computeRealizedFromSales(trades, SYMBOLS, brlUsdRate, prices).totalUsd,
    interest: { brlTotal: interestBRLMonthsTotal, usdTotal: interestUSDMonthsTotal },
    brlUsdRate,
    symbols: SYMBOLS,
    requirePrices: true,
  });

  return {
    t: new Date(ts).toISOString(),
    ts,
    v: total,
    i: investedNet,
    p,
    brlusd_rate: savedRate,
  };
}
