#!/usr/bin/env node
// Fills the local database with made-up prices, for trying the app without live quotes.
//
//   npm run mock:prices              write current prices and 400 days of history
//   npm run mock:prices -- --watch   the same, then keep prices moving until stopped
//   npm run mock:prices -- --remove  delete the mock prices again
//
// It writes straight to the database, so no app code knows about it. It refuses to
// touch a database that holds real price history, or to run in production.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const SOURCE = 'mock';
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 400;
const WATCH_INTERVAL_MS = 30_000;

// USD, except BOVA11 and IVVB11, which are quoted in BRL. BRLUSD is USD per BRL.
const PRICES = {
  BTC: 92_000,
  ETH: 3_350,
  SOL: 142,
  SPY: 590,
  GLD: 330,
  IBIT: 52,
  IAU: 84,
  BRLUSD: 0.198,
  BOVA11: 182,
  IVVB11: 425,
};
const DAILY_MOVE = { BTC: 0.025, ETH: 0.03, SOL: 0.04, BRLUSD: 0.004 };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.PORTFOLIO_DATA_DIR
  ? path.resolve(process.env.PORTFOLIO_DATA_DIR)
  : path.join(repoRoot, 'apps/api/data');
const dbPath = path.join(dataDir, 'portfolio.db');
const args = new Set(process.argv.slice(2));

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to write mock prices with NODE_ENV=production.');
  process.exit(1);
}

let db;
try {
  db = new Database(dbPath, { fileMustExist: true });
} catch {
  console.error(`No database at ${dbPath}. Run "npm run seed:local" first.`);
  process.exit(1);
}
db.pragma('journal_mode = WAL');

const realTicks = db.prepare('SELECT COUNT(*) AS n FROM price_ticks WHERE source IS NOT ?').get(SOURCE).n;
if (realTicks > 0) {
  console.error(`${dbPath} holds ${realTicks} real price ticks, so it may be real data. Nothing was changed.`);
  process.exit(1);
}

function remove() {
  db.transaction(() => {
    db.prepare('DELETE FROM price_ticks WHERE source = ?').run(SOURCE);
    db.prepare('DELETE FROM price_cache').run();
  })();
}

if (args.has('--remove')) {
  remove();
  console.log(`Removed the mock prices from ${dbPath}.`);
  db.close();
  process.exit(0);
}

// Seeded, so every run produces the same history.
let seed = 42;
function random() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const moveFor = (symbol, scale = 1) => 1 + (random() - 0.5) * 2 * (DAILY_MOVE[symbol] ?? 0.012) * scale;

const insertTick = db.prepare('INSERT OR IGNORE INTO price_ticks (id, symbol, price, ts, source) VALUES (?, ?, ?, ?, ?)');
const upsertPrice = db.prepare('INSERT OR REPLACE INTO price_cache (symbol, price, ts, meta) VALUES (?, ?, ?, NULL)');

function writeHistory() {
  const now = Date.now();
  db.transaction(() => {
    remove();
    for (const [symbol, current] of Object.entries(PRICES)) {
      // Walks backwards from today, so the history ends at the current price.
      let price = current;
      const step = (ts, scale) => {
        insertTick.run(randomUUID(), symbol, price, ts, SOURCE);
        price /= moveFor(symbol, scale);
      };
      for (let hours = 0; hours < 7 * 24; hours += 4) step(now - hours * 60 * 60 * 1000, 0.3);
      for (let day = 7; day < HISTORY_DAYS; day += 1) step(now - day * DAY_MS, 1);
      upsertPrice.run(symbol, current, now);
    }
  })();
}

writeHistory();
console.log(`Wrote mock prices and ${HISTORY_DAYS} days of history to ${dbPath}.`);

if (args.has('--watch')) {
  const current = { ...PRICES };
  const tick = () => {
    const now = Date.now();
    db.transaction(() => {
      for (const symbol of Object.keys(current)) {
        current[symbol] *= moveFor(symbol, 0.05);
        upsertPrice.run(symbol, current[symbol], now);
        insertTick.run(randomUUID(), symbol, current[symbol], now, SOURCE);
      }
    })();
  };
  const timer = setInterval(tick, WATCH_INTERVAL_MS);
  const stop = () => {
    clearInterval(timer);
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`Moving prices every ${WATCH_INTERVAL_MS / 1000} seconds. Press Ctrl+C to stop.`);
} else {
  db.close();
}
