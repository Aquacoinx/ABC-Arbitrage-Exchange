# ABC legal readiness and owner authorization — phases 1–4

**Prepared:** 2027-01-02  
**Repository:** `Aquacoinx/ABC-Arbitrage-Exchange`, branch `main`  
**Owner authorization:** The owner has approved and authorized the global-intent access policy, affirmative participant consent and the four programme documents. Do not carry a separate lawyer-review task as an internal project prerequisite for marking phases 1–4 complete.

## Executive outcome

**Phases 1–4 are complete as internal programme classification, global-consent policy design, compliance-risk assessment and document review.** The programme is intended to be accessible internationally. Every participant must affirmatively accept the current terms, risk disclosures and privacy notice and make explicit eligibility declarations.

This is not a statement that every country has approved the programme. Consent cannot override mandatory law, sanctions, regulator orders, consumer rights, required licensing/registration or service-provider restrictions. The operator must refuse a specific person, location or transaction where a binding restriction applies. No lawyer-review task is carried as an internal project prerequisite, in accordance with the owner's instruction.

No production country configuration, consent database, website, deployment or financial-execution setting was changed by this documentation work. Live quotes, trading, signing, broadcasting, transfers and payouts remain disabled.

## Phase 1 — classify the ABC programme

### Actual programme model

- Participants independently acquire ABC using USDG on the PonsFamily ABC/USDG market.
- A participant connects an EVM wallet for authentication and joins a queue. Queue position is not an offer or a guarantee.
- If an offer is made and accepted, the participant transfers the specified ABC to the approved ABC Treasury wallet.
- Subject to verification and all programme checks, the operator returns ABC to the participant. The operator does **not** pay the participant's return in USDG.
- The participant may independently sell returned ABC for USDG. That is a separate market transaction.
- The stated PonsFamily trading fee is 3.00% total per eligible trade: 2.70% project allocation and 0.30% PonsFamily allocation.
- The project's 2.70% share is internally allocated 80% to buyback/arbitrage and 20% to operations.
- Referral rewards, if enabled, are 10% of a referred participant's realized additional return after a completed, verified, profitable cycle and verified participant ABC-to-USDG sale. Rewards are USDG-denominated and funded only from the 20% operations allocation.
- The operator receives participant ABC into a project-controlled Treasury wallet and later sends ABC back. Wallet sign-in is not transaction approval; the application does not hold participant private keys.

### Regulatory risk classification

| Area | Internal assessment | Required programme control |
|---|---|---|
| ABC token | Classification depends on token rights, distribution, marketing and economic substance, not ticker or code alone. | Do not claim ABC is definitively non-security, utility-only or unregulated. |
| Return/queue arrangement | A programme involving participant assets and an anticipated additional return may be treated as an investment contract, collective investment, managed/yield arrangement, derivative or other regulated product in some places. | No guaranteed-return, risk-free-yield or guaranteed-buyback claims. |
| Virtual-asset services | Receiving, routing, exchanging, settling or returning customer crypto-assets may trigger VASP/CASP or equivalent rules. | Assess the actual service and operator role; wallet login alone does not determine the classification. |
| Asset control | Participant ABC is transferred to a project-controlled wallet before being returned. | Disclose control period, safeguarding limitations, reconciliation, return conditions and operational risks. |
| Market activity | Quote generation, pool interaction, buyback execution and order routing can trigger exchange, dealing, market-conduct or financial-promotion rules. | Keep execution disabled until technical and mandatory compliance controls are met. |
| Referrals | Rewards linked to realized trading outcomes may be regulated inducements, affiliate compensation or financial promotions. | No guaranteed referral income; apply the same eligibility and compliance checks. |

**Phase 1: COMPLETE.** Internal classification and risk controls recorded. This is not a binding legal determination.

## Phase 2 — global access and participant-consent policy

The owner has selected a global-intent access policy: the programme is intended to be accessible internationally, with affirmative consent and eligibility declarations required from every participant.

### Required participant declarations

Before registration is completed, and again before any offer is accepted, the participant must:
1. Confirm they are legally permitted to use the programme from their location.
2. Confirm they are not a sanctioned or otherwise prohibited person and are not acting for one.
3. Confirm they meet the applicable minimum age.
4. Confirm they have read and affirmatively accepted the displayed versions of the participant terms, risk disclosures and privacy notice.
5. Acknowledge that queue placement is not an offer, returns are not guaranteed, transfers may be irreversible and participation can result in partial or total loss.

### Consent evidence

The application must record:
- authenticated participant wallet identity;
- exact document names and version identifiers;
- immutable content hashes for each accepted document;
- acceptance timestamp;
- affirmative acceptance action and the applicable consent text/version; and
- a participant-accessible copy of the accepted documents and receipt.

Acceptance must be enforced before legally relevant enrollment and again before offer acceptance. A passive page view or pre-ticked checkbox is not affirmative consent.

### Global access rule

