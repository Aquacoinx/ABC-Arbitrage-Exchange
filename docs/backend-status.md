# ABC backend status

## Implemented in the isolated build branch

- Integer-only USDG and ABC atomic amount handling; no assumed token decimals.
- 300 bps creator-fee calculation for eligible ABC market trades.
- Creator-fee treasury receipt accounting, explicit reserve allocations, committed buyback reservations and release.
- Net USDG return and basis-point calculations after execution costs, with quote expiry.
- FIFO queue position, waiting-period enforcement, throughput-based wait estimates and queue summaries.
- PonsFamily market evidence gates for configured token/pool identity, freshness, quote expiry, minimum output, depth and price impact.
- Treasury-backed quote issuance: refuses unfunded requests and reserves USDG before issuing an expiring quote.
- Market statistics from supplied observations: price movement, liquidity, executable depth and volume.
- Completed-cycle performance: average net return, positive-cycle rate and settlement time.
- Settlement evidence validation and duplicate-trade guard.

## Not implemented yet

- Persistent database schema/migrations and transaction-safe locking.
- Wallet authentication, trader registration, queue API and admin authorization.
- PonsFamily/Robinhood Chain read-only adapters and authoritative on-chain receipt ingestion.
- Durable quote reservation expiry/release worker and idempotent settlement ledger.
- Independent end-to-end integration tests against provider fixtures.

Token address, pool address, decimals and launch-dependent identifiers remain unset until ABC is deployed. Market statistics require actual PonsFamily observations; no synthetic volume or price is treated as live evidence.

All functionality is pre-launch and simulation/read-only. No signing, broadcasting, transfers, payouts, buybacks or production deployment are enabled.
