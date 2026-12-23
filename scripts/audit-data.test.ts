import Database from 'better-sqlite3';
import { beforeEach, describe, expect, test } from 'vitest';
import { auditDatabase } from './audit-data.mjs';

const SYMBOLS = {
  BTC: { type: 'crypto' },
  SPY: { type: 'stock' },
  BOVA11: { type: 'stock', denominatedInBRL: true },
};

const date = (day: string) => `2026-${day}T12:00:00.000Z`;
const ts = (day: string) => Date.parse(date(day));

let db: Database.Database;
let nextId = 0;

function addCash(currency: string, amount: number, day: string | null, id = `cash-${nextId++}`): string {
  db.prepare('INSERT INTO cash VALUES (?, ?, ?, ?, ?)').run(id, currency, amount, '', day === null ? null : ts(day));
  return id;
}

function addTrade(symbol: string, side: string, qty: number, price: number | null, day: string, cashId: string | null = null) {
  db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?)').run(`t-${nextId++}`, symbol, side, qty, price, date(day), cashId);
}

const checks = (severity?: string) =>
  auditDatabase(db, SYMBOLS)
    .findings.filter((f: { severity: string }) => !severity || f.severity === severity)
    .map((f: { check: string }) => f.check);

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE trades (id TEXT, symbol TEXT, side TEXT, qty REAL, price REAL, time TEXT, cash_entry_id TEXT);
    CREATE TABLE cash (id TEXT, currency TEXT, amount REAL, description TEXT, ts INTEGER);
  `);
});

describe('a healthy database', () => {
  test('has nothing to report', () => {
    addCash('USD', 10_000, '01-01');
    addTrade('SPY', 'buy', 2, 500, '02-01', addCash('USD', -1_000, '02-01'));
    addTrade('SPY', 'sell', 2, 600, '03-01', addCash('USD', 1_200, '03-01'));

    expect(checks()).toEqual([]);
  });

  test('a deposit later the same day covers a buy', () => {
    addCash('USD', 1_000, '02-01');
    addTrade('SPY', 'buy', 2, 500, '02-01', addCash('USD', -1_000, '02-01'));

    expect(checks()).toEqual([]);
  });

  test('crypto paid in BRL is not compared with its USD price', () => {
    addCash('BRL', 10_000, '01-01');
    addTrade('BTC', 'buy', 0.01, 60_000, '02-01', addCash('BRL', -3_000, '02-01'));

    expect(checks()).toEqual([]);
  });

  test('a buy and a sale at the same moment count the buy first', () => {
    addCash('USD', 10_000, '01-01');
    addTrade('SPY', 'sell', 1, 500, '02-01', addCash('USD', 500, '02-01'));
    addTrade('SPY', 'buy', 1, 500, '02-01', addCash('USD', -500, '02-01'));

    expect(checks('problem')).toEqual([]);
  });
});

describe('trades', () => {
  test.each([
    ['no price', 'buy', 1, null, 'Trade has no price'],
    ['a zero-priced buy', 'buy', 1, 0, 'Buy at a price of zero'],
    ['a negative price', 'buy', 1, -5, 'Negative price'],
    ['a negative quantity', 'buy', -1, 100, 'Quantity is not positive'],
    ['an unknown side', 'banana', 1, 100, 'Unknown side'],
  ])('%s is a problem', (_label, side, qty, price, expected) => {
    addTrade('SPY', side, qty, price, '01-01');
    expect(checks('problem')).toContain(expected);
  });

  test('a sale at zero is allowed, for writing off a position', () => {
    addTrade('SPY', 'buy', 1, 100, '01-01');
    addTrade('SPY', 'sell', 1, 0, '02-01');
    expect(checks('problem')).toEqual([]);
  });

  test('selling more than was held is a problem, and so is selling before buying', () => {
    addTrade('SPY', 'buy', 1, 100, '01-01');
    addTrade('SPY', 'sell', 5, 100, '02-01');
    addTrade('BTC', 'sell', 1, 100, '03-01');
    addTrade('BTC', 'buy', 5, 100, '04-01');

    expect(checks('problem').filter((c: string) => c === 'Sold more than was held')).toHaveLength(2);
  });

  test('one oversold sale does not make later ones look wrong', () => {
    addTrade('SPY', 'sell', 5, 100, '01-01');
    addTrade('SPY', 'buy', 1, 100, '02-01');
    addTrade('SPY', 'sell', 1, 100, '03-01');

    expect(checks('problem').filter((c: string) => c === 'Sold more than was held')).toHaveLength(1);
  });

  test('an invalid date is a problem, and a future one a warning', () => {
    db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?)').run('bad', 'SPY', 'buy', 1, 100, 'not-a-date', null);
    db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'later',
      'SPY',
      'buy',
      1,
      100,
      '2999-01-01T00:00:00.000Z',
      null,
    );

    expect(checks('problem')).toContain('Invalid trade date');
    expect(checks('warning')).toContain('Trade dated in the future');
  });

  test('a symbol outside the config is a warning', () => {
    addTrade('NOPE', 'buy', 1, 100, '01-01');
    expect(checks('warning')).toContain('Symbol is not in the app config');
  });
});

describe('trades and their cash entries', () => {
  beforeEach(() => {
    addCash('USD', 100_000, '01-01');
    addCash('BRL', 100_000, '01-01');
  });

  test('no cash entry is information only, as older data has none', () => {
    addTrade('SPY', 'buy', 1, 100, '02-01');
    expect(checks('problem')).toEqual([]);
    expect(checks('info')).toEqual(['Trade has no cash entry']);
  });

  test('a link to a deleted entry is a problem', () => {
    addTrade('SPY', 'buy', 1, 100, '02-01', 'gone');
    expect(checks('problem')).toEqual(['Trade points to a cash entry that no longer exists']);
  });

  test('cash moving the wrong way is a problem', () => {
    addTrade('SPY', 'buy', 1, 100, '02-01', addCash('USD', 100, '02-01'));
    expect(checks('problem')).toEqual(['Cash moved the wrong way for the trade']);
  });

  test('a stock paid from the other currency is a problem', () => {
    addTrade('SPY', 'buy', 1, 100, '02-01', addCash('BRL', -500, '02-01'));
    expect(checks('problem')).toEqual(['Paid from a currency the asset cannot use']);
  });

  test('cash that does not match quantity times price is a problem, which finds a $0 deduction', () => {
    addTrade('SPY', 'buy', 1, 100, '02-01', addCash('USD', 0, '02-01'));
    expect(checks('problem')).toContain('Cash moved does not match quantity times price');
  });
});

describe('cash', () => {
  test('a balance that is negative today is a problem', () => {
    addCash('USD', -50, '01-01');
    expect(checks('problem')).toContain('Cash balance is negative today');
  });

  test('a balance that went negative and recovered is reported, once per day at its lowest', () => {
    addCash('USD', 100, '01-01');
    addCash('USD', -200, '01-10');
    addCash('USD', -100, '01-10');
    addCash('USD', 1_000, '02-01');

    const report = auditDatabase(db, SYMBOLS).findings;
    const negative = report.filter((f: { check: string }) => f.check === 'Cash balance went negative');
    expect(negative).toHaveLength(1);
    expect(negative[0].detail).toContain('USD -200.00');
    expect(checks('problem')).not.toContain('Cash balance is negative today');
  });

  test('currencies are checked separately', () => {
    addCash('USD', 1_000, '01-01');
    addCash('BRL', -50, '01-02');

    const negative = auditDatabase(db, SYMBOLS).findings.filter(
      (f: { check: string }) => f.check === 'Cash balance went negative',
    );
    expect(negative.map((f: { detail: string }) => f.detail)).toEqual(['2026-01-02: BRL -50.00']);
  });

  test('an opening balance dated after the first buy is a warning, saying what it blocks', () => {
    addTrade('SPY', 'buy', 1, 100, '01-01');
    addCash('USD', 12_500, '06-01');

    const warning = auditDatabase(db, SYMBOLS).findings.find(
      (f: { check: string }) => f.check === 'Earliest deposit is dated after the first buy',
    );
    expect(warning.severity).toBe('warning');
    expect(warning.detail).toContain('New buys dated before 2026-06-01 will be refused');
  });

  test('an entry with no date, or a future one, is a warning', () => {
    addCash('USD', 10, null);
    db.prepare('INSERT INTO cash VALUES (?, ?, ?, ?, ?)').run('later', 'USD', 10, '', Date.parse('2999-01-01T00:00:00.000Z'));

    expect(checks('warning')).toEqual(expect.arrayContaining(['Cash entry has no date', 'Cash entry dated in the future']));
  });
});
