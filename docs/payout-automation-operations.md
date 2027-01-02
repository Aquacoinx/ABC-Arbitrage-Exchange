# ABC automated payout signer operations

## Signing roles

The payout service uses two independent secp256k1 keys:

- **Executor key** (`ABC_PAYOUT_EXECUTOR_PRIVATE_KEY`): signs the EIP-1559 transaction that calls the payout vault.
- **Policy key** (`ABC_PAYOUT_POLICY_PRIVATE_KEY`): signs the exact EIP-712 payout authorization accepted by the vault.

The Treasury vault owner is an administrative authority only; it is not a participant deposit wallet, a payout recipient, or either signing key. The participant-facing wallet model has two operational addresses: the ABC Treasury wallet receives participant ABC and sends ABC back after verified settlement; the market-buyback wallet purchases ABC for Treasury inventory. The deployed vault and its internal signing roles remain implementation details and must not be presented as additional participant wallets.

The corresponding internal signer public addresses are configured separately:

- `ABC_PAYOUT_EXECUTOR_ADDRESS`
- `ABC_PAYOUT_POLICY_SIGNER_ADDRESS`

At runtime, the service derives each address from its private key and rejects any mismatch. The two derived addresses must differ from one another and from the Treasury owner wallet. The vault's on-chain `payoutExecutor()` and `payoutSigner()` values must match these configured addresses before execution can proceed.

## Creating the two signer wallets

From a trusted local checkout, run `npm install` once, then `npm run abc:generate-payout-signers`. This uses the operating system's cryptographic randomness through viem, makes no network calls, and prints two independent private keys plus their public addresses. Run it only in a private local terminal. Do not run it in GitHub Actions, Vercel, a shared shell, or this chat. Copy the four values directly into the matching Vercel Production environment variables, then clear the terminal scrollback. Do not commit or send the output. The script does not save keys to disk.

## Secret handling

Set both private-key variables only as encrypted **Vercel Production environment secrets**. Do not put them in GitHub Actions secrets, repository files, local source files, browser code, logs, issue comments, or ChatGPT messages. Never share a seed phrase or private key in chat.

Use two dedicated wallets with only their intended signer roles. Do not use the Treasury owner wallet's private key for either role. Keep the Treasury owner identity separate.

This local runtime signing design avoids AWS KMS and its additional service/cost. It is not equivalent to hardware-backed key custody: the application runtime can access the private keys while processing a payout. Anyone who compromises the production runtime or its environment could potentially use those keys. Limit Vercel project access, restrict who can edit Production environment variables, use dedicated low-privilege signer wallets, and rotate keys if exposure is suspected.

## Scheduler authentication

The Vercel endpoint reads `CRON_SECRET`. The GitHub Actions workflow reads the repository secret named `ABC_CRON_SECRET` and passes its value as the bearer token. The names are intentionally different; the **secret values must be identical**. GitHub does not expose secret values for comparison, so verify the value entered in Vercel and GitHub through the respective settings interfaces. Never print either value in logs.

## Vault deployment preparation (no-broadcast by default)

The canonical Robinhood Chain USDG contract is `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`. The deployment gate reads `decimals()` from that live contract and requires **6 decimals**. Therefore the vault limit `105_000_000` is exactly **105 USDG**. Never substitute a different USDG ticker/address or infer decimals from a token name.

The reproducible Foundry script is `script/DeployABCRecipientTreasuryVault.s.sol`. It reads the existing Production role/address variable names directly: `ABC_PAYOUT_USDG_TOKEN_ADDRESS`, `ABC_EXECUTION_TREASURY_WALLET`, `ABC_PAYOUT_EXECUTOR_ADDRESS`, and `ABC_PAYOUT_POLICY_SIGNER_ADDRESS`. The canonical token, chain ID, six-decimal assumption, and 105 USDG maximum are fixed and checked in code; the contract itself also rejects any configured ceiling above 105 USDG. `ABC_VAULT_DEPLOYMENT_BROADCAST_APPROVED` is a separate explicit operator gate and must remain `false` for rehearsal.

Run `npm run abc:verify-usdg-decimals` for a live, read-only chain/token/decimal check. Then run the Foundry script against a local Robinhood Chain Anvil fork **without** `--broadcast`; the script simulates deployment, checks every constructor argument, and verifies the resulting vault getters and paused state. The script refuses any chain, token, role, decimal, or limit mismatch. Its broadcast branch requires the explicit environment gate to be true and a separately authorized operator action; this preparation approval does not satisfy that requirement.

After a separately authorized deployment, set `ABC_PAYOUT_VAULT_ADDRESS`, `ABC_PAYOUT_EXECUTOR_ADDRESS`, and `ABC_PAYOUT_POLICY_SIGNER_ADDRESS`, then run `npm run abc:verify-vault`. This is read-only and must confirm chain ID, live USDG decimals, owner, executor, policy signer, token, exact 105 USDG atomic limit, distinct roles, and `paused=true`. Any mismatch is a hard failure. Never unpause as part of verification.

## Activation boundary

The payout worker reports missing vault, RPC, executor, or signer configuration. A missing configuration is not silently treated as a healthy run. Signing and broadcasting remain disabled unless all explicit production flags are enabled and the emergency pause is false. Code deployment or green CI does not authorize enabling those flags or moving funds.