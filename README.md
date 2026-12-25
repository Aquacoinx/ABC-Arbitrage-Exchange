# Arbitragecoin (ABC) — Arbitrage Exchange

Independent pre-launch project for Arbitragecoin on Robinhood Chain, using PonsFamily and the ABC/USDG market.

## Confirmed project requirements

- ABC is independent of NBD/NBB. No NBD/NBB contracts, balances, fees, routes, or treasury dependencies belong in this project.
- The project receives a 3% creator fee on eligible ABC trades.
- Creator-fee settlement asset: USDG.
- Project creator-fee receipts are the intended source of treasury funding.
- The arbitrage programme is separate from ordinary open-market trading.
- The intended participant return range is a target, not a promise or guarantee. Every opportunity must pass quote, cost, liquidity, and treasury checks.
- The token has not launched. Contract address, pool identity, token decimals, and live on-chain configuration remain unset.

## Pre-launch operating mode

This repository starts in **simulation / read-only mode**. No signing, broadcasting, swaps, buybacks, transfers, payouts, or production deployment are implemented or enabled. Unknown launch identifiers are explicit pending configuration, never guessed values.

## Initial implementation

The first code milestone establishes deterministic domain logic for fee accounting, treasury reserves, opportunity profitability, and trader queue transitions. Provider adapters and on-chain reconciliation are added only behind explicit interfaces and remain disabled until launch configuration and separate authorization exist.

## Development

- Runtime: Node.js 20+
- Language: TypeScript (strict)
- Tests: Node's built-in test runner via `tsx`

```sh
npm install
npm test
npm run typecheck
```

See [docs/architecture.md](docs/architecture.md) and [docs/safety.md](docs/safety.md).
