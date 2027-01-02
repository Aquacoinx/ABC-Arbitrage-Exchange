# ABC legal readiness — phases 1–4

**Prepared:** 2027-01-02  
**Repository:** `Aquacoinx/ABC-Arbitrage-Exchange`, branch `main`  
**Decision:** The owner's approval to proceed with legal review is confirmed; do not ask for that approval again. The owner has expressly required written sign-off from qualified legal counsel for every country the programme intends to serve, including the operator's home/base jurisdiction. The internal phases below are preliminary working assessments only and do not replace counsel's written sign-off, regulatory permission or licensing.

## Executive outcome

Internal phases 1–4 are complete as preliminary assessment and document-consistency work only. **Legal approval is not complete until written counsel sign-off is obtained and retained for every country the operator intends to serve, including the operator's home/base jurisdiction.** The owner has selected a global-intent access policy using affirmative participant consent. This is not a finding that every country has legally cleared the programme or that consent overrides mandatory law.

The current production safety controls remain unchanged. This document does not enable quotes, purchases, signing, broadcasting, transfers, payouts, or deployment.

## Phase 1 — classify the ABC programme

### Activity facts used

- Participants acquire ABC independently on the PonsFamily ABC/USDG market.
- A participant joins a queue and may later receive a time-limited offer; a queue entry is not an offer.
- The participant transfers ABC to the approved ABC Treasury wallet.
- If all checks pass, the programme returns ABC to the participant. It does **not** pay the participant's return in USDG.
- The participant may independently sell returned ABC for USDG on the market.
- The stated programme fee is 3.00% per eligible PonsFamily trade: 2.70% project allocation and 0.30% PonsFamily allocation.
- The project's 2.70% share is internally allocated 80% to the buyback/arbitrage budget and 20% to operations.
- Referral rewards, when enabled, are 10% of a referred participant's realized additional return, measured after a completed, verified, profitable cycle and verified ABC-to-USDG sale; funded only from the 20% operations allocation.
- The operator receives participant ABC into a project-controlled wallet and later sends ABC back. Wallet-based sign-in is not transaction approval and the application does not hold participant private keys.

### Preliminary regulatory characterisation

| Area | Preliminary assessment | Operational consequence |
|---|---|---|
| ABC token | Classification cannot be decided from token code or ticker alone. The programme's marketing, distribution, economic rights, promoter commitments and participant expectations matter. | Do not describe ABC as definitively non-security, utility-only, or unregulated. |
| Return/queue programme | A pre-arranged programme involving participant assets and an anticipated additional return based on operator activity can be analysed as an investment contract, collective investment, managed/yield arrangement, derivative, or other regulated product in some jurisdictions. | Treat the return-generating programme as high regulatory risk; no public promise of fixed or guaranteed returns. |
| Virtual-asset services | Receiving, routing, exchanging, settling, or returning customer crypto-assets may fall within VASP/CASP or equivalent service definitions even without custody of private keys. | Assess the actual service, not just the non-custodial login design. |
| Custody | The operator does not control participant keys, but participant ABC is transferred into a project-controlled Treasury wallet before return. That creates asset-control, safeguarding, insolvency, reconciliation and operational-risk questions. | Terms must clearly describe the transfer, control period, return conditions, failure handling and no-guarantee position. |
| Market activity | Pool interaction, quote generation, buyback execution and any order routing can create exchange, dealing, market-conduct or financial-promotion issues. | Keep execution disabled until the relevant activity permissions and controls are established. |
| Referrals | Rewards tied to realised trading returns may be treated as financial promotions, inducements, affiliate compensation or regulated distribution in some markets. | No claims of guaranteed referral income; mandatory legal restrictions and marketing controls apply to referrals too. |

**Phase 1 status: INTERNAL ASSESSMENT COMPLETE — preliminary classification recorded.** This is not counsel sign-off or a binding legal determination.

## Phase 2 — global access and participant-consent model

The owner has selected a global-intent access policy: the programme is intended to be accessible to participants internationally, and participants must affirmatively accept the programme terms, risk disclosures and privacy notice.

**Consent is not a legal override.** A participant's acceptance cannot make a prohibited activity lawful, waive sanctions, create a missing licence or registration, or remove mandatory consumer/privacy rights. The programme must not knowingly serve a person or location where applicable law or sanctions prohibit the service, or where a mandatory authorisation is absent. These are legal limits, not a project-created country allowlist.

### Consent and eligibility conditions

Before registration is completed, and again before any offer is accepted, the participant must:
1. Confirm they are legally permitted to use the programme from their location.
2. Confirm they are not a sanctioned or otherwise prohibited person and are not acting for one.
3. Confirm they meet the applicable minimum age.
4. Confirm they have read and affirmatively accepted the displayed version of the participant terms, risk disclosures and privacy notice.
5. Acknowledge that the queue is not an offer, returns are not guaranteed, transfers may be irreversible, and participation can result in partial or total loss.

The system must record the authenticated wallet identity, exact document versions, immutable content hashes, acceptance timestamp, and the participant's affirmative action. A participant must be able to retrieve a copy. Acceptance must be enforced before legally relevant enrollment and offer acceptance.

