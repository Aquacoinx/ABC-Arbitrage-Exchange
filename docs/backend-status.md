# ABC backend and launch-control status

**Last verified:** 2027-01-02 (main-branch code review, read-only chain diagnostic and read-only production database snapshot)  
**Production site:** https://arbitrage-coin.vercel.app  
**Repository branch:** `main`  
**Production safety release:** `0ced336bfbe7b2ce77ead7f92d091e7020173388`  
**Vercel deployment:** `dpl_77gsEt5iepRSEWir6uHsKMsBENWG` — READY  
**GitHub Actions:** `f7c4bbf` run `53308756501` — passed. The wallet-correction failure in `53319480191` was fixed. Integrated code/route run `53322057819` — passed. EIP-7702 classification and transfer-gas diagnostic run `53322795677` — passed. Latest code CI includes the full PostgreSQL integration suite and read-only chain checks.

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

## 2. Production fee accounting — checked 2027-01-02

The production Supabase project `zdwfredxzikbnbptdguz` was queried read-only. A separate read-only Robinhood Chain scan ran at block **151886872**.

### Finalized creator fees and 80/20 allocation

- Production database: **58** finalized creator-fee receipts totalling **32.074274 USDG**.
- Database-recognized 80% accrued buyback budget: **25.6594192 USDG**. Accrued commitments: **0 USDG**; accrued spend: **0 USDG**.
- Database-recognized 20% operations allocation: **6.4148548 USDG**.
- Live read-only chain scan: **62** hook-fee events and **33.112369 USDG** in project creator-fee accrual. Applying the owner's 80/20 rule gives **26.4898952 USDG** buyback allocation and **6.6224738 USDG** operations allocation.
- The live chain scan exceeds the database receipt total by **1.038095 USDG** across four events. The fee scanner cursor is block **151434722**, last updated **2027-01-02 00:00:39 UTC**, while the live chain check reached block **151886872**. The database receipt ledger is behind the read-only chain evidence and must be reconciled before relying on its exact current budget.
- Creator fees actually received/claimed into the central fee wallet: **26.255820 USDG**. The corresponding claimed-cash allocations are **21.004656 USDG** buyback (80%) and **5.251164 USDG** operations (20%).
- The difference between live-chain accrual and claimed cash is **6.856549 USDG**. It is not cash available to buy ABC. Keep accrued budget and claimed cash separate.

**Result:** the 80/20 calculation is correct in the recorded database, but its fee-receipt scan is behind the latest read-only chain evidence by four events. Do not commit or spend the unreconciled difference as if it were cash.

## 3. Current production participant and ABC Treasury evidence — checked 2027-01-02

### Participant state

- Legacy participant cycles: **1**, status **PURCHASE_VERIFIED**.
- New ABC-native participant cycle states: **0**.
- Active ABC inventory reservations: **0**.
- Finalized legacy USDG settlements: **0**.
- No finalized ABC return or completed ABC-native settlement is evidenced.

The old USDG settlement API route has been removed from the public participant route map, and `/api/treasury/settlements` returns HTTP 410. The old USDG handler remains only as unexposed legacy source/test code. The active participant cycle route is `/api/cycle`; participant returns are ABC transfers, not USDG payouts.

### ABC inventory and gas reconciliation

- Read-only Robinhood Chain check at block **151886872**: approved ABC Treasury holds **520,488.681282 ABC**.
- Production `treasury_abc_inventory_ledger`: **0 rows**, with **0 ABC credited** and **0 ABC debited**.
- Active ABC reservations: **0**.
- The manual ABC funding scanner cursor is only block **30,000**. It is far behind the live chain height, so the on-chain ABC balance is not represented as verified inventory in the application ledger.
- The return worker requires a verified ledger credit before it can reserve ABC. A raw on-chain balance alone does not satisfy that application-level control.
- The Treasury address is an EIP-7702 delegated EOA, delegated to `0x63c0c19a282a1b52b07dd5a65b58948a07dae32b`; it can originate ordinary transactions using its EOA key. The diagnostic now classifies it correctly.
- Native balance: **0.00003712860588115 ETH**. A read-only ERC-20 transfer estimate was **30,165 gas**; with the worker's 25% buffer, **37,707 gas**. At the observed fee cap of **40,296,000 wei/gas**, the estimated maximum cost is **0.000001519441272 ETH**. The current balance covers **one** transfer at those observed fees, but is not a guarantee under fee spikes or for an unlimited batch.

**Result:** on-chain ABC inventory exists, but the application recognizes **zero verified Treasury ABC inventory**. Do not issue a return quote or transfer until the funding scanner is caught up and the actual finalized inbound funding events are credited to the ledger. Gas covers one transfer at the observed fee snapshot only.

### Consent evidence

