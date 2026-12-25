# ABC backend status

## Implemented in the isolated build branch

- Integer-only USDG and ABC atomic amount handling; no assumed token decimals.
- 300 bps creator-fee calculation for eligible ABC market trades.
- Creator-fee treasury receipt accounting, explicit reserve allocations, committed buyback reservations and release.
- Net USDG return and basis-point calculations after execution costs, with quote expiry.
- FIFO queue position, waiting-period enforcement, throughput-based wait estimates and queue summaries.
- Rolling 24-hour per-wallet USDG cap: the pure domain model validates the configurable atomic-unit limit, and a persistent PostgreSQL transaction protocol now locks the trader row under READ COMMITTED isolation, checks quote history, inserts the quote and reserves treasury funds atomically. A partial index supports the rolling-window lookup.
- Persistent quote accounting counts unexpired ISSUED quotes and all ACCEPTED/SETTLED quotes; expired, cancelled and expired-status quotes no longer consume the rolling allowance.
- PonsFamily market evidence gates for configured token/pool identity, freshness, quote expiry, minimum output, depth and price impact.
- Treasury-backed quote issuance: refuses unfunded requests and reserves USDG before issuing an expiring quote.
- Market statistics from supplied observations: price movement, liquidity, executable depth and volume.
- Completed-cycle performance: average net return, positive-cycle rate and settlement time.
- Settlement evidence validation and duplicate-trade guard.

## Not implemented yet

- HTTP/API route, authentication and deployment wiring for quote issuance. The application-level `issuePersistentQuote` service now performs the persistent PostgreSQL transaction; `src/domain/quote.ts` remains a pure in-memory calculation model and is not the persistence boundary.
- Wallet authentication, trader registration, queue API and admin authorization.
- PonsFamily/Robinhood Chain read-only adapters and authoritative on-chain receipt ingestion.
- Durable quote reservation expiry/release worker and idempotent settlement ledger.
- Independent end-to-end integration tests against provider fixtures.

The persistent wallet-cap SQL uses a required positive USDG atomic-unit limit supplied by its caller; the CI race test uses a synthetic 100-unit limit only. The production $100-equivalent value must be populated from verified USDG token metadata/configuration before use; no token decimals are assumed or guessed. The PostgreSQL concurrency test proves two simultaneous 60-unit quote attempts against a 100-unit cap produce exactly one quote, and that quote insertion and treasury reservation commit together. Token address, pool address, decimals and launch-dependent identifiers remain unset until ABC is deployed. Market statistics require actual PonsFamily observations; no synthetic volume or price is treated as live evidence.

The schema and transaction tests remain isolated on the build branch; no migration has been applied to Supabase. The application service requires an injected PostgreSQL pool and is not exposed through an HTTP route or connected to a deployed runtime. All functionality is pre-launch and simulation/read-only. No signing, broadcasting, transfers, payouts, buybacks or production deployment are enabled.
