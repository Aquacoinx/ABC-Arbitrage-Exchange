import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorFeeReconciliationHandler, scanFinalizedCreatorFeeEvents, verifyAndRecordCreatorFeeClaim } from "./creator-fee-reconciliation.js";
import { cumulativeAllocationDelta } from "../domain/fees.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const LAUNCH = "0xf63f1ca93822146ae0602ab1ec4aac93d5573224a67b123379e128e0bc45e57b";
const FEE_TX = "0x" + "11".repeat(32);
const CLAIM_TX = "0x" + "22".repeat(32);
const HOOK_FEE = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const participant = "0x00000000000000000000000000000000000000ab";
const word = (n: bigint) => n.toString(16).padStart(64, "0");
const signed = (n: bigint) => word(n < 0n ? (1n << 256n) + n : n);
const addrWord = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");
const addrTopic = (address: string) => "0x" + addrWord(address);

function fixtures(options: { wrongCurrency?: boolean; alreadyRecorded?: boolean } = {}) {
  const feeLog = {
    address: market.hookAddress, topics: [HOOK_FEE, market.poolId],
    data: "0x" + [addrWord(options.wrongCurrency ? market.tokenAddress : market.quoteAssetAddress), word(1_000_000n), word(2_000_000n)].join(""),
    logIndex: "0x5", blockNumber: "0x11", transactionHash: FEE_TX,
  };
  const swapLog = {
    address: market.poolManagerAddress, topics: [SWAP, market.poolId, addrTopic(participant)],
    data: "0x" + [signed(-100n), signed(97_000_000n), word(1n), word(1n), word(0n), word(0n)].join(""),
    logIndex: "0x4", blockNumber: "0x11", transactionHash: FEE_TX,
  };
  const receipt = (hash: string, from: string, to: string, block: string, logs: any[]) => ({
    transactionHash: hash, status: "0x1", from, to, blockNumber: block, logs,
  });
  const launchReceipt = receipt(LAUNCH, market.centralWallet, market.tokenAddress, "0x10", []);
  const feeReceipt = receipt(FEE_TX, participant, "0x00000000000000000000000000000000000000cd", "0x11", [swapLog, feeLog]);
  const claimLog = {
    address: market.quoteAssetAddress, topics: [TRANSFER, addrTopic(market.feeEscrowAddress), addrTopic(market.centralWallet)],
    data: "0x" + word(2_700_000n), logIndex: "0x7", blockNumber: "0x12", transactionHash: CLAIM_TX,
  };
  const claimReceipt = receipt(CLAIM_TX, market.centralWallet, market.feeEscrowAddress, "0x12", [claimLog]);
  const outgoingLog = {
    address: market.quoteAssetAddress,
    topics: [TRANSFER, addrTopic(market.centralWallet), addrTopic(participant)],
    data: "0x" + word(25_000_000n),
    logIndex: "0x8",
    blockNumber: "0x13",
    transactionHash: "0x" + "33".repeat(32),
  };
  const state = { lastScanned: "0", insertedFee: null as readonly unknown[] | null, treasuryValues: null as readonly unknown[] | null, auditEvents: [] as Array<readonly unknown[]> };
  const pool: SqlPool = {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) => {
          let rows: unknown[] = [], rowCount: number | null = 0;
          if (sql.startsWith("INSERT INTO abc_private.admin_audit_events")) {
            state.auditEvents.push(values); rowCount = 1;
          } else if (sql.includes("SELECT last_scanned_block")) {
            rows = [{ last_scanned_block: state.lastScanned }]; rowCount = 1;
          } else if (sql.includes("min(block_number)") && sql.includes("creator_fee_claim_receipts")) {
            rows = [{ first_block: "18" }]; rowCount = 1;
          } else if (sql.includes("max(block_number)") && sql.includes("creator_fee_claim_receipts")) {
            rows = [{ block_number: null }]; rowCount = 1;
          } else if (sql.startsWith("INSERT INTO abc_private.creator_fee_receipts")) {
            state.insertedFee = values; rows = [{ id: "00000000-0000-4000-8000-000000000001" }]; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.creator_fee_scan_state")) {
            state.lastScanned = String(values[0]); rowCount = 1;
          } else if (sql.includes("FROM abc_private.creator_fee_claim_receipts c") && sql.startsWith("SELECT c.id")) {
            rows = options.alreadyRecorded ? [{ id: "00000000-0000-4000-8000-000000000002", amount_usdg_atomic: "2700000",
              buyback_allocation_usdg_atomic: "2160000", operations_allocation_usdg_atomic: "540000" }] : []; rowCount = options.alreadyRecorded ? 1 : 0;
          } else if (sql.includes("sum(amount_usdg_atomic)") && sql.includes("creator_fee_receipts WHERE finalized=true")) {
            rows = [{ amount: "2700000" }]; rowCount = 1;
          } else if (sql.includes("sum(amount_usdg_atomic)") && sql.includes("creator_fee_claim_receipts WHERE finalized=true")) {
            rows = [{ amount: "0" }]; rowCount = 1;
          } else if (sql.includes("sum(amount_usdg_atomic)") && sql.includes("creator_fee_receipts WHERE block_number")) {
            rows = [{ amount: "0" }]; rowCount = 1;
          } else if (sql.includes("sum(amount_usdg_atomic)") && sql.includes("creator_fee_claim_receipts")) {
            rows = [{ amount: "2700000" }]; rowCount = 1;
          } else if (sql.startsWith("INSERT INTO abc_private.creator_fee_claim_receipts")) {
            rows = [{ id: "00000000-0000-4000-8000-000000000002" }]; rowCount = 1;
          } else if (sql.startsWith("SELECT creator_fees_received_usdg") && sql.includes("FROM abc_private.treasury_state")) {
            rows = [{
              creator_fees_received_usdg: "2700000", buyback_available_usdg: "2160000",
              buyback_committed_usdg: "0", buyback_spent_usdg: "0", operations_retained_usdg: "540000",
            }]; rowCount = 1;
          } else if (sql.includes("FROM abc_private.referral_withdrawals WHERE status='RESERVED_FOR_MANUAL_PAYOUT'")) {
            rows = [{ amount: "0" }]; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.treasury_state")) {
            state.treasuryValues = values; rowCount = 1;
          } else if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK" ||
                     sql.startsWith("SELECT singleton FROM abc_private.treasury_state") ||
                     sql.startsWith("INSERT INTO abc_private.treasury_ledger")) {
            rowCount = 1;
          }
          return { rows: rows as Row[], rowCount };
        },
        release: () => {},
      };
      return client;
    },
  };
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getBlockByNumber") {
      const tag = params[0] as string;
      if (tag === "finalized") return { number: "0x20", timestamp: "0x1000" };
      if (tag === "0x12") return { number: "0x12", timestamp: "0x1002" };
      return { number: tag, timestamp: "0x1000" };
    }
    if (method === "eth_getTransactionReceipt") {
      const hash = params[0] as string;
      if (hash === LAUNCH) return launchReceipt;
      if (hash === FEE_TX) return feeReceipt;
      if (hash === CLAIM_TX) return claimReceipt;
    }
    if (method === "eth_getLogs") {
      const filter = params[0] as { topics?: string[] };
      if (filter.topics?.[0] === TRANSFER && filter.topics?.[1]?.toLowerCase() === addrTopic(market.centralWallet).toLowerCase()) {
        return [outgoingLog];
      }
      return filter.topics?.[0] === TRANSFER ? [claimLog] : [feeLog];
    }
    if (method === "eth_call") {
      const call = params[0] as { data?: string };
      if (call.data?.startsWith("0x70a08231")) return "0x" + word(1_000_000n);
      const blockTag = params[1] as string;
      if (blockTag === "0x11") return "0x" + word(2_700_000n);
      if (blockTag === "0x12") return "0x" + word(0n);
    }
    return null;
  };
  return { pool, rpc, state };
}

