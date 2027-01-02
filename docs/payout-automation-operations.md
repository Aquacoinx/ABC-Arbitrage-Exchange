# ABC Treasury participant-transfer operations

## Participant settlement asset and chain

Participant settlement is **ABC**, not USDG. ABC and USDG are both ERC-20 assets on Robinhood Chain (chain ID **4663**), but they have different token contracts. The participant settlement worker calls the ABC token contract directly; it does not call the legacy USDG recipient vault.

- ABC token: `ABC_PONS_V4_MARKET.tokenAddress`
- Participant settlement Treasury: `ABC_PONS_V4_MARKET.centralWallet` (`0x7d2fdbd9d99287c866f97fa161469ce828f52dfa`)
- Market-buyback wallet: `ABC_PONS_V4_MARKET.marketBuybackWallet` (separate; it replenishes Treasury ABC inventory)
- Treasury owner/admin: `ABC_PONS_V4_MARKET.treasuryOwnerWallet` (not a participant wallet or settlement signer)

## Central Treasury signer

The ABC transfer worker requires one EOA signing key, stored only as the encrypted Vercel Production secret:

- `ABC_CENTRAL_TREASURY_PRIVATE_KEY`

At runtime, the service derives the public address from this key and rejects it unless it exactly matches the configured central Treasury wallet. Never paste the private key into ChatGPT, GitHub, source files, CI logs, issue comments, or a shared terminal. Do not use the Treasury owner/admin key or the market-buyback wallet key as a substitute.

The key must actually control the configured central Treasury address. If that address is a contract wallet rather than an EOA, this direct EOA transfer path cannot sign as it; use that wallet's approved contract-execution mechanism instead. Do not change the configured Treasury address to work around a signer mismatch.

## Transaction limits

Set these as Vercel Production environment variables before enabling transfers:

- `ABC_PARTICIPANT_TRANSFER_MAX_GAS_LIMIT` — positive integer, no greater than `150000`
- `ABC_PARTICIPANT_TRANSFER_MAX_FEE_PER_GAS_WEI` — positive integer, no greater than `100000000000`
- `ABC_PARTICIPANT_TRANSFER_MAX_PRIORITY_FEE_PER_GAS_WEI` — positive integer, no greater than `10000000000` and no greater than the max fee

The worker checks chain ID, deployed ABC token code, central Treasury signer identity, the on-chain ABC balance, exact participant destination and amount, and the lifecycle's verified inventory reservation. It estimates gas and refuses terms outside these caps.

## Automated lifecycle

The scheduled Treasury-maintenance endpoint runs the ABC worker:

1. Opens the participant deposit window one hour before the selected expiry by moving eligible cycles from `HOLDING` to `DEPOSIT_REQUESTED`.
2. The website presents the exact unsigned ABC transfer from the participant to the central Treasury. The participant wallet signs and broadcasts it.
3. The website submits the transaction hash. The server verifies the finalized Robinhood Chain receipt, ABC token contract, participant sender, Treasury recipient, exact amount, and transfer event before crediting participant custody.
4. At expiry, a cycle with a verified Treasury ABC inventory reservation can enter `RETURN_QUEUED`; the worker sends the reserved ABC amount to the participant.
5. A cancellation in custody enters `CANCEL_REFUND_QUEUED`; the worker sends exactly the verified deposited ABC principal, without profit.
6. Before broadcasting, the worker stores the signed raw transaction and its deterministic hash in the private execution journal and records the cycle's submitted state. Ambiguous RPC outcomes are retried only by rebroadcasting that same raw transaction.
7. The worker reconciles only finalized receipts. It verifies the exact source, ABC token, recipient, amount and transfer event before recording settlement. Receipt reconciliation is idempotent.

The transfer worker does not invent a return amount. A normal participant return must already be `RETURN_QUEUED` with an active reservation whose amount matches the cycle's quoted ABC return. The reservation/quote path must create that state first; the worker will not guess a return rate or send an unreserved amount.

## Activation boundary

New ABC transfers require **all** of these production controls:

- `ABC_PARTICIPANT_ABC_TRANSFERS_ENABLED=true`
- `ABC_EXECUTION_ENABLED=true`
- `ABC_SIGNING_ENABLED=true`
- `ABC_BROADCASTING_ENABLED=true`
- `ABC_EMERGENCY_PAUSED=false`

Missing flags, signer material, gas caps, RPC, wrong chain, token code, signer mismatch, insufficient ABC balance, missing reservation, or unfinalized receipt all fail closed. Reconciliation and due-deposit scheduling can run while new transfers are disabled.

The current production safety settings must remain disabled until the complete quote-to-reservation-to-transfer lifecycle has passed integrated tests and a separate live-execution approval is given. A green CI run or code deployment does not authorize moving funds.

## Legacy USDG vault

`ABCRecipientTreasuryVault.sol`, `ABC_PAYOUT_EXECUTOR_PRIVATE_KEY`, and `ABC_PAYOUT_POLICY_PRIVATE_KEY` belong to the legacy USDG vault design. They are not used by the ABC participant-transfer worker and must not be treated as the participant settlement signer path. The USDG market-buyback flow remains a separate Treasury operation.
