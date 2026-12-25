# Backend implementation status

## Implemented as deterministic domain logic

- Verified USDG creator-fee receipt validation (300 bps, ABC project recipient).
- Treasury receipt accounting, reserve allocation, and buyback commitment caps.
- Net-return calculation after execution costs and quote expiry.
- PonsFamily market evidence validation: configured identity, freshness, exact-size quote fields, price impact, and depth.
- Treasury-backed buyback risk assessment and minimum safety reserve.
- Trader queue state transitions.
- Settlement evidence validation and duplicate-settlement guard.

## Still pending

- Persistent database schema and migrations.
- Authenticated trader and administrator APIs.
- PonsFamily and Robinhood Chain read-only adapters.
- On-chain fee receipt ingestion and reconciliation.
- Quote source integration and live pool mechanics.
- Durable idempotency/locking for concurrent queue and settlement workers.
- Operational monitoring and independent review.

All pending integration work remains pre-launch and read-only. There is no signing, broadcasting, or financial execution path.


## Verification note

The market, risk, and settlement additions are on main. Their CI run must pass before these modules are considered verified.