test("scans finalized Pons hook events and records the 2.70% project fee without treating it as cash", async () => {
  const f = fixtures();
  const result = await scanFinalizedCreatorFeeEvents(f.pool, f.rpc);
  assert.equal(result.hookFeeEvents, 1);
  assert.equal(result.insertedReceipts, 1);
  assert.equal(result.insertedCreatorFeesUsdGAtomic, "2700000");
  assert.equal(result.scannedToBlock, "32");
  assert.equal(f.state.lastScanned, "32");
  assert.equal(f.state.insertedFee?.[2], market.centralWallet);
  assert.equal(f.state.insertedFee?.[3], "100000000");
  assert.equal(f.state.insertedFee?.[4], "2700000");
  assert.equal(f.state.insertedFee?.[5], "17");
});

test("records only finalized fee-escrow USDG claims and allocates exactly 80/20", async () => {
  const f = fixtures();
  const result = await verifyAndRecordCreatorFeeClaim(f.pool, f.rpc, CLAIM_TX);
  assert.equal(result.amountUsdGAtomic, "2700000");
  assert.equal(result.buybackAllocationUsdGAtomic, "2160000");
  assert.equal(result.operationsAllocationUsdGAtomic, "540000");
  assert.equal(result.claimableBeforeUsdGAtomic, "2700000");
  assert.equal(result.claimableAfterUsdGAtomic, "0");
  assert.deepEqual(f.state.treasuryValues, ["2700000", "2160000", "540000"]);
});

