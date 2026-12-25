# Architecture (pre-launch)

## Domain boundaries

ABC is a standalone project. The code has no NBD/NBB dependency and must not import, query, or reconcile NBD/NBB contracts, wallets, fees, pools, or ledgers.

## Core modules

- `config/project.ts`: confirmed project identity, 300 bps creator fee, USDG settlement, and launch-pending identifiers.
- `domain/fees.ts`: accepts only verified USDG fee receipts for the ABC project. It never manufactures revenue from estimated volume.
- `domain/treasury.ts`: separates verified receipts from reserve allocations and buyback commitments. All values are integer atomic units.
- `domain/profitability.ts`: evaluates net return after execution costs and quote expiry against the 200–500 bps target band.
- `domain/queue.ts`: explicit trader state machine; no state transition executes a transaction.

## Planned integration seams

PonsFamily event ingestion, Robinhood Chain read-only RPC, ABC/USDG quote and depth adapters, wallet ownership verification, and settlement reconciliation will implement narrow interfaces in later milestones. Until launch, token address, pool address, decimals, and provider identifiers remain unset.

No adapter may enable signing or broadcasting as a side effect.
