// @vitest-environment node
// Against a real database, because what matters about an alert is how it behaves
// over several price cycles, and a mock would only replay what it was told.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-alerts-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const notifications = vi.hoisted(() => ({
  sendAlertNotification: vi.fn(),
  sendNtfyNotification: vi.fn(),
}));
vi.mock('../services/ntfyService', () => notifications);

const db = await import('../db');
const { alertsRouter } = await import('./alerts');
const { checkAndTriggerAlerts } = await import('../services/priceFetcher');

const { sendAlertNotification, sendNtfyNotification } = notifications;

let server: ReturnType<ReturnType<typeof express>['listen']>;
let base: string;

beforeAll(async () => {
  await db.init();
  const app = express();
  app.use(express.json());
  app.use('/api/alerts', alertsRouter);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/alerts`;
});

afterAll(() => {
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.runSync('DELETE FROM alerts');
  db.runSync('DELETE FROM price_cache');
  sendAlertNotification.mockReset();
  sendAlertNotification.mockResolvedValue({ sent: true, status: 200 });
  sendNtfyNotification.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

async function call(method: string, suffix: string, body?: unknown) {
  const response = await fetch(`${base}${suffix}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const VALUE_BELOW = { symbol: 'BTC', alert_type: 'value', threshold: 50_000, condition: 'below' };
const VALUE_ABOVE = { symbol: 'BTC', alert_type: 'value', threshold: 50_000, condition: 'above' };
const PCT_DOWN = { symbol: 'BTC', alert_type: 'percentage', threshold: 10, condition: 'below', reference_price: 100 };
const PCT_UP = { symbol: 'BTC', alert_type: 'percentage', threshold: 10, condition: 'above', reference_price: 100 };

const setPrice = (symbol: string, price: number) =>
  db.runSync('INSERT OR REPLACE INTO price_cache (symbol, price, ts) VALUES (?, ?, ?)', [symbol, price, Date.now()]);

/** One worker price cycle at this price, returning how many notifications it sent. */
async function cycle(price: number, symbol = 'BTC'): Promise<number> {
  setPrice(symbol, price);
  const before = sendAlertNotification.mock.calls.length;
  await checkAndTriggerAlerts();
  return sendAlertNotification.mock.calls.length - before;
}

const create = async (alert: object) => (await call('POST', '', alert)).body.alert as { id: string };
const triggered = async () => (await call('GET', '/triggered')).body as Array<{ id: string }>;

describe('creating an alert', () => {
  test('stores it, active and not triggered, with the symbol in upper case', async () => {
    const { status, body } = await call('POST', '', { ...VALUE_BELOW, symbol: 'btc' });

    expect(status).toBe(201);
    expect(body.alert).toMatchObject({ symbol: 'BTC', threshold: 50_000, is_active: 1, is_dismissed: 0, triggered_at: null });
  });

  test('a percentage alert keeps its reference price', async () => {
    expect((await call('POST', '', PCT_DOWN)).body.alert.reference_price).toBe(100);
  });

  test.each([
    ['no symbol', { ...VALUE_BELOW, symbol: undefined }],
    ['no type', { ...VALUE_BELOW, alert_type: undefined }],
    ['no threshold', { ...VALUE_BELOW, threshold: undefined }],
    ['no condition', { ...VALUE_BELOW, condition: undefined }],
    ['an unknown type', { ...VALUE_BELOW, alert_type: 'banana' }],
    ['an unknown condition', { ...VALUE_BELOW, condition: 'sideways' }],
    ['a symbol that is not text', { ...VALUE_BELOW, symbol: 5 }],
    ['a symbol the app has no prices for', { ...VALUE_BELOW, symbol: 'NOPE' }],
    ['a threshold that is text', { ...VALUE_BELOW, threshold: 'abc' }],
    ['a zero threshold', { ...VALUE_BELOW, threshold: 0 }],
    ['a negative threshold', { ...PCT_DOWN, threshold: -5 }],
    ['a percentage alert with no reference', { ...PCT_DOWN, reference_price: undefined }],
    ['a zero reference price', { ...PCT_DOWN, reference_price: 0 }],
    ['a reference price that is text', { ...PCT_DOWN, reference_price: 'abc' }],
  ])('%s is refused, and nothing is stored', async (_label, alert) => {
    const { status, body } = await call('POST', '', alert);

    expect(status).toBe(400);
    expect(body.error).toBeTruthy();
    expect((await call('GET', '')).body).toEqual([]);
  });
});

describe('changing an alert', () => {
  test('updates only what was sent', async () => {
    const { id } = await create(VALUE_BELOW);

    const { status, body } = await call('PUT', `/${id}`, { threshold: 40_000 });

    expect(status).toBe(200);
    expect(body.alert).toMatchObject({ threshold: 40_000, condition: 'below', symbol: 'BTC' });
  });

  test('an alert can be turned off and on', async () => {
    const { id } = await create(VALUE_BELOW);
    expect((await call('PUT', `/${id}`, { is_active: false })).body.alert.is_active).toBe(0);
    expect((await call('PUT', `/${id}`, { is_active: true })).body.alert.is_active).toBe(1);
  });

  test('nothing to change is a 400, and an unknown alert a 404', async () => {
    const { id } = await create(VALUE_BELOW);
    expect((await call('PUT', `/${id}`, {})).status).toBe(400);
    expect((await call('PUT', '/nope', { threshold: 1 })).status).toBe(404);
  });

  test.each([
    ['an unknown condition', { condition: 'sideways' }],
    ['an unknown type', { alert_type: 'banana' }],
    ['a threshold that is text', { threshold: 'abc' }],
    ['a negative threshold', { threshold: -1 }],
    ['a symbol the app has no prices for', { symbol: 'NOPE' }],
    ['a symbol that is not text', { symbol: 5 }],
    ['a zero reference price', { reference_price: 0 }],
    ['a switch to percentage with no reference', { alert_type: 'percentage' }],
  ])('%s is refused, and nothing changes', async (_label, change) => {
    const { id } = await create(VALUE_BELOW);

    expect((await call('PUT', `/${id}`, change)).status).toBe(400);

    expect((await call('GET', '')).body[0]).toMatchObject({
      symbol: 'BTC',
      alert_type: 'value',
      condition: 'below',
      threshold: 50_000,
    });
  });
});

describe('deleting and dismissing', () => {
  test('a deleted alert is gone, and never fires', async () => {
    const { id } = await create(VALUE_BELOW);
    expect((await call('DELETE', `/${id}`)).status).toBe(204);
    expect((await call('GET', '')).body).toEqual([]);
    expect(await cycle(1)).toBe(0);
  });

  test('dismissing an unknown alert is a 404', async () => {
    expect((await call('POST', '/dismiss/nope')).status).toBe(404);
  });
});

describe('when an alert fires', () => {
  test.each([
    ['falls below', VALUE_BELOW, 49_999, 50_001],
    ['rises above', VALUE_ABOVE, 50_001, 49_999],
    ['falls by a percentage', PCT_DOWN, 89, 91],
    ['rises by a percentage', PCT_UP, 111, 109],
  ])('%s: fires past the line, not before it', async (_label, alert, past, before) => {
    await create(alert);
    expect(await cycle(before)).toBe(0);
    expect(await triggered()).toEqual([]);

    expect(await cycle(past)).toBe(1);
    expect(await triggered()).toHaveLength(1);
  });

  test.each([
    ['a value', VALUE_BELOW, 50_000],
    ['a percentage', PCT_DOWN, 90],
  ])('exactly at %s threshold does not fire', async (_label, alert, price) => {
    await create(alert);
    expect(await cycle(price)).toBe(0);
  });

  test('records what it fired at', async () => {
    await create(PCT_DOWN);
    await cycle(80);

    expect((await triggered())[0]).toMatchObject({
      current_price: 80,
      previous_price: 100,
      percentage_change: -20,
      is_dismissed: 0,
    });
  });

  test('tells the notification what happened', async () => {
    await create(VALUE_BELOW);
    await cycle(40_000);

    expect(sendAlertNotification.mock.calls[0][0]).toMatchObject({
      symbol: 'BTC',
      currentPrice: 40_000,
      threshold: 50_000,
      condition: 'below',
    });
  });

  test.each([
    ['BOVA11', 'BRL'],
    ['BTC', 'USD'],
  ])('a notification for %s is in %s', async (symbol, currency) => {
    await create({ ...VALUE_BELOW, symbol });
    await cycle(1, symbol);

    expect(sendAlertNotification.mock.calls[0][0]).toMatchObject({ currency });
  });
});

describe('over several price cycles', () => {
  test('notifies once while the price stays past the line', async () => {
    await create(VALUE_BELOW);
    expect(await cycle(40_000)).toBe(1);
    expect(await cycle(39_000)).toBe(0);
    expect(await cycle(38_000)).toBe(0);
  });

  test('a dismissed alert stays quiet while the price is still past the line', async () => {
    const { id } = await create(VALUE_BELOW);
    await cycle(40_000);
    await call('POST', `/dismiss/${id}`);
    expect(await triggered()).toEqual([]);

    expect(await cycle(39_000)).toBe(0);
    expect(await cycle(38_000)).toBe(0);
    expect(await triggered()).toEqual([]);
  });

  test('once dismissed, it can fire again after the price has recovered', async () => {
    const { id } = await create(VALUE_BELOW);
    await cycle(40_000);
    await call('POST', `/dismiss/${id}`);
    await cycle(60_000);

    expect(await cycle(40_000)).toBe(1);
    expect(await triggered()).toHaveLength(1);
  });

  test('if the price recovers on its own, the banner clears', async () => {
    await create(VALUE_BELOW);
    await cycle(40_000);

    expect(await cycle(60_000)).toBe(0);
    expect(await triggered()).toEqual([]);
  });

  test('a new crossing after recovery notifies again', async () => {
    await create(VALUE_BELOW);
    expect(await cycle(40_000)).toBe(1);
    await cycle(60_000);
    expect(await cycle(40_000)).toBe(1);
  });

  test('a turned-off alert never fires, and fires again once turned on', async () => {
    const { id } = await create(VALUE_BELOW);
    await call('PUT', `/${id}`, { is_active: false });
    expect(await cycle(40_000)).toBe(0);

    await call('PUT', `/${id}`, { is_active: true });
    expect(await cycle(40_000)).toBe(1);
  });

  test('alerts do not interfere with each other', async () => {
    const first = await create(VALUE_BELOW);
    await create({ ...VALUE_BELOW, threshold: 45_000 });

    expect(await cycle(40_000)).toBe(2);
    await call('POST', `/dismiss/${first.id}`);

    expect(await cycle(39_000)).toBe(0);
    expect(await triggered()).toHaveLength(1);
  });
});

describe('what must not fire an alert', () => {
  test('no price yet', async () => {
    await create(VALUE_ABOVE);
    await checkAndTriggerAlerts();
    expect(sendAlertNotification).not.toHaveBeenCalled();
  });

  test('a stored price of zero, which would read as a crash', async () => {
    await create(VALUE_BELOW);
    expect(await cycle(0)).toBe(0);
  });

  test('a percentage alert with no reference price in an old row', async () => {
    const { id } = await create(PCT_DOWN);
    db.runSync('UPDATE alerts SET reference_price = NULL WHERE id = ?', [id]);
    expect(await cycle(1)).toBe(0);
  });
});

describe('when a notification fails', () => {
  test('one failure does not stop the other alerts being checked', async () => {
    await create(VALUE_BELOW);
    await create({ ...VALUE_BELOW, threshold: 45_000 });
    sendAlertNotification.mockRejectedValueOnce(new Error('ntfy is down'));

    await cycle(40_000);

    expect(sendAlertNotification).toHaveBeenCalledTimes(2);
  });

  test('an alert whose notification did not go out is tried again next cycle', async () => {
    await create(VALUE_BELOW);
    sendAlertNotification.mockResolvedValueOnce({ sent: false, reason: 'network-error' });
    await cycle(40_000);

    expect(await cycle(39_000)).toBe(1);
    expect(await cycle(38_000)).toBe(0);
  });

  test('with ntfy not configured, it does not retry forever', async () => {
    await create(VALUE_BELOW);
    sendAlertNotification.mockResolvedValue({ sent: false, reason: 'not-configured' });
    await cycle(40_000);

    expect(await cycle(39_000)).toBe(0);
    expect(await triggered()).toHaveLength(1);
  });
});

describe('POST /test-notify', () => {
  test('sends the message, with defaults when none is given', async () => {
    sendNtfyNotification.mockResolvedValue({ sent: true, status: 200 });

    expect((await call('POST', '/test-notify', { title: 'T', message: 'M' })).body).toEqual({ success: true });
    expect(sendNtfyNotification.mock.calls[0][0]).toMatchObject({ title: 'T', message: 'M' });

    await call('POST', '/test-notify', {});
    expect(sendNtfyNotification.mock.calls[1][0].message).toBeTruthy();
  });

  test('not configured is a 503 that says how to fix it', async () => {
    sendNtfyNotification.mockResolvedValue({ sent: false, reason: 'not-configured' });

    const { status, body } = await call('POST', '/test-notify', {});

    expect(status).toBe(503);
    expect(body.details).toContain('PORTFOLIO_NTFY_TOPIC');
  });

  test('a failed send is a 502, with the detail', async () => {
    sendNtfyNotification.mockResolvedValue({ sent: false, reason: 'http-error', status: 500, detail: 'ntfy 500' });

    const { status, body } = await call('POST', '/test-notify', {});

    expect(status).toBe(502);
    expect(body.details).toBe('ntfy 500');
  });

  test('an unexpected error is a 500', async () => {
    sendNtfyNotification.mockRejectedValue(new Error('boom'));

    const { status, body } = await call('POST', '/test-notify', {});

    expect(status).toBe(500);
    expect(body.details).toBe('boom');
  });
});

describe('when the database fails', () => {
  test.each([
    ['GET', '', undefined],
    ['GET', '/triggered', undefined],
    ['POST', '', VALUE_BELOW],
    ['PUT', '/x', { threshold: 1 }],
    ['DELETE', '/x', undefined],
    ['POST', '/dismiss/x', undefined],
  ])('%s %s answers 500', async (method, suffix, body) => {
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation(() => {
      throw new Error('disk gone');
    });
    const result = await call(method, suffix, body);
    spy.mockRestore();

    expect(result.status).toBe(500);
    expect(result.body.error).toBeTruthy();
  });

  test('checking alerts survives it, rather than taking the worker down', async () => {
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation(() => {
      throw new Error('disk gone');
    });
    await expect(checkAndTriggerAlerts()).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
