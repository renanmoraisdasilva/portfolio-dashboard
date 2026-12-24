# Bug Findings

Tested on 2026-12-23 against commit `4a3b843`. Every finding below was re-tested against the running app, through the real
form in headless Chromium or directly against the API, using throwaway databases seeded from
`fixtures/portfolio_data.json`.

## Summary

| Verdict                   | Count |
| ------------------------- | ----- |
| Real bugs, still open     | 10    |
| Needs a decision from you | 1     |
| Already fixed             | 20    |
| Follow-ups, not started   | 5     |
| Investigated, not a bug   | 8     |

**Priority** combines how much damage a bug does with how often it is likely to happen. A silent error that corrupts
records ranks above a larger error that is obvious and easy to undo.

- **Severity:** Critical (large false figures in your records), High (wrong records), Medium (misleading or loses
  work), Low (cosmetic, or affects only development).
- **Occurrence:** Always, Often, Occasional, Rare. These are my estimates from how the form is used, because I have no
  usage data from your real portfolio.

## Check this first: is the port reachable from outside?

The API has no authentication and allows requests from any origin. `docs/ARCHITECTURE-OVERVIEW.md:268` says this is
deliberate and only safe while the app is local-only, and that anyone who can reach the port can read or wipe all data.

Two things in the repo suggest it may not be local-only, and I cannot see your deployment to settle it:

- `AGENTS.md:525` describes the app as being on a "public host with open CORS".
- `docker-compose.yml:16` publishes `3002:3000`, which Docker binds to every network interface by default.

If that port is reachable from the internet, this outranks everything below. It also makes item 12 more serious.

## Open bugs, in priority order

Numbers are stable IDs, so they stay the same when a bug is fixed or a new one is added. The table order is the priority.

| #   | Bug                                                                            | Severity | Occurrence | Reachable from   |
| --- | ------------------------------------------------------------------------------ | -------- | ---------- | ---------------- |
| 18  | Past chart points ignore back-dated trades                                     | Medium   | Occasional | Form             |
| 8   | Simulation cards disagree with the Dashboard                                   | Low      | Always     | Simulation page  |
| 21  | Simulation allows cash sources the trade form refuses                          | Low      | Always     | Simulation page  |
| 9   | Projection pushes the candles out of view                                      | Low      | Always     | Value chart      |
| 10  | Percentages display as `+$5.02%`                                               | Low      | Always     | Both pages       |
| 12  | API accepts unknown symbols                                                    | Low      | Rare       | API only         |
| 14  | `npm run dev` alone shows `404` at `/` (docs now say to build first)           | Low      | Always     | Development only |
| 15  | `npm run dev` also runs the worker (docs now say so, with the way to avoid it) | Low      | Always     | Development only |
| 16  | `engines` allows Node 20; a dependency needs 22.15                             | Low      | Rare       | Install          |
| 17  | e2e suite fails when Google Fonts is unreachable                               | Low      | Occasional | Tests            |

### 18. Past chart points ignore back-dated trades

- **Where:** `POST /api/trades` only adds a new snapshot. `recomputeHistoryAt` (`historyManager.ts:66`) exists, but nothing
  calls it.
- **Test:** added a trade dated 2026-01-01. All 120 existing snapshots were unchanged, and one new point was added.
- **Impact:** the trade counts from today on the value chart instead of from its date, so the chart shows a jump on the
  day you entered it. Fixing bug 1 makes this reachable from the form. Current valuation and realized P/L are correct,
  because they replay the trades in date order.

### 21. Simulation allows cash sources the trade form refuses

**Deferred: to be addressed later.**

- **Where:** `setCashSource` in `apps/web/src/stores/simulation.ts` accepts either currency for any asset. The trade form
  uses `cashSourcesFor` in `packages/shared/src/domain/money.ts`, which limits non-crypto assets to their own currency.
- **Behaviour:** the simulator can buy BOVA11 with USD or IBIT with BRL. The same trades cannot be entered on the trade form.
- **Impact:** a scenario can include a trade that could never be recorded for real. No stored records are affected, because
  simulated trades stay in the scenario.
- **To decide:** whether a what-if tool should match the trade form, or keep the freedom on purpose.

## Follow-ups