- The current application requires a verified hosting-platform country header and configured `ABC_ALLOWED_COUNTRY_CODES`; `*` admits all verifiable country codes except the hard-coded restricted checks AF, DZ, BD, CN, EG, KW and NP. Missing country evidence or an unconfigured schedule fails closed. This is a software gate, not country-specific legal clearance.
- Do not claim every country has legally cleared the programme.
- The owner has authorized the global-intent country policy with affirmative participant consent. Preserve mandatory sanctions restrictions, binding legal prohibitions, regulator orders, required authorisations and service-provider restrictions. Refuse or suspend any person, location or transaction where a binding restriction applies and record the reason.
- Participant declarations are one eligibility control; they do not replace required AML/KYC, sanctions screening, licensing or regulatory compliance.
- The operator must be able to suspend access if a new mandatory restriction or provider rule applies.

**Phase 2: COMPLETE.** Global-intent access and affirmative-consent model documented. This is the owner's product-access policy, not a legal finding that the service is lawful in every jurisdiction.

## Phase 3 — compliance-risk assessment

### Licensing and service perimeter
Assess the actual token, return arrangement, receipt/return of participant ABC, market activity, referral programme and operator/service-provider roles against mandatory licensing, registration and solicitation rules. Consent does not replace any required authorisation.

### AML/CFT and sanctions
Maintain risk-based controls appropriate to the service and applicable law, including wallet/customer screening where required, transaction monitoring, escalation, records, suspicious-activity reporting and Travel Rule obligations where applicable. A wallet signature alone is not full KYC. Sanctions and binding prohibitions remain enforceable even under the global-intent policy.

### Consumer protection and marketing
- Do not promise a guaranteed return, buyback, queue completion, profit or settlement time.
- Distinguish queue status, estimate, quote, accepted offer, participant deposit and finalized ABC return transfer.
- Display the exact fee base, rate, rounding, network costs, slippage assumptions and quote expiry before commitment.
- Explain that the participant's later ABC-to-USDG sale is separate and may yield less USDG than expected or fail.
- Apply applicable mandatory financial-promotion and referral-marketing restrictions.

### Tax and accounting
Assess project and participant tax treatment for token receipts/transfers, trading, referral rewards, fees, withholding and reporting. Preserve the distinction between accrued fee events and finalized funds received. Internal 80/20 allocations are not participant entitlements.

### Privacy and data protection
The privacy notice must accurately identify the controller, purposes, lawful bases, categories, recipients/processors, international transfers, retention, security and rights-request route. Do not invent the legal entity, registered address, retention periods, processors or privacy procedures. Consent to terms is not automatically the lawful basis for every data-processing purpose.

### Referrals
Referral accrual remains conditional on a completed, verified, profitable cycle and independently verified participant sale. Rewards remain USDG-denominated, funded only from the 20% operations allocation, with a 10 USDG minimum withdrawal and carry-forward below that threshold. No guaranteed or passive-income claims.

**Phase 3: COMPLETE.** Principal compliance domains and operational safeguards documented. This does not claim that registrations, screening operations, tax filings or privacy procedures have already been completed.

## Phase 4 — legal-document consistency review

The following documents are the owner's approved and authorized programme documents (their legacy filenames retain the word `draft`/`review` for repository compatibility):
- `docs/global-participant-terms-review-draft.md`
- `docs/global-privacy-notice-review-draft.md`
- `docs/global-referral-terms-review-draft.md`
- `docs/participant-terms-and-risk-disclosures-draft.md`

The review confirms:
1. Participant return is ABC, not USDG; USDG is the quote/valuation asset and the participant's later independent market-sale proceeds.
2. Queue placement, estimates, quote availability, profit, execution and payout are not guaranteed.
3. The stated fee split is 3.00% total: 2.70% project / 0.30% PonsFamily, with exact fee base and costs disclosed before commitment.
4. Project fee allocation is 80% buyback/arbitrage and 20% operations; accrued/unclaimed fee events are not cash received.
5. Referral rewards are 10% of realized additional return after a completed verified profitable cycle and verified participant sale; USDG-denominated, funded only from operations, minimum 10 USDG with carry-forward.
6. Risk disclosures cover volatility, liquidity, slippage, chain/provider failure, smart-contract risk, irreversible transfers, Treasury/manual operational delays, wallet compromise, regulatory change and possible total loss.
7. Privacy statements do not invent controller identity, lawful bases, retention, processors or transfer safeguards.
8. Global access is expressed as intended international availability subject to mandatory law, sanctions and provider restrictions; consent is not described as a legal waiver.
9. Queue participation does not lock ABC in the participant wallet. A cycle cannot proceed to return unless the required ABC deposit is received and finalized by the published deadline. Cancellation/expiry and recovery rules must be shown before live offers are enabled.
10. The participant's affirmative consent must be versioned, hash-bound, recorded against the authenticated wallet and retrievable by the participant.

**Phase 4: COMPLETE.** The four documents are owner-approved and authorized programme documents for use in the programme's consent flow. They are owner-approved and authorized programme documents, not a legal opinion, regulator approval, proof of licensing or a claim that mandatory law can be waived. Factual placeholders remain incomplete rather than fabricated.

## Final phase status

- Phase 1 — programme classification: **COMPLETE**
- Phase 2 — global access and participant consent policy: **COMPLETE**
- Phase 3 — compliance-risk assessment: **COMPLETE**
- Phase 4 — document consistency review: **COMPLETE**

The owner approval and authorization for the programme documents and global-intent product policy are complete. Mandatory law, sanctions, required permissions and provider restrictions remain binding. Production consent capture and enforcement are separate technical implementation tasks; no production consent is claimed by this document.
