# ABC backend status

## Implemented in the isolated build branch

- Integer-only USDG and ABC atomic amount handling; no assumed token decimals.
- 300 bps creator-fee calculation for eligible ABC market trades.
- Creator-fee treasury receipt accounting, explicit reserve allocations, committed buyback reservations and release.
- Net USDG return and basis-point calculations after execution costs, with quote expiry.
- FIFO queue position, waiting-period enforcement, throughput-based wait estimates and queue summaries.
- Persistent queue lifecycle: idempotent enqueue, one active entry per trader, FIFO transition into WAITING, timed promotion to ANALYSIS, and safe pre-quote cancellation.
- Bounded, idempotent quote-expiry worker: releases expired USDG reservations, reconciles treasury balances/ledger, and returns the queue entry to ANALYSIS in one transaction.
- Read-only treasury reconciliation across verified fee receipts, ledger account totals, active/consumed reservations and quote/reservation states; discrepancies are reported, never auto-repaired.
- Rolling 24-hour per-wallet USDG cap: the pure domain model validates the configurable atomic-unit limit, and a persistent PostgreSQL transaction protocol locks the trader row under READ COMMITTED isolation, checks quote history, inserts the quote and reserves treasury funds atomically.
- Persistent quote accounting counts unexpired ISSUED quotes and all ACCEPTED/SETTLED quotes; expired, cancelled and expired-status quotes no longer consume the rolling allowance.
- PonsFamily market evidence gates for configured token/pool identity, freshness, quote expiry, minimum output, depth and price impact.
- Provider-independent, read-only Pons market boundary: requires explicit chain, protocol version, pool type, ABC token, pool, USDG quote asset and both token decimals; verifies returned identity and exact requested USDG size before accepting market evidence. Missing configuration/provider/evidence fails closed.
- Treasury-backed quote issuance: refuses unfunded requests and reserves USDG before issuing an expiring quote.
- Market statistics from supplied observations: price movement, liquidity, executable depth and volume.
- Completed-cycle performance: average net return, positive-cycle rate and settlement time.
- Settlement evidence validation and duplicate-trade guard.

## Not implemented yet

- Concrete PonsFamily/Robinhood RPC reader and protocol-specific ABI/quote simulation. Official provider-generation and USDG-pool details remain unverified; no factory, router, ABI, pool type or quote asset has been guessed.
- HTTP/API route, authentication and deployment wiring for quote issuance. The application-level `issuePersistentQuote` service performs the persistent PostgreSQL transaction but is not exposed through an HTTP route.
- Wallet authentication, trader registration, queue API and admin authorization.
- Authoritative on-chain creator-fee receipt ingestion.
- Idempotent settlement ledger and finalized on-chain settlement verification.
- Independent end-to-end integration tests against provider fixtures.

The persistent wallet-cap SQL uses a required positive USDG atomic-unit limit supplied by its caller; the CI race test uses a synthetic 100-unit limit only. The production $100-equivalent value must be populated from verified USDG token metadata/configuration before use; no token decimals are assumed or guessed. Token address, pool address, decimals and launch-dependent identifiers remain unset until ABC is deployed. Market statistics require actual PonsFamily observations; no synthetic volume or price is treated as live evidence.

The quote-expiry worker is implemented as a callable bounded batch but no external scheduler is configured. The schema and transaction tests remain isolated on the build branch; no migration has been applied to Supabase. The application service requires an injected PostgreSQL pool and is not exposed through an HTTP route or connected to a deployed runtime. All functionality is pre-launch and simulation/read-only. No signing, broadcasting, transfers, payouts, buybacks or production deployment are enabled.
