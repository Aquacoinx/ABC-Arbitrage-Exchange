# ABC participant terms and risk disclosures — owner-approved and authorized programme document

**Status: OWNER-APPROVED AND AUTHORIZED PROGRAMME DOCUMENT — NOT A LEGAL OPINION OR REGULATORY CLEARANCE**  
**Version:** 0.5-owner-approved-authorized  
**Programme:** ABC / USDG on Robinhood Chain (chain ID 4663)

This owner-approved and authorized document records the programme mechanics, global-intent access policy and consent disclosures. It does not establish regulatory permission or override mandatory law. It is not a legal opinion, offer document, investment recommendation, or confirmation that the programme may lawfully be offered in any jurisdiction.

## 1. Programme description

Participants may use their own wallet to acquire ABC through the PonsFamily market using USDG. If the programme later makes an offer, a participant may transfer the quoted ABC amount to the project treasury and receive the exact ABC return amount stated in the accepted quote, subject to verification and the offer terms. The operator does not send USDG as the participant's return. The participant may independently sell the returned ABC for USDG on the configured market.

The project may decline to make an offer. Queue position, analysis, indicative statistics, market conditions, and prior outcomes do not guarantee an offer, a return, execution, or a payout. The application does not custody participant private keys and wallet connection for sign-in is not transaction approval.

## 2. Trading fee disclosure

The current configured fee schedule is **3.00% total per eligible ABC trade**:
- **2.70%** allocated to the ABC project.
- **0.30%** allocated to PonsFamily.

Fees are denominated and settled in USDG. The fee is applied to each eligible trade, not just once per completed participant cycle. The exact fee base, rounding, timing, and any additional network or execution costs must be displayed clearly in the final offer and confirmed against the live market contract before launch. Do not infer a participant's total cost from a headline rate alone.

## 3. Treasury and referral disclosures

The project's 2.70% fee share is allocated:
- 80% of project fee receipts to the buyback/arbitrage reserve.
- 20% to project operations.

An accrued fee event or fee-escrow claimable balance is not the same as cash received. Offers are only available when the programme's safeguards verify the exact ABC return amount, the required ABC reserve and current market evidence. No offer is guaranteed. Internal fee allocations do not create a participant entitlement.

If the referral programme is enabled, a referrer may accrue 10% of a referred participant's realized additional return, only after a completed, verified profitable cycle. Referral rewards are denominated in USDG and funded only from the project's 20% operations allocation—not participant principal or the 80% buyback allocation. Eligibility, calculation base, caps, expiry, tax treatment, and withdrawal process require final approved terms. Referral rewards are not guaranteed.

## 4. Principal risks

Participation may result in partial or total loss of funds. Risks include, without limitation:
- ABC/USDG price volatility and market gaps.
- Insufficient liquidity, price impact, slippage, failed or delayed transactions.
- Network congestion, gas costs, chain reorganisation, RPC/provider outages, and smart-contract defects or exploits.
- Incorrect or stale market data, pool changes, fee changes, or execution costs exceeding estimates.
- Treasury reserve shortfalls, reconciliation delays, manual payout delays, and operational or cybersecurity incidents.
- Wallet compromise, phishing, loss of private keys, and irreversible on-chain transactions.
- Regulatory, tax, and legal changes.

Displayed estimates and historical statistics are not promises. A quote is valid only for its stated amount, price, costs, and expiry; it may expire or be withdrawn where the approved rules permit. No participant should commit funds they cannot afford to lose.

## 5. Participant responsibilities and settlement

Participants are responsible for reviewing the complete offer, fees, expiry, wallet destination, and transaction details before signing any on-chain transaction. The application must never ask a participant to reveal a seed phrase or private key.

A participant's buy and transfer transactions must be independently verified on-chain. The Treasury's ABC return transfer is a separate transaction and is not complete merely because a participant submitted a transaction hash. Completion requires a successful, finalized receipt matching the reserved ABC amount, recipient wallet and token contract. A participant's later ABC-to-USDG sale is a separate market transaction. The application records a settlement only after the required finalized transaction evidence and accounting checks pass. A displayed queue status is not proof of payment.

