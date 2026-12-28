import type { Alert } from '../models';
import { randomUUID } from 'node:crypto';
import { all, run, get } from '../db';
import { sendAlertNotification } from './ntfyService';
import { SYMBOLS as SYMBOL_CONFIGS, getStockSymbols, getCurrencySymbols } from '../config/symbols';
import { MIN_INTERVAL, ASSET_HISTORY_CACHE_TTL_MS } from '../config/priceFreshness';

const COINGECKO_IDS: Record<string, string> = Object.fromEntries(
  Object.entries(SYMBOL_CONFIGS)
    .filter(([, cfg]) => cfg.coingeckoId)
    .map(([id, cfg]) => [id, cfg.coingeckoId!]),
);

const TEST_MODE = process.env.NODE_ENV === 'test';
const DEFAULT_RETRY_DELAY = TEST_MODE ? 1 : 500;
const YAHOO_SLEEP_DELAY = TEST_MODE ? 1 : 800;
const BRLUSD_SLEEP_DELAY = TEST_MODE ? 1 : 500;

let running = false;

type AssetHistoryResult = {
  labels: string[];
  prices: Array<number | null>;
  ts: number;
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

const FETCH_TIMEOUT_MS = TEST_MODE ? 30_000 : 10_000;

function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function appendPriceTick(symbol: string, price: number, ts: number, source: string): Promise<void> {
  try {
    await run('INSERT OR IGNORE INTO price_ticks (id, symbol, price, ts, source) VALUES (?, ?, ?, ?, ?)', [
      randomUUID(),
      symbol,
      price,
      ts,
      source,
    ]);
  } catch (e) {
    console.warn(`Failed to record price_tick for ${symbol}:`, e);
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly source: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`${source} ${status}`);
    this.name = 'HttpError';
  }
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export const MAX_RETRY_AFTER_MS = 10_000;

export function backoffMs(error: unknown, attempt: number, baseDelay = DEFAULT_RETRY_DELAY): number {
  const isRateLimited = error instanceof HttpError && error.status === 429;
  const backoff = (isRateLimited ? baseDelay * 5 : baseDelay) * 2 ** attempt;
  if (!isRateLimited || error.retryAfterSeconds === undefined) return backoff;
  const advised = Math.min(error.retryAfterSeconds * 1000, MAX_RETRY_AFTER_MS);
  return Math.max(backoff, advised);
}

async function retry<T>(fn: () => Promise<T>, attempts = 3, baseDelay = DEFAULT_RETRY_DELAY): Promise<T> {
  let err: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      await sleep(backoffMs(e, i, baseDelay));
    }
  }
  throw err;
}

async function fetchCoinGeckoSimple(ids: string[]) {
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd`;
  const res = await retry(() =>
    fetchWithTimeout(url).then((r) => {
      if (!r.ok) throw new HttpError(r.status, 'CoinGecko', parseRetryAfter(r.headers.get('retry-after')));
      return r.json();
    }),
  );
  return res;
}

/**
 * Whether a Yahoo reply is priced in the asset's own currency. The fallback tickers
 * include São Paulo listings priced in reais, and storing one as a dollar price
 * would revalue the position and could fire alerts. A reply that states no currency
 * is accepted, and a currency pair such as USDBRL=X has no single currency to check.
 */
function isInAssetCurrency(symbol: string, chartResult: { meta?: { currency?: string } }, ticker: string): boolean {
  const config = SYMBOL_CONFIGS[symbol];
  const currency = chartResult.meta?.currency;
  if (!currency || config?.type === 'currency') return true;
  const expected = config?.denominatedInBRL ? 'BRL' : 'USD';
  if (currency === expected) return true;
  console.warn(`Ignoring ${ticker} for ${symbol}: priced in ${currency}, expected ${expected}`);
  return false;
}

async function fetchYahooClose(symbol: string) {
  const config = SYMBOL_CONFIGS[symbol];
  const candidates = config?.historicalFallbacks || [symbol];
  const period1 = Math.floor((Date.now() - 5 * 24 * 60 * 60 * 1000) / 1000);
  const period2 = Math.floor(Date.now() / 1000);

  for (const yf of candidates) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yf}?period1=${period1}&period2=${period2}&interval=1d&events=history`;
    try {
      const data = await retry(() =>
        fetchWithTimeout(url).then((r) => {
          if (!r.ok) throw new HttpError(r.status, 'Yahoo', parseRetryAfter(r.headers.get('retry-after')));
          return r.json();
        }),
      );
      if (data && data.chart && data.chart.result && data.chart.result[0]) {
        if (!isInAssetCurrency(symbol, data.chart.result[0], yf)) continue;
        const closes = data.chart.result[0].indicators.quote[0].close || [];
        for (let i = closes.length - 1; i >= 0; i--) {
          if (closes[i] > 0) return closes[i];
        }
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) continue;
      console.warn(`Yahoo fetch failed for ${yf}:`, e);
    }
  }
  throw new Error('Invalid Yahoo response (all candidates failed)');
}