Found in the overall review on 2026-12-23, and agreed as follow-ups. None of them has been started. The figures come from
scenarios with known answers, run on throwaway servers.

### FU-3. Restoring a backup skips the rules

`POST /api/state/import` returned `200` for a trade with the side `banana`, a negative quantity, a date of `garbage`, and a sale of
5 BTC with no holding. Every rule on trades, cash and alerts can be bypassed this way, including by a hand-edited or old backup.

- **Where:** `apps/api/src/routes/statePayload.ts`, which checks field types but not whether the records make sense.
- **To settle:** how to treat old backups that break the rules: refuse them, or restore them with a warning.

### FU-4. Rounding in money values

Amounts are stored as floating-point numbers, so 0.1 + 0.2 gave `0.30000000000000004`, and cash after spending it all was `2.8e-17`
rather than 0. No wrong figure was seen on screen, and the new rules have tolerances for this.

- **Likely shape of a fix:** round cash to cents when it is saved. Moving everything to whole cents would be a large rewrite, and
  is not worth it for now.

### FU-5. "Effect of cash" uses today's cash weight

The Cash tab estimates what holding cash added to or took from the period return as
cash weight × (cash return − invested-asset return). The weight is today's, applied to the whole period.

- **Where:** `cashEffect` in `packages/shared/src/domain/performance.ts`, called from `services/analyticsReport.ts`.
- **Impact:** if cash was 20% of the portfolio for most of the year and is 50% today, the effect is overstated. The page labels it
  an estimate.
- **Likely shape of a fix:** average the daily cash weight over the period, from the cash ledger and the daily snapshots.

### FU-6. No market benchmark

The analytics compare the portfolio only with cash (CDI and the T-bill). There is no answer to "would holding an index have done
better?".

- **Likely shape of a fix:** a third comparison line from an index already priced, such as SPY, BOVA11 or BTC, chosen on the page.
  Prices are in `price_ticks`, so no new source is needed.

### FU-7. Days are split at midnight UTC

Daily closes, and so every daily return, group snapshots by UTC day (`toDailyCloses`). In São Paulo, 21:00 onwards falls on the
next UTC day.

- **Impact:** small: a late-evening change is counted on the next day. Period totals are unaffected.
- **Likely shape of a fix:** group by the `America/Sao_Paulo` calendar day.

## Other review findings, not yet scheduled

Recorded so they are not lost. No decision has been made on these.

- **Any website may be able to read or wipe the data.** The server allows every origin: from a fake origin, the export was readable
  and the import returned `200`. Being local-only does not stop this, because your own browser is inside that boundary, though
  browser protections may. The frontend is served from the same address, so removing `cors()` looks safe, but that is untested.
- **Backups depend on remembering to click.** Nothing in the repo schedules one, and the data sits in one folder on one server.
  `price_ticks` is not exported, so restoring onto a new server loses price history, candlestick charts, and the historical rates
  back-dated BRL trades use.
- **The same sale can show two profits.** For a sale against a trade with no price, valuation reported $150 and the trade list $50,
  because `routes/portfolio.ts` does not pass the fallback prices the others do.
- **Simplification:** merge the trade logic in `simulation.ts` and `useTradeForm.ts`, remove the bond handling (no asset is a bond),
  remove `getPrices` and the read-only `PUT /api/cash`, and stop fetching prices on a write that then skips its snapshot.
- **Analytics housekeeping** (from the analytics redesign): the README screenshot and demo GIF still show the old Analytics page
  (`scripts/build-demo-gif.mjs` regenerates them); the legacy `analytics_snapshots` table can be dropped once backups that carry
  it no longer need to import; and self-hosting the Inter font would fix bug 17 and remove an external request from every page.
- **Housekeeping:** the `overrides` in `apps/api/package.json` do nothing, an error message names a `migrate:backfill-prices` command
  that does not exist, and `IMPROVEMENT-PLAN.md` is long enough to be hard to keep current.

Checked in the same review and found sound: simultaneous trades (only one of 5 buys, and one of 4 sells, succeeded against funds for
one), and the database safety settings.

## Decisions made

- **A buy may not exceed available cash** (decided 2026-12-23). Checked against the balance on the trade's date, so a
  back-dated buy needs the cash to have been recorded by then. See "Buying with cash you did not have" below.