- The production `participant_consents` table exists and contains **1** record.
- That record refers to terms version `0.4-global-review-draft` and privacy version `0.3-global-review-draft`, accepted on 2027-01-01.
- The owner-approved working copies have since been versioned as `0.5-owner-approved-counsel-review` and `0.4-owner-approved-counsel-review`. The existing record is **not** consent to those current versions and is not evidence of counsel approval.

## 5. Legal readiness — phases 1–4 completed; global-intent consent policy

The owner has directed that the programme use a global-intent access policy and affirmative participant consent, and that a separate lawyer-review task not be required to mark internal legal phases 1–4 complete. This instruction has been applied in `docs/legal-readiness-phases-1-4.md` and the four working legal documents.

Participants must affirmatively accept the current participant terms, risk disclosures and privacy notice, and make eligibility declarations. The application must retain authenticated wallet identity, document versions and hashes, timestamp and affirmative acceptance evidence, and enforce acceptance before enrollment and offer acceptance.

**Consent does not override mandatory law.** The global-intent policy is not a claim that every country has approved or permits the programme. The operator must still refuse a specific person, location or transaction where a binding legal prohibition, sanctions restriction, regulator order, required but absent licence/registration, or service-provider restriction applies. Do not reintroduce the former project-created country block/allowlist as a blanket geographic policy. Preserve targeted mandatory-law and sanctions enforcement.

The internal programme classification, risk assessment and document review are complete as working project materials. They are not a legal opinion, regulator approval, proof of licensing or guarantee of worldwide legality. No lawyer task is carried as a project prerequisite, per the owner's instruction.

The documents still contain factual fields that must not be fabricated, including verified operator legal identity/address, governing law, privacy lawful bases, retention schedule, processors and actual privacy operating procedures. The owner-directed global consent model does not itself complete those factual disclosures or prove that participant consent has been captured in production.

## 6. Actual remaining work

### Code / verification

1. **Reconcile the ABC Treasury inventory ledger.** The chain shows approximately 520,488.681 ABC, but the production inventory ledger has zero credits and the scanner cursor is only at block 30,000. Verify the actual finalized inbound funding transaction(s), correct the scanner's historical catch-up/backfill starting point, and confirm the ledger credit before any reservation is allowed. Do not invent or manually fabricate a ledger credit.
2. **Treasury signer/gas setup:** EIP-7702 classification and read-only gas estimate are complete. The owner must configure the Treasury EOA key in Vercel encrypted secrets only, verify the key derives the approved address, set conservative gas limits, and maintain gas for the intended batch. The read-only check currently covers one transfer at observed fees only.
3. **Keep the legacy USDG settlement path retired.** The public route is removed and the Treasury endpoint returns 410; do not re-enable it. The ABC-native `/api/cycle` flow is the participant settlement path.
4. **Retain the integrated test evidence.** The passing test covers fresh quote → exact ABC reservation → submitted ABC return → finalized ABC receipt → participant sale. The separate transfer-worker test covers signing, journaling and broadcasting the exact reserved ABC amount. Continue to require passing CI for subsequent code changes.
5. **Reconcile creator-fee scan lag.** The live chain scan sees 62 hook-fee events / 33.112369 USDG creator accrual, while the database has 58 receipts / 32.074274 USDG. Reconcile the four missing events before treating the accrued 80% budget as fully current.
6. **Do not infer production completion from tests.** There is currently no ABC-native production cycle state, no verified ABC inventory ledger credit and no finalized ABC return receipt.

### Owner / legal / production setup

1. No separate lawyer-review task is required to mark internal legal phases 1–4 complete, per the owner's instruction. Mandatory legal prohibitions, sanctions and any required permissions remain binding.
2. Finalise the operator's legal identity, address, governing law, complaints contact, privacy data map, lawful bases, retention schedule, processors and international-transfer safeguards with counsel.
3. Finalise the counsel-approved permitted-country schedule and configure the fail-closed country allowlist only after those sign-offs.
4. In Vercel encrypted secrets only, configure the Treasury EOA private key, bounded gas parameters and scheduler secret. Never place the private key in chat, source control or logs.
5. Manually ensure the approved ABC Treasury has enough ABC and native ETH for the exact reserved returns and maximum gas cost. Manual market buying and wallet funding remain owner operations.
6. Complete the final code/configuration review. Activation requires a separate explicit owner approval; no quote, signing, swap, broadcast, ABC transfer or payout control is to be enabled before that approval.

## 7. Safety boundary

A queued participant, accrued fee receipt, on-chain ABC balance, successful build, read-only quote or mock rehearsal does not constitute a live offer or completed return. The participant return asset is **ABC**. USDG is used for market purchase, quote valuation and the participant's possible later market sale; the operator does not pay the participant return in USDG.

Keep execution, signing and broadcasting disabled. No deployment, production environment change or migration is authorized by this review.

