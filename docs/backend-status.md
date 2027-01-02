# ABC backend and launch-control status

**Last verified:** 2027-01-02 (main-branch code review, read-only chain diagnostic and read-only production database snapshot)  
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

## 2. Production accounting evidence — checked 2027-01-02

The production Supabase project `zdwfredxzikbnbptdguz` was queried read-only.

### Finalized creator fees and 80/20 allocation

- Finalized creator-fee receipts: **58**, total **32.074274 USDG**.
- The 80% accrued buyback budget on all finalized receipts is **25.6594192 USDG**.
- Accrued buyback commitments: **0 USDG**; accrued buyback spend: **0 USDG**. Therefore accrued budget available before any new commitment is **25.6594192 USDG**.
- The 20% operations allocation on all finalized receipts is **6.4148548 USDG**.
- Creator fees actually received/claimed into the central fee wallet: **26.255820 USDG**. The corresponding 80% claimed-cash buyback allocation is **21.004656 USDG** and 20% operations allocation is **5.251164 USDG**.
- The difference, **5.818454 USDG**, is accrued in the finalized fee-receipt records but is not recorded as received cash. Do not confuse accrued buyback budget with cash already claimed and available to spend.
- Cash buyback commitments and cash buyback spend are both **0 USDG** in the current treasury snapshot.

**Result:** the 80/20 accounting is consistent with the owner rule: budget is calculated from all finalized creator fees, not only claimed fees. The accrued budget is an accounting limit, not proof that the full amount is currently liquid USDG.

## 3. Current production participant and ABC Treasury evidence — checked 2027-01-02

### Participant state

- Legacy participant cycles: **1**, status **PURCHASE_VERIFIED**.
- New ABC-native participant cycle states: **0**.
- Active ABC inventory reservations: **0**.
- Finalized legacy USDG settlements: **0**.
- No finalized ABC return or completed ABC-native settlement is evidenced.

The old USDG settlement API route has now been removed from the public participant route map, and `/api/treasury/settlements` returns HTTP 410. The old USDG handler remains only as unexposed legacy source/test code. The active participant cycle route is `/api/cycle`; participant returns are ABC transfers, not USDG payouts.

### ABC inventory reconciliation

- Read-only Robinhood Chain check: the approved ABC Treasury address holds approximately **520,488.681 ABC**.
- Production `treasury_abc_inventory_ledger`: **0 rows**, with **0 ABC credited** and **0 ABC debited**.
- Active ABC reservations: **0**.
- The manual ABC funding scanner cursor is at block **30,000**. The on-chain balance is therefore not yet represented as verified inventory in the application ledger.
- The return worker requires a verified ledger credit before it can reserve ABC. A raw on-chain balance alone does not satisfy that application-level control.

**Result:** there is substantial on-chain ABC at the approved Treasury address, but the application currently recognizes **zero verified Treasury ABC inventory**. Do not issue an ABC return quote or transfer until the historical/manual funding evidence is reconciled and credited through the verified scanner/ledger path.

### Consent evidence

- The production `participant_consents` table exists and contains **1** record.
- That record refers to terms version `0.4-global-review-draft` and privacy version `0.3-global-review-draft`, accepted on 2027-01-01.
- The current owner-approved working copies have since been revised and versioned as `0.5-owner-approved-counsel-review` and `0.4-owner-approved-counsel-review`. The existing record is **not** consent to those current versions and is not evidence of counsel approval.

## 4. Security and production configuration

The deployed production release remains a locked safety release. No production environment variables were changed and no deployment was made during this work.

The financial controls remain disabled:

- `ABC_PARTICIPANT_PURCHASE_ENABLED=false`
- `ABC_PARTICIPANT_RETURN_ENABLED=false`
- `ABC_EXECUTION_ENABLED=false`
- `ABC_SIGNING_ENABLED=false`
- `ABC_BROADCASTING_ENABLED=false`
- `ABC_EMERGENCY_PAUSED=true`
- `ABC_QUOTE_POLICY_ENABLED=false`

The legacy USDG participant payout route is retired. The current ABC transfer worker requires all explicit transfer/execution/signing/broadcasting gates and the emergency pause to permit execution. Do not change these controls as part of code verification.

The read-only ABC Treasury address is an EIP-7702 delegated EOA, not an ordinary contract-only wallet. The configured Treasury signing secret must derive the Treasury EOA address; it must never be shared in chat. The latest read-only diagnostic is being updated to identify EIP-7702 delegation correctly and estimate the actual ABC transfer gas requirement.

