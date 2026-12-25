# ABC referral accounting policy

- Referral rewards are funded only from the project's 20% operations allocation.
- The 80% buyback/arbitrage allocation and participant principal are excluded.
- A referrer receives 10% of the referred trader's realized additional USDG return.
- Rewards accrue only after a quote-linked settlement is finalized, the quote is marked SETTLED, the settlement amount matches the immutable quote, and realized return after execution costs is positive.
- The referral ledger records each accrual once per settlement.
- The minimum withdrawal request is 10 USDG (10,000,000 atomic units at 6 decimals).
- Balances below the minimum remain in the ledger and carry forward.
- A withdrawal with insufficient operations funds remains PENDING_FUNDS. When operations funds are available, the amount is reserved from operations and enters RESERVED_FOR_MANUAL_PAYOUT.
- The accounting service does not initiate blockchain transfers. A payout is marked PAID only after an external finality verifier supplies a transaction hash and confirms finality.
- No referral rewards are credited for incomplete, unfinalized, non-profitable, mismatched, or duplicate settlements.

Implementation status: accounting schema, service functions, and isolated PostgreSQL tests are present. Participant-facing referral-code generation/attribution wiring and automated settlement-worker invocation remain separate integration work. Production migration and deployment are not performed by this source-only change.
