# Architecture overview

The dashboard has caching, several internal modules, and **one** SQLite database. It is currently a **modular monolith with separate web and worker processes**, not a microservices architecture.

**High-level architecture**

```mermaid
flowchart LR
    Browser[Browser UI<br/>Vue 3 SPA - apps/web]

    subgraph Application[Portfolio Dashboard]
        direction LR

        subgraph Web[Web process - apps/api/src/web.ts]
            direction TB
            App[Express app<br/>createApp + route mounting]
            PortfolioRoutes[Portfolio routes<br/>trades, cash, interest, portfolio/valuation]
            AnalyticsRoutes[Analytics routes]
            AlertRoutes[Alert routes]
            App --> PortfolioRoutes
            App --> AnalyticsRoutes
            App --> AlertRoutes
        end

        subgraph Shared[Shared domain - packages/shared]
            direction TB
            Valuation[computeValuation<br/>invested cost, BRL conversion, per-position P/L]
            Calculator[portfolio calculator<br/>FIFO lots, portfolio value]
        end

        subgraph Worker[Worker process - apps/api/src/worker.ts]
            direction TB
            PriceJob[Price refresh job]
            HistoryJob[History snapshot job]
            BenchmarkJob[Benchmark rate job - CDI and T-bill]
        end
    end

    subgraph Storage[Shared mounted data directory]
        direction LR
        Portfolio[(portfolio.db)]
    end

    subgraph Providers[External providers]
        direction LR
        CoinGecko[CoinGecko]
        Yahoo[Yahoo Finance]
        Exchange[ExchangeRate API]
        BCB[Banco Central SGS]
        Ntfy[ntfy.sh]
    end

    Browser --> App

    PortfolioRoutes --> Portfolio
    PortfolioRoutes --> Valuation
    AnalyticsRoutes --> Portfolio

    Calculator --> Portfolio
    Calculator --> HistoryJob

    PriceJob --> Portfolio
    HistoryJob --> Portfolio
    BenchmarkJob --> Portfolio
    BenchmarkJob --> BCB
    BenchmarkJob --> Yahoo

    PriceJob --> CoinGecko
    PriceJob --> Yahoo
    PriceJob --> Exchange
    AlertRoutes -. webhook .-> HA
```

The web process creates the Express app in [apps/api/src/app.ts](../apps/api/src/app.ts), then starts from [apps/api/src/web.ts](../apps/api/src/web.ts). Scheduled work starts independently from [apps/api/src/worker.ts](../apps/api/src/worker.ts) and is organized under `apps/api/src/jobs/`. `apps/api/src/index.ts` remains a compatibility dispatcher for local `APP_ROLE` usage.

**Derived values have one implementation.** `packages/shared` holds the domain logic the API and the browser both call: `computeValuation` (invested cost, the BRL conversion, per-position P/L, the allocation split) and the FIFO lot calculator. `GET /api/portfolio/valuation` runs the valuation over what the database holds, so the dashboard renders numbers the server would have computed rather than a second copy of the same rules — and `historyManager` writes snapshots from the same calculator. The one deliberate exception is the simulator, whose prices are hypothetical and re-derive on every keystroke: it calls `computeValuation` locally rather than paying a request per slider frame.

The two processes share the same database file. This separates HTTP traffic from scheduled work, but it does not yet provide independent storage scaling: SQLite still serializes writes and both processes depend on the same mounted data volume.

## Database schema

```mermaid
erDiagram
    trades {
        text id PK
        text symbol
        text side
        real qty
        real price
        text time
    }

    price_ticks {
        text id PK
        text symbol
        real price
        integer ts
        text source
    }

    price_cache {
        text symbol PK
        real price
        integer ts
        text meta
    }

    asset_chart_cache {
        text symbol
        integer days
        text interval
        integer ts
        text data
    }

    portfolio_snapshots {
        text id PK
        integer ts
        real value
        real invested
        real profit
    }

    benchmark_rates {
        text series PK
        text date PK
        real rate
        integer fetched_at
    }

    trades ||--o{ portfolio_snapshots : "used to calculate"
    price_ticks ||--o{ price_cache : "latest projection"
    price_cache ||--o{ portfolio_snapshots : "current prices"
```

The complete portfolio schema is in [apps/api/src/schema.ts](../apps/api/src/schema.ts).

