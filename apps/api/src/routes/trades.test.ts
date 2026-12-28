import express from 'express';
import { all, get, runSync, getSync, transaction } from '../db';
import { tradesRouter } from './trades';

vi.mock('../db', () => ({
  all: vi.fn(),
  get: vi.fn(),
  runSync: vi.fn(),
  getSync: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock('../services/historyManager', () => ({ computeAndInsertHistoryPoint: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/priceFetcher', () => ({ refreshPrices: vi.fn().mockResolvedValue(undefined) }));
// The rate on a date comes from fxRates (tested on its own); here it reads the same fixtures the
// SQL fakes below do: the last quote at or before the time, else today's rate.
vi.mock('../services/fxRates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/fxRates')>()),
  fxRateAt: vi.fn(async (ts: number) => {
    if (rates.estimateOnly) return { rate: rates.estimateOnly, source: 'estimate' };
    const tick = rates.ticks.filter((r) => r.ts <= ts).sort((x, y) => y.ts - x.ts)[0];
    if (tick) return { rate: tick.price, source: 'tick' };
    return rates.current === null ? null : { rate: rates.current, source: 'current' };
  }),
}));

const mockedAll = all as unknown as ReturnType<typeof vi.fn>;
const mockedGet = get as unknown as ReturnType<typeof vi.fn>;
const mockedRunSync = runSync as unknown as ReturnType<typeof vi.fn>;
const mockedGetSync = getSync as unknown as ReturnType<typeof vi.fn>;
const mockedTransaction = transaction as unknown as ReturnType<typeof vi.fn>;

interface StubCashRow {
  id: string;
  currency: string;
  amount: number;
  description: string;
  ts: number;
  fx_rate?: number | null;
  fx_source?: string | null;
}

interface StubTradeRow {
  id: string;
  symbol: string;
  side: string;
  qty: number;
  price: number | null;
  time: string;
  cash_entry_id: string | null;
  fx_rate?: number | null;
  fx_source?: string | null;
}

let tables: { trades: StubTradeRow[]; cash: StubCashRow[] };
let rates: { current: number | null; ticks: Array<{ price: number; ts: number }>; estimateOnly?: number };

type Bind = string | number | null;
const binds = (params: unknown[]): Bind[] => params as Bind[];

const at = <T>(params: Bind[], index: number): T => params[index] as T;

function implementDb(): void {
  mockedTransaction.mockImplementation((fn: () => unknown) => {
    const backup = { trades: [...tables.trades], cash: [...tables.cash] };
    try {
      return fn();
    } catch (err) {
      tables = backup;
      throw err;
    }
  });

  mockedRunSync.mockImplementation((sql: string, rawParams: unknown[] = []) => {
    const params = binds(rawParams);

    const cashInsert = /^INSERT INTO cash/.exec(sql);
    if (cashInsert) {
      tables.cash.push({
        id: at<string>(params, 0),
        currency: at<string>(params, 1),
        amount: at<number>(params, 2),
        description: at<string>(params, 3),
        ts: at<number>(params, 4),
        fx_rate: at<number | null>(params, 5) ?? null,
        fx_source: at<string | null>(params, 6) ?? null,
      });
      return;
    }
    const cashDelete = /^DELETE FROM cash/.exec(sql);
    if (cashDelete) {
      tables.cash = tables.cash.filter((c) => c.id !== at<string>(params, 0));
      return;
    }
    const tradeInsert = /^INSERT INTO trades/.exec(sql);
    if (tradeInsert) {
      tables.trades.push({
        id: at<string>(params, 0),
        symbol: at<string>(params, 1),
        side: at<string>(params, 2),
        qty: at<number>(params, 3),
        price: at<number | null>(params, 4),
        time: at<string>(params, 5),
        cash_entry_id: at<string | null>(params, 6) ?? null,
        fx_rate: at<number | null>(params, 7) ?? null,
        fx_source: at<string | null>(params, 8) ?? null,
      });
      return;
    }
    const tradeDelete = /^DELETE FROM trades/.exec(sql);
    if (tradeDelete) {
      tables.trades = tables.trades.filter((t) => t.id !== at<string>(params, 0));
      return;
    }
    throw new Error(`unhandled SQL in the stub: ${sql}`);
  });

  mockedGetSync.mockImplementation((sql: string, rawParams: unknown[] = []) => {
    const params = binds(rawParams);
    const id = at<string>(params, 0);
    const byId = /^SELECT \* FROM cash WHERE id/.exec(sql);
    if (byId) return tables.cash.find((c) => c.id === id);
    const link = /^SELECT cash_entry_id FROM trades/.exec(sql);
    if (link) return tables.trades.find((t) => t.id === id);
    const trade = /^SELECT \* FROM trades WHERE id/.exec(sql);
    if (trade) return tables.trades.find((t) => t.id === id);
    return undefined;
  });

  mockedGet.mockImplementation((sql: string, rawParams: unknown[] = []) => {
    const params = binds(rawParams);
    const id = at<string>(params, 0);
    if (/^SELECT \* FROM cash WHERE id/.exec(sql)) return Promise.resolve(tables.cash.find((c) => c.id === id));
    if (/^SELECT \* FROM trades WHERE id/.exec(sql)) return Promise.resolve(tables.trades.find((t) => t.id === id));
    if (/FROM price_ticks/.test(sql)) {
      const tick = rates.ticks.filter((r) => r.ts <= (params[0] as number)).sort((x, y) => y.ts - x.ts)[0];
      return Promise.resolve(tick);
    }
    if (/FROM price_cache/.test(sql)) return Promise.resolve(rates.current === null ? undefined : { price: rates.current });
    return Promise.resolve(undefined);
  });

  mockedAll.mockImplementation((sql: string, rawParams: unknown[] = []) => {
    if (sql.includes('FROM cash')) return Promise.resolve(tables.cash.filter((c) => c.currency === binds(rawParams)[0]));
    if (sql.includes('FROM trades')) return Promise.resolve([...tables.trades].sort((a, b) => a.time.localeCompare(b.time)));
    if (sql.includes('FROM price_cache')) return Promise.resolve([{ symbol: 'BTC', price: 60_000 }]);
    return Promise.resolve([]);
  });
}

const cashTotal = (currency: string): number =>
  tables.cash.filter((c) => c.currency === currency).reduce((sum, c) => sum + c.amount, 0);

async function call(method: 'post' | 'delete', path: string, body?: unknown) {
  const app = express();
  app.use(express.json());
  app.use('/api/trades', tradesRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}/api/trades${path}`, {
      method: method.toUpperCase(),
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally {
    server.close();
  }
}

beforeEach(() => {
  rates = { current: 0.2, ticks: [] };
  tables = {
    trades: [],
    cash: [{ id: 'manual-1', currency: 'USD', amount: 5_000, description: 'Opening balance', ts: 1 }],
  };
  mockedRunSync.mockReset();
  mockedGetSync.mockReset();
  mockedTransaction.mockReset();
  mockedGet.mockReset();
  mockedAll.mockReset();
  implementDb();
});

describe('POST /api/trades', () => {
  test('records the cash entry it created on the trade', async () => {
    const { status, body } = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });

    expect(status).toBe(201);
    expect(body.cashEntry).toBeTruthy();
    expect(body.trade.cash_entry_id).toBe(body.cashEntry.id);
    expect(cashTotal('USD')).toBe(5_000 - 5_000);
  });

  test('a BRL-denominated buy draws down the BRL balance, not the USD one', async () => {
    tables.cash.push({ id: 'manual-brl', currency: 'BRL', amount: 2_000, description: 'Opening balance', ts: 1 });

    await call('post', '/', { symbol: 'BOVA11', side: 'buy', qty: 10, price: 178.78, cashSource: 'BRL' });

    expect(cashTotal('BRL')).toBeCloseTo(2_000 - 1_787.8);
    expect(cashTotal('USD')).toBe(5_000);
  });

  test('rejects a sell with no price, and writes nothing', async () => {
    const { status } = await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 0.1 });

    expect(status).toBe(400);
    expect(tables.trades).toHaveLength(0);
    expect(tables.cash).toHaveLength(1);
    expect(mockedTransaction).not.toHaveBeenCalled();
  });

  test.each([
    ['missing', {}],
    ['null', { price: null }],
    ['zero', { price: 0 }],
    ['negative', { price: -1 }],
    ['not a number', { price: '50000' }],
  ])('rejects a buy whose price is %s, and writes nothing', async (_label, price) => {
    const { status, body } = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, ...price });

    expect(status).toBe(400);
    expect(body.error).toContain('price');
    expect(tables.trades).toHaveLength(0);
    expect(tables.cash).toHaveLength(1);
    expect(mockedTransaction).not.toHaveBeenCalled();
  });

  describe('refuses a trade that could not have happened', () => {
    const buyFirst = () =>
      call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 1_000, time: '2026-03-10T12:00:00.000Z' });

    test.each([
      ['a negative buy', { side: 'buy', qty: -1, price: 1_000 }, 400],
      ['a quantity that is not a number', { side: 'buy', qty: 'abc', price: 1_000 }, 400],
      ['a negative sale price', { side: 'sell', qty: 0.1, price: -5 }, 400],
      ['a sale price that is not a number', { side: 'sell', qty: 0.1, price: 'abc' }, 400],
      ['an unknown side', { side: 'banana', qty: 1, price: 1_000 }, 400],
      ['an invalid date', { side: 'buy', qty: 1, price: 1_000, time: 'not-a-date' }, 400],
      ['selling more than is held', { side: 'sell', qty: 1000, price: 60_000 }, 409],
      ['selling an asset that is not held', { symbol: 'SPY', side: 'sell', qty: 1, price: 500 }, 409],
      ['selling before the purchase', { side: 'sell', qty: 0.5, price: 2_000, time: '2026-01-01T12:00:00.000Z' }, 409],
    ])('%s', async (_label, trade, expected) => {
      await buyFirst();
      const cashBefore = cashTotal('USD');

      const { status, body } = await call('post', '/', { symbol: 'BTC', ...trade });

      expect(status).toBe(expected);
      expect(body.error).toBeTruthy();
      expect(tables.trades).toHaveLength(1);
      expect(cashTotal('USD')).toBe(cashBefore);
    });

    test('a whole position can be sold, despite floating-point residue', async () => {
      await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 1_000, time: '2026-01-01T12:00:00.000Z' });
      await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.2, price: 1_000, time: '2026-01-02T12:00:00.000Z' });

      expect((await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 0.3, price: 1_000 })).status).toBe(201);
    });

    test('a sale at zero is still allowed, for writing off a worthless position', async () => {
      await buyFirst();
      expect((await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 0 })).status).toBe(201);
    });
  });

  describe('crypto paid from the BRL balance', () => {
    const deposit = (amount: number, ts = 1) =>
      tables.cash.push({ id: `brl-${tables.cash.length}`, currency: 'BRL', amount, description: 'Deposit', ts });
    const buy = { symbol: 'BTC', side: 'buy', qty: 0.1, price: 1_000, cashSource: 'BRL' };

    test('the cash moves in BRL at the rate, and the price and USD balance are untouched', async () => {
      deposit(1_000);

      const { status, body } = await call('post', '/', buy);

      expect(status).toBe(201);
      expect(body.trade.price).toBe(1_000);
      expect(body.cashEntry.currency).toBe('BRL');
      expect(body.cashEntry.amount).toBeCloseTo(-500); // US$100 at 0.2 USD per BRL
      expect(body.cashEntry.description).toContain('paid in BRL at 0.2');
      expect(cashTotal('USD')).toBe(5_000);
    });

    test('a sale can pay into the BRL balance, and deleting it reverses the BRL', async () => {
      deposit(1_000);
      await call('post', '/', buy);
      const sale = await call('post', '/', { ...buy, side: 'sell' });
      expect(cashTotal('BRL')).toBeCloseTo(1_000);

      await call('delete', `/${sale.body.trade.id}`);
      expect(cashTotal('BRL')).toBeCloseTo(500);
    });

    test('a back-dated trade uses the rate on its date, not today', async () => {
      const date = Date.parse('2026-01-15T12:00:00.000Z');
      deposit(2_000, date);
      rates.ticks = [
        { price: 0.1, ts: date - 1_000 },
        { price: 0.5, ts: date + 1_000 },
      ];

      const { body } = await call('post', '/', { ...buy, time: '2026-01-15T12:00:00.000Z' });

      expect(body.cashEntry.amount).toBeCloseTo(-1_000); // US$100 at 0.1
      // The trade and its cash entry both keep that rate (FU-1).
      expect(body.trade.fx_rate).toBe(0.1);
      expect(body.cashEntry.fx_rate).toBe(0.1);
    });

    test('the cash rule checks the BRL balance, converted', async () => {
      deposit(499);

      const { status, body } = await call('post', '/', buy);

      expect(status).toBe(409);
      expect(body.error).toContain('Not enough BRL');
      expect(tables.trades).toHaveLength(0);
    });

    test('with no rate at all it is refused rather than guessed', async () => {
      deposit(1_000);
      rates.current = null;

      const { status, body } = await call('post', '/', buy);

      expect(status).toBe(409);
      expect(body.error).toContain('No BRL/USD rate');
      expect(tables.trades).toHaveLength(0);
    });

    test('a rate from months away is never used to move money, only an estimate to date the trade', async () => {
      // The only rate known is the nearest one, far from the trade's date: the bug was settling at it.
      deposit(1_000);
      rates.estimateOnly = 0.1;

      const refused = await call('post', '/', buy);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toContain('Enter the amount actually paid');
      expect(tables.trades).toHaveLength(0);

      // With the amount actually paid there is nothing to convert, and that is the rate recorded.
      const paid = await call('post', '/', { ...buy, cashAmount: 500 });
      expect(paid.status).toBe(201);
      expect(paid.body.trade).toMatchObject({ fx_rate: 0.2, fx_source: 'entered' });
    });

    test("today's rate does not settle a trade dated months ago", async () => {
      deposit(1_000, Date.parse('2025-01-01T00:00:00.000Z'));
      const { status } = await call('post', '/', { ...buy, time: '2025-06-01T12:00:00.000Z' });
      expect(status).toBe(409);
    });

    test('the exact amount paid is what moves, whatever the rate', async () => {
      deposit(1_000);

      const { status, body } = await call('post', '/', { ...buy, cashAmount: 612.34 });

      expect(status).toBe(201);
      expect(body.cashEntry.amount).toBe(-612.34);
      expect(body.trade.price).toBe(1_000);
    });

    test('an exact amount needs no rate, and the cash rule checks it', async () => {
      deposit(700);
      rates.current = null;

      expect((await call('post', '/', { ...buy, cashAmount: 800 })).status).toBe(409);
      expect((await call('post', '/', { ...buy, cashAmount: 600 })).status).toBe(201);
    });

    test('an invalid amount is refused', async () => {
      deposit(1_000);
      expect((await call('post', '/', { ...buy, cashAmount: -5 })).status).toBe(400);
      expect(tables.trades).toHaveLength(0);
    });

    test('an amount is ignored when the currencies already match', async () => {
      const { body } = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 1_000, cashAmount: 1 });
      expect(body.cashEntry.amount).toBe(-100);
    });

    test('a sale at zero moves no cash, and needs no rate', async () => {
      deposit(1_000);
      await call('post', '/', buy);
      rates.current = null;
      const cash = cashTotal('BRL');

      const { status, body } = await call('post', '/', { ...buy, side: 'sell', price: 0 });

      expect(status).toBe(201);
      expect(body.cashEntry.amount).toBe(0);
      expect(cashTotal('BRL')).toBe(cash);
    });

    test('only crypto: a USD stock cannot be paid from BRL', async () => {
      deposit(100_000);

      const { status, body } = await call('post', '/', { ...buy, symbol: 'IBIT' });

      expect(status).toBe(409);
      expect(body.error).toContain('uses USD');
    });
  });

  test('a BRL to USD trade is stored as USDBRL and moves the BRL balance', async () => {
    tables.cash.push({ id: 'manual-brl', currency: 'BRL', amount: 2_000, description: 'Opening balance', ts: 1 });

    const { status, body } = await call('post', '/', {
      symbol: 'USDBRL',
      side: 'buy',
      qty: 100,
      price: 5,
      cashSource: 'BRL',
    });

    expect(status).toBe(201);
    expect(body.trade).toMatchObject({ symbol: 'USDBRL', qty: 100, price: 5 });
    expect(body.cashEntry.currency).toBe('BRL');
    expect(body.cashEntry.amount).toBeCloseTo(-500);
    expect(cashTotal('BRL')).toBeCloseTo(1_500);
    expect(cashTotal('USD')).toBe(5_000);
  });

  test('a currency mismatch is a 409, which is what the client is documented to handle', async () => {
    const { status, body } = await call('post', '/', {
      symbol: 'BOVA11',
      side: 'buy',
      qty: 1,
      price: 100,
      cashSource: 'USD',
    });

    expect(status).toBe(409);
    expect(body.error).toContain('uses BRL');
    expect(tables.trades).toHaveLength(0);
    expect(tables.cash).toHaveLength(1);
  });

  test('a failing trade INSERT leaves no cash row behind', async () => {
    mockedRunSync.mockImplementationOnce(() => undefined); // the cash INSERT
    mockedRunSync.mockImplementationOnce(() => {
      throw new Error('trades table locked');
    });

    const { status } = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });

    expect(status).toBe(500);
    expect(tables.trades).toHaveLength(0);
    expect(tables.cash).toHaveLength(1);
    expect(cashTotal('USD')).toBe(5_000);
  });

  test('both writes happen inside one transaction', async () => {
    await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });

    expect(mockedTransaction).toHaveBeenCalledTimes(1);

    const written = mockedRunSync.mock.calls.map((c) => String(c[0]));
    expect(written.some((s) => /^INSERT INTO cash/.test(s))).toBe(true);
    expect(written.some((s) => /^INSERT INTO trades/.test(s))).toBe(true);
    expect(mockedGetSync.mock.calls.some((c) => /^SELECT \* FROM trades WHERE id/.test(String(c[0])))).toBe(true);
  });

  test('a failed trade INSERT rolls back rather than committing', async () => {
    mockedRunSync.mockImplementationOnce(() => undefined); // the cash INSERT
    mockedRunSync.mockImplementationOnce(() => {
      throw new Error('trades table locked');
    });

    const { status } = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });

    expect(status).toBe(500);
    expect(tables.trades).toHaveLength(0);
    expect(tables.cash).toHaveLength(1);
  });
});

describe('DELETE /api/trades/:id', () => {
  test('reverses the cash movement the trade created', async () => {
    const created = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });
    expect(cashTotal('USD')).toBe(0); // 5,000 opening less 5,000 for the trade

    const { status } = await call('delete', `/${created.body.trade.id}`);

    expect(status).toBe(204);
    expect(cashTotal('USD')).toBe(5_000);
    expect(tables.cash.filter((c) => c.id === created.body.cashEntry.id)).toHaveLength(0);
  });

  test('a sale returns its proceeds instead of stranding them', async () => {
    await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 5_000 });
    const sale = await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 12_000 });
    expect(cashTotal('USD')).toBe(12_000); // 5,000 - 5,000 + 12,000

    await call('delete', `/${sale.body.trade.id}`);

    expect(cashTotal('USD')).toBe(0);
  });

  test('deleting both legs of a buy and a sale returns the balance to where it started', async () => {
    const start = cashTotal('USD');
    const buy = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 5_000 });
    const sale = await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 12_000 });

    await call('delete', `/${sale.body.trade.id}`);
    await call('delete', `/${buy.body.trade.id}`);

    expect(cashTotal('USD')).toBe(start);
    expect(tables.cash).toHaveLength(1);
  });

  test('a buy a later sale needs cannot be deleted', async () => {
    const buy = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 1_000, time: '2026-01-01T12:00:00.000Z' });
    const sale = await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 1_000, time: '2026-02-01T12:00:00.000Z' });
    const cash = cashTotal('USD');

    const refused = await call('delete', `/${buy.body.trade.id}`);

    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('a later sale needs it');
    expect(tables.trades).toHaveLength(2);
    expect(cashTotal('USD')).toBe(cash);

    expect((await call('delete', `/${sale.body.trade.id}`)).status).toBe(204);
    expect((await call('delete', `/${buy.body.trade.id}`)).status).toBe(204);
  });

  test('a buy with enough other holdings behind the sale can be deleted', async () => {
    await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 1_000, time: '2026-01-01T12:00:00.000Z' });
    const second = await call('post', '/', {
      symbol: 'BTC',
      side: 'buy',
      qty: 1,
      price: 1_000,
      time: '2026-01-02T12:00:00.000Z',
    });
    await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 1_000, time: '2026-02-01T12:00:00.000Z' });

    expect((await call('delete', `/${second.body.trade.id}`)).status).toBe(204);
  });

  test('a sale whose proceeds were spent cannot be deleted', async () => {
    await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 1, price: 5_000, time: '2026-01-01T12:00:00.000Z' });
    const sale = await call('post', '/', { symbol: 'BTC', side: 'sell', qty: 1, price: 5_000, time: '2026-02-01T12:00:00.000Z' });
    await call('post', '/', { symbol: 'ETH', side: 'buy', qty: 1, price: 5_000, time: '2026-03-01T12:00:00.000Z' });

    const refused = await call('delete', `/${sale.body.trade.id}`);

    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('proceeds were spent');
    expect(tables.trades).toHaveLength(3);
  });

  test('a record that is already wrong can still be cleaned up', async () => {
    tables.trades.push({
      id: 'old',
      symbol: 'BTC',
      side: 'sell',
      qty: 9,
      price: 1,
      time: '2020-01-01T00:00:00.000Z',
      cash_entry_id: null,
    });

    expect((await call('delete', '/old')).status).toBe(204);
  });

  test('leaves hand-entered cash alone', async () => {
    const created = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });

    await call('delete', `/${created.body.trade.id}`);

    expect(tables.cash.some((c) => c.id === 'manual-1')).toBe(true);
  });

  test('a trade with no cash entry of its own deletes cleanly and reverses nothing', async () => {
    tables.trades.push({
      id: 'imported-1',
      symbol: 'BTC',
      side: 'buy',
      qty: 1,
      price: 100,
      time: '2026-01-01T00:00:00.000Z',
      cash_entry_id: null,
    });

    const { status } = await call('delete', '/imported-1');

    expect(status).toBe(204);
    expect(tables.trades).toHaveLength(0);
    expect(cashTotal('USD')).toBe(5_000); // untouched
  });

  test('deleting an id that does not exist is a no-op, not a 500', async () => {
    const { status } = await call('delete', '/no-such-trade');
    expect(status).toBe(204);
  });

  test('the whole reversal is one transaction, so a failure cannot half-apply it', async () => {
    const created = await call('post', '/', { symbol: 'BTC', side: 'buy', qty: 0.1, price: 50_000 });
    mockedRunSync.mockImplementationOnce(() => undefined); // DELETE FROM trades
    mockedRunSync.mockImplementationOnce(() => {
      throw new Error('cash table locked');
    });

    const { status } = await call('delete', `/${created.body.trade.id}`);

    expect(status).toBe(500);
    expect(tables.trades).toHaveLength(1);
    expect(cashTotal('USD')).toBe(0); // the buy's -5,000 is still applied
  });
});