- **Crypto can be bought and sold from either balance** (decided 2026-12-23). BTC, ETH and SOL can use USD or BRL. Other
  assets use their own currency, and the other option is disabled. The Simulation page's cash source is not locked.
- **The last two of quantity, price and total are the truth** (decided 2026-12-23), on both the trade form and the
  simulator. The third is calculated, and the slider follows the quantity.
- **The BRL total shown is what gets deducted** (decided 2026-12-23). It does not depend on a rate at the server, so a total
  you type is exact. Crypto keeps its USD price and cost basis.
- **A sale at $0 is allowed, with a warning** (decided 2026-12-23). It records a worthless position being written off, and is rare
  enough that the trade form asks first. A buy at $0 stays refused.
- **A held asset is never valued at zero** (decided 2026-12-23). See "Missing prices" below.
- **Margin trades are not used** (decided 2026-12-23), so the cash rule needs no exception for them.
- **USD and BRL are both reporting currencies** (decided 2026-12-24), switchable on the dashboard cards and the analytics. What
  matters is the dollar amount, so US$ is the default. This answers the former "Open question: USD or BRL?".
- **Currency is one figure, not part of every trade** (decided 2026-12-24). An asset's result is in its own currency; everything
  the BRL/USD rate did is the "Currency effect". Buying BOVA11 with reais is not a currency event; money changing currency
  (buying BTC with reais, converting cash) is. See "Currency moves (was FU-1)" below.
- **Interest is recorded twice, on purpose** (decided 2026-12-24): in the Interest tab, and inside the month's cash entry, which
  may also contain savings or spending. A deposit is therefore cash minus recorded interest. This settles FU-2.

## Decisions for you

| Question                                                      | Current behaviour                                                                                                                                                       | Suggestion                                                                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Re-date interest in databases restored before the bug 22 fix? | Months from one restore all share that restore's `created_at`, so the analytics put their interest on that day                                                          | Restore an older backup if you have one; otherwise re-date each such month to its month end with a one-off script |
| What should happen to trades with a `null` price?             | Import still accepts them (`statePayload.ts:74`). They take the current market price as cost, so P/L stays 0 and invested drifts with the market. They deducted no cash | Keep accepting old backups, and repair existing rows by hand. The query is below                                  |

To find these in your data, along with oversold sales and negative cash, run `npm run audit:data` on a copy of the database.
See "Auditing your data" in `docs/GETTING-STARTED.md`.

## Already fixed

| Finding                                                        | Fix                                                                                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Typed price wiped during load, trade saved at wrong price      | `4a3b843`. Regression tests fail without the fix                                                                        |
| Buy with no price stored as `null` with $0 cash                | `4a3b843`. The server now returns `400`, confirmed in this test run                                                     |
| Trade date ignored, so every trade was recorded as today       | Fixed on this branch. See below                                                                                         |
| Could sell more than held, creating cash (was bug 2)           | Fixed on this branch. See below                                                                                         |
| Negative quantity and negative sale price accepted (was bug 3) | Fixed on this branch. See below                                                                                         |
| Could buy with cash you did not have                           | Fixed on this branch. See below                                                                                         |
| Top cards and positions stale after a trade (was bug 4)        | Fixed on this branch. Cash writes, trade deletes and restores reload them too                                           |
| Successful trades showed a red error message (was bug 7)       | Fixed on this branch                                                                                                    |
| BRL assets defaulted to USD and were refused (was bug 5)       | Fixed on this branch. See below                                                                                         |
| Total field wiped during page load (was bug 11)                | Fixed on this branch. It now saves as you type                                                                          |
| Simulation price overwritten during page load (was bug 13)     | Fixed on this branch                                                                                                    |
| Deleting a buy could strand a later sale (was bug 19)          | Fixed on this branch. See below                                                                                         |
| Deleting a deposit could leave cash negative (was bug 20)      | Fixed on this branch. See below                                                                                         |
| A missing price showed as a 100% loss (was bug 6)              | Fixed on this branch. See below                                                                                         |
| "Adding a trade" e2e test passed only through timing           | `4a3b843`. Passes with tracing off, and a new test no longer depends on timing                                          |
| A restore dated all interest to the restore (was bug 22)       | Fixed on `feat/analytics-redesign`. See below                                                                           |
| Figures hid currency moves (was FU-1)                          | Fixed on `feat/analytics-redesign`. See below                                                                           |
| Realized gains on BRL sales drifted with the rate (was bug 23) | Fixed on `feat/analytics-redesign`, as part of FU-1                                                                     |
| Interest was easy to record wrongly (was FU-2)                 | Settled by a recorded convention. See "Decisions made"                                                                  |
| OpenTelemetry logs silently dropped                            | `78d99f2`. Introduced by my upgrade and caught before committing. Logs reach a local collector from both web and worker |

