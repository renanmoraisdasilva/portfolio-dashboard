// @vitest-environment node
// Against a real database, so the round trip through the settings table is what is tested.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-settings-'));
process.env.PORTFOLIO_DATA_DIR = dataDir;

const db = await import('../db');
const { settingsRouter } = await import('./settings');

let server: ReturnType<express.Express['listen']>;
let base: string;

beforeAll(async () => {
  await db.init();
  const app = express();
  app.use(express.json());
  app.use('/api/settings', settingsRouter);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/settings`;
});

afterAll(() => {
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.runSync('DELETE FROM settings');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const put = (body: unknown) =>
  fetch(`${base}/emergency-fund`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('settings', () => {
  test('before anything is saved, the emergency fund is the $50,000 default', async () => {
    const res = await fetch(base);
    expect(await res.json()).toEqual({ emergencyFund: { amount: 50_000, currency: 'USD' } });
  });

  test('a saved target is stored in the database, in the currency it was entered in', async () => {
    const res = await put({ amount: 250_000, currency: 'BRL' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ emergencyFund: { amount: 250_000, currency: 'BRL' } });

    const row = db.getSync<{ value: string }>("SELECT value FROM settings WHERE key = 'emergencyFund'");
    expect(JSON.parse(row!.value)).toEqual({ amount: 250_000, currency: 'BRL' });
    expect(await (await fetch(base)).json()).toEqual({ emergencyFund: { amount: 250_000, currency: 'BRL' } });
  });

  test.each([
    [{ amount: -1, currency: 'USD' }, '`amount` must be'],
    [{ amount: '5000', currency: 'USD' }, '`amount` must be'],
    [{ amount: 5000, currency: 'EUR' }, '`currency` must be'],
    [{ amount: 5000 }, '`currency` must be'],
    [[5000, 'USD'], 'must be an object'],
  ])('%j is refused and nothing is saved', async (body, message) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain(message);
    expect(db.getSync("SELECT 1 FROM settings WHERE key = 'emergencyFund'")).toBeUndefined();
  });

  test('a stored value that is no longer valid reads as the default, not an error', async () => {
    db.runSync(`INSERT INTO settings (key, value, updated_at) VALUES ('emergencyFund', 'not json', 1)`);
    expect(await (await fetch(base)).json()).toEqual({ emergencyFund: { amount: 50_000, currency: 'USD' } });
  });
});