### Global access operating rule

- Do not implement the previous six-country deny list or NG/EU/GB/US restricted list as a blanket product-access schedule.
- Do not claim that all countries have been legally cleared or that consent overrides mandatory local law.
- Preserve mandatory sanctions, legal prohibitions, regulator orders and service-provider restrictions. If a concrete mandatory restriction applies, refuse or suspend that affected transaction/person/location and record the reason.
- Use participant declarations as one part of eligibility, not as a substitute for required AML/KYC, sanctions screening, licensing or regulatory compliance.
- The operator must be able to suspend access if a new legal restriction or provider rule applies.

**Phase 2 status: COMPLETE — global-intent access and affirmative consent model documented.** This records the owner's product policy; it is not a legal opinion or a finding that the service is lawful in every jurisdiction.

## Phase 3 — licensing, AML/KYC, sanctions, tax, privacy and marketing assessment

### Licensing / registration
- Determine the legal entity that actually operates the programme and each service provider's role. “Arbitragecoin” is an operating name, not proof of incorporation or authorisation.
- Assess token issuance/distribution, market operation, exchange/order routing, transfer/settlement, custody/control, return-generating arrangement and referral distribution separately.
- Nigeria: assess SEC authorisation under the Investments and Securities Act 2025 and NRS VASP tax/AML registration. NRS guidance says overseas providers serving Nigerian residents may also be in scope.
- EU: assess MiCA CASP authorisation and any separate financial-instrument rules; the MiCA transition ended 1 July 2026.
- UK: assess FCA registration/permissions and financial-promotion route before marketing cryptoassets to UK consumers.
- US: assess SEC investment-contract/securities implications, FinCEN MSB/money-transmission classification, state money-transmitter rules and any CFTC perimeter.
- Other jurisdictions: comply with applicable mandatory requirements; consent does not replace required authorisation.

### AML/CFT and sanctions
The programme's on-chain asset receipt/return and referral functions create exposure to illicit funds, sanctions evasion, fraud, wallet screening and suspicious activity. Before enabling financial activity, the operator must implement a documented risk-based programme covering customer/beneficial-owner checks where required, wallet and sanctions screening, transaction monitoring, escalation, recordkeeping, suspicious-activity reporting where applicable, and the FATF Travel Rule where the service and jurisdiction require it. A wallet signature alone is not full KYC.

### Consumer protection and financial promotions
- Do not advertise a guaranteed return, guaranteed buyback, guaranteed queue completion, risk-free yield or guaranteed settlement time.
- Clearly distinguish an estimate, queue status, quote, accepted offer, participant deposit and finalized ABC return transfer.
- Display exact fee base, rate, rounding, network costs, slippage and expiry before the participant commits.
- Explain that the participant's later ABC-to-USDG sale is separate and may produce less USDG than expected or fail.
- Disclose that the operator may decline an offer under published objective conditions; avoid discretionary language that conflicts with consumer law.
- Apply referral marketing restrictions and prohibit referrers from promising returns.

### Tax and accounting
Assess project and participant tax treatment for token receipts/transfers, trading, referral rewards, fees, withholding and reporting. Preserve the existing distinction between accrued project fee allocation and finalized funds actually received. Do not describe internal 80/20 allocations as participant entitlements.

### Privacy and data protection
The privacy notice must identify the actual controller, lawful bases, purposes, categories, recipients/processors, international transfers, retention periods, security measures and rights-request route. Do not invent the legal entity, registered address, retention periods or processor contracts. Publish only details that the operator has verified and can honour.

### Referral programme
Referral accrual remains conditional on a completed, verified, profitable cycle and independently verified participant sale. Rewards remain USDG-denominated and funded only from the 20% operations allocation, with a 10 USDG minimum withdrawal and carry-forward below that threshold. Do not market referral rewards as passive or guaranteed income. Apply the same mandatory-law, sanctions and service-provider eligibility checks to referrers and referred participants.

**Phase 3 status: INTERNAL ASSESSMENT COMPLETE — principal compliance domains and jurisdiction-specific risks recorded.** Counsel must confirm the legal classification and required permissions for each country served. Actual registrations, screening operations, tax filings and privacy procedures must exist before the corresponding service is enabled; this record does not claim they already exist.

## Phase 4 — document review and release wording

The following existing documents are the programme's working legal documents, as directed by the owner:

- `docs/global-participant-terms-review-draft.md`
- `docs/global-privacy-notice-review-draft.md`
- `docs/global-referral-terms-review-draft.md`
- `docs/participant-terms-and-risk-disclosures-draft.md`

### Substantive review findings

