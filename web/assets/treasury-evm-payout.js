const ADDRESS = /^0x[0-9a-f]{40}$/i;
const USDG_ADDRESS = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

/**
 * Fail-closed compatibility stub. The former implementation transferred USDG
 * directly from the Treasury EOA, bypassing contract-enforced payout rules.
 * Do not restore direct token transfers. Re-enable this adapter only after it
 * calls a deployed, independently verified ABCRecipientTreasuryVault.
 */
export function createTreasuryEvmPayoutAdapter(input) {
  const treasury = String(input.treasuryAddress ?? "").toLowerCase();
  const token = String(input.quoteAssetAddress ?? USDG_ADDRESS).toLowerCase();
  if (!ADDRESS.test(treasury) || token !== USDG_ADDRESS) {
    throw new Error("Invalid ABC treasury or USDG token configuration");
  }

  return {
    async submit() {
      throw new Error(
        "Direct Treasury EOA USDG payouts are disabled. The ABC Treasury vault must be deployed, verified and configured before payouts can be enabled."
      );
    }
  };
}

export const createTreasuryEvmPayoutAdapter = createTreasuryEvmPayoutAdapter;