async function fetchBRLUSD() {
  const url = 'https://api.exchangerate-api.com/v4/latest/BRL';
  const data = await retry(() =>
    fetchWithTimeout(url).then((r) => {
      if (!r.ok) throw new HttpError(r.status, 'Exchange', parseRetryAfter(r.headers.get('retry-after')));
      return r.json();
    }),
  );
  if (!data || !data.rates || !data.rates.USD) throw new Error('Invalid exchange response');
  return data.rates.USD;
}

export async function refreshPrices(force = false) {
  if (running) return;
  running = true;
  try {
    const rows: any[] = await all('SELECT symbol, price, ts FROM price_cache');
    const now = Date.now();
    const symbolMap = new Map(rows.map((r) => [r.symbol, r]));

    try {
      const cgIds = Object.values(COINGECKO_IDS);
      const cgDue =
        force ||
        Object.keys(COINGECKO_IDS).some((sym) => {
          const prev = symbolMap.get(sym);
          return !prev || now - prev.ts >= MIN_INTERVAL;
        });
      const cgRes = cgDue ? await fetchCoinGeckoSimple(cgIds) : {};
      for (const sym of Object.keys(COINGECKO_IDS)) {
        const id = COINGECKO_IDS[sym];
        const price = cgRes[id] && cgRes[id].usd ? cgRes[id].usd : null;
        if (price > 0) {
          await run('INSERT OR REPLACE INTO price_cache (symbol, price, ts, meta) VALUES (?, ?, ?, ?)', [sym, price, now, null]);
          await appendPriceTick(sym, price, now, 'coingecko');
        }
      }
    } catch (e) {
      console.warn('CoinGecko fetch failed', e);
    }

    for (const s of getStockSymbols()) {
      try {
        const prev = symbolMap.get(s);
        if (!force && prev && now - prev.ts < MIN_INTERVAL) continue;
        const price = await fetchYahooClose(s);
        await run('INSERT OR REPLACE INTO price_cache (symbol, price, ts, meta) VALUES (?, ?, ?, ?)', [s, price, now, null]);
        await appendPriceTick(s, price, now, 'yahoo');
        await sleep(YAHOO_SLEEP_DELAY);
      } catch (e) {
        console.warn(`Failed to fetch ${s}`, e);
      }
    }

    for (const c of getCurrencySymbols()) {
      try {
        const prev = symbolMap.get(c);
        if (force || !prev || now - prev.ts >= MIN_INTERVAL) {
          if (c === 'BRLUSD') {
            await sleep(BRLUSD_SLEEP_DELAY);
            const rate = await fetchBRLUSD();
            if (!(rate > 0)) throw new Error(`Invalid BRL/USD rate: ${rate}`);
            await run('INSERT OR REPLACE INTO price_cache (symbol, price, ts, meta) VALUES (?, ?, ?, ?)', [c, rate, now, null]);
            await appendPriceTick(c, rate, now, 'exchangerate');
            await run('INSERT OR REPLACE INTO price_cache (symbol, price, ts, meta) VALUES (?, ?, ?, ?)', [
              'USDBRL',
              1 / rate,
              now,
              null,
            ]);
            await appendPriceTick('USDBRL', 1 / rate, now, 'exchangerate');
          }
        }
      } catch (e) {
        console.warn(`Failed to fetch ${c}`, e);
      }
    }

    await checkAndTriggerAlerts();
  } finally {
    running = false;
  }
}