All listed `abc_private` tables currently have RLS enabled. The production database snapshot above is read-only. The current Supabase Security Advisor warning previously observed is **Leaked Password Protection Disabled**; the configured sign-in path is wallet/Web3 authentication.

A successful CI run, mock integration test and read-only market rehearsal do not prove a live participant payout or current verified ABC inventory.

## 5. Legal approval — owner approval confirmed; written counsel sign-off required

The project owner's approval to proceed with the legal-readiness work is confirmed. **Do not ask the owner to approve item 1 again.**

The internal classification, initial country schedule and document consistency review are working assessments only. They are not legal approval, a legal opinion, regulator approval, proof of licensing or permission to serve every country.

Before any country is opened for participants, obtain and retain written sign-off from qualified counsel for **each country the operator intends to serve**, including the operator's actual home/base jurisdiction. The sign-off should address the programme's 2–5% return design, token/product classification, custody or control of participant ABC, VASP/CASP or other licensing, financial promotions, AML/CFT, sanctions, consumer protection, privacy, tax and referral rules.

The current internal country schedule blocks Algeria, Bangladesh, mainland China, Egypt, Kuwait and Nepal; treats Nigeria, EU MiCA markets, the UK and the US as permission-dependent; and keeps all unassessed countries closed by default. This schedule is not a substitute for counsel's written country-by-country sign-off. If counsel approval has already been obtained outside the repository, record that evidence; no repeat owner approval is needed.

The participant terms, privacy notice, referral terms and risk disclosures are now recorded as **owner-approved operational working copies for counsel review**. They are not represented as counsel-approved or ready for participant acceptance. Operator legal identity, legal entity/address, governing law, data-protection lawful bases, retention schedule, processor list and privacy operating procedures still need their final verified details.

## 6. Actual remaining work

### Code / verification

1. **Reconcile the ABC Treasury inventory ledger.** The chain shows approximately 520,488.681 ABC, but the production inventory ledger has zero credits and the scanner cursor is only at block 30,000. Verify the actual finalized inbound funding transaction(s), catch up/backfill the scanner from the correct token history, and confirm the ledger credit before any reservation is allowed. Do not invent or manually fabricate a ledger credit.
2. **Finish the EIP-7702 and gas diagnostic.** Confirm the Treasury key derives the approved Treasury EOA address without exposing the key; confirm the observed gas estimate and balance cover the configured maximum transaction cost. The worker must fail closed if not.
3. **Keep the legacy USDG settlement path retired.** The public route is removed and the Treasury endpoint returns 410; do not re-enable it. The ABC-native `/api/cycle` flow is the participant settlement path.
4. **Retain the integrated test evidence.** The passing test covers fresh quote → exact ABC reservation → submitted ABC return → finalized ABC receipt → participant sale. The separate transfer-worker test covers signing, journaling and broadcasting the exact reserved ABC amount. Continue to require passing CI for subsequent code changes.
5. **Do not infer production completion from tests.** There is currently no ABC-native production cycle state, no verified ABC inventory ledger credit and no finalized ABC return receipt.

### Owner / legal / production setup

1. Obtain and retain written counsel sign-off for each country intended to be served, including the operator's home/base jurisdiction. Owner approval to proceed is already confirmed.
2. Finalise the operator's legal identity, address, governing law, complaints contact, privacy data map, lawful bases, retention schedule, processors and international-transfer safeguards with counsel.
3. Finalise the counsel-approved permitted-country schedule and configure the fail-closed country allowlist only after those sign-offs.
4. In Vercel encrypted secrets only, configure the Treasury EOA private key, bounded gas parameters and scheduler secret. Never place the private key in chat, source control or logs.
5. Manually ensure the approved ABC Treasury has enough ABC and native ETH for the exact reserved returns and maximum gas cost. Manual market buying and wallet funding remain owner operations.
6. Complete the final code/configuration review. Activation requires a separate explicit owner approval; no quote, signing, swap, broadcast, ABC transfer or payout control is to be enabled before that approval.

## 7. Safety boundary

A queued participant, accrued fee receipt, on-chain ABC balance, successful build, read-only quote or mock rehearsal does not constitute a live offer or completed return. The participant return asset is **ABC**. USDG is used for market purchase, quote valuation and the participant's possible later market sale; the operator does not pay the participant return in USDG.

Keep execution, signing and broadcasting disabled. No deployment, production environment change or migration is authorized by this review.

