import { emptyTreasury, recordVerifiedReceipt } from "../domain/treasury.js";
import { issueQuote } from "../domain/quote.js";

/** Synthetic values for local rehearsal only; never market evidence or production treasury funds. */
export const ABC_SYNTHETIC_QUOTE_FIXTURE = Object.freeze({
  id: "ABC-SYNTHETIC-100-USDG-ROUNDTRIP-v1",
  wallet: "0x00000000000000000000000000000000000000f1",
  treasuryReceiptUsdGAtomic: 100_000n,
  purchaseCostUsdGAtomic: 10_000n,
  buybackProceedsUsdGAtomic: 10_300n,
  abcQuantityAtomic: 1_000_000n,
  executionCostsUsdGAtomic: 0n,
  now: 1_800_000_000_000,
  ttlMs: 60_000,
});

export function createSyntheticQuoteRehearsalHandler() {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return Response.json({ error: "METHOD_NOT_ALLOWED", label: "TEST_ONLY" }, { status: 405 });
    }
    let body: unknown;
    try { body = await request.json(); } catch {
      return Response.json({ error: "INVALID_JSON", label: "TEST_ONLY" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || !("fixtureId" in body) ||
        body.fixtureId !== ABC_SYNTHETIC_QUOTE_FIXTURE.id) {
      return Response.json({ error: "UNKNOWN_TEST_FIXTURE", label: "TEST_ONLY" }, { status: 400 });
    }
    const f = ABC_SYNTHETIC_QUOTE_FIXTURE;
    const seeded = recordVerifiedReceipt(emptyTreasury(), f.treasuryReceiptUsdGAtomic);
    const result = issueQuote(seeded, {
      id: f.id, wallet: f.wallet, purchaseCostUsdG: f.purchaseCostUsdGAtomic,
      buybackProceedsUsdG: f.buybackProceedsUsdGAtomic,
      executionCostsUsdG: f.executionCostsUsdGAtomic,
      abcQuantityAtomic: f.abcQuantityAtomic, now: f.now, ttlMs: f.ttlMs,
    }, {
      minimumNetReturnBps: 200n, maximumNetReturnBps: 500n, maximumQuoteTtlMs: 300_000,
      walletLimit: { maxRolling24hUsdGAtomic: 50_000n },
    }, []);
    return Response.json({
      label: "TEST_ONLY_SYNTHETIC_DATA",
      executionEnabled: false,
      marketEvidence: "NOT_USED",
      quote: {
        id: result.quote.id,
        wallet: result.quote.wallet,
        purchaseCostUsdGAtomic: result.quote.purchaseCostUsdG.toString(),
        buybackProceedsUsdGAtomic: result.quote.buybackProceedsUsdG.toString(),
        abcQuantityAtomic: result.quote.abcQuantityAtomic.toString(),
        netReturnUsdGAtomic: result.quote.netReturnUsdG.toString(),
        netReturnBps: result.quote.netReturnBps.toString(),
        expiresAt: result.quote.expiresAt,
      },
      syntheticTreasury: {
        totalProjectReceiptUsdGAtomic: result.treasury.totalCreatorFeesReceived.toString(),
        buybackAllocatedUsdGAtomic: result.treasury.reserves.buyback.toString(),
        operationsAllocatedUsdGAtomic: result.treasury.reserves.operations.toString(),
        committedUsdGAtomic: result.treasury.reserves.committed.toString(),
      },
    }, { status: 200, headers: { "cache-control": "no-store" } });
  };
}
