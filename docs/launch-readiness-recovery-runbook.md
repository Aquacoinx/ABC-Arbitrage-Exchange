# ABC Launch-Readiness and Recovery Runbook

**Scope:** ABC/USDG participant programme on Robinhood Chain (chain ID 4663). The owner has approved a controlled production portal release. This runbook does not authorize signing, broadcasting, payouts, buybacks, or movement of funds.

## 1. Current operating posture

- The integration candidate has passed a read-only chain check for chain ID 4663, ABC/USDG token identity and decimals, Pons v4 pool/hook identity, pool state and quote simulation. Repeat these checks at the production release block; prior CI evidence is not permanent proof.
- Participant and treasury workflows remain simulation/read-only. No transaction may be signed or broadcast.
- The project's creator-fee share is 3% of eligible ABC trades, paid to the project in USDG. Verify the actual receipt and documented rounding before crediting the treasury.
- Creator-fee income, buyback availability, committed buybacks, and buyback spend are separate accounting balances. A buyback is an expense/treasury use, not creator-fee income or independent arbitrage profit.
- The Robinhood Chain development wallet has been designated as both deployer and central treasury wallet. That designation is not permission to use its keys or move funds.

## 2. Pre-launch gates

Do not enable any participant offer until every applicable gate below has evidence and an authorized reviewer has accepted it.

### Identity and participant access
- Supabase Auth validates every session server-side.
- The authenticated Supabase user ID maps to exactly one active trader record; browser-supplied trader IDs and wallet addresses are never used as identity.
- Account A cannot read, modify, queue, quote, or settle Account B's records.
- Signup creates or links the participant record safely and idempotently. Sign-in does not create a second trader record.
- Suspended/closed accounts are denied participant operations.
- Responses disclose only the signed-in participant's queue status, position/progress, estimated waiting time, estimated profit, and whether an opportunity is available. No treasury balances, fee receipts, wallet limits, internal checks, or other participants' details are exposed.

### Administrative controls and audit evidence
- The creator-fee scan is restricted to the configured cron bearer secret or the exact authenticated central-treasury wallet identity. The cron credential cannot request claim recording or treasury status.
- Claim recording and treasury status require the exact authenticated central-treasury wallet identity. Claim recording verifies an already-finalized transaction; it does not sign or broadcast a claim.
- Authenticated scan, status, and claim-recording actions write append-only audit events for requested, succeeded, and failed outcomes; verified non-central participant identities receive denied-action events. Unauthenticated requests are not persisted to this table to prevent audit-log amplification and remain visible through platform request logs. Events contain action, actor class, verified wallet when applicable, request correlation ID, and bounded non-secret metadata. Credentials and bearer tokens must never be logged.
- Audit events are stored in `abc_private.admin_audit_events`; browser-facing roles have no schema/table access. The table is append-only and must reject update, delete, and truncate operations. Review it through a trusted database administrator connection.
- Keep the cron secret in Vercel's encrypted environment configuration, rotate it if exposed, and never place it in source, browser code, CI output, or participant responses.

### Accounting and treasury
- Each eligible creator-fee receipt is tied to chain ID, transaction hash, log index, recipient, block, and finality evidence.
- Receipt uniqueness prevents duplicate recognition. Only a newly inserted, finalized, eligible receipt may credit treasury.
- Reconcile the 3% fee calculation against the actual USDG receipt using the launchpad's authoritative rounding rule. Do not invent a rounding rule.
- The treasury audit must reconcile creator-fee receipts, ledger journals, available USDG, committed USDG, and spent USDG.
- Every quote reserves its full promised USDG buyback before the participant commits capital.
- Expired/cancelled offers release their reservation exactly once. Settled offers consume the reservation exactly once.
- Do not count committed funds as available. Do not count buyback spend as creator-fee income.
- The rolling 24-hour participant cap must use verified USDG decimals and atomic-unit conversion; do not enable it with guessed decimals.

### Queue, quote, and risk controls
- Queue waiting periods remain within the configured 1–24 hour range.
- Queue ordering, idempotency, cancellation, promotion, and throughput estimates are tested against PostgreSQL.
- An offer is created only from trusted server-side market/analysis evidence; never accept purchase cost, buyback amount, profit, fees, or evidence from a browser request.
- Offers expire. Revalidate current market evidence, depth, costs, and reserve before acceptance.
- If market evidence is absent, stale, incomplete, or inconsistent, no opportunity or quote is offered.
- If verified treasury funds cannot cover the entire buyback commitment, no quote is offered.
- Estimates are not guarantees. Participant-facing terms must show the exact offer and expiry before a participant decides.

### Participant terms and legal responsibilities
- Written external legal counsel is optional for the technical portal release and is not a build prerequisite.
- The current participant-terms document remains a draft and must not be described as legally approved.
- Before offering buybacks or other financial services to external participants, the project operator remains responsible for complying with applicable licensing, AML/CFT, sanctions, tax, consumer-protection, marketing and jurisdictional restrictions. No global legal clearance is asserted.
- Publish clear fee and risk disclosures and record affirmative acceptance of the applicable programme terms before a participant accepts a financial offer. Restrict access where the operator cannot lawfully provide the service.