### Trade date (was bug 1)

The date you pick is now used for the trade and its cash entry. Related behaviour:

- A past date keeps the current time of day, so trades entered for the same day stay in entry order.
- A future date is refused with a message, and the form keeps what you typed. The server itself still accepts one.
- The field only applies if you changed it. A page left open overnight uses the current day, not yesterday's default.
- The default date is now the local day. It used the UTC day, which in Brazil is already tomorrow by 21:00.

**Existing records are not repaired.** Every trade entered before this fix has its entry date, not the date you picked,
and those dates cannot be recovered from the app. Compare them against your broker records.

The date affects real figures, because sales use FIFO lots. In the seed data, a 0.15 ETH buy at $1 moved realized P/L from
$1,730.18 to $2,102.03 when dated before every other ETH trade, and left it unchanged when dated today.

### Impossible trades (were bugs 2 and 3)

- **Sales** are checked against what was held on the trade's date, so a sale dated before its purchase is refused. So is a
  back-dated sale that would leave a later sale uncovered. Refusals return `409`.
- **Quantity** must be a positive number, and a **sale price** cannot be negative. A sale at exactly $0 is still allowed.
- **Max** now sells the exact holding. It rounded to 4 decimals, which could exceed what you hold.
- **A refused trade keeps the form**, whether the form or the server refused it.

**Existing records are not repaired.** An oversold trade already in your database stays there, and the new check ignores it
for later sales so that it cannot block them. `npm run audit:data` lists oversold and negative rows.

### Buying with cash you did not have

A buy is refused with `409` if it costs more than the cash in that currency on the trade's date, and the message states the
cost and the amount available. It also cannot spend what a later buy still needs. Spending a balance exactly is allowed.

- A deposit dated the same day as the buy counts, whatever hour the buy was entered. One dated the next day does not.
- **Max** on a buy now rounds down, because rounding up could cost more than the cash available.
- USD and BRL are separate. Selling first, then spending the proceeds, works.

**Opening balances need a real date.** `seed.ts` and `migration.ts` date an opening balance when it is imported, so a buy
dated before that sees no cash and is refused. Add it again with the correct date first, then delete the old entry, because deleting first is refused once the money has been spent. Existing trades
are not re-checked.

### Cash source and the three trade fields

- **Cash source** follows the asset: BRL assets use BRL, other non-crypto assets use USD, and crypto can use either. The form
  and server share one rule (`cashSourcesFor` in `money.ts`).
- **BRL crypto trades** send the exact BRL amount. An API request without one falls back to the BRL/USD rate on the trade's
  date, and is refused if there is no rate. When you enter quantity and price, the BRL total uses today's rate, so type the
  total you paid on a back-dated trade.
- **Calculated quantities** keep 8 decimals, and calculated prices keep theirs, so a typed total still holds.
- **With only one field entered**, a total buys at the quoted price, and a quantity or price gives a total.
- **Moving the slider** counts as entering a quantity at the current price.

### Deleting and withdrawing (were bugs 19 and 20)

Each of these returns `409`, with a message saying what to do instead:

- Deleting a buy that a later sale needs. Delete the sale first.
- Deleting a sale whose proceeds were spent.
- Deleting a deposit that later spending relies on, or withdrawing more than the balance on that date.
- Deleting a cash entry that belongs to a trade. Delete the trade instead. This used to refund a buy's cost while keeping the
  position.

A refused trade now stays in the list with a message. It used to be removed from the page without one.

Only a change for the worse is refused, so records that are already wrong can still be cleaned up. `POST /api/state/import`
is still not checked, so a restore can load an inconsistent history.

### Missing prices (was bug 6)

A held asset is valued with the best price known, from `resolvePrices` in `apps/api/src/services/resolvedPrices.ts`:

