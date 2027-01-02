# ABC backend and launch-control status

**Last verified:** 2027-01-02 (repository code and CI review; production database evidence below remains the 2027-01-01 snapshot)  
**Production site:** https://arbitrage-coin.vercel.app  
**Repository branch:** `main`  
**Production safety release:** `0ced336bfbe7b2ce77ead7f92d091e7020173388`  
**Vercel deployment:** `dpl_77gsEt5iepRSEWir6uHsKMsBENWG` — READY  
**GitHub Actions:** commit `f7c4bbf` run `53308756501` — passed. The first wallet-correction run `53319480191` exposed a stale diagnostic property name; this was corrected. Latest run `53320281860` — passed, including the read-only ABC/USDG market verification and all downstream read-only purchase/quote checks.

This document supersedes older launch notes. It distinguishes implemented and tested capabilities from production evidence, legal readiness, and authorization. Do not reopen completed implementation tasks unless a new failure is demonstrated.

## 1. Implemented and tested

The ABC-only application targets Robinhood Chain (chain ID 4663) and includes:

- Wallet-based Supabase Web3 authentication and server-side session verification for participant registration, status, referral and settlement operations.
- Participant identity resolved from the verified session; caller-supplied trader IDs and wallet addresses are not trusted.
- Participant-scoped records and private/no-store API responses.
- Queue lifecycle and participant review states. `ANALYSIS` means review only; it is not an offer or guarantee.
- Optional referral attribution during registration and referral-code/link functionality.
- Private PostgreSQL records for participants, queue entries, quotes/reservations, treasury, creator-fee receipts, settlements, settlement intents, referrals and administrative audit events.
- Read-only Pons v4 market verification, including chain, token, quote asset, pool ID, PoolManager, hook, active liquidity, fee configuration, block-pinned quote simulation, depth, slippage and execution-cost checks.
- Fail-closed quote policy and settlement verification for participant purchase, participant ABC deposit, quote-linked ABC return transfer from the approved ABC Treasury wallet, and the matching finalized ABC receipt. The participant's later ABC-to-USDG market sale is separately verified before realized-return referral accrual.
- Creator-fee scanning against finalized Pons hook events, idempotent receipt recording, and separate verification of an already-finalized fee-escrow claim transfer.
- Treasury reconciliation and accrued buyback accounting. The buyback budget is based on 80% of finalized project fee receipts, less accrued commitments and completed accrued-budget spend; the 20% operations allocation is accounted separately.
- Referral accrual for completed, verified, profitable settlements, with idempotency and separate referral accounting.
- PostgreSQL schema/concurrency tests, application integration tests, read-only market checks and settlement/quote rehearsal tests.

The legacy USDG participant settlement route has been removed from the public participant API, and `/api/treasury/settlements` now returns HTTP 410. The old USDG settlement handler remains only as unexposed legacy source/test code; the active participant cycle route is `/api/cycle`, with ABC return transfer/reconciliation handled by the guarded Treasury worker.

These capabilities are implemented and tested. They are not evidence that a live participant payout has completed.

## 2. Production accounting evidence — checked 2027-01-01

The production Supabase project was queried read-only.

### Finalized Pons fee events and treasury claim

- Finalized fee events recorded: **52**, total **30.776900 USDG**.
- Finalized fee-escrow claim receipts recorded: **1**, total **26.255820 USDG**.
- The finalized claim receipt is on Robinhood Chain block **147249933**, transaction `0xfc03914638521027b9c1d38a97696eeba317c44e1de48d4bd77a20d60c9200b8`.
- The corresponding `CREATOR_FEES_RECEIVED` ledger entry is **26.255820 USDG**.
- The corresponding buyback allocation is **21.004656 USDG** (80%).
- The corresponding operations allocation is **5.251164 USDG** (20%).
- Treasury state reports zero accrued buyback commitments and zero accrued buyback spend at this snapshot.
- The 4.521080 USDG difference between scanned finalized fee events and the recorded claim is not treated as cash received by the treasury. It remains unclaimed fee-escrow value until a finalized claim transfer is independently verified and recorded.

**Result:** the one recorded finalized claim receipt matches the treasury ledger exactly, and its 80/20 allocation reconciles. This verifies the recorded claim, not that all scanned fee events have been claimed.

The fee scanner checkpoint was block **150819768**, last updated **2027-01-01 00:00:39 UTC**. A scan checkpoint is not a guarantee of current chain state or treasury cash.

## 3. Current production participant evidence — checked 2027-01-01

At the time of the live database snapshot:

- Registered participant records: **2**.
- Queue records: **2**; one participant was in `ANALYSIS` and one in `WAITING`.
- Participant cycles: **1**.
- Purchase-verified cycles: **1**.
- Finalized settlements: **0**.
- Referral rewards: **0**.

The purchase-verified cycle is not a completed settlement. No production ABC return transfer or completed participant settlement is evidenced by this snapshot. The queue is operational, but queue position or review status does not guarantee an offer.

The optional referral-code registration capability is implemented. Referral accrual is implemented, but there are no production referral rewards evidenced yet.

## 4. Security and production configuration

The current production release is a safety release. Its financial controls remain disabled:

- `ABC_PARTICIPANT_PURCHASE_ENABLED=false`
- `ABC_PARTICIPANT_RETURN_ENABLED=false`
- `ABC_EXECUTION_ENABLED=false`
- `ABC_SIGNING_ENABLED=false`
- `ABC_BROADCASTING_ENABLED=false`
- `ABC_EMERGENCY_PAUSED=true`
- `ABC_QUOTE_POLICY_ENABLED=false`
- `ABC_REFERRALS_ENABLED=true`

