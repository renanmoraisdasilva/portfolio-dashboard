import { sqliteTable, text, real, integer, uniqueIndex, index, primaryKey } from 'drizzle-orm/sqlite-core';

export const trades = sqliteTable(
  'trades',
  {
    id: text('id').primaryKey(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    qty: real('qty').notNull(),
    price: real('price'),
    time: text('time').notNull(),
    cashEntryId: text('cash_entry_id'),
    /** USD per BRL on the record's date (FU-1). Fixed once recorded; see services/fxRates.ts. */
    fx_rate: real('fx_rate'),
    /** Where fx_rate came from: entered | ptax | tick | snapshot | estimate | current. */
    fx_source: text('fx_source'),
  },
  (t) => [index('idx_trades_time').on(t.time)],
);

export const portfolioSnapshots = sqliteTable(
  'portfolio_snapshots',
  {
    id: text('id').primaryKey(),
    t: text('t'),
    ts: integer('ts'),
    v: real('v'),
    i: real('i'),
    p: real('p'),
    manual: integer('manual'),
    note: text('note'),
    brlusd_rate: real('brlusd_rate'),
  },
  (t) => [index('idx_portfolio_snapshots_ts').on(t.ts)],
);

export const priceCache = sqliteTable('price_cache', {
  symbol: text('symbol').primaryKey(),
  price: real('price'),
  ts: integer('ts'),
  meta: text('meta'),
});

export const assetChartCache = sqliteTable(
  'asset_chart_cache',
  {
    symbol: text('symbol').notNull(),
    days: integer('days').notNull(),
    interval: text('interval').notNull(),
    ts: integer('ts'),
    data: text('data'),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.days, t.interval] })],
);

export const interestMonths = sqliteTable(
  'interest',
  {
    month: text('month').notNull(),
    currency: text('currency').notNull().default('BRL'),
    amount: real('amount'),
    created_at: integer('created_at'),
    /** USD per BRL on the record's date (FU-1). Fixed once recorded; see services/fxRates.ts. */
    fx_rate: real('fx_rate'),
    /** Where fx_rate came from: entered | ptax | tick | snapshot | estimate | current. */
    fx_source: text('fx_source'),
  },
  (t) => [uniqueIndex('idx_interest_month_currency').on(t.month, t.currency)],
);

export const cashEntries = sqliteTable(
  'cash',
  {
    id: text('id').primaryKey(),
    currency: text('currency').notNull(),
    amount: real('amount').notNull(),
    description: text('description').notNull().default(''),
    ts: integer('ts').notNull(),
    /** USD per BRL on the record's date (FU-1). Fixed once recorded; see services/fxRates.ts. */
    fx_rate: real('fx_rate'),
    /** Where fx_rate came from: entered | ptax | tick | snapshot | estimate | current. */
    fx_source: text('fx_source'),
  },
  (t) => [index('idx_cash_ts').on(t.ts)],
);

export const priceTicks = sqliteTable(
  'price_ticks',
  {
    id: text('id').primaryKey(),
    symbol: text('symbol').notNull(),
    price: real('price').notNull(),
    ts: integer('ts').notNull(),
    source: text('source'),
  },
  (t) => [uniqueIndex('uq_price_ticks_symbol_ts').on(t.symbol, t.ts), index('idx_price_ticks_symbol_ts').on(t.symbol, t.ts)],
);

export const scenarios = sqliteTable('scenarios', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  data: text('data').notNull(),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at'),
});

export const alerts = sqliteTable('alerts', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull(),
  alert_type: text('alert_type').notNull(),
  threshold: real('threshold').notNull(),
  condition: text('condition').notNull(),
  reference_price: real('reference_price'),
  is_active: integer('is_active').notNull().default(1),
  created_at: integer('created_at').notNull(),
  current_price: real('current_price'),
  previous_price: real('previous_price'),
  percentage_change: real('percentage_change'),
  triggered_at: integer('triggered_at'),
  dismissed_at: integer('dismissed_at'),
  is_dismissed: integer('is_dismissed').notNull().default(0),
});

export const analyticsSnapshots = sqliteTable(
  'analytics_snapshots',
  {
    id: text('id').primaryKey(),
    computed_at: integer('computed_at').notNull(),
    period: text('period').notNull(),
    return_pct: real('return_pct'),
    max_drawdown_pct: real('max_drawdown_pct'),
    max_drawdown_start: integer('max_drawdown_start'),
    max_drawdown_end: integer('max_drawdown_end'),
    sharpe_ratio: real('sharpe_ratio'),
    allocation_json: text('allocation_json'),
    cost_vs_market_json: text('cost_vs_market_json'),
  },
  (t) => [uniqueIndex('idx_analytics_snapshots_period').on(t.period)],
);

/**
 * Daily cash benchmarks for the analytics page, fetched by the worker.
 * `CDI`: % per business day (Banco Central SGS series 12).
 * `TBILL`: annual yield in % (13-week US Treasury bill, Yahoo `^IRX`).
 * Re-derivable from the sources, so it is not part of a backup.
 */
export const benchmarkRates = sqliteTable(
  'benchmark_rates',
  {
    series: text('series').notNull(),
    date: text('date').notNull(),
    rate: real('rate').notNull(),
    fetched_at: integer('fetched_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.series, t.date] })],
);

/**
 * User preferences that belong with the data rather than the browser, as JSON
 * values keyed by name (`emergencyFund`). Part of the backup.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updated_at: integer('updated_at').notNull(),
});
