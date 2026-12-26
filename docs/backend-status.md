# ABC backend and launch-control status

## Verified integration-candidate capabilities

The integration candidate is ABC-only and targets Robinhood Chain (4663). It includes:

- Server-side Supabase Auth token verification for participant registration, status, referrals, quote requests, and settlement verification.
- Wallet identity taken from the verified Supabase Web3 identity; caller-supplied trader IDs and wallet addresses are not trusted.
- Participant-scoped database lookups and private/no-store API responses.
- Private PostgreSQL ledger tables for traders, queue entries, quotes, quote reservations, treasury, creator-fee receipts, settlements, settlement intents, and referrals.
- RLS on all private ledger tables, explicit deny policies for anon and authenticated, and no browser-role schema usage or table grants.
- Quote issuance is fail-closed unless the bounded policy is explicitly enabled and trusted market evidence plus sufficient verified treasury reserve are available.
- Read-only Pons v4 market verification, including chain/token/pool/hook identity, state and quote simulation pinned to one block.
- Settlement verification of participant purchase, ABC transfer, and already-broadcast treasury payout receipts. The API verifies evidence and records accounting; it does not sign or broadcast.
- Creator-fee scanning against finalized Pons hook events, idempotent receipt recording, and separate verification of an already-finalized fee-escrow claim transfer.
- Creator-fee split and allocation: 3.00% total eligible trade fee, 2.70% project share, 0.30% PonsFamily share; 80% of project receipts to buyback reserve and 20% to operations.
- CI checks for TypeScript, unit tests, isolated PostgreSQL schema/concurrency tests, and read-only chain verification.

## Security and administrative controls

- Participant sessions are validated server-side against Supabase Auth. A participant's trader record is resolved by authenticated user ID and linked wallet; browser-supplied ownership identifiers are ignored.
- All 15 private ledger tables, including admin_audit_events, have RLS and explicit browser-role deny policies. The live Supabase project has no anon/authenticated schema usage or table grants in abc_private. The service_role least-privilege migration is applied and verified: settlement_intents has SELECT/INSERT/UPDATE only; creator_fee_claim_receipts has SELECT/INSERT only; creator_fee_scan_state has SELECT/UPDATE only.
- The creator-fee cron bearer secret is compared in constant time and is authorized for scanning only. It cannot request treasury status or claim recording.
- Treasury status and claim-recording requests require the exact authenticated central-treasury wallet identity. Claim recording verifies an already-finalized transaction; it does not submit a claim transaction.
- The append-only abc_private.admin_audit_events table is live. It records requested/succeeded/failed authenticated privileged actions and denied actions from verified non-central participants, without logging bearer secrets or persisting unauthenticated noise. Live verification confirmed one browser-deny policy and two immutability triggers; service_role can SELECT/INSERT but cannot UPDATE/DELETE.
- The current Supabase Security Advisor warning is Leaked Password Protection Disabled. The live Auth snapshot contains one Web3 identity and zero password-backed users, so no compromised-password credential was observed in use. Keep password-based sign-in disabled; if it is ever enabled, enable breached-password protection first. Supabase identifies that control as a paid-plan feature; no paid upgrade has been requested or made.

## Current release posture

- The integration candidate, including PR #7 security/audit changes, is merged on integration/pons-v4-readonly-quotes-verify at 9c7d368309bbc0624eabd10d41938d23fcb76caf. The production main branch and live site remain on the earlier release. Production release is approved by the project owner but currently blocked by Vercel's documented free-plan deployment rate limit; no paid upgrade has been made.
- The quote policy remains disabled in production. No live quote issuance, trading, signing, broadcasting, swaps, approvals, transfers, participant payouts, or automated fee claims are enabled.
- The latest successful read-only CI observation (Robinhood Chain block 147240786, 2026-12-26 19:39:31 UTC) verified the ABC/USDG v4 pool and hook, active liquidity, fee configuration, quote simulations and 2x depth probe. It observed 29 hook-fee events, 26.255820 USDG claimable in Pons fee escrow, 0.500173 USDG in the central wallet, and zero creator-fee transfers to the central wallet. These are observation-block values, not a current balance guarantee. Escrow claimable funds are not treasury cash. A 10 USDG buy-then-sell quote returned 9.351318 USDG expected and 9.258089 USDG minimum, before any project-funded participant premium.
- The current live ledger had no finalized creator-fee claim receipts, settlement intents, finalized participant settlements, or referral rewards at the time of the last database snapshot.

## Remaining launch gates

1. Review and merge the integration/security candidate only after CI passes and code review is complete.
2. Apply the append-only audit and service-role least-privilege migrations to production only with separate explicit database-change approval; verify the audit table, role grants, RLS, and immutability after application.
3. Publish no participant terms from the current draft. Obtain written legal/compliance approval for the terms, privacy notice, fee wording, eligibility restrictions, referral programme, and jurisdictional obligations.
4. Implement approved terms-version acceptance and evidence retention before allowing enrollment or offer acceptance.
5. Re-run current-block read-only token, pool, hook, fee, treasury-wallet, and central-wallet USDG checks; reconcile actual treasury cash against finalized claim receipts and the ledger.
6. Complete an end-to-end read-only/dry-run rehearsal and independent review of auth isolation, queue lifecycle, quote reservations, settlement proofs, audit events, recovery, and failure handling.
7. Obtain separate explicit approval before any production deployment, enabling live execution, signing, broadcasting, swaps, transfers, or payouts.

## Safety boundary

A green build, a successful read-only quote simulation, fee-escrow claimable balance, or a queued participant does not authorize launch or prove that the treasury can pay participants. All live financial actions remain disabled until the relevant technical, treasury, legal, and approval gates are satisfied.
