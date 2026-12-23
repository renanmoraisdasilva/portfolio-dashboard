#!/usr/bin/env node
// Reports trades and cash that the app's rules would refuse today. It changes nothing:
// the database is opened read-only, and fixing what it finds is left to you.
//
//   npm run audit:data -- /path/to/copy-of-portfolio.db
//   npm run audit:data -- /path/to/copy-of-portfolio.db --json
//   npm run audit:data -- /path/to/copy-of-portfolio.db --all     list every row found
//
// With no path it reads the local database. Exit code: 0 nothing wrong, 1 could not
// run, 2 problems found. Warnings alone still exit 0.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

// A dated deposit is stored at noon and a trade keeps its time of day, so a deposit
// the same day counts. Matches `availableCash` in packages/shared/src/domain/portfolio.ts.
const SAME_DAY_MS = 12 * 60 * 60 * 1000;
const CENT = 0.01;
const QTY_TOLERANCE = 1e-9;
const PRINT_LIMIT = 20;

const day = (ts) => new Date(ts).toISOString().slice(0, 10);
const money = (value, currency) => `${currency} ${value.toFixed(2)}`;
const tradeLabel = (t) =>
  `${String(t.time).slice(0, 10)} ${t.side} ${t.qty} ${t.symbol} @ ${t.price ?? 'no price'} (trade ${t.id})`;

function tradeChecks(trades, symbols) {
  const found = [];
  const add = (severity, check, detail) => found.push({ severity, check, detail });

  for (const t of trades) {
    const ts = Date.parse(t.time);
    if (t.side !== 'buy' && t.side !== 'sell') add('problem', 'Unknown side', tradeLabel(t));
    if (!(t.qty > 0)) add('problem', 'Quantity is not positive', tradeLabel(t));
    if (t.price === null) add('problem', 'Trade has no price', tradeLabel(t));
    else if (t.price < 0) add('problem', 'Negative price', tradeLabel(t));
    else if (t.price === 0 && t.side === 'buy') add('problem', 'Buy at a price of zero', tradeLabel(t));
    if (Number.isNaN(ts)) add('problem', 'Invalid trade date', tradeLabel(t));
    else if (ts > Date.now()) add('warning', 'Trade dated in the future', tradeLabel(t));
    if (!symbols[t.symbol]) add('warning', 'Symbol is not in the app config', tradeLabel(t));
  }

  const bySymbol = new Map();
  for (const t of trades) {
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, []);
    bySymbol.get(t.symbol).push(t);
  }
  for (const list of bySymbol.values()) {
    // Replays as FIFO does, stopping at zero. On a tie, the buy counts first.
    const sorted = [...list].sort(
      (a, b) => Date.parse(a.time) - Date.parse(b.time) || (a.side === 'buy' ? -1 : 0) - (b.side === 'buy' ? -1 : 0),
    );
    let balance = 0;
    for (const t of sorted) {
      if (t.side === 'buy') balance += t.qty;
      if (t.side !== 'sell') continue;
      if (t.qty > balance + QTY_TOLERANCE) {
        add('problem', 'Sold more than was held', `${tradeLabel(t)}: only ${+balance.toFixed(8)} held`);
      }
      balance = Math.max(0, balance - t.qty);
    }
  }
  return found;
}

function linkChecks(trades, cash, symbols) {
  const found = [];
  const add = (severity, check, detail) => found.push({ severity, check, detail });
  const cashById = new Map(cash.map((c) => [c.id, c]));

  for (const t of trades) {
    if (!t.cash_entry_id) {
      add('info', 'Trade has no cash entry', tradeLabel(t));
      continue;
    }
    const entry = cashById.get(t.cash_entry_id);
    if (!entry) {
      add('problem', 'Trade points to a cash entry that no longer exists', tradeLabel(t));
      continue;
    }
    const config = symbols[t.symbol];
    const own = config?.denominatedInBRL ? 'BRL' : 'USD';
    const spends = t.side === 'buy';
    if ((spends && entry.amount > 0) || (!spends && entry.amount < 0)) {
      add('problem', 'Cash moved the wrong way for the trade', `${tradeLabel(t)}: ${money(entry.amount, entry.currency)}`);
    }
    if (entry.currency !== own && config?.type !== 'crypto') {
      add('problem', 'Paid from a currency the asset cannot use', `${tradeLabel(t)}: ${money(entry.amount, entry.currency)}`);
    }
    // Crypto paid from the other balance was converted, so it has no amount to compare with.
    if (entry.currency === own) {
      const expected = (t.qty ?? 0) * (t.price ?? 0);
      if (Math.abs(Math.abs(entry.amount) - Math.abs(expected)) > CENT) {
        add(
          'problem',
          'Cash moved does not match quantity times price',
          `${tradeLabel(t)}: expected ${money(expected, own)}, moved ${money(Math.abs(entry.amount), own)}`,
        );
      }
    }
  }
  return found;
}

