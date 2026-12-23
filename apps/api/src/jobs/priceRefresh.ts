import { refreshPrices } from '../services/priceFetcher';
import { schedule } from './scheduler';

const PRICE_REFRESH_INTERVAL_MS = 8 * 60 * 1000;

export async function startPriceRefreshJob(): Promise<void> {
  try {
    await refreshPrices();
  } catch (err) {
    console.warn('Initial price refresh failed:', err instanceof Error ? err.message : String(err));
  }

  schedule('price refresh', PRICE_REFRESH_INTERVAL_MS, () => {
    refreshPrices().catch((err) => console.error('Price refresh error', err));
  });
}