1. The current quote.
2. The last recorded price.
3. The last trade's price.
4. What was paid for it, done in the valuation itself, so no caller can produce a false loss.

Values from steps 2 to 4 are marked `≈`, and a banner names them. Only a position with nothing at all to go on, such as an old
trade with no price and no other data, shows `—`, and it is left out of the charts.

- **Real quotes only, for anything recorded.** History snapshots and alerts still read real quotes, so an estimate cannot be
  saved or acted on as fact. A zero or negative quote from a provider is no longer stored.
- **BRL/USD rate.** It falls back the same way, then to the most recent snapshot's rate.
- **Closed positions.** Rounding no longer leaves a fully sold position open with a tiny quantity.

**Known limit:** a database with no BRL/USD rate ever recorded, and no snapshots, still counts BRL 1:1 in USD totals. This can
only happen on a brand-new database, and a banner says so, because there is no rate to use and inventing one would be worse.

### Found while adding tests for backups and cash

- **Cash entries misread Brazilian amounts.** `10.000` was recorded as R$10, and `1.000,50` as about R$1. `parseMoney` now reads
  a number as its currency writes it, and treats a lone separator as a decimal point unless it groups exactly three digits, so
  `1000.50` in BRL is no longer 100050. **Existing entries are not repaired**, so check any BRL entries typed with separators.
- **A failed export silently downloaded a partial backup**, with no cash entries, alerts or scenarios, and no warning. It now
  warns that the file cannot be relied on to restore.
- **A successful restore showed as a red error.** It now reports success, and a failed page refresh afterwards no longer reads
  as a failed restore.
- **A cash entry with a text date was accepted.** It now returns `400`.

A real-database round trip confirmed that exporting and restoring keeps every table, row and column, and that a failure part-way
through a restore changes nothing.

### Found while adding tests for alerts

- **Dismissing did not stick.** A dismissed alert fired again, with a notification, on the next 8-minute cycle while the price
  was still past the line. It now stays quiet until the price recovers, and can then fire again.
- **One failure stopped the rest.** An error on one alert skipped every other alert that cycle.
- **A failed notification was lost.** The alert was marked as fired, so it never tried again. It now retries each cycle while
  the alert is still firing. The list of retries is held in memory, so a worker restart forgets it.
- **Notifications always said dollars**, even for BRL assets.
- **Nonsense alerts were accepted.** A negative threshold fired on almost any price, a symbol with no prices never fired, and
  updates were not checked at all. These now return `400`. Alerts already saved are not re-checked.
- **A failed dismiss looked as if nothing happened**, and the form hid the server's reason for refusing an alert.

### Found while adding tests for prices and snapshots

- **A price in the wrong currency could be stored.** The fallback tickers include São Paulo listings priced in reais, such as
  `GLD11.SA`, and IBIT's first choice was `IBIT.SA`, though IBIT is a USD asset. IBIT now asks for its US listing first, and a reply in
  the wrong currency is rejected, using the currency Yahoo states. **This may already have affected your data**: compare IBIT's stored price with
  its real USD price, and look for jumps in its history. Whether it happened depends on what Yahoo returned, which could not be
  checked from the test environment.
- **A snapshot with no BRL/USD rate saved reais as dollars**, permanently in the history. It now refuses while there is BRL to
  convert. A snapshot with nothing in BRL saves no rate.
- **A failed chart refresh blanked the chart** even with older data cached. It now shows the older data.
- **An empty reply from Yahoo was cached** as if valid, blanking the chart until it expired. It now tries the next ticker.
- **Crypto prices were fetched on every refresh**, ignoring the minimum interval the other providers follow.
- **A failed price refresh at startup stopped the worker.** It now logs it and starts the schedules, like the other jobs.

**Known limit:** the check cannot catch a fallback ticker in the right currency that is a different asset. `BTC`'s list ends with
the ticker `BTC`, which on Yahoo may not be bitcoin itself. That list is only used for chart history, not for the prices stored.

### Interest dates on restore (was bug 22)

`created_at` is when a month of interest entered the books. The analytics date interest by it, and `recomputeHistoryAt`
counts only interest recorded by a given time. The export left it out and the restore stamped every month with the time
of the restore, so after a restore every period showed the wrong interest, net deposits and money-weighted return.