## What is cached?

### 1. `price_cache`

Stores the latest price for each asset:

```text
BTC  ->  price, timestamp
SPY  ->  price, timestamp
GLD  ->  price, timestamp
```

It is a persistent, database-backed cache. The system reads it quickly instead of calling external market APIs for every dashboard request.

The price fetcher refreshes prices approximately every **8 minutes**. Stock and currency prices use the 8-minute freshness interval. Crypto prices are fetched during each scheduled refresh.

### 2. `asset_chart_cache`

Stores complete chart data as JSON:

```text
(symbol, days, interval) -> { labels: [...], prices: [...] }
```

Its TTL is:

- Hourly charts: 15 minutes
- Daily charts: 60 minutes

This is effectively a cache-aside flow:

```mermaid
sequenceDiagram
    participant UI as Browser
    participant API as Asset Route
    participant Cache as asset_chart_cache
    participant Yahoo as Yahoo Finance

    UI->>API: Request asset history
    API->>Cache: Look up cached series

    alt Cache is fresh
        Cache-->>API: Return JSON chart data
    else Cache is missing or stale
        API->>Yahoo: Fetch historical prices
        Yahoo-->>API: Return price series
        API->>Cache: Store updated series
    end

    API-->>UI: Return chart data
```

### 3. In-memory HTTP response caches

The web process also caches the assembled JSON responses for expensive read
endpoints using the open-source `lru-cache` package:

| Endpoint         |        TTL | Purpose                                                                    |
| ---------------- | ---------: | -------------------------------------------------------------------------- |
| `/api/analytics` | 30 seconds | Avoids recalculating analytics inputs and derived fields for every request |

These caches are lazy: an expired entry is regenerated only when the endpoint
is requested. Concurrent requests for the same missing entry share one in-flight
calculation, so a burst does not trigger duplicate database work. Successful
`POST`, `PUT`, `PATCH`, and `DELETE` requests invalidate the response caches to
avoid serving known-stale state after a mutation.

The cache is process-local and bounded by an LRU limit. It is appropriate for
the current single web process, but separate web replicas would have separate
cache contents. When the web tier is scaled horizontally, the cache adapter can
be replaced with Redis without changing the route contracts.

OpenTelemetry exports all application metrics to the shared SigNoz collector for
querying and alerting — cache hits, misses and coalesced loads, plus HTTP request
counts and duration histograms. There is no scrape endpoint: SigNoz over OTLP is
the only metrics path.

### 4. What is not a cache?

Some tables are derived read models, but they are better described as materialized views or projections:

- `portfolio_snapshots`: precomputed portfolio value over time
- `benchmark_rates`: daily CDI and T-bill rates, re-fetchable from their sources

`analytics_snapshots` is legacy: analytics are now computed on request, and the table is kept only so older backups still import.

`price_ticks` is an append-only historical event log. It preserves every observed price rather than only the latest one.

## Are there different services?

There are **service modules**, but not independently deployed services.

| Module                | Responsibility                                              |
| --------------------- | ----------------------------------------------------------- |
| `priceFetcher`        | Fetches prices, updates caches, records price ticks         |
| `historyManager`      | Periodically creates portfolio history snapshots            |
| `portfolioCalculator` | Pure portfolio and FIFO calculations                        |
| `analyticsReport`     | Assembles the analytics report from shared domain functions |
| `benchmarkRates`      | Fetches and stores daily CDI and T-bill rates               |
| `ntfyService`         | Sends alert notifications over ntfy.sh                      |
| Route modules         | HTTP API endpoints                                          |

The route and domain modules run in the web process, while scheduled price, history, and analytics work runs in the worker process. They are still part of one deployable application and share the same database file, so a database or mounted-volume failure affects both roles.

In system-design terminology, the current design is approximately:

```text
One deployable application
├── Web process: routes and domain modules
├── Worker process: background schedulers
└── One shared SQLite database
```

The external systems are actual separate services:

- CoinGecko
- Yahoo Finance
- ExchangeRate API
- ntfy.sh

The most important design lesson is that the application separates **event data**, **cached current state**, and **precomputed read models**:

```text
Trades / price_ticks / cash ledger
        ↓
Derived state and caches
        ↓
Fast dashboard and analytics reads
```

