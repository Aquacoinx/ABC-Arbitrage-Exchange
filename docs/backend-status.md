# ABC backend status

## Implemented in the isolated build branch

- Integer-only USDG and ABC atomic amount handling; no assumed token decimals.
- 300 bps creator-fee calculation for eligible ABC market trades.
- Creator-fee treasury receipt accounting, explicit reserve allocations, committed buyback reservations and release.
- Net USDG return and basis-point calculations after execution costs, with quote expiry.
- FIFO queue position, waiting-period enforcement, throughput-based wait estimates and queue summaries.
- Rolling 24-hour per-wallet USDG purchase cap enforced during quote issuance, using a required configurable positive USDG atomic-unit limit; no token decimals are assumed.
- Wallet allowance reservations are retained for reserved and completed trades and released only for explicitly cancelled pre-execution reservations.
- PonsFamily market evidence gates for configured token/pool identity, freshness, quote expiry, minimum output, depth and price impact.
- Treasury-backed quote issuance: refuses unfunded requests and reserves USDG before issuing an expiring quote.
- Market statistics from supplied observations: price movement, liquidity, executable depth and volume.
- Completed-cycle performance: average net return, positive-cycle rate and settlement time.
- Settlement evidence validation and duplicate-trade guard.

## Not implemented yet

- Persistent database schema/migrations and transaction-safe locking for wallet-usage reservations; current wallet-limit history is an in-memory domain input/output and must be persisted atomically before production use.
- Wallet authentication, trader registration, queue API and admin authorization.
- PonsFamily/Robinhood Chain read-only adapters and authoritative on-chain receipt ingestion.
- Durable quote reservation expiry/release worker and idempotent settlement ledger.
- Independent end-to-end integration tests against provider fixtures.

The configured wallet limit is expressed directly in USDG atomic units. Its value must be populated from verified USDG token metadata/configuration before use; the code deliberately does not assume token decimals or convert $100 into atomic units. Token address, pool address, decimals and launch-dependent identifiers remain unset until ABC is deployed. Market statistics require actual PonsFamily observations; no synthetic volume or price is treated as live evidence.

All functionality is pre-launch and simulation/read-only. No signing, broadcasting, transfers, payouts, buybacks or production deployment are enabled.