## 6. Data, account security, and support

Participant identity is linked to a verified Supabase Auth session and wallet identity. Private participant, quote, settlement, referral, and treasury records are held in the private database schema and are not intended to be directly accessible to browser-facing database roles. The final published notice must identify the data controller, purposes, lawful basis, retention period, processors, international transfers, data-subject rights, and contact channel.

The final version must include the project's legal entity name, registered address, support and complaints contact, governing law, dispute process, and any required risk warnings. Those facts have not been supplied or legally validated in this approved document and must not be invented.

## 7. Mandatory legal and compliance controls

The owner has approved the global-intent access policy and the use of affirmative participant consent; that owner approval is complete and must not be requested again. The production country gate uses the hosting platform's verified country header and `ABC_ALLOWED_COUNTRY_CODES`. A schedule of `*` permits all verifiable country codes except the hard-coded restricted-country checks AF, DZ, BD, CN, EG, KW and NP. Missing country evidence or an unconfigured schedule fails closed. This describes application behavior; it is not a legal opinion or a claim of universal legality. Before serving a country, the operator must obtain and retain written sign-off from qualified counsel for that country, including the operator's home/base jurisdiction. The wildcard must not be used to serve countries without that sign-off. Mandatory law, sanctions, regulator orders, required authorisations and provider restrictions remain binding. The operator must also maintain an ongoing assessment of mandatory requirements in the jurisdictions and marketing channels in which it operates:
1. Whether ABC, the programme, any buyback arrangement, or any return/queue structure is regulated as a security, investment product, collective investment arrangement, derivative, commodity interest, payment service, or other regulated activity.
2. Whether the operator or any service provider requires authorization, registration, licensing, local representation, or restrictions on solicitation.
3. Applicable AML/CFT, customer due diligence, sanctions screening, suspicious-activity reporting, and wallet-risk obligations.
4. Consumer-protection, unfair-terms, advertising, financial-promotion, cooling-off, complaint-handling, and risk-disclosure requirements.
5. Tax, accounting, withholding, referral/affiliate, and reporting treatment for participants, referrers, PonsFamily, and the project.
6. Privacy and data-protection requirements, including the applicable privacy notice, retention schedule, data processing agreements, and cross-border transfers.
7. Whether the referral programme and its marketing are permitted and what additional disclosures or restrictions apply.

The operator must maintain documented controls for applicable mandatory restrictions, sanctions, licensing and marketing rules. A participant's consent does not override mandatory legal requirements, sanctions, regulator orders or provider restrictions.

## 8. Release controls

This owner-approved and authorized programme document is not a legal opinion or regulatory clearance. Before publication or participant acceptance:
- Complete verified operator identity and required disclosures; apply mandatory legal, sanctions and provider restrictions.
- Assign a final version identifier and immutable content hash.
- Display the approved terms and exact fee disclosure before a participant joins or accepts an offer.
- Record affirmative acceptance against the authenticated participant and terms version.
- Retain evidence of acceptance and provide a copy to the participant.
- Keep quote issuance, live execution, signing, broadcasting, transfers and payouts disabled until the separately approved activation step. Verify the production consent and country-gate configuration. The owner's global-intent authorization does not override mandatory law, sanctions, required authorisations or provider restrictions.


## Global access and participant consent
The programme has a global-intent access policy, subject to mandatory law, sanctions, required authorisations and service-provider restrictions. Participant consent is additional and does not replace country-specific legal approval, mandatory law, sanctions or service-provider restrictions. Before registration and again before accepting an offer, each participant must affirmatively accept the displayed version of these terms, risk disclosures and privacy notice and confirm that they are legally permitted to use the service from their location, are not a sanctioned or prohibited person, are not acting for a prohibited person, and meet the applicable minimum age. The system must record the authenticated wallet identity, document versions and immutable content hashes, acceptance timestamp and affirmative action, and provide the participant with a copy. Consent is a participant representation; it does not legalise prohibited activity, replace a required licence or registration, waive mandatory consumer rights, or override sanctions or regulator orders. The operator may refuse or suspend service where a binding legal or provider restriction applies.