### Token and chain verification (release-block recheck)
- Reverify chain ID 4663, ABC and USDG contract code, token metadata/decimals, and the exact Pons v4 pool identity and token ordering at a fresh release-block observation.
- Reverify the hook's 300 bps total fee split: 270 bps project share and 30 bps PonsFamily share; independently validate the fee recipient and finalized USDG receipts.
- Reverify the central treasury address and custody controls without exposing private keys.
- Do not treat the previous CI observation as permanent proof; fail closed if any identity, code hash, fee setting, or pool state changes.

## 3. Required automated test evidence

Before launch approval, retain green CI evidence for:

- TypeScript typecheck and domain/application unit tests.
- Isolated PostgreSQL schema installation and migration validation.
- Concurrent treasury reservation: available funds never become negative and committed funds never exceed reserves.
- Duplicate fee receipt: one chain/transaction/log identity credits the treasury once.
- Treasury reconciliation: receipt totals, ledger balances, and state balances agree; mismatches fail visibly and do not auto-repair.
- Quote issuance: full buyback reserve, rolling 24-hour wallet cap, idempotency, immutable terms, and expiry/release behavior.
- Queue lifecycle: FIFO, single active entry, minimum/maximum waiting period, and cancellation.
- Participant API: invalid sessions denied before DB access; cross-account isolation; no caller-selected trader/wallet identity; no treasury/internal fields; no-store responses.
- Recovery tests: retries do not double-credit fees, double-release reservations, or double-settle buybacks.

A green unit-test command alone is not proof that the isolated PostgreSQL stage passed. Keep both results.

## 4. Controlled production release and staged activation

1. Freeze the release candidate and record its exact source commit.
2. Verify chain, token, decimals, pool, fee recipient and treasury wallet against fresh read-only chain evidence.
3. Run read-only preflight and treasury reconciliation.
4. Confirm participant identity/account isolation and participant-only response disclosure.
5. Deploy the portal release only after the production build and CI checks pass; verify the deployed source hash and public page.
6. Keep quote issuance and all financial execution disabled until finalized fee claims have funded the treasury and every quote can be fully reserved against verified USDG cash.
7. Do not sign or broadcast any transaction as part of the portal release.

## 5. Incident response and recovery

### Immediate pause conditions
Pause new offers and queue promotion if any of the following occurs:
- treasury reconciliation mismatch or unexplained balance change;
- duplicate, missing, non-finalized, or incorrectly attributed fee receipt;
- unexpected token/pool identity, decimal, chain, or recipient value;
- stale/unavailable market evidence or excessive price impact;
- reservation invariant failure, negative available reserve, or committed reserve above verified funds;
- authentication failure, account-isolation concern, or participant data disclosure;
- unexpected application error rate or database integrity issue.

Pausing means disabling new offers and new quote acceptance. Do not automatically cancel an already accepted obligation or release its reserve.

### Recovery procedure
1. Stop new offers and preserve the queue and quote state.
2. Record the incident time, release commit, affected quote/receipt/settlement IDs, and relevant finalized transaction references. Never record secrets.
3. Run the read-only treasury reconciliation and compare state balances with immutable receipts and ledger journals.
4. Identify whether the issue is a duplicate, missing receipt, stale evidence, reservation lifecycle issue, identity issue, or chain/provider discrepancy.
5. Do not auto-repair balances. Prepare a reviewed correction plan with source evidence and an auditable journal entry.
6. For expired unaccepted quotes, release only through the idempotent expiry workflow. For accepted quotes, preserve the full obligation until a separately reviewed settlement/cancellation decision.
7. Restore service only after tests pass, reconciliation is clean, participant isolation is reverified, and an authorized reviewer approves resumption.

### Rollback and data protection
- Roll back application code to the last verified build if a release causes application failure; do not roll back or rewrite financial ledger history.
- Database changes require a reviewed forward-fix or a tested, explicitly approved migration rollback. Preserve receipt and ledger evidence.
- Never delete finalized fee receipts, settlement records, or ledger journals to make balances appear reconciled.
- No private keys, passwords, access tokens, or service-role secrets belong in logs, commits, or this runbook.

## 6. Deferred until the next activation stage

- Repeat the ABC/USDG contract, pool, hook, decimals, depth, oracle and central-wallet balance checks at the actual production release block.
- Run the finalized Pons creator-fee event scanner against production RPC and reconcile its inserted receipts against the live fee-escrow state. The latest CI read-only check observed 29 fee events, but the production receipt ledger remains empty.
- Verify and record any fee-escrow claim only after an authorized central-wallet transaction has already been finalized. No assistant signing or broadcast is permitted.
- Participant buybacks, payouts, approvals, swaps, signing, broadcasting and all other movement of funds remain disabled until separately authorized and fully funded.

**Release rule:** the informational portal may be deployed after build/CI and production verification. Participant financial offers remain disabled until fresh market evidence, finalized fee claims, verified USDG cash, funded reserves, settlement controls and applicable operator compliance requirements are satisfied.