export async function getPrices() {
  const rows: any[] = await all('SELECT symbol, price, ts FROM price_cache');
  const out: any = { ts: Date.now() };
  for (const r of rows) out[r.symbol] = r.price;
  return out;
}

export async function fetchAndCacheAssetHistory(symbol: string, days = 60) {
  const interval = days <= 5 ? '1h' : '1d';
  const now = Date.now();
  const config = SYMBOL_CONFIGS[symbol];
  const cacheTtl = ASSET_HISTORY_CACHE_TTL_MS[interval];

  const row = await get('SELECT data, ts FROM asset_chart_cache WHERE symbol = ? AND days = ? AND interval = ?', [
    symbol,
    days,
    interval,
  ]);
  let cached: AssetHistoryResult | null = null;
  if (row && typeof row.ts === 'number') {
    try {
      const parsed = JSON.parse(row.data);
      cached = {
        labels: Array.isArray(parsed.labels) ? parsed.labels : [],
        prices: Array.isArray(parsed.prices) ? parsed.prices : [],
        ts: row.ts,
      };
    } catch (e) {}
    if (cached && now - row.ts < cacheTtl) return cached;
  }

  const result: AssetHistoryResult = { labels: [], prices: [], ts: now };
  try {
    if (!config) {
      console.warn(`Unknown symbol: ${symbol}`);
      return result;
    }

    const formatLabel = (ts: number) => {
      const date = new Date(ts * 1000);
      if (interval === '1h') {
        return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } else {
        return date.toLocaleDateString();
      }
    };

    const candidates = config.historicalFallbacks || (config.yahooTicker ? [config.yahooTicker] : []);
    if (candidates.length === 0) {
      await run('INSERT OR REPLACE INTO asset_chart_cache (symbol, days, interval, ts, data) VALUES (?, ?, ?, ?, ?)', [
        symbol,
        days,
        interval,
        now,
        JSON.stringify(result),
      ]);
      return result;
    }
    const period1 = Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 1000);
    const period2 = Math.floor(Date.now() / 1000);
    let success = false;

    for (const yf of candidates) {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yf}?period1=${period1}&period2=${period2}&interval=${interval}&events=history`;
      try {
        const data = await retry(() =>
          fetchWithTimeout(url).then((r) => {
            if (!r.ok) throw new HttpError(r.status, 'Yahoo', parseRetryAfter(r.headers.get('retry-after')));
            return r.json();
          }),
        );
        if (data.chart && data.chart.result && data.chart.result[0]) {
          if (!isInAssetCurrency(symbol, data.chart.result[0], yf)) continue;
          const timestamps = data.chart.result[0].timestamp || [];
          const closes = data.chart.result[0].indicators.quote[0].close || [];
          // An empty series is a failed fetch: caching it would blank the chart until it expires.
          if (!closes.some((close: unknown) => typeof close === 'number')) continue;
          result.labels = timestamps.map((ts: number) => formatLabel(ts));
          result.prices = timestamps.map((_: number, idx: number) => {
            const v = closes[idx];
            return typeof v === 'number' ? v : null;
          });
          result.ts = now;
          success = true;
          break;
        }
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) continue;
        console.warn(`Yahoo history fetch failed for candidate ${yf}:`, e);
      }
    }
    if (!success) {
      console.warn(
        `Yahoo history: no valid data for ${symbol} after trying candidates: ${candidates.join(', ')}; cache left unchanged`,
      );
      // Old data is better than a blank chart.
      return cached ?? result;
    }

    await run('INSERT OR REPLACE INTO asset_chart_cache (symbol, days, interval, ts, data) VALUES (?, ?, ?, ?, ?)', [
      symbol,
      days,
      interval,
      now,
      JSON.stringify({ labels: result.labels, prices: result.prices }),
    ]);
  } catch (e) {
    console.warn('Asset history fetch failed for', symbol, e);
  }
  return result;
}

/** Alerts that fired but whose notification did not go out, to try again next cycle. */
const undelivered = new Set<string>();

async function notifyAlert(alert: Alert, currentPrice: number, percentageChange: number | null): Promise<void> {
  let delivered = false;
  try {
    const result = await sendAlertNotification({
      symbol: alert.symbol,
      alert_type: alert.alert_type,
      threshold: alert.threshold,
      condition: alert.condition,
      currentPrice,
      percentageChange,
      currency: SYMBOL_CONFIGS[alert.symbol]?.denominatedInBRL ? 'BRL' : 'USD',
    });
    // Not configured will not fix itself by retrying, and would only repeat the warning.
    delivered = result.sent || result.reason === 'not-configured';
  } catch (e) {
    console.error(`Failed to send the notification for alert ${alert.id}`, e);
  }
  if (delivered) undelivered.delete(alert.id);
  else undelivered.add(alert.id);
}

async function checkAlert(alert: Alert, now: number): Promise<void> {
  const currentPriceRow = await get('SELECT price FROM price_cache WHERE symbol = ?', [alert.symbol]);
  if (!(currentPriceRow?.price > 0)) return;

  const currentPrice = currentPriceRow.price;
  let shouldTrigger = false;
  let previousPrice: number | null = null;
  let percentageChange: number | null = null;

  if (alert.alert_type === 'value') {
    shouldTrigger = alert.condition === 'below' ? currentPrice < alert.threshold : currentPrice > alert.threshold;
  } else if (alert.alert_type === 'percentage') {
    previousPrice = alert.reference_price ?? null;

    if (previousPrice) {
      percentageChange = ((currentPrice - previousPrice) / previousPrice) * 100;
      shouldTrigger = alert.condition === 'below' ? percentageChange < -alert.threshold : percentageChange > alert.threshold;
    }
  }

  // `triggered_at` stays set until the price recovers, so dismissing silences an
  // alert for this crossing instead of bringing it back on the next cycle.
  const alreadyTriggered = alert.triggered_at !== null && alert.triggered_at !== undefined;

  if (shouldTrigger && !alreadyTriggered) {
    await run(
      'UPDATE alerts SET current_price = ?, previous_price = ?, percentage_change = ?, triggered_at = ?, is_dismissed = 0 WHERE id = ?',
      [currentPrice, previousPrice, percentageChange, now, alert.id],
    );
    await notifyAlert(alert, currentPrice, percentageChange);
  } else if (shouldTrigger && undelivered.has(alert.id) && !alert.is_dismissed) {
    await notifyAlert(alert, currentPrice, percentageChange);
  } else if (!shouldTrigger && alreadyTriggered) {
    undelivered.delete(alert.id);
    await run('UPDATE alerts SET is_dismissed = 1, dismissed_at = ?, triggered_at = NULL WHERE id = ?', [now, alert.id]);
  }
}

export async function checkAndTriggerAlerts() {
  let alerts: Alert[];
  try {
    alerts = await all('SELECT * FROM alerts WHERE is_active = 1');
  } catch (e) {
    console.error('Failed to check and trigger alerts', e);
    return;
  }

  const now = Date.now();
  for (const alert of alerts) {
    try {
      await checkAlert(alert, now);
    } catch (e) {
      // One bad alert must not stop the others being checked.
      console.error(`Failed to check alert ${alert.id}`, e);
    }
  }
}