The participant trading desk is visibly disabled. Return offers are unavailable; quote requests are blocked. No wallet approval, signing, swap, broadcast or participant ABC transfer is enabled by this release. The operator does not pay participant returns in USDG; the participant receives ABC back and may independently sell it on the market. Referral display/accounting availability does not enable participant financial execution.

Live database checks on 2027-01-01 found:
- All tables in the `abc_private` schema had row-level security enabled.
- No table grants to `anon` or `authenticated` were found in that schema.
- No terms/consent/acceptance table was present.
- The production CI run completed successfully, including dependency audit, JavaScript syntax checks, `npm run check`, PostgreSQL schema/concurrency tests, the full application integration suite, Robinhood Chain/DelegationManager checks, read-only ABC/USDG market verification, participant USDG purchase verification, read-only ABC return quote rehearsal and Pons USDG purchase preparation. The 2027-01-02 wallet-correction rerun `53320281860` passed; it confirms the diagnostic after the approved ABC Treasury wallet rename, not production execution.

The current Supabase Security Advisor warning is **Leaked Password Protection Disabled**. The configured sign-in path is wallet/Web3 authentication; the live Auth snapshot previously showed one Web3 identity and no password-backed users. Keep password sign-in disabled unless breached-password protection is addressed. No paid Supabase upgrade has been approved or made.

A successful CI run and read-only rehearsal validate the locked-down release and tested paths; they do not prove live execution or a completed payout.

## 5. Legal readiness — phases 1–4 completed as internal working assessment

The owner directed that the existing legal documents be used as the programme's working documents and that a lawyer-review task not be required to complete the four internal legal phases. That instruction has been applied in `docs/legal-readiness-phases-1-4.md`.

Completed internal phases:
1. **Programme classification:** ABC token, return/queue programme, VASP/CASP services, asset-control/custody, market activity and referrals assessed as distinct regulatory risk areas.
2. **Geographic schedule:** Algeria (DZ), Bangladesh (BD), mainland China (CN), Egypt (EG), Kuwait (KW) and Nepal (NP) placed on the initial block schedule. Nigeria (NG), EU MiCA markets, UK (GB) and US (US) are permission-dependent/restricted. All other unassessed countries remain unavailable by default. This is not an exhaustive global legal determination.
3. **Compliance assessment:** licensing/registration, AML/CFT, sanctions, consumer and financial promotions, tax, privacy and referral obligations documented with official-source references.
4. **Document review:** participant terms, privacy notice, referral terms and risk disclosures reviewed for consistency with ABC return settlement, fee split, 80/20 treasury allocation, referral conditions, no-guarantee language and operational risks.

The existing documents remain factual working drafts. The operator identity is only identified as the operating name “Arbitragecoin”; legal entity/address, governing law, lawful bases, retention schedule, processor details and operational privacy procedures have not been invented. The documents and this assessment are not a legal opinion, regulator approval, proof of licensing, or a claim that the programme may operate in every country.

**Project workflow decision:** no separate lawyer-review task is carried as a prerequisite for marking internal phases 1–4 complete. The geographic control remains conservative: blocked countries are denied, permission-dependent countries are not opened without the relevant permissions, and unassessed countries stay closed by default.

The production database snapshot still showed no terms/consent/acceptance table and no participant launch consent. Do not claim participant consent has been captured. The current legal document versions remain working drafts; digital consent implementation/version hashes and production acceptance evidence are separate technical tasks.

## 6. Actual remaining launch gates

1. **Participant terms and consent implementation:** finalise the working document versions and content hashes, then verify the append-only acceptance record, authenticated wallet binding, participant copy and enforcement. No production consent record is evidenced in the 2027-01-01 snapshot.
2. **Country enforcement:** implement and test server-side geo-blocking against the schedule in `docs/legal-readiness-phases-1-4.md`. Keep the allowlist fail-closed; do not open unassessed countries or permission-dependent regions by default.
3. **Production settlement evidence:** the existing production cycle is purchase-verified but not settled. A complete finalized participant ABC return transfer and matching ABC receipt record has not yet been evidenced. Do not create a live test transaction merely to satisfy this evidence gate while execution is disabled.
4. **Final integrated release review:** retain successful CI evidence and review locked-down production configuration, auth isolation, queue lifecycle, quote reservations, settlement verification, referral eligibility, audit trail, recovery and failure handling.
5. **Separate activation authorization:** obtain explicit owner approval before changing any production financial-execution controls or enabling quotes, signing, swaps, broadcasts, transfers or payouts. The approval for the safety deployment does not authorize financial activation.

## 7. Safety boundary

A queued participant, finalized fee event, fee-escrow claimable balance, successful build, read-only quote or test rehearsal does not constitute a live offer or completed payout. Keep financial execution disabled until participant consent, server-side country eligibility, required operational controls and release checks are satisfied and the project owner separately authorizes activation. The internal legal phases 1–4 are complete; this does not constitute regulator permission or open every country.

Do not require proof of a live treasury USDG wallet balance as a substitute for the accrued-fee buyback budget calculation. Continue to account for verified receipts, accrued commitments and completed accrued-budget spend; actual settlement must still pass the transaction and finality safeguards when execution is separately authorized.
