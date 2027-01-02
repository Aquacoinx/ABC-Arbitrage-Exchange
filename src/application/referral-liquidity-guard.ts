import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

export async function verifyLiveOperationsLiquidity(input: {
  pool: SqlPool;
  rpc: RpcTransport;
  expectedChainId: bigint;
  quoteAssetAddress: string;
  centralWallet: string;
}): Promise<boolean> {
  try {
    const chainId = BigInt(String(await input.rpc("eth_chainId", [])));
    if (chainId !== input.expectedChainId) return false;
    if (!/^0x[0-9a-f]{40}$/i.test(input.quoteAssetAddress) ||
        !/^0x[0-9a-f]{40}$/i.test(input.centralWallet)) return false;
    const addressWord = input.centralWallet.slice(2).toLowerCase().padStart(64, "0");
    const rawBalance = await input.rpc("eth_call", [{
      to: input.quoteAssetAddress, data: "0x70a08231" + addressWord,
    }, "latest"]);
    if (typeof rawBalance !== "string" || !/^0x[0-9a-f]{64}$/i.test(rawBalance)) return false;
    const client = await input.pool.connect();
    try {
      // Referral liabilities are funded only by the 20% operations allocation.
      // The 80% buyback budget is deliberately excluded from referral liquidity.
      const reserve = await client.query<{ accounted: string }>(
        `SELECT (
           operations_retained_usdg +
           COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.referral_withdrawals
                     WHERE status='RESERVED_FOR_MANUAL_PAYOUT'),0)
         )::text AS accounted
         FROM abc_private.treasury_state WHERE singleton=true`,
      );
      if (!reserve.rows[0]) return false;
      return BigInt(rawBalance) >= BigInt(reserve.rows[0].accounted);
    } finally {
      client.release();
    }
  } catch {
    return false;
  }
}
