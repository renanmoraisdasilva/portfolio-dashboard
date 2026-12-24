# Portfolio Dashboard — Agent Instructions

A full-stack portfolio dashboard. Backend: TypeScript + Express + SQLite (via **Drizzle ORM + better-sqlite3**). Frontend: Vue 3 + TypeScript + Vite (`apps/web`), with Pinia stores. Financial rules and open follow-ups are tracked in [docs/BUG-FINDINGS.md](docs/BUG-FINDINGS.md).

## Quick start

Run everything from the **repository root** (npm workspaces):

```bash
npm install            # installs apps/api + apps/web + packages/* into the root node_modules
npm run build          # needed once before the app will load: the server serves apps/web/dist
npm run dev            # API with hot reload (tsx watch), port 3000. Also runs the worker; APP_ROLE=web skips it
npm run dev:web        # Vite dev server for the Vue app, port 5173, proxying /api → :3000
```

Schema initialization runs **automatically** on server start via Drizzle migrations. `npm run migrate:init` is only needed to import `fixtures/portfolio_data.json` into a fresh database — skip it for new setups.

Open `http://localhost:3000` after starting the server — that is the Vue shell, which links each page at its clean path. There is no `pages/` tree left to serve.

## Build & test

```bash
npm run build          # compile packages/shared → dist, then apps/api → dist, then build apps/web
npm run build:web      # type-check (vue-tsc) and bundle apps/web → apps/web/dist
npm run dev:web        # Vite dev server for apps/web on :5173, proxying /api to the API
npm run api:types      # regenerate packages/shared/src/generated/api.ts from openapi.yaml
npm start              # run compiled apps/api/dist/web.js
npm test               # Vitest suite across apps/api, apps/web, packages/shared and static/js
npm run test:watch     # the same, in watch mode
npm run audit          # dependency audit; currently 0 vulnerabilities (see pitfalls if it is ever non-zero)
npm run test:e2e       # Playwright smoke tests (needs a build first; see e2e/README)
npm run test:coverage  # coverage report; thresholds: 80% on all metrics
npm run test:coverage:full  # coverage of all of src/, with no threshold: the number to quote
npm run check          # build + test in one command (what CI runs)
npm run db:generate    # generate Drizzle migration from schema.ts changes
npm run db:migrate     # apply pending schema migrations without starting the server
npm run db:studio      # open Drizzle Studio (local DB browser)
npm run mock:prices    # fill the local database with mock prices; --watch keeps them moving, --remove deletes them
npm run audit:data     # read-only report of records today's rules would refuse; pass a path to a copy of the database
npm run history:rebase # rewrite stored snapshots' i/p to net deposits and total P/L (FU-1); dry run unless `-- --apply`, which backs the db up first
```

## Architecture

One SQLite database lives in `apps/api/data/` (created on first run):

- **portfolio.db** — managed by **Drizzle ORM**; schema defined in `apps/api/src/schema.ts`. Tables: `trades`, `portfolio_snapshots`, `price_cache`, `asset_chart_cache`, `interest`, `cash`, `price_ticks`, `scenarios`, `alerts`, `analytics_snapshots` (legacy: nothing writes it any more, kept so old backups import), `benchmark_rates`, `settings` (JSON preferences such as the emergency-fund target; validated by `services/settingParsers.ts`, backed up)

### Backend layout

```
apps/api/src/
  index.ts              # Compatibility dispatcher for the web and worker entrypoints
  app.ts                # Express app creation and web route mounting
  web.ts                # Web entrypoint: DB initialization, optional web modules, HTTP listener
  worker.ts             # Worker entrypoint: DB initialization and scheduled jobs
  jobs/                 # Scheduled price, benchmark-rate (CDI / T-bill), and history work
  db.ts                 # portfolio.db connection: better-sqlite3 + Drizzle ORM; run/get/all helpers
  schema.ts             # Drizzle schema — single source of truth for portfolio.db tables
  models.ts             # TypeScript interfaces (Trade, HistoryPoint, CashPosition, …)
  migrate.ts            # CLI: npm run migrate:init / migrate:import
  config/
    symbols.ts          # SYMBOLS registry: id → { name, type, coingeckoId, yahooTicker, … }
  services/
    priceFetcher.ts        # Multi-source price fetcher (CoinGecko → crypto, Yahoo → stocks, exchangerate-api → BRLUSD); 8-min cache; appends to price_ticks
    resolvedPrices.ts      # Best known price per symbol, for display: quote, last tick, then last trade
    historyManager.ts      # Snapshot portfolio value every 30 min; delegates math to portfolioCalculator; exposes recomputeHistoryAt(ts)
    portfolioCalculator.ts # Binding shim: binds the shared calculator (packages/shared) to src/config/symbols.ts
    analyticsReport.ts     # GET /api/analytics: loads history, trades, cash, interest and rates, and assembles the report from packages/shared/performance
    benchmarkRates.ts      # Fetches and stores CDI (Banco Central SGS 12), the 13-week T-bill (Yahoo ^IRX) and PTAX (SGS 1) into benchmark_rates
    fxRates.ts             # The BRL/USD rate of each record's day (PTAX first) and the backfill that dates trades, cash and interest
    historyRebase.ts       # Plan/backup/apply for `npm run history:rebase`
    ntfyService.ts         # Send alert notifications over ntfy.sh (same topic as the OpenCode phone alerts)
    migration.ts           # Import legacy portfolio_data.json
  routes/                     # Express routers, all mounted at /api/
apps/api/drizzle/
  migrations/             # SQL migration files generated by drizzle-kit
```

### Shared package

```
packages/shared/
  src/index.ts           # Package entry: re-exports the API types and the domain logic
  src/generated/api.ts   # Generated by `npm run api:types` from apps/api/openapi.yaml — regenerate, never edit
  src/domain/money.ts    # formatMoney, parseMoney, brlToUSD/usdToBRL, createSymbolClassifier (isBRLAsset / isBRLNonBond / isBRLBond)
  src/domain/portfolio.ts # createPortfolioCalculator(symbols): isBRLNonBond, replayFIFOLots, replayTradesWithRealized
  src/domain/valuation.ts # computeValuation: the one implementation of invested cost, BRL conversion, per-position P/L and the allocation split
  src/domain/performance.ts # the analytics numbers: time/money-weighted return, CDI/T-bill benchmarks, risk, per-asset contribution, exposure, cash yield
  src/domain/moneySummary.ts # readLedgerFlows (the one reading of what a deposit is) and computeMoneySummary (the dashboard cards, in US$ and R$)
  src/domain/projection.ts # computeProjection: least-squares trend of the history, extended forward
  dist/                  # Build output, gitignored. `main`/`types` point here; apps/api imports the package through it
```

`computeValuation` is the only valuation in the repository — the route, the
simulator and the history snapshot writer all call it, which is what makes a
scenario and a snapshot unable to disagree. The history writer passes
`requirePrices: true`: it then throws (`Missing price for <symbol>; skipping
history point`) instead of valuing an open position at `0`, because a snapshot
written with an unpriced position is wrong permanently. Left unset — the
dashboard and simulator path — a missing price is `0`.

### Money and currency (FU-1)

Every trade, cash entry and interest month stores `fx_rate` (US$ per R$ on its
day) and `fx_source` (`entered` > `ptax` > `tick` > `snapshot` > `estimate` >
`current`). Routes set it on create; `backfillFxRates` dates anything without
one (web startup, after each rate refresh, after a restore) and upgrades weaker
sources when PTAX arrives. `entered` — the rate a cross-currency trade actually
settled at — is never replaced.

The definitions are load-bearing:

- **Net deposits** = cash entries not linked to a trade, each at its own rate,
  minus recorded interest (interest is also inside a cash entry — a recorded
  convention), plus any trade no cash entry paid for (funded from outside).
  `readLedgerFlows` is the only implementation; the cards, the analytics and the
  history writer all call it.
- **Market P/L** is each asset in its own currency: open positions at today's
  rate, sales at the sale's rate, interest at its month end. Buying BOVA11 with
  reais is not a currency event.
- **Currency effect** = money held in the other currency at today's rate instead
  of the rate it arrived at. It is computed directly, and `value − deposits −
market − currency effect` is reported as `unreconciled` rather than hidden.
- **Snapshots** store `i` = net deposits and `p` = `v − i` (total P/L, currency
  included). Older rows are rewritten by `npm run history:rebase`; `v` is never
  touched.

### Analytics

`GET /api/analytics?period=&currency=` is computed on request by
`services/analyticsReport.ts` from `packages/shared/src/domain/performance.ts`.
The definitions are load-bearing; keep them when changing the page:

