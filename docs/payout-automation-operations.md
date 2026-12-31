# ABC automated payout signer operations

## Signing roles

The payout service uses two independent secp256k1 keys:

- **Executor key** (`ABC_PAYOUT_EXECUTOR_PRIVATE_KEY`): signs the EIP-1559 transaction that calls the payout vault.
- **Policy key** (`ABC_PAYOUT_POLICY_PRIVATE_KEY`): signs the exact EIP-712 payout authorization accepted by the vault.

The corresponding public addresses are configured separately:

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

## Activation boundary

The payout worker reports missing vault, RPC, executor, or signer configuration. A missing configuration is not silently treated as a healthy run. Signing and broadcasting remain disabled unless all explicit production flags are enabled and the emergency pause is false. Code deployment or green CI does not authorize enabling those flags or moving funds.