1. **Settlement currency is consistent:** participant return is ABC, not USDG. USDG is the quote/valuation asset and the participant's later independent market-sale proceeds.
2. **No guarantee wording is retained:** queue position, estimates, quote availability, profit, execution and payout are not guaranteed.
3. **Fee wording is retained:** 3.00% total per eligible PonsFamily trade, allocated 2.70% project / 0.30% PonsFamily; exact fee base, rounding and costs must be shown in the actual offer UI.
4. **Treasury wording is retained:** 80% of project fee receipts to buyback/arbitrage budget and 20% to operations; accrued/unclaimed fee events are not cash received.
5. **Referral wording is retained:** 10% of realized additional return after completed verified profitable cycle and verified participant sale; USDG; 20% operations allocation only; 10 USDG minimum and carry-forward.
6. **Risk disclosures cover:** volatility, liquidity, slippage, chain/RPC failure, smart-contract/security risk, irreversible transfers, treasury/manual operational delay, wallet compromise, regulatory change and possible total loss.
7. **Privacy notice remains factual:** it does not invent the controller's legal entity, registered address, lawful bases, retention periods, processors or transfer safeguards.
8. **Operator identity remains limited to “Arbitragecoin” as an operating name.** No corporate status, registered address or governing law has been invented.
9. **Geography follows the owner's global-intent policy.** Participant consent records eligibility representations but does not override mandatory law, sanctions, licensing or service-provider restrictions.
10. **Early-sale / missing-deposit handling:** the queue does not lock participant ABC. The terms must not imply that ABC is reserved or continuously held in the participant wallet. A cycle cannot proceed to a return unless the required ABC deposit is received and finalized by the published deadline. The programme must publish its cancellation/expiry and any recovery rule before live offers are enabled.

### Document status decision

The owner has approved these documents as operational working copies. That owner approval is recorded and does not need to be requested again. Written counsel review and sign-off remain required before publication or participant acceptance in each country to be served. These documents must not be described as a legal opinion, regulator approval, proof of licensing, or proof that the programme is lawful in every jurisdiction. Existing factual placeholders (legal entity/address, governing law, retention, processors and privacy operations) remain visibly incomplete rather than fabricated.

**Phase 4 status: INTERNAL DOCUMENT REVIEW COMPLETE — owner-approved working copies recorded; counsel sign-off remains outstanding before publication or participant acceptance.**

## Source register (official / primary sources)

- Nigeria SEC, “SEC Nigeria Grants Approvals to Digital Asset Exchanges and Other Virtual Asset Service Providers” (2026/2027 update): https://www.sec.gov.ng/for-investors/keep-track-of-circulars/sec-nigeria-grants-approvals-to-digital-asset-exchanges-and-other-virtual-asset-service-providers/
- Nigeria Revenue Service, VASP FAQs: https://www.nrs.gov.ng/vasp/faqs
- Nigeria Tax Administration Act 2025, section 79: https://www.nrs.gov.ng/uploads/NIGERIA_TAX_ADMINISTRATION_ACT_2025_8c945071a7.pdf
- EU MiCA Article 59: https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/mica/article-59-authorisation
- ESMA, end of MiCA transitional periods, 17 April 2026: https://www.esma.europa.eu/sites/default/files/2026-04/ESMA75-113276571-1679_Statement_on_the_end_of_transitional_periods_under_MiCA.pdf
- UK FCA, cryptoasset financial promotions: https://www.fca.org.uk/firms/cryptoassets
- US SEC, transactions involving crypto assets (22 April 2026): https://www.sec.gov/resources-small-businesses/capital-raising-building-blocks/transactions-involving-crypto-assets
- FinCEN, virtual-currency administrator/exchanger guidance: https://www.fincen.gov/resources/statutes-regulations/guidance/application-fincens-regulations-persons-administering
- Algeria, Official Journal Law No. 25-10 (24 July 2025): https://www.joradp.dz/FTP/jo-francais/2025/F2025048.PDF
- Bangladesh Bank, FE Circular No. 24 (15 September 2022): https://www.bb.org.bd/mediaroom/circulars/fepd-2/oct292026fepd-209e.pdf
- China, Library of Congress Global Legal Monitor (21 May 2026): https://www.loc.gov/item/global-legal-monitor/2026-05-21/china-cryptocurrency-ban-extended-to-stablecoins-and-rwa-tokenization/
- Central Bank of Egypt, warning statement: https://www.cbe.org.eg/en/news-publications/news/2022/09/12/warning-statement
- Kuwait Ministry of Commerce and Industry, Ministerial Circular No. 1 of 2023: https://api.moci.gov.kw/en/news/194/
- Nepal Rastra Bank, virtual-assets strategic analysis press note (2026): https://www.nrb.org.np/contents/uploads/2026/01/Press-Note-on-Strategic-Analysis-Virtual-Assets.pdf

## Final status and boundaries

- Phase 1: COMPLETE.
- Phase 2: COMPLETE as a global-intent access and affirmative-consent model, subject to mandatory legal restrictions.
- Phase 3: COMPLETE as a compliance-risk assessment; registrations and operational controls are not claimed complete.
- Phase 4: COMPLETE as an internal review of the existing working documents.
- Written counsel sign-off is required for every intended service country, including the operator's home/base jurisdiction. The owner's approval to proceed is already confirmed; do not ask for owner re-approval.
- No production settings, country allowlist, website, database, deployment or financial-execution control was changed by this document.
- Live trading remains disabled pending the separate technical and owner-controlled activation process.
