import test from "node:test";
import assert from "node:assert/strict";
import { scanManualAbcReturnWalletFunding } from "./manual-abc-return-funding-worker.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlPool } from "./quote-issuer.js";

const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const word = (n: bigint) => n.toString(16).padStart(64, "0");
const hex = (n: bigint) => "0x" + n.toString(16);
const txHash = "0x" + "ab".repeat(32);
const launchBlock = 147_000_000n;
const latestBlock = 151_902_842n;
const finalizedBlock = latestBlock - 64n;

const launchLog = {
  address: market.tokenAddress,
  topics: [transferTopic, "0x" + "0".repeat(64), "0x" + market.centralWallet.slice(2).padStart(64, "0")],
  data: "0x" + word(1_000_000_000n),
  transactionHash: market.tokenLaunchTransactionHash,
  logIndex: "0x0",
  blockNumber: hex(launchBlock),
};

test("funding scanner fast-forwards genesis cursor to ABC launch and credits finalized central-wallet top-ups", async () => {
  const calls: string[] = [];
  let ledgerValues: readonly unknown[] | undefined;
  let cursorValue: unknown;
  let queriedRange: { fromBlock: string; toBlock: string } | undefined;

  const log = {
    address: market.tokenAddress,
    topics: [
      transferTopic,
      "0x" + market.centralWallet.slice(2).padStart(64, "0"),
      "0x" + market.marketBuybackWallet.slice(2).padStart(64, "0"),
    ],
    data: "0x" + word(750n),
    transactionHash: txHash,
    logIndex: "0x1",
    blockNumber: hex(147_086_107n),
  };

  const pool = {
    connect: async () => ({
      query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> => {
        calls.push(sql);
        if (sql.includes("SELECT last_scanned_block::text")) return { rows: [{ last_scanned_block: "33000" }] as Row[], rowCount: 1 };
        if (sql.includes("INSERT INTO abc_private.treasury_abc_inventory_ledger")) {
          ledgerValues = values;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("UPDATE abc_private.treasury_abc_funding_scan_cursor")) {
          cursorValue = values[0];
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => {},
    }),
  } as unknown as SqlPool;

  const rpc = async (method: string, params: unknown[] = []) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getTransactionReceipt" && params[0] === market.tokenLaunchTransactionHash) {
      return {
        status: "0x1",
        blockNumber: hex(launchBlock),
        transactionHash: market.tokenLaunchTransactionHash,
        logs: [launchLog],
      };
    }
    if (method === "eth_blockNumber") return hex(latestBlock);
    if (method === "eth_getLogs") {
      const filter = params[0] as { fromBlock: string; toBlock: string };
      queriedRange = { fromBlock: filter.fromBlock, toBlock: filter.toBlock };
      return [log];
    }
    if (method === "eth_getTransactionReceipt") {
      return { status: "0x1", blockNumber: log.blockNumber, transactionHash: txHash, logs: [log] };
    }
    if (method === "eth_getBlockByNumber") return { timestamp: "0x65" };
    throw new Error("Unexpected RPC " + method);
  };

  const result = await scanManualAbcReturnWalletFunding({
    pool, rpc: rpc as never, confirmations: 64, maxBlockRange: 5_000_000,
  });

  assert.equal(result.credited, 1);
  assert.equal(result.status, "SCANNED");
  assert.equal(result.scannedBlocks, Number(finalizedBlock - (launchBlock - 1n)));
  assert.equal(ledgerValues?.[1], "750");
  assert.equal(ledgerValues?.[2], txHash);
  assert.equal(cursorValue, finalizedBlock.toString());
  assert.deepEqual(queriedRange, { fromBlock: hex(launchBlock), toBlock: hex(finalizedBlock) });
  assert.ok(calls.some(sql => sql.includes("MANUAL_RETURN_WALLET_FUNDING")));
});