- **Now:** the export carries `created_at` and the restore keeps it. A backup without it (older exports, the fixture) dates
  each month at its month end, which is when it was earned, and a month still in progress at the restore time, never later.
  The import refuses a `created_at` that is not a positive timestamp.
- **Tested:** the backup round trip now compares `created_at` too. On the fixture, interest went from all $1,699 on the seed
  day to $223 in the last month, $633 in three months and $784 since the history began.
- **Not repaired:** a database that was already restored before this fix still carries the restore time, and exporting it
  copies that time into the new backup. Restoring an **older** backup (one without `created_at`) re-dates the months
  correctly. Re-dating rows in place is possible, since every month from one restore shares a single time, but it changes
  stored records, so it is left as a decision.

### Currency moves (was FU-1)

Everything used to be converted at today's BRL/USD rate, the past included, so a fall of the real showed as no loss: R$1,000
deposited at 0.20 read as a $100 deposit and $0 P/L once the rate was 0.10. The analytics inherited it: R$1,000 of cash with the
real 20% weaker read as 0% in US$ and +25% in R$, where the truth is −20% and 0%.

- **Rates on every record:** each trade, cash entry and interest month stores the rate of its day (`fx_rate`, US$ per R$) and
  where it came from (`fx_source`). The source is Banco Central's official PTAX, fetched with the CDI and T-bill benchmarks;
  without it, a recorded quote, a snapshot, the nearest known rate or today's, and the record says which. A cross-currency trade
  keeps the rate it actually settled at (`entered`), which is never replaced; weaker sources are upgraded when PTAX arrives.
- **Four cards:** current value = net deposits + market P/L + currency effect, in US$ or R$ (`computeMoneySummary`). Net deposits
  keep the rate of their day; market P/L is each asset in its own currency (open positions at today's rate, sales at the sale
  date's, interest at its month end); the currency effect is money held in the other currency at today's rate instead of the
  rate it arrived at. It is computed directly and checked against the other three: anything that does not reconcile is shown.
- **One reading of the records:** `readLedgerFlows` decides what a deposit is for the cards, the analytics and the history writer.
  A trade with no cash entry counts as funded from outside; recorded interest is assumed to be inside a cash entry.
- **History:** snapshots store `i` = net deposits and `p` = total P/L (`v − i`, currency included); `v` is unchanged. Older
  snapshots are rewritten by `npm run history:rebase` (dry run by default; `--apply` copies the database file first).
- **Tested:** the approved mockup's example portfolio reproduces its figures exactly in both currencies, with nothing
  unreconciled; the R$1,000-cash case gives −20% / 0% through the real valuation.
- **Not covered:** the simulator keeps its own what-if figures at today's rate. Deposits cannot yet be given a rate by hand (a
  trade can, through the amount actually paid).

## Investigated, not a bug

| Finding                                     | Result                                                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The 60-second refresh wipes typed prices    | Disproved. The refresh fired and the typed value survived                                                  |
| Bad snapshots saved when quotes are missing | Disproved. `requirePrices: true` (`historyManager.ts:46`) blocks it, and no row was added in 280 seconds   |
| Dashboard never reaches network idle        | Sandbox only. `/api/asset/*/history` waits about 10.5 seconds per symbol because Yahoo is unreachable here |
| Asset Charts are empty                      | No price history in the test data. With data, candles render correctly on `lightweight-charts` 5           |
| Projection line may not draw                | My test was wrong, because the line only draws on the Value metric. It draws correctly                     |
| `BRL per USD` is blank on Simulation        | Only when there are no quotes. With quotes it shows `R$ 5,26`                                              |
| `$0.00 invested` on Simulation              | Not a separate bug. Explained by item 8                                                                    |
| Lockfile pins missing from the registry     | Missing from this sandbox's mirror, which may not match public npm. Already replaced, and `npm ci` passes  |

## Limits of this testing

- Prices and price history were synthetic, and the sandbox cannot reach Yahoo or CoinGecko, so live price behaviour was
  not exercised.
- Your real database was not examined, so I cannot say whether any of these bugs have already affected your records.
- Occurrence ratings are estimates, not measurements.
- Docker builds and `npm audit` could not be run here.
- No bug in the "open" list has been fixed. This document only records them.