function cashChecks(trades, cash, symbols) {
  const found = [];
  const add = (severity, check, detail) => found.push({ severity, check, detail });

  for (const c of cash) {
    if (c.ts === null) add('warning', 'Cash entry has no date', `${money(c.amount, c.currency)} (entry ${c.id})`);
    else if (c.ts > Date.now() + SAME_DAY_MS) {
      add('warning', 'Cash entry dated in the future', `${day(c.ts)} ${money(c.amount, c.currency)} (entry ${c.id})`);
    }
  }

  for (const currency of ['USD', 'BRL']) {
    const entries = cash.filter((c) => c.currency === currency);
    const total = entries.reduce((sum, c) => sum + c.amount, 0);
    if (total < -CENT) add('problem', 'Cash balance is negative today', money(total, currency));

    const lowestByDay = new Map();
    for (const spending of entries) {
      if (spending.amount >= 0) continue;
      const cutoff = (spending.ts ?? 0) + SAME_DAY_MS;
      const balance = entries.reduce((sum, c) => ((c.ts ?? 0) <= cutoff ? sum + c.amount : sum), 0);
      if (balance < -CENT) {
        const when = day(spending.ts ?? 0);
        lowestByDay.set(when, Math.min(lowestByDay.get(when) ?? 0, balance));
      }
    }
    for (const [when, balance] of [...lowestByDay].sort()) {
      add('problem', 'Cash balance went negative', `${when}: ${money(balance, currency)}`);
    }

    // The cash rule reads the balance on a trade's date, so a late opening balance
    // refuses every buy dated before it.
    const buys = trades.filter((t) => t.side === 'buy' && (symbols[t.symbol]?.denominatedInBRL ? 'BRL' : 'USD') === currency);
    const firstBuy = Math.min(...buys.map((t) => Date.parse(t.time)).filter((ts) => !Number.isNaN(ts)));
    const firstDeposit = Math.min(...entries.filter((c) => c.amount > 0 && c.ts !== null).map((c) => c.ts));
    if (Number.isFinite(firstBuy) && Number.isFinite(firstDeposit) && firstDeposit > firstBuy + SAME_DAY_MS) {
      add(
        'warning',
        'Earliest deposit is dated after the first buy',
        `${currency}: first buy ${day(firstBuy)}, first deposit ${day(firstDeposit)}. New buys dated before ${day(firstDeposit)} will be refused for lack of cash`,
      );
    }
  }
  return found;
}

export function auditDatabase(db, symbols) {
  const trades = db.prepare('SELECT id, symbol, side, qty, price, time, cash_entry_id FROM trades').all();
  const cash = db.prepare('SELECT id, currency, amount, description, ts FROM cash').all();
  return {
    counts: { trades: trades.length, cashEntries: cash.length },
    findings: [...tradeChecks(trades, symbols), ...linkChecks(trades, cash, symbols), ...cashChecks(trades, cash, symbols)],
  };
}

const HEADINGS = [
  ['problem', 'PROBLEMS: the app would refuse this today'],
  ['warning', 'WARNINGS: worth a look'],
  ['info', 'FOR INFORMATION: normal for older data'],
];

function printReport(dbPath, { counts, findings }, showAll) {
  console.log(`Audited ${dbPath}: ${counts.trades} trades, ${counts.cashEntries} cash entries. Nothing was changed.`);
  for (const [severity, heading] of HEADINGS) {
    const rows = findings.filter((f) => f.severity === severity);
    if (rows.length === 0) continue;
    console.log(`\n${heading}`);
    const checks = new Map();
    for (const row of rows) checks.set(row.check, [...(checks.get(row.check) ?? []), row.detail]);
    for (const [check, details] of checks) {
      console.log(`\n  ${check}: ${details.length}`);
      // Information is a count only, unless every row was asked for.
      const limit = showAll ? details.length : severity === 'info' ? 0 : PRINT_LIMIT;
      for (const detail of details.slice(0, limit)) console.log(`    ${detail}`);
      if (details.length > limit && limit > 0) console.log(`    ...and ${details.length - limit} more (use --all)`);
    }
  }
  const problems = findings.filter((f) => f.severity === 'problem').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  console.log(`\n${problems} problems, ${warnings} warnings.`);
  console.log('Cannot detect: trades saved with the wrong date or market price. Compare those with your broker records.');
}

function main() {
  const args = process.argv.slice(2);
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = process.env.PORTFOLIO_DATA_DIR
    ? path.resolve(process.env.PORTFOLIO_DATA_DIR)
    : path.join(repoRoot, 'apps/api/data');
  const dbPath = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(dataDir, 'portfolio.db'));

  let symbols;
  try {
    ({ SYMBOLS: symbols } = createRequire(import.meta.url)(path.join(repoRoot, 'apps/api/dist/config/symbols.js')));
  } catch {
    console.error('The symbol config is not built. Run "npm run build" first.');
    return 1;
  }

  let db;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    console.error(`Could not open ${dbPath}.`);
    return 1;
  }
  try {
    const report = auditDatabase(db, symbols);
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else printReport(dbPath, report, args.includes('--all'));
    return report.findings.some((f) => f.severity === 'problem') ? 2 : 0;
  } catch (err) {
    console.error(`Could not read ${dbPath}. It may be from an older version of the app: ${err.message}`);
    return 1;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
