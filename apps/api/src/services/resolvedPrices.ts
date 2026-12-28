import { all, get } from '../db';

export type PriceSource = 'live' | 'history' | 'trade';

type PriceMetaFields = { priceBRL?: number } & Record<string, unknown>;

export interface ResolvedPrices {
  prices: Record<string, number>;
  timestamps: Record<string, number | null>;
  sources: Record<string, PriceSource>;
  priceMeta: Record<string, PriceMetaFields>;
  /** USD per BRL. Null if no rate has ever been recorded. */
  brlUsdRate: number | null;
  rateSource: 'live' | 'history' | 'snapshot' | 'none';
}

interface CacheRow {
  symbol: string;
  price: number | null;
  ts: number | null;
  meta: string | null;
}

function parseMeta(meta: string | null): PriceMetaFields | undefined {
  if (!meta) return undefined;
  try {
    const parsed: unknown = JSON.parse(meta);
    return parsed && typeof parsed === 'object' ? (parsed as PriceMetaFields) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The best price known for every symbol, so a held asset is never valued at zero
 * just because a quote is missing: the current quote, then the last recorded one,
 * then the last trade. A zero or negative price at any step counts as no price.
 *
 * For display only. History snapshots and alerts read real quotes from
 * `price_cache`, so an estimate can never be recorded or acted on as fact.
 */
export async function resolvePrices(): Promise<ResolvedPrices> {
  const [cacheRows, tickRows, tradeRows, snapshot] = await Promise.all([
    all<CacheRow>('SELECT symbol, price, ts, meta FROM price_cache'),
    all<{ symbol: string; price: number; ts: number }>(
      'SELECT symbol, price, MAX(ts) AS ts FROM price_ticks WHERE price > 0 GROUP BY symbol',
    ),
    all<{ symbol: string; price: number; time: string }>(
      'SELECT symbol, price, time FROM trades WHERE price > 0 ORDER BY time ASC',
    ),
    get<{ brlusd_rate: number }>('SELECT brlusd_rate FROM portfolio_snapshots WHERE brlusd_rate > 0 ORDER BY ts DESC LIMIT 1'),
  ]);

  const resolved: ResolvedPrices = {
    prices: {},
    timestamps: {},
    sources: {},
    priceMeta: {},
    brlUsdRate: null,
    rateSource: 'none',
  };
  const set = (symbol: string, price: number, ts: number | null, source: PriceSource): void => {
    resolved.prices[symbol] = price;
    resolved.timestamps[symbol] = ts;
    resolved.sources[symbol] = source;
  };

  // Lowest priority first, so each better source overwrites the one before.
  for (const t of tradeRows ?? []) set(t.symbol, t.price, Date.parse(t.time), 'trade');
  for (const t of tickRows ?? []) set(t.symbol, t.price, t.ts, 'history');
  for (const row of cacheRows ?? []) {
    if (typeof row.price === 'number' && row.price > 0) set(row.symbol, row.price, row.ts, 'live');
    const meta = parseMeta(row.meta);
    if (meta) resolved.priceMeta[row.symbol] = meta;
  }

  if (resolved.prices.BRLUSD > 0) {
    resolved.brlUsdRate = resolved.prices.BRLUSD;
    resolved.rateSource = resolved.sources.BRLUSD === 'live' ? 'live' : 'history';
    // USDBRL is the reciprocal quote, the reais price of one dollar.
    const rank = { live: 3, history: 2, trade: 1 } as const;
    const brlSource = resolved.sources.BRLUSD;
    const usdSource = resolved.sources.USDBRL;
    if (!(resolved.prices.USDBRL > 0) || rank[brlSource] > (usdSource ? rank[usdSource] : 0)) {
      set('USDBRL', 1 / resolved.prices.BRLUSD, resolved.timestamps.BRLUSD, brlSource);
    }
  } else if (snapshot?.brlusd_rate) {
    resolved.brlUsdRate = snapshot.brlusd_rate;
    resolved.rateSource = 'snapshot';
    if (!(resolved.prices.USDBRL > 0)) {
      set('USDBRL', 1 / snapshot.brlusd_rate, null, 'history');
    }
  }
  return resolved;
}