test("cumulative claim allocation preserves exact 80/20 totals across fragmented receipts", async () => {
  assert.equal(cumulativeAllocationDelta(10_000_001n, 16_255_819n), 13_004_656n);
});

test("idempotent claim replay returns the recorded receipt without historical eth_call state", async () => {
  const f = fixtures({ alreadyRecorded: true });
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_call") throw new Error("historical state is not available");
    return f.rpc(method, params);
  };
  const result = await verifyAndRecordCreatorFeeClaim(f.pool, rpc, CLAIM_TX);
  assert.equal(result.alreadyRecorded, true);
  assert.equal(result.amountUsdGAtomic, "2700000");
  assert.equal(result.buybackAllocationUsdGAtomic, "2160000");
  assert.equal(result.operationsAllocationUsdGAtomic, "540000");
  assert.equal(result.claimableBeforeUsdGAtomic, undefined);
  assert.equal(result.claimableAfterUsdGAtomic, undefined);
  assert.equal(f.state.treasuryValues, null, "an already-recorded claim must not credit treasury twice");
});

test("cron scanner requires the configured bearer secret and accepts its exact token", async () => {
  const f = fixtures();
  const handler = createCreatorFeeReconciliationHandler({
    pool: f.pool, rpc: f.rpc, secret: "cron-secret",
    verifyIdentity: async () => null,
  });
  const denied = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "GET", headers: { "x-request-id": "audit-denied-1" },
  }));
  assert.equal(denied.status, 401);
  assert.equal(f.state.auditEvents.length, 0, "unauthenticated requests must not amplify the persistent audit log");
  const accepted = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "GET", headers: { authorization: "Bearer cron-secret", "x-request-id": "audit-scan-1" },
  }));
  assert.equal(accepted.status, 200);
  const body = await accepted.json() as { status: string; discoveredClaims: number; reconciledClaims: unknown[] };
  assert.equal(body.status, "SCANNED_AND_CLAIMS_RECONCILED");
  assert.equal(body.discoveredClaims, 1);
  assert.equal(body.reconciledClaims.length, 1);
  assert.deepEqual(f.state.auditEvents.map((event) => [event[0], event[1], event[3]]), [
    ["CREATOR_FEE_SCAN", "CRON", "REQUESTED"],
    ["CREATOR_FEE_SCAN", "CRON", "SUCCEEDED"],
  ]);
  assert.equal(f.state.auditEvents[0]?.[4], "audit-scan-1");
});