That is a solid foundation for discussing event logs, materialized views, cache freshness, and bounded domains from a system-design perspective.

## Security boundary

**The API has no authentication layer, and that is deliberate.** There is no
session, cookie, token or credential check on any route, and `cors()` allows
every origin. The application is local-only, so isolation is provided by the
network boundary rather than by the app: a single-user dashboard on the
operator's own machine does not need an auth layer, and introducing one would
add a credential that the rest of this stack — no accounts, one SQLite file —
has nowhere to put.

The scope is what makes it safe, so it is worth stating exactly what the
boundary is:

```text
"Who can reach the port"  ──  the entire security boundary
```

That matters because two of the routes are powerful and open:
`GET /api/state/export` dumps every table that cannot be re-derived, and
`POST /api/state/import` replaces them all. Anyone who reaches the port can
read or destroy the data.

Three conditions end the exemption, and authentication must land **before** the
exposure rather than after it: the port being published beyond the local
network, a public domain or reverse proxy routing to it, or any endpoint
starting to accept a credential. Note also that CORS constrains browsers only —
`curl` ignores it — so an open CORS is never evidence that a port is safe to
publish. The reverse also applies: open CORS lets a page on any website try to call
the API from your own browser, so being local-only does not rule that out, and this
is recorded in [BUG-FINDINGS.md](BUG-FINDINGS.md). See "Authentication and exposure"
in [AGENTS.md](../AGENTS.md).

## Scalability learning path

This project follows the design sequence from _System Design Interview: An Insider's Guide_ by Alex Xu. Each step should produce a measurable result before introducing the next component.

### 1. Clarify requirements

Document the target workload before changing the architecture:

- Expected users and concurrent dashboard sessions
- Read/write ratio for portfolio APIs
- Price freshness requirement
- Acceptable analytics delay
- Availability and recovery targets

The current system favors freshness and simplicity over horizontal scalability. Scheduled price updates run every 8 minutes, benchmark rates every 12 hours, and history snapshots every 30 minutes.

### 2. Estimate capacity

Record a baseline for:

- Requests per second and p95 latency for `/api/health`, `/api/prices`, `/api/cash`, and `/api/analytics`
- Price ticks written per refresh and expected `price_ticks` growth
- Worker job duration and database write volume
- Cache hit rate for `price_cache` and `asset_chart_cache`

These measurements identify the real bottleneck instead of assuming that every component needs to scale.

### 3. Make the web tier stateless

The next deployment exercise is to run multiple web replicas behind a reverse proxy. The web process should not depend on in-memory user state. Browser `localStorage` remains client-local, while shared server state stays in the database or a future distributed cache.

### 4. Add asynchronous jobs

The worker currently relies on in-process `setInterval` calls. A durable job table or queue should represent:

```text
pending -> running -> completed
                  \-> failed -> retrying
```

This exercise introduces retries, idempotency, duplicate delivery, and worker crash recovery. Redis/BullMQ can replace the learning queue later, but it should not be the first step.

### 5. Introduce a shared cache

An in-process cache is sufficient for a single web process, but multiple replicas need a shared cache such as Redis. Candidate responses are `/api/prices`, `/api/analytics`, and the latest portfolio state. Define TTLs and stale-data behavior explicitly before adding the cache.

### 6. Move shared production data to PostgreSQL

SQLite is appropriate for local development and a single-node deployment. PostgreSQL becomes the next storage exercise when concurrent web replicas and workers create write contention. Migrate the portfolio database first and add indexes from query measurements.

### Current bottlenecks

| Area          | Current design                                                      | Scalability consequence                                                |
| ------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Web           | Multiple replicas are possible, but no proxy is configured          | Routing and health-based failover are still manual                     |
| Worker        | One process with in-process timers                                  | Jobs are lost or duplicated across restarts                            |
| Storage       | Shared SQLite files                                                 | Writes are serialized and storage is node-bound                        |
| Cache         | Database and browser caches                                         | No shared cache across web replicas                                    |
| Observability | OpenTelemetry metrics exported to SigNoz, logs, and health endpoint | No SLOs or alert rules for latency, queue depth, or cache behavior yet |

The most valuable next experiment is capacity measurement followed by a durable job queue. It makes the later decisions about Redis, PostgreSQL, and replicas evidence-based.
