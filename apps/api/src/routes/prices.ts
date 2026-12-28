import { Router, Request, Response } from 'express';
import { resolvePrices } from '../services/resolvedPrices';
import { STALE_AFTER_MS } from '../config/priceFreshness';

export const pricesRouter = Router();

pricesRouter.get('/', async (req: Request, res: Response) => {
  try {
    const { prices, timestamps, sources, priceMeta, brlUsdRate } = await resolvePrices();
    const obj: any = { ts: Date.now() };
    for (const [symbol, price] of Object.entries(prices)) {
      obj[symbol] = price;
      obj[`${symbol}_ts`] = timestamps[symbol];
      const source = sources[symbol];
      // `estimatedFrom`, because a live quote's own meta already has a `source`: its provider.
      const meta = source === 'live' ? priceMeta[symbol] : { ...priceMeta[symbol], estimatedFrom: source };
      if (meta) obj[`${symbol}_meta`] = meta;
    }
    if (obj.BRLUSD === undefined && brlUsdRate) {
      obj.BRLUSD = brlUsdRate;
      obj.BRLUSD_meta = { estimatedFrom: 'history' };
    }
    if (obj.USDBRL === undefined && brlUsdRate) {
      obj.USDBRL = 1 / brlUsdRate;
      obj.USDBRL_meta = { estimatedFrom: 'history' };
    }
    obj.cacheTTLms = STALE_AFTER_MS;
    res.json(obj);
  } catch (err) {
    console.error('Error fetching prices', err);
    res.status(500).json({ error: 'Failed to fetch prices' });
  }
});