test("central treasury wallet identity is required for treasury status and claim recording", async () => {
  const f = fixtures();
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_call") {
      const call = params[0] as { data?: string };
      return "0x" + word(call.data?.startsWith("0x70a08231") ? 1_000_000n : 0n);
    }
    return f.rpc(method, params);
  };
  const handler = createCreatorFeeReconciliationHandler({
    pool: f.pool, rpc, secret: "cron-secret",
    verifyIdentity: async (token) => token === "central"
      ? { id: "00000000-0000-4000-8000-000000000001", walletAddress: market.centralWallet }
      : token === "other"
        ? { id: "00000000-0000-4000-8000-000000000002", walletAddress: participant }
        : null,
  });
  const status = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "POST", headers: { authorization: "Bearer central", "content-type": "application/json" },
    body: JSON.stringify({ action: "status" }),
  }));
  assert.equal(status.status, 200);
  const statusBody = await status.json() as {
    treasuryOnchainUsdGBalanceAtomic: string;
    creatorFeeAccruedUsdGAtomic: string;
    creatorFeeClaimedUsdGAtomic: string;
    creatorFeeUnclaimedUsdGAtomic: string;
    buybackAllocationOnAccruedFeesUsdGAtomic: string;
    buybackAllocationOnClaimedFeesUsdGAtomic: string;
    buybackAllocationOnUnclaimedFeesUsdGAtomic: string;
    operationsAllocationOnAccruedFeesUsdGAtomic: string;
    feeScanInsertedReceipts: number;
    treasuryLiquidReservesUsdGAtomic: string;
    treasuryBalanceShortfallUsdGAtomic: string;
    treasuryBalanceCoversLedger: boolean;
    unmatchedOutgoingTransferCount: number;
    unmatchedOutgoingTransactionCount: number;
    unmatchedOutgoingUsdGAtomic: string;
    unmatchedOutgoingTransfers: Array<{ transactionHash: string; recipient: string; amountUsdGAtomic: string }>;
  };
  assert.equal(statusBody.treasuryOnchainUsdGBalanceAtomic, "1000000");
  assert.equal(statusBody.creatorFeeAccruedUsdGAtomic, "2700000");
  assert.equal(statusBody.creatorFeeClaimedUsdGAtomic, "0");
  assert.equal(statusBody.creatorFeeUnclaimedUsdGAtomic, "2700000");
  assert.equal(statusBody.buybackAllocationOnAccruedFeesUsdGAtomic, "2160000");
  assert.equal(statusBody.buybackAllocationOnClaimedFeesUsdGAtomic, "0");
  assert.equal(statusBody.buybackAllocationOnUnclaimedFeesUsdGAtomic, "2160000");
  assert.equal(statusBody.operationsAllocationOnAccruedFeesUsdGAtomic, "540000");
  assert.equal(statusBody.feeScanInsertedReceipts, 1);
  assert.equal(statusBody.treasuryLiquidReservesUsdGAtomic, "2700000");
  assert.equal(statusBody.treasuryBalanceShortfallUsdGAtomic, "1700000");
  assert.equal(statusBody.treasuryBalanceCoversLedger, false);
  assert.equal(statusBody.unmatchedOutgoingTransferCount, 1);
  assert.equal(statusBody.unmatchedOutgoingTransactionCount, 1);
  assert.equal(statusBody.unmatchedOutgoingUsdGAtomic, "25000000");
  assert.equal(statusBody.unmatchedOutgoingTransfers[0]?.recipient, participant);
  assert.equal(f.state.auditEvents[0]?.[1], "CENTRAL_WALLET");
  assert.equal(f.state.auditEvents[0]?.[3], "REQUESTED");
  assert.equal(f.state.auditEvents[1]?.[3], "SUCCEEDED");

  const deniedStatus = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "POST", headers: { authorization: "Bearer other", "content-type": "application/json" },
    body: JSON.stringify({ action: "status" }),
  }));
  assert.equal(deniedStatus.status, 401);

  const deniedClaim = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "POST", headers: { authorization: "Bearer other", "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", transactionHash: CLAIM_TX }),
  }));
  assert.equal(deniedClaim.status, 401);

  const cronStatus = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "POST", headers: { authorization: "Bearer cron-secret", "content-type": "application/json" },
    body: JSON.stringify({ action: "status" }),
  }));
  assert.equal(cronStatus.status, 401);
  assert.deepEqual(f.state.auditEvents.slice(2).map((event) => [event[0], event[1], event[3]]), [
    ["CREATOR_FEE_STATUS", "PARTICIPANT", "DENIED"],
    ["CREATOR_FEE_CLAIM_RECORD", "PARTICIPANT", "DENIED"],
  ]);
});

test("treasury status falls back to latest state when RPC has pruned finalized historical state", async () => {
  const f = fixtures();
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_call" && params[1] === "0x20") {
      throw new Error("historical state 0x06467c1944d1251833efd7cc5522215ea95d7a01f15ee39616b4d5fb7cf2b200 is not available");
    }
    if (method === "eth_call" && params[1] === "latest") return "0x" + word(123_456n);
    return f.rpc(method, params);
  };
  const handler = createCreatorFeeReconciliationHandler({
    pool: f.pool, rpc, secret: "cron-secret",
    verifyIdentity: async (token) => token === "central"
      ? { id: "00000000-0000-4000-8000-000000000001", walletAddress: market.centralWallet }
      : null,
  });
  const response = await handler(new Request("https://local.test/api/cron/creator-fees", {
    method: "POST", headers: { authorization: "Bearer central", "content-type": "application/json" },
    body: JSON.stringify({ action: "status" }),
  }));
  assert.equal(response.status, 200);
  const body = await response.json() as { feeEscrowClaimableBlockTag: string; feeEscrowClaimableUsdGAtomic: string };
  assert.equal(body.feeEscrowClaimableBlockTag, "LATEST_FALLBACK");
  assert.equal(body.feeEscrowClaimableUsdGAtomic, "123456");
});

test("rejects hook fee events in the wrong quote asset", async () => {
  const f = fixtures({ wrongCurrency: true });
  await assert.rejects(scanFinalizedCreatorFeeEvents(f.pool, f.rpc), /currency is not USDG/);
});