- **P/L is value − net deposits** per daily close, with net deposits read from
  the dated records (`readLedgerFlows` / `netDepositsAt`), not from the
  snapshots' stored `i`. Snapshots supply only the value `v`. So the analytics
  agree with the dashboard cards, and a currency loss on BRL cash is a loss in
  US$ (and nothing in R$), whatever the stored history holds.
- **Return is time-weighted**: daily `ΔP/L ÷ previous value`, chained. "Your
  return" is money-weighted (Modified Dietz). Drawdown and volatility are
  measured on the time-weighted index, so a deposit cannot hide a fall.
- **Reporting currency is real, not a relabel.** In BRL, values are converted at
  each day's rate and deposits at their own day's. Cash benchmarks compound in
  their own currency and are then converted: BRL cash in dollars = (1 + CDI) ×
  (1 + change of the real) − 1, so a strong CDI can still be a dollar loss.
- **Risk-free for Sharpe/Sortino is cash in the reporting currency** (T-bill for
  USD, CDI for BRL), and both need at least 20 daily returns.
- **Benchmarks** live in `benchmark_rates` (CDI % per business day; T-bill
  annual %; PTAX R$ per US$). A day past the last stored rate accrues at that
  rate and is counted in `benchmarks.estimatedDays`; no rates at all means no
  comparison rather than an assumed number.
- **The emergency-fund target** is a server setting (`settings` table), in the
  currency it was entered in.

### Static assets

```
static/js/
  (no page scripts — every user-facing page is Vue; `static/js/__tests__`
   holds the two ESM suites that exercise `packages/shared`)
static/css/             # base.css + components.css (global), layout.css (shared shell + nav), then one file per page: dashboard, simulation, analytics
```

The Vue app owns every route the header links to. `app.ts` still carries the
bookmark redirects (`/analytics.html` → `/analytics`) so old links keep working.

The three user-facing pages live in `apps/web/src/views/`; their page stylesheets
are still imported from `static/css/` by each view, so that tree goes away only
when those views move to component-scoped styles.

### Vue app (`apps/web`)

```
apps/web/
  index.html            # Vite entry; links base/components/layout.css from /static, so the shell is styled on first paint
  vite.config.ts        # vue plugin, dist/ output, dev proxy /api + /static → API_URL (default :3000)
  src/main.ts           # createApp().use(createPinia()).use(router).mount('#app')
  src/App.vue           # the shell, and the ONLY renderer of the header row: .shell > .app-header (brand, .app-nav, gear) > .app-nav + <RouterView/> + <SettingsModal/>
  src/router/index.ts   # one route per page; three exist and the Vue app owns all of them
  src/config/nav.ts     # the nav table - one entry per header link, `tab` for the dashboard's sub-view, mark a page `migrated` to give it a real route
  src/composables/useApi.ts # openapi-fetch client (baseUrl /api) + ApiError and request()
  src/composables/useMoney.ts # display helpers; currency math comes from packages/shared
  src/composables/useAnalyticsFormat.ts # analytics display formatting only (percent, pp, money in the reporting currency); no arithmetic
  src/composables/useDocumentTitle.ts # per-page <title> (client-side navigation does not reload)
  src/composables/useTradeForm.ts, useAlerts.ts, useSettings.ts, useCashflow.ts, useDisplayComputeds.ts # the dashboard store's slices (IMPROVEMENT-PLAN 4.1 + its follow-up): each takes its deps as getters/callbacks so it never imports the store, and the store destructures them under the old names so no .vue consumer changes
  src/stores/persistPlugin.ts   # Pinia plugin: mirrors opted-in state keys into localStorage
  src/stores/           # Pinia stores, one per migrated page (analytics, simulation, dashboard); dashboard.ts is a facade over the four slices above, and keeps the server-backed state, the display computeds and the load orchestration
  src/components/       # ChartCanvas.vue (Chart.js lifecycle), MetricCard.vue, PageHeader.vue (a page's TITLE only - no navigation), AllocationTable.vue, analysis/, simulation/, dashboard/
  src/views/            # DashboardView.vue (at `/`), AnalyticsView.vue, SimulationView.vue
```

`/` is the dashboard and, like every other route, lazy-loaded: it pulls in lightweight-charts, which would otherwise add 400 kB to the shell's first paint.

Chart.js is imported as `chart.js/auto` in `ChartCanvas.vue` — the bare `chart.js` entry does not register the scale controllers and fails at runtime with `"category" is not a registered scale`. `ChartCanvas` takes a Chart.js `config` prop and owns create/destroy, so a chart cannot leak when the period changes.

The simulator's allocation currency lives in the store as `simAllocCurrency`, and the persist plugin writes string values **bare** rather than JSON-quoted: that is what the vanilla pages wrote, so a preference set before the migration is still read afterwards.

