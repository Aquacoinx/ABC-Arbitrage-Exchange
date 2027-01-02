# ABC backend and launch-control status

**Updated:** 2027-01-02 (repository review; production/chain figures below remain the previously recorded read-only snapshot, not a fresh live query)  
**Production site:** https://arbitrage-coin.vercel.app  
**Repository branch:** `main` only  
**Code correction:** `71e061c87aa004eeda04e379417e9aa64e513fb4` fixes the integrated lifecycle test's mocked RPC receipts by returning the correct launch receipt and Treasury-funding receipt for their respective transaction hashes.  
**CI:** run `53339427693` on commit `eb5580aad86dfafa42a8c2b600296b8969cb12de` — **SUCCESS**. `npm run check`, the complete PostgreSQL application integration suite, read-only ABC/USDG market verification, finalized participant-purchase verification and read-only quote rehearsal all passed. The later commits through `d68bedc5cffa5afcb9c0633468371b044a5bdbc9` are documentation-only changes; they do not alter application code.  
**Deployment:** no deployment was made or authorized during this work. The existing production release is not evidence that the latest `main` code is deployed.

This document is the current operational status record. The newest CI result and the explicit safety boundary below take precedence over historical run summaries and snapshots. Do not treat a mocked integration test or historical production snapshot as proof of a live transfer.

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
- The owner-approved working copies have been versioned for the global-intent consent model; see the current version identifiers in each document. The existing record is **not** consent to those current versions and is not evidence of counsel approval.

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

The Treasury address is an EIP-7702 delegated EOA. The configured Treasury signing secret must derive the approved Treasury EOA address; it must never be shared in chat. The read-only diagnostic confirms one ABC transfer is covered at observed fees only. The worker must check actual maximum gas cost before signing and broadcasting.

All listed `abc_private` tables currently have RLS enabled. The production `participant_consents` table has one record for prior document versions only; it is not acceptance of the current owner-approved working copies. The current Supabase Security Advisor warning previously observed is **Leaked Password Protection Disabled**; the configured sign-in path is wallet/Web3 authentication.

A successful CI run, mock integration test and read-only market rehearsal do not prove a live participant payout or current verified ABC inventory.

## 5. Legal readiness — phases 1–4 complete; global-intent consent policy

The owner has approved and authorized legal-readiness phases 1–4, the global-intent access policy, affirmative participant consent and the four programme documents. That owner approval is complete and will not be requested again. The documents are approved and authorized programme documents, not drafts. No separate lawyer-review task is carried as an internal project prerequisite. This owner authorization is not a legal opinion or regulator approval.

The owner-approved product policy is global-intent access with affirmative participant consent. The production country gate requires a verified `x-vercel-ip-country` header and a configured `ABC_ALLOWED_COUNTRY_CODES` schedule. With `*`, all verifiable country codes pass the schedule except hard-coded restricted checks AF, DZ, BD, CN, EG, KW and NP; missing country evidence or an unconfigured schedule fails closed. This is the owner's authorized product-access policy, not a waiver of mandatory law, sanctions, regulator orders, required authorisations or service-provider restrictions. The participant consent API requires the configured terms/privacy versions and exact SHA-256 hashes, an authenticated wallet session and affirmative acceptance. Approved document versions are participant terms `0.8`, privacy notice `0.5`, referral terms `0.7` and participant risk disclosures `0.5`. The historical production consent record described below is for older versions and does not satisfy the current document hashes.

**Consent does not override mandatory law.** The global-intent software policy is not a legal finding that every jurisdiction is cleared. The operator must still refuse a person, location or transaction where binding law, sanctions, regulator orders, required authorisations or provider restrictions apply.

Internal phases 1–4 are complete as programme classification, global-consent policy design, compliance-risk assessment and document consistency review. They are not a legal opinion, regulator approval, proof of licensing or guarantee of worldwide legality. No separate lawyer-review task is carried as an internal project prerequisite, per the owner's instruction.

The legal documents still contain factual placeholders that must not be invented: operator legal entity/address, governing law, privacy lawful bases, retention schedule, processors and actual privacy operating procedures. This documentation does not prove production participant consent has been captured.

## 6. Actual remaining work

### Code / verification

1. **Reconcile the ABC Treasury inventory ledger.** The chain shows approximately 520,488.681 ABC, but the production inventory ledger has zero credits and the scanner cursor is only at block 30,000. Verify the actual finalized inbound funding transaction(s), correct the scanner's historical catch-up/backfill starting point, and confirm the ledger credit before any reservation is allowed. Do not invent or manually fabricate a ledger credit.
2. **Reconcile creator-fee scan lag.** The live chain scan sees 62 hook-fee events / 33.112369 USDG creator accrual, while the database has 58 receipts / 32.074274 USDG. Reconcile the four missing events before treating the accrued 80% budget as fully current.
3. **Treasury signer/gas setup:** EIP-7702 classification and read-only gas estimate are complete. The owner must configure the Treasury EOA key in Vercel encrypted secrets only, verify the key derives the approved address, set conservative gas limits, and maintain gas for the intended batch. The read-only check currently covers one transfer at observed fees only.
4. **Retain the integrated test evidence.** The passing test covers fresh quote → exact ABC reservation → submitted ABC return → finalized ABC receipt → participant sale. The separate transfer-worker test covers signing, journaling and broadcasting the exact reserved ABC amount. Continue to require passing CI for subsequent code changes.
5. **Do not infer production completion from tests.** There is currently no ABC-native production cycle state, no verified ABC inventory ledger credit and no finalized ABC return receipt.

### Owner / legal / production setup

1. The consent API and runtime enforcement are implemented: register, referral, quote and cycle endpoints require current wallet-authenticated consent to exact terms/privacy versions and SHA-256 hashes; the consent endpoint records affirmative acceptance. The owner must later configure the approved versions/hashes and verify current-version acceptance. The existing production consent row is for older versions; no new consent feature is needed.
2. Complete verified operator identity/contact details and the privacy data map, lawful bases, retention schedule, processor list and international-transfer safeguards; do not invent missing facts.
3. Retain the implemented global-intent country gate and hard-coded restricted-country checks. The owner has authorized `ABC_ALLOWED_COUNTRY_CODES=*` as the intended all-country schedule, subject to verified country evidence and the hard-coded restrictions. Missing country evidence or an unconfigured schedule must continue to fail closed. Mandatory law, sanctions, regulator orders, required authorisations and provider restrictions override the global-intent policy; refuse prohibited persons, locations or transactions. No production environment change was made in this review.
4. In Vercel encrypted secrets only, configure the Treasury EOA private key, bounded gas parameters and scheduler secret. Never place the private key in chat, source control or logs.
5. Manually ensure the approved ABC Treasury has enough ABC and native ETH for the exact reserved returns and maximum gas cost. Manual market buying and wallet funding remain owner operations.
6. Complete the final code/configuration review. Activation requires a separate explicit owner approval; no quote, signing, swap, broadcast, ABC transfer or payout control is to be enabled before that approval.

## 7. Safety boundary

A queued participant, accrued fee receipt, on-chain ABC balance, successful build, read-only quote or mock rehearsal does not constitute a live offer or completed return. The participant return asset is **ABC**. USDG is used for market purchase, quote valuation and the participant's possible later market sale; the operator does not pay the participant return in USDG.

Keep execution, signing and broadcasting disabled. No deployment, production environment change or migration is authorized by this review.

