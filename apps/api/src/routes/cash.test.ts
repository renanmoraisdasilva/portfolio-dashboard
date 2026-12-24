import express from 'express';
import { all, get, run } from '../db';
import { cashRouter } from './cash';

vi.mock('../db', () => ({ all: vi.fn(), get: vi.fn(), run: vi.fn() }));
vi.mock('../services/historyManager', () => ({ computeAndInsertHistoryPoint: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../services/fxRates', () => ({
  fxRateAt: vi.fn(async (ts: number) => ({ rate: ts < 250 ? 0.2 : 0.18, source: 'ptax' })),
}));

interface Row {
  id: string;
  currency: string;
  amount: number;
  ts: number;
  fx_rate?: number;
  fx_source?: string;
}

let cash: Row[];
let tradeFor: Record<string, string>;

async function call(method: 'get' | 'post' | 'delete', path: string, body?: unknown) {
  const app = express();
  app.use(express.json());
  app.use('/', cashRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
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
  cash = [
    { id: 'deposit', currency: 'USD', amount: 1_000, ts: 100 },
    { id: 'spent', currency: 'USD', amount: -800, ts: 200 },
  ];
  tradeFor = {};
  (all as unknown as ReturnType<typeof vi.fn>).mockImplementation((sql: string, params: string[] = []) =>
    Promise.resolve(sql.includes('WHERE currency') ? cash.filter((c) => c.currency === params[0]) : cash),
  );
  (get as unknown as ReturnType<typeof vi.fn>).mockImplementation((sql: string, params: string[] = []) => {
    if (/FROM trades/.test(sql)) return Promise.resolve(tradeFor[params[0]] ? { symbol: tradeFor[params[0]] } : undefined);
    if (/WHERE id/.test(sql)) return Promise.resolve(cash.find((c) => c.id === params[0]));
    return Promise.resolve({ cashReais: 0, cashDollars: 0 });
  });
  (run as unknown as ReturnType<typeof vi.fn>).mockImplementation((sql: string, params: Array<string | number>) => {
    if (/^DELETE/.test(sql)) cash = cash.filter((c) => c.id !== params[0]);
    if (/^INSERT/.test(sql))
      cash.push({
        id: String(params[0]),
        currency: String(params[1]),
        amount: Number(params[2]),
        ts: Number(params[4]),
        fx_rate: params[5] as number,
        fx_source: params[6] as string,
      });
    return Promise.resolve();
  });
});

describe('DELETE /entries/:id', () => {
  test('a deposit later spending relies on cannot be deleted', async () => {
    const { status, body } = await call('delete', '/entries/deposit');

    expect(status).toBe(409);
    expect(body.error).toContain('later spending relies on it');
    expect(cash).toHaveLength(2);
  });

  test('a deposit nothing relies on can be deleted', async () => {
    cash.push({ id: 'spare', currency: 'USD', amount: 500, ts: 300 });
    expect((await call('delete', '/entries/spare')).status).toBe(200);
  });

  test('to change a date, add the new entry first, then delete the old one', async () => {
    await call('post', '/entries', { currency: 'USD', amount: 1_000, ts: 50 });
    expect((await call('delete', '/entries/deposit')).status).toBe(200);
  });

  test('an entry belonging to a trade must be deleted through the trade', async () => {
    tradeFor.spent = 'BTC';

    const { status, body } = await call('delete', '/entries/spent');

    expect(status).toBe(409);
    expect(body.error).toContain('Delete the trade instead');
    expect(cash).toHaveLength(2);
  });

  test('a ledger that is already negative can still be cleaned up', async () => {
    cash = [
      { id: 'overdrawn', currency: 'USD', amount: -500, ts: 100 },
      { id: 'small', currency: 'USD', amount: -10, ts: 200 },
    ];
    expect((await call('delete', '/entries/overdrawn')).status).toBe(200);
    expect((await call('delete', '/entries/small')).status).toBe(200);
  });
});