**Every API call goes through `request()`.** `openapi-fetch` never throws — it resolves to `{ data, error }`, which is how the old `lib/api.js` wrapper could turn a 500 into an `undefined` the page then rendered as zero. `request(api.GET('/trades'), 'GET', '/trades')` returns the typed payload or throws `ApiError`, which carries `status`, `method`, `path`, `details` and `isNotFound` / `isConflict` / `isValidation`. Catch it where a failure is expected (a rejected trade shows the server's own message) and let it propagate where it is not. The one deliberate exception is the Settings modal's maintenance buttons: those endpoints return route-specific progress reports the spec does not describe, so they stay on `fetch`.

`npm run build:web` type-checks with `vue-tsc` and bundles to `apps/web/dist`, which the API serves at `/` (strangler seam, in `mountWebRoutes`):

| Path                          | Served by                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/` and any client-side route | `apps/web/dist/index.html` (SPA fallback) — `/` is the dashboard                                         |
| `/static/...`, `/icon.png`    | shared assets, referenced by absolute path                                                               |
| `/pages/x.html`, `/x.html`    | 302 → the Vue route for a migrated page (see `migratedPages` in `app.ts`), else `/`; `/index.html` → `/` |
| `/api/*`                      | the API routers                                                                                          |

`apps/api/src/seam.test.ts` covers that routing, and it asserts the absence of the
old seam too: `/legacy/*` now falls through to the Vue shell rather than answering
from a static mount.

**CI is a five-job matrix** (`.github/workflows/ci.yml`): `lint` (eslint + `prettier --check`), `build` (typecheck + build), `unit` (build first, then `npm test` — the seam test asserts against `apps/web/dist`), `e2e` (build, install Chromium, run `e2e/`, upload the report on failure), and `docker`, which `needs` all four and _smokes the built image_ rather than only building it. A green build is not a running container, and nothing tested the difference. `npm run check` locally is `lint → format:check → build → test`.

**The e2e suite runs the built bundle against a temporary database.** `e2e/start-server.mjs` sets `PORTFOLIO_DATA_DIR` (an opt-in override in `db.ts`, unset in every normal run) to a fresh temp directory, seeds it from `fixtures/portfolio_data.json`, and deletes it afterwards — so a test can add a trade without any possibility of touching the real `portfolio.db`. See [e2e/README.md](e2e/README.md) before adding a test, in particular: **do not assert market prices**, because the worker is not running and `price_cache` is empty.

**The UI kit: `ui-*` classes and `components/ui/`.** New UI uses one set of controls, defined globally in `components.css` with tokens (`--ui-*`) in `base.css`: `ui-btn` (+ `-primary` / `-secondary` / `-ghost` / `-danger` / `-sm`), `ui-icon-btn`, `ui-seg` (every two-to-four-way toggle; the selected button has `.on` and `aria-pressed`), `ui-field` / `ui-label` / `ui-input` / `ui-select` / `ui-affix` (a currency in front of a field), `ui-badge`, `ui-notice`, `ui-empty`, `ui-toast`. Icons are `UiIcon` (stroke paths in `ui/icons.ts`, never emoji, never `v-html`). The Holdings page is built entirely from them; Analytics and Simulation still use the older `.btn` / `.chip`, which stay untouched until those pages are redesigned, so do not restyle those classes globally.

**Never `window.confirm`, `alert` or `prompt`.** Every confirmation is `ConfirmDialog` (title, one sentence on what happens, the record as label → value rows, Cancel + action); anything with inputs is `UiDialog`. `UiDialog` handles Escape, backdrop click, a focus trap and returning focus to the opener; a destructive action is red and focuses Cancel, so Enter cannot confirm it. On screens up to 800px the dialog is a bottom sheet with full-width buttons. Because the shell mounts dialogs (`SettingsModal.vue`), their styles must stay global in `components.css`.

**Holdings is responsive at 1100px (side-by-side rows stack), 800px (phone: tables become two-line stacked rows via `db-stack` + `d-only` / `m-only`, forms reflow, inputs use 16px text so iOS does not zoom) and 380px (two-column grids go to one).** The Market P/L by source chart turns vertical below 560px of card width: one column per source in a strip that scrolls sideways, with the value axis pinned (HTML, positioned from the chart's scale in `onDrawn`) and the tooltip hosted outside the strip so it is never clipped. Asset colours come from `assetColors.ts` (fixed per asset, grouped by class), never from a palette cycled by position.

**A view never renders navigation.** The header row is the shell's; a page contributes content and, optionally, a `PageHeader` for its own title plus `page-actions` for controls that mean nothing outside it (the simulator's three buttons). Adding a second row of buttons to a view is the failure this replaced. The migration itself is finished — there is nothing left in `pages/` to move, so this is now a rule rather than a procedure.

## Key conventions

### Database helpers

The promisified helpers for `portfolio.db` live in `db.ts`:

- `run()`, `get()`, `all()` — portfolio.db (db.ts); wraps `better-sqlite3` synchronous API in promises

`db.ts` also exports `drizzleDb` (typed Drizzle ORM instance) for use with Drizzle query builders, and `sqlite` (the raw `better-sqlite3` `Database` instance).

### Entity IDs & timestamps

- IDs: UUIDs via Node.js built-in `randomUUID()` from `node:crypto` (the `uuid` package is no longer used)
- Timestamps stored as ISO strings (`time` field) or Unix milliseconds (`ts` field) — check the model before assuming

### Symbol configuration

Add new assets in `apps/api/src/config/symbols.ts` — this is the **only file** that needs to change to add a new ticker. The frontend fetches `/api/config/symbols` on load and auto-populates all selects, asset rows, and price charts dynamically.

Key fields per symbol:

- `type: 'crypto' | 'stock' | 'currency'` — determines which price source is used
- `coingeckoId` — set for crypto assets; drives CoinGecko price fetching (derived automatically in `priceFetcher.ts`)
- `yahooTicker` + `historicalFallbacks` — Yahoo Finance tickers tried in order. Some are São Paulo listings priced in reais, so a reply whose `meta.currency` is not the asset's own currency is rejected
- `denominatedInBRL` and `type` — decide which balance can pay: crypto can use USD or BRL, BRL assets only BRL, everything else only USD (`cashSourcesFor` in `packages/shared/src/domain/money.ts`, used by both the form and the server)
- `currency` type symbols (`BRLUSD`) are excluded from tradeable asset lists but shown separately

### Schema migrations

**portfolio.db** is managed by Drizzle ORM. `apps/api/src/schema.ts` is the single source of truth. To add a column or table:

1. Edit `schema.ts`
2. Run `npm run db:generate` to create a migration file in `apps/api/drizzle/migrations/`
3. Commit the generated `.sql` file — it runs automatically on next server start

Apply migrations without booting the server with `npm run db:migrate` (dev/CI only — the runtime image prunes devDependencies, so the container migrates on boot instead). `npm run migrate:init` is a _different_ thing: it imports `fixtures/portfolio_data.json` into the database.

**Never** add ad-hoc `ALTER TABLE` calls to `db.ts` for portfolio.db.

`trades` also carries `cash_entry_id`, which is not about the schema's shape but about a correctness rule: **every column list that writes a `trades` row must include it**, or the trade loses the link to the cash movement it created and deleting it strands that cash. That applies to `routes/trades.ts` and to `POST /api/state/import` — a restore that drops the column silently reintroduces the leak the column was added to close. The export uses `SELECT *` and needs no change.

### API routes

All routes mount at `/api/`. See [openapi.yaml](apps/api/openapi.yaml) and [BACKEND.md](docs/BACKEND.md) for full documentation. Swagger UI runs at `http://localhost:3000/api/docs`.

Key route files and what they own:

| File                  | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/state.ts`     | `GET /api/state/export`, `POST /api/state/import` - the application's only backup mechanism. Export carries every table that cannot be re-derived (trades, snapshots, interest, cash, alerts, scenarios, `price_cache`, `asset_chart_cache`, `analytics_snapshots`, `settings`) and excludes `benchmark_rates` and `price_ticks`, which is refetched from Yahoo and would exceed the 10 MB body limit the import accepts. Import **replaces** every table the payload carries. `DELETE /api/state` ("Erase All") is gone - it wiped four tables, left four others behind, and a restore is now a true replace |
| `routes/health.ts`    | `GET /api/health` — uptime + last price/asset-cache timestamps; `503` when the DB read fails, which is what the container healthcheck keys on                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `routes/trades.ts`    | `GET/POST/DELETE /api/trades`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `routes/prices.ts`    | `GET /api/prices`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `routes/asset.ts`     | `GET /api/asset/:symbol` — rolling price history for charts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `routes/history.ts`   | `GET /api/history`, `POST /api/history/point`, `DELETE /api/history/:id`, `GET /api/history/ohlc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `routes/cash.ts`      | `GET/PUT /api/cash`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `routes/interest.ts`  | `GET/POST/DELETE /api/interest`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `routes/alerts.ts`    | Alert CRUD + triggered alerts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `routes/scenarios.ts` | Simulation scenarios (save/load)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `routes/analytics.ts` | `GET /api/analytics?period=&currency=` — the analytics report, computed on request (30 s cache)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `routes/settings.ts`  | `GET /api/settings`, `PUT /api/settings/emergency-fund` — preferences stored with the data (and the backup), not in the browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `routes/portfolio.ts` | `GET /api/portfolio/valuation?cash=with-cash\|investments` — the portfolio's derived values (totals, invested cost, per-position P/L, allocation split, `salesCount`), computed by `computeValuation` from `packages/shared`. The dashboard renders these; it does not recompute them. The simulator cannot use this endpoint — its prices are hypothetical and change on every keystroke — so it calls the same `computeValuation` locally, with `realizedFromSells` from the FIFO walk                                                                                                                      |

### Authentication and exposure

**There is no authentication, and that is on purpose — for now.** No route
checks a credential, `app.use(cors())` in `app.ts` allows any origin, and
nothing in `apps/api` issues or reads a session, cookie or token. The app is
**local-only**: isolation comes from the network boundary, not from the
application. A single-user dashboard reachable only from the operator's own
machine does not need an auth layer, and adding one would introduce a
credential that the rest of this stack — no users, no accounts, a SQLite file
— is not built to manage.

The network boundary does not cover the browser. With `cors()` open, a page on any
website may be able to call the API from inside it, which is recorded in
`docs/BUG-FINDINGS.md` and not yet decided.

The decision is scoped, and each of these conditions ends it. When one
becomes true, authentication lands **before** the exposure, not after:

- the port is published beyond the local network;
- a public domain or reverse proxy routes to it;
- any endpoint begins taking a credential.

While that holds, treat **"who can reach the port" as the entire security
boundary**. `GET /api/state/export` dumps every table that cannot be
re-derived, and `POST /api/state/import` replaces them all, unauthenticated —
so anyone who reaches the port can read or wipe the data. Re-check the
boundary whenever the deployment changes, and do not read the open CORS as
permission to expose it: CORS governs browsers, and `curl` ignores it
entirely.

### Frontend API calls

Fetch from `/api/*` with JSON content type. State is stored in the DOM and re-fetched; no client-side state management library.

## Known pitfalls

- **A month is `interest`'s key, and a unique index now enforces it.**
  `idx_interest_month_currency` (migration `0005`) makes `(month, currency)`
  unique at the storage layer, so a duplicate insert fails with
  `SQLITE_CONSTRAINT_UNIQUE` instead of quietly double-counting income. The
  routes already `DELETE` before inserting, so the index is a second line of
  defence rather than the mechanism. Three things to know:
  - **The index cannot be created while a duplicate exists.** `CREATE UNIQUE
INDEX` fails and the server refuses to boot, so a restore that reintroduces
    a duplicate has to be cleared before the next start.
  - `services/migration.ts` uses `INSERT OR REPLACE INTO interest`, which
    _appended_ a second row before this index and now genuinely replaces.
  - **Let the migration create it, never by hand.** Creating it manually leaves
    the database and the Drizzle journal disagreeing, and boot then fails trying
    to apply a migration that is already present.
- **The database runs in WAL mode, so copy the whole thing or use the API.**
  `db.ts` sets `journal_mode = WAL`, so recent writes live in
  `apps/api/data/portfolio.db-wal` until a checkpoint folds them into the main
  file — and that can be weeks. Copying `portfolio.db` on its own captured a
  7-week-old state during this work, complete with a row deleted hours earlier.
  For a backup use `GET /api/state/export` (which reads through the WAL) or
  SQLite's own `backup()` API. A checkpoint happens when the last connection
  closes cleanly, so the main file's mtime is not a reliable "last written"
  signal either.
- **Transactions go through `transaction()` in `db.ts`, with the `*Sync` helpers
  inside.** Six sites used to hand-roll `BEGIN` / `try` / `COMMIT` / `catch
ROLLBACK` as prepared statements. That was the driver's own mechanism spelled out
  by hand, and it had three failure modes: a failing `ROLLBACK` in the catch
  block replaced the error that caused it; nothing stopped an unanticipated
  `throw` from leaving the connection inside a transaction; and each site looked
  slightly different. `sqlite.transaction()` is the same thing with the rollback,
  the savepoint nesting and the re-entrancy already correct.
  - **The body cannot `await`.** The driver commits when the callback returns, so
    an `await` inside would commit early and run the rest of the body outside the
    transaction. That is why `runSync`/`getSync`/`allSync` exist alongside
    `run`/`get`/`all`, and why the single-statement helpers still return promises:
    the handlers are written as `try { await run(...) } catch { 500 }`, and
    `better-sqlite3` being synchronous means a throw has to become a rejection for
    that to work at all.
  - **Never mix them.** A promise-returning helper inside a `transaction()` body
    writes after the commit, which is the exact bug the transaction prevents.
  - `trades.test.ts` and `state.test.ts` implement `transaction` as
    snapshot-and-restore, so their atomicity assertions are real. The old fakes
    ignored `ROLLBACK` and undid nothing, which is why "the reversal is atomic"
    and "a failed row rolls the whole restore back" were not being tested at all.
  - **Those fakes still do not test the rollback itself** — only that the handler
    calls `transaction` and writes in the expected order. Mutating the real
    `transaction()` to a no-op leaves every one of them green.
    `db.transaction.test.ts` is the tier that closes that, and it is the **only
    test in the repository that opens a real database**: a temp directory via
    `PORTFOLIO_DATA_DIR`, a real `better-sqlite3` connection, and direct
    assertions on rollback, on savepoint nesting, on the original error
    propagating, and on `sqlite.inTransaction` being false afterwards. If you add
    a test about transaction _behaviour_ rather than handler _shape_, it belongs
    there.
- **Both processes shut down cleanly, and that is what checkpoints the WAL.**
  `web.ts` and `worker.ts` handle `SIGTERM`/`SIGINT`, which is what `docker stop`
  sends: the web process calls `server.close()` so in-flight requests finish
  instead of being cut off (the proxy would answer 502), then `db.close()` runs
  `wal_checkpoint(TRUNCATE)`. Without that, `docker stop` killed the process
  outright and the WAL was left uncheckpointed — the mechanism behind the
  7-week-stale copy above.
  - `jobs/scheduler.ts` owns every `setInterval`, and those job timers are
    **referenced, never `unref`ed** — they are the only thing keeping the worker
    alive. `worker.ts` opens no server, and OTel's own metric interval unrefs
    itself (`PeriodicExportingMetricReader`), so `unref`ing the job timers leaves
    nothing on the loop: the process drains and exits `0` the moment startup
    finishes, without ever reaching the signal handler that logs a shutdown,
    `unless-stopped` restarts it, and the worker loops forever running each job's
    _startup_ pass instead of its schedule — observed at 193 restarts in 74
    minutes, one every 16–28 s, refetching on every cycle instead of every 8 min.
    CI did not catch it because the `docker` job smokes the **web** entrypoint,
    which never starts a job. Shutdown stays clean without the `unref`: SIGTERM
    runs `stopWorkerJobs()`, which clears every timer, and only then does the
    process exit. `stopWorkerJobs()` clears them; the three job modules must
    register through `schedule()` and not call `setInterval` directly, or
    shutdown will not stop them.
  - Each shutdown has a 10-second hard timeout. Without it, a hung keep-alive
    socket or an in-flight price fetch would hold the process open until the
    orchestrator killed it, which is the outcome this avoids — just less politely.
    That timer is the one thing here that _should_ be `unref`ed: a pending
    shutdown deadline must not be what holds the loop open after
    `stopWorkerJobs()` has already cleared the jobs.
  - `telemetry.ts` registers its own `SIGTERM`/`SIGINT` handler for the OTel SDK
    flush. Node runs every listener, and `process.once` fires each exactly once,
    so the two do not conflict.
  - **Verify with the container, not on Windows.** Windows maps a signal name to
    `TerminateProcess`, so JS handlers never run there and a local `SIGTERM` test
    proves nothing. `npm run test:docker` and the CI `docker` job both build the
    image and assert the shutdown log and the exit code.
  - **The CI job runs under `bash -e`, so read shell steps under bash.** Two
    mistakes survive a PowerShell review: an invalid CLI flag only fails when
    executed, and a `grep`/`test` assertion that cannot fail is not an assertion.
    `docker stop` accepts only `-s/--signal` and `-t/--timeout`; `-w/--wait`
    belongs to `docker run`, and passing it aborts the step with exit 125 before
    the container is signalled at all. To run a snippet under real bash locally:
    `docker run --rm -v "$PWD:/repo" -w /repo alpine sh -c "apk add --no-cache bash >/dev/null && bash your.sh"`.
- **`npm run test:docker` runs the suite inside the builder stage, and it needs
  `vitest.config.ts` in the image.** Two things had to line up for it to work at
  all, and it was silently broken until both were fixed:
  1. **`tsconfig.json` excludes `src/**/*.test.ts` from the build.** Without it
     `tsc` compiled every suite into `dist/`, and Vitest's default include
     pattern then picked the compiled CommonJS `dist/**/*.test.js` up alongside
     the real sources — where `globals: true` did not apply, so 32 of 36 files
     failed on `describe is not defined`. The Dockerfile's `find ... -name
'*.test.*'` deletion was a band-aid over the same bug and has been removed;
     the exclude is the fix. Local `dist/` had been carrying 19 stale compiled
     tests for the same reason.
  2. **The Dockerfile copies `vitest.config.ts` into the builder.** `test:docker`
     runs `npm test` at `/app`, and the config was never copied, so Vitest ran
     with no configuration at all. It is builder-only — the runtime stage does
     not need it, `playwright.config.ts`, `e2e/` or `fixtures/`.
     Verify a change here with `npm run test:docker` (419 tests), not just `npm test`
     locally: the container is the only place both conditions are exercised together.
- **Never start a server against `apps/api/data` while testing.** Set
  `PORTFOLIO_DATA_DIR` to a throwaway directory. `e2e/start-server.mjs` and
  `scripts/build-demo-gif.mjs` both do this; a hand-started
  `node apps/api/dist/web.js` without it opens the real database, and
  `npm run demo:build` will not save you.
- **The `esbuild` override needs `npm dedupe`, and the override must be at the
  repo root.** `drizzle-kit` pulls `@esbuild-kit/core-utils`, which pins
  `esbuild ~0.18.20` (GHSA-67mh-4wv8-2f99: esbuild's _dev server_ can be
  reached by any website). `package.json`'s `overrides` replaces it — and
  `npm run audit` is **0 vulnerabilities**, not "nothing high" — but two things
  make it look like it silently did nothing:
  1. The override has to be in the **root** `package.json`. npm does not honour
     `overrides` from a workspace member's `package.json`, and this repo's
     `apps/api/package.json` already carried an identical `esbuild` entry that
     never did anything. Root `overrides` wins for the whole tree.
  2. `npm install` alone leaves the old copy in place, because the existing
     lockfile already satisfies the (unresolved) edge — it reports success
     while `node_modules/@esbuild-kit/core-utils/node_modules/esbuild` is still
     0.18.20. **`npm dedupe` is what actually re-resolves it.** The tell is
     `added 2 packages` on the first install and the nested copy surviving a
     second one.

  After `npm dedupe`, esbuild is 0.28.2 hoisted, `drizzle-kit generate` still
  emits correct SQL, and esbuild is not in the runtime image at all (it is
  dev-only). If a future `npm install` reintroduces the nested copy, run
  `npm dedupe` — do not reach for `npm audit fix --force`, which moves dev tools
  into `apps/api/dependencies` (shipping Vitest, Playwright and sharp in the
  runtime image), pins versions without carets, and forces the test runner
  through two majors.

- **A root override does not reach a workspace edge, so the gaxios pin has a
  duplicated root `devDependency`.** npm reads `overrides` only from the root
  `package.json`, but it still does not inherit them into a dependency edge
  declared by a workspace member. `@opentelemetry/auto-instrumentations-node`
  lives in `apps/api` and pulls `gcp-metadata@8.1.4`, which pins `gaxios@7.1.3`;
  that gaxios pulls `rimraf@5 -> glob@10 -> minimatch@9`, the chain behind five
  moderate advisories. A root `"gaxios": "7.3.1"` override alone did nothing.
  Declaring the same OTel package in the root `devDependencies` makes npm resolve
  that subtree from the root, where the override applies. Do not remove that
  entry or "clean up" the duplicate: `npm run audit` silently returns to five
  findings, and the runtime image is unaffected because `apps/api` still declares
  the package as a production dependency (verified with
  `npm prune --omit=dev --dry-run`). The `js-beautify` entry is the same idea for
  `@vue/test-utils`, whose `glob`/`editorconfig` were pinned to vulnerable
  versions. `npm ci` must stay green after any lockfile edit.

- **Upgrade with `npm install <pkg>@<range>`, never with `audit fix`.** Then run
  `npm run check` and the e2e suite. A `git checkout -- package.json` after an
  install also silently reverts the _declared_ version while `node_modules`
  keeps the new one, and the next `npm install` puts the old one back — which is
  how a Playwright upgrade can appear to have worked and then vanish.
- **An advisory with no fixed version anywhere means removing the consumer, not
  weakening the gate.** GHSA-vfj7-8cjw-p6xm marked `braces` vulnerable through
  3.0.3 — the newest release — so there was nothing to upgrade or override to,
  and `npm run audit` went red with "No fix available". The only chain was
  `ts-node-dev` (the dev server) → `chokidar@3.6.0` (which pins `~3.0.2`) →
  `braces`; the runtime image never sees it, because devDependencies are pruned
  there. Scoping the gate to `npm audit --omit=dev` would have gone green while
  silently disarming the next esbuild-class finding, and an override pinning
  `chokidar@4` would have guessed at a package unmaintained since 2021, with no
  test covering the dev loop. The fix was swapping `ts-node-dev` for `tsx` —
  already in the tree via drizzle-kit, the same watch-the-dependency-graph
  behaviour, and its only dependency is `esbuild`, which the root override
  already governs. `ts-node` stays for the one-shot scripts (`migrate:*`,
  `seed:local`): no watcher, no `braces` in its tree. The same pass took
  `source-map-js` 1.2.1 → 1.2.2 with `npm update source-map-js`, which moved
  one resolution block because every parent already allowed `^1.2.1` — the
  explicit-upgrade rule applied to a transitive dependency.
- **`trades.profit` does not exist, and realized P/L from sales is derived, not
  stored.** The column was dropped in migration `0003_cheerful_rocket_raccoon.sql`,
  so for a while realized P/L from sales was zero everywhere while every
  downstream figure stayed internally consistent and wrong together.
  `computeRealizedFromSales` in `packages/shared/src/domain/valuation.ts` is now
  the single derivation, and the valuation route, both `historyManager` snapshot
  paths and `GET /api/trades` all go through it. Two rules it exists to enforce:
  a BRL-denominated symbol's gain is converted to USD for the _total_ using
  `isBRLNonBond` — a bond is stored in USD and must not be converted — while the
  per-trade `profit` stays in the symbol's own currency, because that is what the
  trade history renders; and the trades must be **time-ordered** (`ORDER BY time
ASC`, never rowid — on this database they differ), because a FIFO walk on
  unsorted input produces a plausible wrong number rather than an error.
- **`trades.cash_entry_id` is the only link between a trade and the cash it
  moved.** `POST /api/trades` writes a `cash` row through `createAutoCashEntry`
  and stores its id on the trade, and `DELETE /api/trades/:id` removes both in
  one transaction. Before that column existed, delete removed only the trade, so
  every deleted trade left its proceeds in the balance permanently — cash,
  `invested` and `total` each inflated by the sale amount, never coming back
  down. The link lives on the trade, not as a `trade_id` on `cash`, because a
  trade produces at most one cash row while `cash` also holds hand-entered
  adjustments that belong to no trade. It is **null** for trades the fixture
  import wrote and for any trade restored from a backup predating the column;
  deleting those reverses nothing, which is correct. `POST /api/state/import`
  restores the column — without that, a round trip through a backup would
  silently reintroduce the leak. The cash entry is created _before_ the trade
  row, so the link lands in the same INSERT and there is no window where a
  delete could miss it.
- **A rejected trade's status travels with the message, not inside it.**
  `validateTradeRequest` returns `{ status, message }`; it used to derive the
  status from `error.includes('currency') ? 409 : 400`, and neither message
  contains the word "currency", so the 409 could never fire — taking
  `ApiError.isConflict` on the client with it, which is documented as covering
  exactly this case. A status that depends on message wording breaks the moment
  someone rewords the message.
- **`analyticsReport` reads `interest` unfiltered and books anything that is not
  BRL as USD.** `r.currency === 'BRL' ? amount * fx : amount`, so a row in
  a third currency is silently counted at 1:1. The one stray EUR row that did
  exist has been deleted; the _conversion_ is still the fragile part, and a
  `uniqueIndex` or a currency check on `interest` would be the durable fix.
- **Asset chart cache** is a rolling-window snapshot stored in the `asset_chart_cache` table (previously `asset_history`). It is **not immutable** - rows are overwritten in place, so a backfill rewrites history rather than extending it. The table was renamed by migration, not recreated, and the old name still appears in older SQL comments. (It was also, until migration `0006`, unconstrained - see the primary-key note below.)
- **`price_ticks` grows indefinitely** — never query it without a WHERE clause on the indexed `(symbol, ts)` columns. Full table scans will be slow once the table contains months of 8-minute ticks across all symbols.
- **`asset_chart_cache` has a composite primary key `(symbol, days, interval)`,
  and it is load-bearing.** The table had no constraint at all, and every write
  in `priceFetcher.ts` is `INSERT OR REPLACE` — which, with nothing to conflict
  against, is just an `INSERT`. Verified against the live database before the key
  existed: **16 rows across 10 distinct keys**, and the reader's `SELECT ... WHERE
symbol=? AND days=? AND interval=?` had no `ORDER BY`, so it returned the
  **oldest** matching row. The cache therefore served data it had already
  replaced, never refreshed, and appended a row per request once the TTL lapsed —
  re-hitting Yahoo every time. Migration `0006` adds the key and dedupes
  **before** the copy (newest `ts` per key wins, `rowid` breaking ties), because
  copying 16 rows into a keyed table raises `UNIQUE constraint failed` and stops
  the server booting — the same failure mode as the `interest` index below.
- **A failed history fetch must not be cached.** `fetchAndCacheAssetHistory`
  used to write `{labels: [], prices: []}` with a _fresh_ timestamp when every
  Yahoo candidate failed, so one 429 or network blip produced a blank chart that
  the TTL then served as a valid hit for 15 minutes (`1h`) or an hour (`1d`).
  It now returns early on `!success` and leaves the existing row alone, which is
  what makes the next request retry. Pinned by `priceFetcher.test.ts`
  ("a total fetch failure caches NOTHING"). The caller still receives an empty
  result, so the response shape is unchanged.
- **`POST /api/trades` and `DELETE /api/trades/:id` are both transactional.**
  POST was not, while DELETE was — and every NOT NULL column on `trades` can
  throw, so a failed trade INSERT stranded the cash entry the handler had already
  written: the same permanent, silent leak `trades.cash_entry_id` exists to
  close. The `trades.test.ts` case "a failing trade INSERT leaves no cash row
  behind" is the regression guard.
- **`invalidateResponseCaches()` bumps a generation counter; it does not just
  `cache.clear()`.** A load in flight when a write committed used to write its
  pre-write result into the freshly-cleared cache, serving stale data for a
  further TTL with nothing logged — every step succeeded. `responseCache.ts`
  captures the generation before loading and only stores if it has not moved. A
  counter rather than a cleared `inFlight`, because clearing the map would let a
  second caller start a duplicate load. Coalesced requests now count in
  `cache_coalesced_total` instead of inflating `cache_hits_total` - they are not
  cache hits, and folding them in made the hit ratio measure request collapsing.
  `responseCache.test.ts` covers both.
- **There is no `/metrics` endpoint; SigNoz over OTLP is the only metrics path.**
  `metrics.ts` used to build `prom-client` instruments and serve them in
  Prometheus text format on the public port, while `telemetry.ts` exported the same
  signals to SigNoz. Two metrics systems, nothing scraping the first - no scrape
  config, no Prometheus in the deployment, and `docs/SERVER-SETUP.md` names SigNoz
  as the only observability stack. `prom-client` is gone from the dependency tree;
  the instruments are `@opentelemetry/api` ones with the same names, so existing
  SigNoz queries still match. Query them in SigNoz.
  Two details the rewrite depends on:
  - **`metrics.getMeter()` returns a proxy**, not a snapshot, so the instruments
    created at module load bind to whichever `MeterProvider` `telemetry.ts`
    registers later. The OTel API exposes no global `createCounter`; instruments
    come from the meter.
  - **`routeLabel` must not use `req.path` for an unmatched request.** The raw
    path is caller-controlled, so labelling a metric with it lets any
    unauthenticated request mint unbounded time series - and this app is on a
    public host with open CORS. Unmatched requests now share one `unmatched`
    label.
- **Rules on trades and cash are enforced by the server, at the date of the change.**
  A buy needs a positive price and enough cash on its date, and a sale needs the
  holding on its date. Neither may leave a later trade uncovered, so deleting a buy
  a later sale needs, a sale whose proceeds were spent, or a deposit later spending
  relies on is a `409`, as is deleting a cash entry that belongs to a trade. Only a
  change for the worse is refused, so records already wrong can be cleaned up. A
  deposit dated the same day counts whatever hour a buy was entered, because dated
  deposits are stored at noon and trades keep their time of day. A restore does not
  check any of this yet (FU-3 in `docs/BUG-FINDINGS.md`).
- **Crypto keeps its USD price when paid from BRL.** Only the cash entry is in BRL,
  for the exact amount the form sends as `cashAmount`. A request without one uses
  the rate on the trade's date, and is refused if there is none.
- **A held asset is never valued at zero for lack of a quote.** `resolvePrices` uses
  the quote, then the last tick, then the last trade, and `computeValuation` then
  falls back to cost. This is for display only: history snapshots and alerts read
  `price_cache` directly, so an estimate is never saved or acted on as fact. A
  snapshot is also refused when there is BRL to convert and no rate.
- **Last two of quantity, price and total are the truth** on both trade forms, and
  the third is calculated (`calculatedTradeField` in `tradeForm.ts`). Calculated
  values keep enough decimals for a typed total to hold.
- **`triggered_at` stays set until the price recovers.** Dismissing an alert sets
  `is_dismissed` but leaves `triggered_at`, so it stays quiet for that crossing. The
  next check after the price recovers clears `triggered_at`, which re-arms it.
- **`alerts.is_active` and `alerts.is_dismissed` are `NOT NULL`.**
  `checkAndTriggerAlerts` used to compare `is_dismissed === 0`; a NULL compared `false`,
  so a row that omitted the column — a restored backup, or any insert leaving it
  out — read as _never triggered_ and re-notified on every 8-minute cycle.
  Migration `0007` coalesces both columns during the copy (the generated SQL
  would abort on a NULL row) and the reader still coerces with `?? 0`, because
  the failure mode here is a silently wrong comparison rather than an error.
- **Express 4 does not await an async route handler, so `async` + `try/catch` is
  the error-handling strategy here.** Express types a handler as returning `void`
  and ignores the return value; a rejected promise from an `async` handler is
  unhandled and the request hangs rather than answering 500. Every route in
  `routes/` is therefore `async` with its own `try/catch` that answers a failure
  explicitly. Do not "clean up" an `async` that has no `await` — that is why
  `require-await` and `no-misused-promises` are both disabled in
  `eslint.config.mjs`, with the reasoning inline. The trade is real: a handler
  added without a `try/catch` fails silently, and nothing enforces that. Express 5
  would fix it by awaiting handlers and rejecting through middleware.
- **`npm run lint` builds `packages/shared` first, and it must keep doing so.**
  The type-aware rules added in `34080a8` need a real program, and `apps/api` and
  `apps/web` resolve `@portfolio-dashboard/shared` through its `dist/`. On a fresh
  runner with no `dist/`, `import type { components } from '@portfolio-dashboard/shared'`
  resolves to a TypeScript **error type** — which behaves like `any` — and every
  union built from it trips `no-redundant-type-constituents`: nine errors across
  five files, and **zero on a developer machine**, because a working tree already
  has `dist/` from the previous build. The `lint` script now builds it, and the CI
  `lint` job has an explicit step for the same reason. Do not "optimise" that build
  out of either one; if lint ever fails with an _error type_ where a type should
  be, the artifact is missing rather than the code being wrong.
- **The type-aware ESLint rules are on, and four are deliberately off.**
  `tseslint.configs.recommendedTypeChecked` is included, so the config's header
  claim about catching floating promises is now true rather than aspirational.
  Disabled, each with the reasoning in `eslint.config.mjs`:
  - the `no-unsafe-*` family — 462 of the first run's 565 findings were downstream
    of 41 `any`s, i.e. one problem reported 462 times. Re-enable when
    `no-explicit-any` reaches zero; the lever is `db.ts`, whose helpers are
    generic but default `T = any`.
  - `no-misused-promises` and `require-await` — both fire on every Express handler.
  - `no-unnecessary-type-assertion` — **it has a wrong autofix.** It called
    `t.symbol as string` unnecessary in `stores/dashboard.ts` where `Trade.symbol`
    is `symbol?: string` in the generated schema; `--fix` removed the assertions
    and `npm run build` failed with `TS2322`. Its program resolves the type
    through the workspace `.d.ts` chain, `vue-tsc` through the generated source,
    and they disagree. Do dead casts by hand and let `vue-tsc` be the authority.
- **`projectService` needs `tsconfig.eslint.json`, and it must be kept in sync.**
  `apps/api/tsconfig.json` excludes `*.test.ts` (load-bearing: it stops `tsc`
  compiling suites into `dist/` and breaking `test:docker`), so the suites belong
  to no project and get the default one instead. ESLint reports an unresolvable
  file as a _parsing error_, not a lint failure — so a new test directory silently
  loses type-aware linting unless `allowDefaultProject` names it. That option
  rejects `**`, hence one explicit glob per directory.
- **HTTP status is data, never message text.** `priceFetcher.ts` classifies failures
  with an `HttpError` carrying `status`, `source` and a parsed `Retry-After`. It
  used to test `e.message.includes('429')`, and `fetchYahooClose` /
  `fetchAndCacheAssetHistory` used `/YF 404/.test(e.message)` — the same
  anti-pattern `routes/trades.ts` carries a post-mortem for, twice in one file.
  The messages are unchanged (`Yahoo 429`), so logs read the same; only the
  classification moved.
  - **The same edit dropped a guard in one of the three fetchers.**
    `fetchBRLUSD` lost its `if (!r.ok)`, so the `throw new HttpError(...)`
    became unconditional and a _successful_ 200 was reported as
    `Failed to fetch BRLUSD HttpError: Exchange 200`, with `return r.json()`
    left unreachable beneath it. BRLUSD froze at its last good value while every
    other symbol kept refreshing, which is what made it look like a network
    problem. The throw must stay **conditional** in all three:
    `if (!r.ok) throw ...` and then `return r.json()`. No test drives
    `fetchBRLUSD`, so nothing but a stale `BRLUSD_ts` would have caught it.
  - **A subtle trap, verified by mutation:** `HttpError`'s message is
    `"<source> <status>"`, so it _contains_ "429". Any test that only feeds real
    `HttpError`s passes equally well under the old substring check — mutating back
    to it left 31 tests green. The tests that actually distinguish carry the status
    while the message says something else (`"rate limited, slow down"`), and the
    reverse case where a 503's message merely _mentions_ 429.
  - **`Retry-After` is capped at `MAX_RETRY_AFTER_MS` (10s), and the cap is the
    exponential schedule's own worst case.** Uncapped it is a DoS against this
    worker: one `Retry-After: 3600` × 3 attempts × 3 fallback tickers is nine
    hours inside a single `fetchAndCacheAssetHistory` call, and the worker's symbol
    loop is serial. The invariant is that honouring the header can never make a
    request slower than the rate-limit back-off already did.
  - The back-off is a pure exported function (`backoffMs`) because the delay is
    otherwise unobservable: `DEFAULT_RETRY_DELAY` is 1ms under `NODE_ENV=test`, so
    every branch finishes at the same wall-clock time.
- **A closed-out position produces no row, no allocation slice and no
  `plByAsset` entry.** `replayFIFOLots` `shift()`s a fully-consumed lot but leaves
  the key in `lots`, so `positions` legitimately holds `SPY: 0` after you sell all
  of it — that is what keeps the arithmetic right, since every total is
  bit-identical either way. `computeValuation` therefore keeps `positions` and
  `symbols_` untouched and filters a separate `openSymbols` for the three
  consumers a caller sees. The reason this is worth stating: nothing was _wrong_,
  only _shown_ — a zero row reading `$0.00`, and a zero allocation slice that
  diluted every real percentage because those are computed over
  `allocationTotal`. One closed position moved a correct `85.71%` onto a larger
  denominator.
  - **The per-row division guards are still load-bearing.** The filter is
    `qty !== 0`, and `NaN !== 0` is `true`, so a trade with a non-finite quantity
    reaches `avgCost: qty > 0 ? cost / qty : 0`. `valuation.test.ts` drives that
    case; do not conclude the guards are dead because closed positions no longer
    get rows.
- **The maintenance backfills are gone: `routes/migrations.ts`, `services/cashBackfill.ts` and both endpoints.** Backfill Cash History ran `DELETE FROM cash` and rebuilt the balance from estimates, so one unconfirmed click in the UI zeroed the entire USD balance and destroyed every cash entry belonging to a trade; it had already done its one-time job. (Do not quote the real balance here, or anywhere else in the tree: this document is published, and a figure from the live account is not a detail a showcase needs. The scale of the loss is the point, not the number.) Backfill Price History was additive and idempotent, but `price_ticks` refills itself from the worker's own fetcher. `DELETE /api/history` ("Clear History") and `DELETE /api/state` ("Erase All") went with them, since a restore is now a true replace. The Settings modal is down to three tools: Export, Import, Test Notify.

- **The app serves no arbitrary-SQL endpoint.** There is no route that takes a
  statement string and runs it; `/api/sql/*` does not exist and answers `404`.
  `npm run db:studio` (Drizzle Studio) is how the database is inspected by hand —
  it opens the same SQLite file and opens no port. `openapi.contract.test.ts`
  fails if a documented path ever outruns a mounted router, which is what keeps
  an endpoint from reappearing undocumented.
- **`POST /api/history/fill-gaps` is gone, and the history it would have filled is staying thin.** It recomputed the snapshots the early record never received: the first 30 days have no day reaching 40 snapshots, because the worker was not running then, while the last fortnight sit at 48/day. The worker only appends, so nothing would ever repair that period on its own - which is exactly why the endpoint looked permanent when it was not. It is a one-time repair of a past that is not worth a permanent route, and the 128 rows it did produce carry `note = 'gap-fill'`. `recomputeHistoryAt` in `services/historyManager.ts` is what made it possible; it stays exported and tested with no caller in the app, so delete it together with `historyManager.test.ts`'s four `recomputeHistoryAt` blocks if the capability is not wanted either.
- **Bond symbols (`type: 'bond'`) are absent from `price_ticks` history** before the migration date — the Yahoo backfill script skips them. `recomputeHistoryAt(ts)` will throw if asked to recompute a timestamp before the first non-bond price tick exists.
- **`history_points.brlusd_rate` is `NULL` for rows inserted before the migration** — the column was added via `ALTER TABLE`; old rows were not backfilled, and with `fill-gaps` gone nothing rewrites them, so treat a `NULL` rate as permanent for existing rows. A restore is not a way to lose it either: the export sends the column and the import writes it, which it briefly did not — that nulled the rate on every snapshot and left the analytics converting BRL interest at today's rate, while the chart looked perfect because candles only read `v` and `p`.
- **Documentation has a shape.** The root `README.md` is the showcase: what the
  project is, what it does, screenshots, the domain diagrams, and a link out. It
  deliberately does **not** carry the command table, the tech stack, the API
  notes or the setup steps - those live in `docs/GETTING-STARTED.md`, which is
  the operating manual. When you add a command, a route or a setup step, it goes
  in `GETTING-STARTED.md`; when you add something that helps a visitor decide
  whether to care, it goes in the README. Do not let the two merge back.
- **The README media is generated, never hand-drawn.** `docs/dashboard-demo.gif`
  comes from `npm run demo:build` and the four **lossless WebP** stills in
  `docs/images/` from `npm run demo:stills`; both run
  `scripts/build-demo-gif.mjs`, which boots the
  built server against a temporary seeded database, synthesises a deterministic
  price cache, and drives the real pages with Playwright. A mock-up that drifts
  from the product is worse than no demo. The synthesised prices are a fixed
  per-symbol drift from the fixture's own buy prices, so a regeneration produces
  the same numbers and a reviewer can check the arithmetic. They are committed,
  not built in CI, because a binary diff in every commit is worse.
- **The stills must stay lossless WebP.** `shootStill` cannot use Playwright's
  WebP output, which is always lossy. These pages are dark UI whose most
  fragile content is 1px chart gridlines and small grey text on navy - exactly
  what quantisation and chroma subsampling damage first, and the figures in them
  are portfolio balances. Measured on the committed stills: lossy `q85` is 62%
  smaller than PNG but visibly thins the gridlines, and PSNR barely moves
  between q95 and q85 (34.3 vs 33.9 dB), so the aggressive settings buy size at
  the cost of the one thing the screenshot exists to show. Lossless is 34%
  smaller and decodes bit-for-bit to the captured pixels, so `shootStill`
  screenshots to PNG in memory and re-encodes through `sharp`. Do not "optimise"
  this without re-measuring.
- **`CACHE_TTL` and the staleness warning are different numbers, on purpose.**
  `priceFetcher.ts` has two: `CACHE_TTL` (8 min) decides when to refetch, and
  `STALE_AFTER_MS` (24 min, three refresh cycles) decides when the UI says "prices
  may be stale". `/api/prices` sends the latter as `cacheTTLms`, and the dashboard
  uses it as the warning threshold. They were the same constant once, which meant a
  healthy worker tripped the banner at the end of every cycle - the exact moment
  the data is as fresh as it will ever be.
  - **`MIN_INTERVAL` guards against a double fetch, not against the schedule.** It
    is 30 seconds. At 8 minutes it raced the worker's own 8-minute refresh loop: a
    loop firing a second late made `now - prev.ts` land just under the guard and the
    symbol was skipped, which left equities and `BRLUSD` reading 16m while
    unguarded crypto read 8m. Half a minute covers the double fetch without vetoing
    the next scheduled run.
  - Pinned by `apps/api/src/services/priceFetcher.freshness.test.ts`, so they
    cannot drift back together.
  - The warning loop iterates the _symbol registry_, not the price table, so a row
    for a symbol with no entry in `config/symbols.ts` (`CDI`) is never checked.
  - **An override of a scoped rule must be scoped too.** Scoping raises
    specificity: `.chart-container` became `.dashboard-page .chart-container` at
    (0,2,0), while `.chart-container-large { height: 480px }` stayed at (0,1,0)
    and silently lost the cascade. The value chart rendered at the 260px default
    inside a card the grid had stretched, leaving a 160px empty band - visible
    only where `.content-grid` is two columns, so a narrow viewport hid it
    completely. When you scope a rule, find the rules that override it and scope
    those in the same pass.
- **`ValueChart` fills its container; do not reintroduce `height: 100%` there.**
  Its box is `position: absolute; inset: 0` because the container is a flex item
  with `height: auto`, and a percentage height against an auto-height parent does
  not resolve - it falls back to auto, so the div took its height from the canvas
  and left a gap. The `ResizeObserver` applies **width and height**; syncing width
  only left a chart created while short at that height forever, since
  lightweight-charts does not observe its own container. The chart is seven
  canvases (plot plus time scale), so the first is legitimately shorter than the
  box by the time-axis height - that is not a gap.
- **Sizes are `px`, not `rem`.** Nothing in this app sets a root font size — there
  is no `html`, `body` or `:root` `font-size` anywhere — so `1rem` is permanently
  16px and `rem` was only a less readable way to write `px`. It also hid the
  collision that made Analytics restyle the Dashboard: `.metric-value` was
  `1.9rem` in `dashboard.css` and `2rem` in `analytics.css`, and reading those
  two numbers side by side does not tell you they are 30px against 32px. Write
  `px`. The one cost is that text no longer follows the browser's default
  font-size preference; for a single-user dashboard that is the right trade, but
  it is a trade rather than a free win.
- **Each view owns its stylesheet, so each stylesheet must be scoped to its view.**
  `DashboardView`, `AnalyticsView` and `SimulationView` import `dashboard.css`,
  `analytics.css` and `simulation.css` as module side effects, which means Vite
  injects all of them into `<head>` on first visit and **never removes one**. Any
  class name two of those files define is therefore a collision whose winner
  depends on load order, and visiting a second page silently restyles the first.
  It shipped as exactly that: `.metric-value` was `1.9rem` in `dashboard.css` and
  `2rem` in `analytics.css`, so opening Analytics and coming back rendered the
  dashboard's numbers 24px -> 32px.
  - Each view is wrapped in a page root - `.dashboard-page`, `.analytics-page`,
    `.simulation-page` - and every selector for a **colliding** name is prefixed
    with it. A name only one file defines is left alone; it cannot collide.
  - **The shell renders outside every page root.** `App.vue` mounts `AppNav` and
    `SettingsModal`, so anything they style must not be scoped. `.modal` and
    `.modal-content` are deliberately left unscoped in `dashboard.css` for exactly
    this reason - scoping them left the settings dialog rendering as unstyled
    static block content. Check this before moving a component into `App.vue`.
  - **`.modal` and `.modal-content` live in `components.css`, unscoped, and must
    stay there.** Two separate mistakes are being guarded against, and either one
    alone reproduces the broken gear:
    1. **Scoping.** A page-scoped rule cannot match them, because `App.vue`
       renders `<SettingsModal />` as a _sibling_ of `<RouterView />`, so it is
       inside no page root. This happened: `dee40ef` scoped them to
       `.dashboard-page` and deleted the very comment that recorded the
       exemption. The gear then put its dialog at the bottom of the page as
       unstyled block content.
    2. **Availability.** A page stylesheet reaches the browser only as a side
       effect of the view that imports it, so in `dashboard.css` these rules were
       absent on any route reached without visiting the dashboard first.
       `components.css` is linked from `index.html`, so it is always fetched.
       It hid because the failure is **asymmetric**: the scenario modals are
       rendered _by_ a page, so the page-scoped rule matched them and they kept
       working. Only the shell's two modals broke. Two definitions of "the modal" is
       the underlying disease - they had already drifted apart on padding and radius.
       `apps/web/src/test/shellStylesheetScope.test.ts` enforces all of this: it
       fails if any page stylesheet scopes a shell-owned class, if a page stylesheet
       redefines the modal, or if `components.css` stops declaring it. **That test is
       the guard; the prose above is only why it exists.**
  - To find collisions, intersect the class names the page stylesheets define; do
    not eyeball it — and note that `shellStylesheetScope.test.ts` now runs the
    shell half of that intersection for you. Only the three page stylesheets take
    part; `base.css` and `components.css` are global by definition and
    `layout.css` is the shell's own.
- **Scripts must not shell out through a platform shell.** `scripts/scan-secrets.cjs`
  used `execSync(cmd, { shell: 'powershell.exe' })`, which worked on the author's
  Windows machine and failed on the `ubuntu-latest` runner with `spawnSync
powershell.exe ENOENT` - a security gate that could not run on the platform
  that matters. It now calls `execFileSync('git', [...args])` with an argv array
  and no shell, which is also immune to the two quoting hazards a shell
  introduced: `%(refname)` would have been mangled by cmd.exe's `%` expansion,
  and the forbidden-path globs were being re-parsed by a shell. `scripts/build-demo-gif.mjs`
  already did this correctly and is the model to copy. Never pass a path or a glob
  through a shell to reach `git`.
- **The secret scan's credential regex must not carry the `g` flag.** It runs
  `.exec` once per line, and a `g` regex advances `lastIndex` across calls, so a
  match on one line made the _next_ line's search begin partway through it - any
  secret sitting earlier in its line than the previous line's match was silently
  skipped while the script still printed `CLEAN`. Verified: two consecutive lines,
  first secret found, second missed. A scan that can miss a secret is worse than
  none, because it reports CLEAN.
- **Never pass a secret as a Docker build argument.** `docker-image.yml` used to
  pass `HOME_ASSISTANT_WEBHOOK_URL` as a build arg, and the `Dockerfile` set the
  matching `ENV` in the runtime stage. Docker persists an `ENV` into the image
  config, so every image pushed to GHCR carried the real Home Assistant webhook in
  plain text - `docker history` and `docker inspect` both print it, and the image
  is published on every commit. A webhook URL _is_ the credential: anyone holding
  it can post to the automation, and it names the internal Home Assistant host. It
  was moved to a runtime environment variable, and the webhook has since been
  replaced entirely by `ntfyService.ts`, which reads `process.env.PORTFOLIO_NTFY_TOPIC`
  at send time. The ntfy topic is the same kind of bearer secret: anyone holding it
  can push to the phone, so it too lives in the deployment environment and in
  `apps/api/.env` (gitignored), never in the artifact or a test fixture. The
  general rule: an `ARG`
  belongs in a build for things that change the _artifact_ (a version, a base
  image, a public URL). Anything secret belongs in the deployment's environment,
  and if a build genuinely cannot avoid a secret, build it in a later stage from
  a `RUN --mount=type=secret` rather than an `ENV`.
- **The worker needs `PORTFOLIO_NTFY_TOPIC`, and the web service alone is not
  enough.** The price refresh — and therefore `checkAndTriggerAlerts` — runs in
  `worker.ts`. `docker-compose.yml` historically forwarded the Home Assistant
  webhook only to the web service, so a production breach was evaluated and then
  notified nobody. Both services now receive the topic; changing that wiring back
  is a silent notification outage rather than a visible failure.
- **The secret scan needs the full history to mean anything.** Its central check
  is whether a path like `*.db` or `.env` was _ever_ committed, which means
  walking every commit reachable from every ref. The `lint` job checks out with
  `fetch-depth: 0` for that reason; at the default shallow clone the runner holds
  one commit, the check inspects nothing, and all fourteen patterns report "never
  committed" - a pass that proves nothing. Verified locally against the whole
  history: 376 commits across 8 refs, zero forbidden paths.
- The `apps/api/data/` directory is created at runtime. Do not commit database files.
- Price fetching uses multiple external APIs — tests that exercise `priceFetcher.ts` should mock network calls.
- Coverage thresholds are enforced at 80%; new code in `src/` should include tests or the build will fail.

**Two coverage numbers, and they answer different questions.** `npm run test:coverage`
gates at 80% over a hand-listed `coverage.include` — a set of files that each have
tests behind them. That gate says nothing about the rest of `src/`, so
`npm run test:coverage:full` reports all of `src/` with no threshold, and that is
the number to quote when asked how much of the codebase is tested. It currently
reads about 63% statements, and the largest gap is Vue single-file components:
six are mounted by a test (`ChartCanvas`, `AddTradeForm`, `TradeForm`, `CashPanel`,
`SettingsModal`, `AlertsPanel`), so `MetricCards.vue`, `PositionsTable.vue` and
every view read 0%. Those are genuinely uncovered, not unmeasurable. `domain/` is
at ~99.4%. `scripts/config-integrity.test.ts` fails if the
include list names a file that does not exist — `cashBackfill.ts` sat there after
the file was deleted, and a pattern matching nothing is a valid pattern, so
nothing else noticed.

- **Always use the promisified helpers** `run()`, `get()`, `all()` from `db.ts` — never call the raw `sqlite` instance directly in routes (it bypasses the async contract the rest of the codebase expects).
- **Coverage collection is narrow by design** - `vitest.config.ts` `coverage.include` lists exactly the files that are genuinely test-covered: `apps/api/src/config/`, `apps/api/src/schema.ts`, `apps/api/src/routes/health.ts`, `apps/api/src/routes/portfolio.ts`, `apps/api/src/services/portfolioCalculator.ts` and `packages/shared/src/domain/`. Widen that list only _after_ adding tests - the gate is 80% on all four metrics, globally.
- **Store tests replace `openapi-fetch`, not `fetch`** - `apps/web/src/test/networkHarness.ts` is a `setupFiles` entry that mocks the module. The reason is mechanical: `openapi-fetch` constructs a `Request` _before_ calling `fetch`, and jsdom's `Request` rejects a relative URL, which `baseUrl: '/api'` always is. Stubbing `fetch` alone fails inside the client. The mock keeps the real contract (`{ data, error, response }`), so `request()`, the stores and all error handling are the real code; a test declares what the server answers with `stubNetwork([...])` and can flip `network.offline` for the no-response case.
- **`apps/api` imports `@portfolio-dashboard/shared`**, which compiles to `packages/shared/dist`. The root `build`, `typecheck` and `dev` scripts build it first, and the Docker image copies `packages/shared` into the runtime stage — running `tsc` inside `apps/api` on its own fails on the missing declarations.
- **Vitest reads the same source the app bundles.** `vitest.config.ts` aliases `@portfolio-dashboard/shared` to `packages/shared/src/index.ts`, so a test never needs `npm run build` first. `apps/api/tsconfig.json` lists `"types": ["node", "vitest/globals"]` so `vi` type-checks; the two `tsconfig.*.json` files that existed only for ts-jest are gone, and so are `jest`, `ts-jest` and `@types/jest`.
- **Two Vitest projects, not a path glob.** Vitest 4 removed `environmentMatchGlobs`, so the config declares a `node` project (API, shared, the legacy suites) and a `web` project (jsdom, plus the network harness as its `setupFiles`). The split matters: the harness replaces `openapi-fetch` and must not be loaded into the API's suites.
- **`static/js/__tests__` is ESM now.** Those two suites were the last CommonJS files, and under Vitest 5 a `require()` of a workspace package is externalised - the tests kept passing while their coverage landed on `packages/shared/dist` and `money.ts` read as untested. They import the shared package with `import` now; do the same in anything you add there, or its coverage lands on the build output without a word.
- **Frontend pages are Vue; `static/js` holds only styles and the two test suites.** No page scripts remain.