describe('POST /entries', () => {
  test('a withdrawal larger than the balance on its date is refused', async () => {
    const { status, body } = await call('post', '/entries', { currency: 'USD', amount: -500, ts: 300 });

    expect(status).toBe(409);
    expect(body.error).toContain('Not enough USD cash');
    expect(cash).toHaveLength(2);
  });

  test('a withdrawal the balance covers is accepted', async () => {
    expect((await call('post', '/entries', { currency: 'USD', amount: -200, ts: 300 })).status).toBe(201);
  });

  test('a new entry keeps the rate of its own date, not today’s (FU-1)', async () => {
    await call('post', '/entries', { currency: 'BRL', amount: 500, ts: 240 });
    expect(cash.find((c) => c.currency === 'BRL')).toMatchObject({ fx_rate: 0.2, fx_source: 'ptax' });
  });

  test('a back-dated withdrawal cannot take what later spending needs', async () => {
    const { status } = await call('post', '/entries', { currency: 'USD', amount: -500, ts: 150 });
    expect(status).toBe(409);
  });
});

describe('validation', () => {
  test.each([
    ['no currency', { amount: 1 }],
    ['an unknown currency', { currency: 'EUR', amount: 1 }],
    ['no amount', { currency: 'USD' }],
    ['a zero amount', { currency: 'USD', amount: 0 }],
    ['a text amount', { currency: 'USD', amount: '100' }],
  ])('%s is refused, and nothing is written', async (_label, body) => {
    const { status } = await call('post', '/entries', body);
    expect(status).toBe(400);
    expect(cash).toHaveLength(2);
  });

  test.each([
    ['text', 'not-a-date'],
    ['a negative number', -5],
  ])('a date that is %s is refused', async (_label, ts) => {
    const { status } = await call('post', '/entries', { currency: 'USD', amount: 1, ts });
    expect(status).toBe(400);
    expect(cash).toHaveLength(2);
  });

  test('with no date, an entry is dated now', async () => {
    const before = Date.now();
    await call('post', '/entries', { currency: 'USD', amount: 1 });
    expect(cash[cash.length - 1].ts).toBeGreaterThanOrEqual(before);
  });

  test('deleting an entry that does not exist is harmless', async () => {
    expect((await call('delete', '/entries/nope')).status).toBe(200);
    expect(cash).toHaveLength(2);
  });
});

describe('reading', () => {
  test('GET / reports balances and interest, defaulting to zero', async () => {
    (get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const { status, body } = await call('get', '/');
    expect(status).toBe(200);
    expect(body).toEqual({ cashReais: 0, cashDollars: 0, interestReais: 0, interestDollars: 0 });
  });

  test('GET / reports what the database holds', async () => {
    (get as unknown as ReturnType<typeof vi.fn>).mockImplementation((sql: string, params: string[] = []) =>
      Promise.resolve(/interest/.test(sql) ? { total: params[0] === 'BRL' ? 7 : 3 } : { cashReais: 100, cashDollars: 200 }),
    );
    expect((await call('get', '/')).body).toEqual({ cashReais: 100, cashDollars: 200, interestReais: 7, interestDollars: 3 });
  });

  test('GET /entries lists the ledger', async () => {
    expect((await call('get', '/entries')).body).toHaveLength(2);
  });
});

describe('when the database fails', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (all as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('disk gone'));
    (get as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('disk gone'));
  });

  test.each([
    ['get', '/', undefined],
    ['get', '/entries', undefined],
    ['post', '/entries', { currency: 'USD', amount: 1 }],
    ['delete', '/entries/deposit', undefined],
  ] as const)('%s %s answers 500 and changes nothing', async (method, path, body) => {
    const { status, body: answer } = await call(method, path, body);
    expect(status).toBe(500);
    expect(answer.error).toBeTruthy();
    expect(cash).toHaveLength(2);
  });
});
