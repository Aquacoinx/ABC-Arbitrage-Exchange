import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;
type RpcLog = { address?: string; topics?: string[]; data?: string; transactionHash?: string; logIndex?: string; blockNumber?: string };
type Receipt = { status?: string; blockNumber?: string; transactionHash?: string; logs?: RpcLog[] };

const quantity = (value: unknown, label: string): bigint => {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) throw new Error("INVALID_" + label);
  return BigInt(value);
};
const topicAddress = (topic: string): string => {
  if (!/^0x[0-9a-f]{64}$/i.test(topic)) throw new Error("INVALID_TRANSFER_ADDRESS_TOPIC");
  return "0x" + topic.slice(-40).toLowerCase();
};

/**
 * Credits only finalized, successful ABC Transfer logs sent directly to the
 * approved ABC Treasury wallet. The checkpoint and ledger writes share one DB
 * transaction; tx hash + log index provide replay-safe identity.
 */
export async function scanManualAbcReturnWalletFunding(input: {
  pool: SqlPool; rpc: RpcTransport; confirmations?: number; maxBlockRange?: number;
}): Promise<{ scannedBlocks: number; credited: number; ignored: number; status: string }> {
  const confirmations = input.confirmations ?? 64;
  const maxBlockRange = input.maxBlockRange ?? 5_000_000;
  if (!Number.isSafeInteger(confirmations) || confirmations < 1 || confirmations > 500 ||
      !Number.isSafeInteger(maxBlockRange) || maxBlockRange < 1 || maxBlockRange > 10_000_000) {
    throw new Error("INVALID_MANUAL_ABC_FUNDING_SCAN_POLICY");
  }
  if (BigInt(String(await input.rpc("eth_chainId", []))) !== BigInt(market.chainId)) {
    throw new Error("MANUAL_ABC_FUNDING_RPC_CHAIN_MISMATCH");
  }
  // Never crawl Robinhood Chain from genesis. The ABC token did not exist
  // before its verified launch receipt, and genesis scanning left production
  // more than 151 million blocks behind.
  const launchReceipt = await input.rpc("eth_getTransactionReceipt", [
    market.tokenLaunchTransactionHash,
  ]) as Receipt | null;
  const launchBlock = launchReceipt && typeof launchReceipt.blockNumber === "string"
    ? quantity(launchReceipt.blockNumber, "ABC_LAUNCH_BLOCK")
    : 0n;
  const zeroAddressTopic = "0x" + "0".repeat(64);
  const hasAbcMint = launchReceipt?.logs?.some((log) =>
    log.address?.toLowerCase() === market.tokenAddress.toLowerCase() &&
    log.topics?.length === 3 &&
    log.topics[0]?.toLowerCase() === TRANSFER_TOPIC &&
    log.topics[1]?.toLowerCase() === zeroAddressTopic &&
    typeof log.data === "string" && /^0x[0-9a-f]{64}$/i.test(log.data) &&
    BigInt(log.data) > 0n,
  ) ?? false;
  if (!launchReceipt || quantity(launchReceipt.status, "ABC_LAUNCH_STATUS") !== 1n ||
      launchReceipt.transactionHash?.toLowerCase() !== market.tokenLaunchTransactionHash.toLowerCase() ||
      launchBlock <= 0n || !hasAbcMint) {
    throw new Error("ABC_TOKEN_LAUNCH_RECEIPT_NOT_VERIFIED");
  }
  const latest = quantity(await input.rpc("eth_blockNumber", []), "LATEST_BLOCK");
  if (latest <= BigInt(confirmations) || latest - BigInt(confirmations) < launchBlock) {
    return { scannedBlocks: 0, credited: 0, ignored: 0, status: "WAITING_FOR_FINALITY" };
  }
  const finalized = latest - BigInt(confirmations);
  const client = await input.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('abc-manual-return-wallet-funding',0))");
    await client.query(
      `INSERT INTO abc_private.treasury_abc_funding_scan_cursor(singleton_id,last_scanned_block)
       VALUES(true,$1) ON CONFLICT(singleton_id) DO NOTHING`, ["0"]);
    const cursorResult = await client.query<{last_scanned_block:string}>(
      "SELECT last_scanned_block::text FROM abc_private.treasury_abc_funding_scan_cursor WHERE singleton_id=true FOR UPDATE");
    const storedCursor = BigInt(cursorResult.rows[0]!.last_scanned_block);
    // A previous genesis scan may have persisted a cursor far below launch.
    // Fast-forward only over blocks where the ABC contract could not exist.
    const cursor = storedCursor < launchBlock - 1n ? launchBlock - 1n : storedCursor;
    if (cursor !== storedCursor) {
      await client.query(
        "UPDATE abc_private.treasury_abc_funding_scan_cursor SET last_scanned_block=$1,updated_at=clock_timestamp() WHERE singleton_id=true",
        [cursor.toString()],
      );
    }
    if (cursor >= finalized) {
      await client.query("COMMIT");
      return { scannedBlocks: 0, credited: 0, ignored: 0, status: "CURRENT" };
    }
    const toBlock = cursor + BigInt(maxBlockRange) < finalized ? cursor + BigInt(maxBlockRange) : finalized;
    const logsRaw = await input.rpc("eth_getLogs", [{
      address: market.tokenAddress,
      fromBlock: "0x" + (cursor + 1n).toString(16),
      toBlock: "0x" + toBlock.toString(16),
      topics: [TRANSFER_TOPIC, null, "0x" + market.marketBuybackWallet.toLowerCase().slice(2).padStart(64, "0")],
    }]);
    if (!Array.isArray(logsRaw)) throw new Error("INVALID_MANUAL_ABC_FUNDING_LOG_RESPONSE");
    let credited = 0, ignored = 0;
    const logs = logsRaw as RpcLog[];
    for (const log of logs) {
      if (typeof log.address !== "string" || log.address.toLowerCase() !== market.tokenAddress.toLowerCase() ||
          !Array.isArray(log.topics) || log.topics.length !== 3 || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC ||
          topicAddress(log.topics[2]!).toLowerCase() !== market.marketBuybackWallet.toLowerCase() ||
          typeof log.data !== "string" || !/^0x[0-9a-f]{64}$/i.test(log.data) ||
          typeof log.transactionHash !== "string" || !HASH.test(log.transactionHash) ||
          typeof log.logIndex !== "string" || typeof log.blockNumber !== "string") {
        throw new Error("MALFORMED_MANUAL_ABC_FUNDING_LOG");
      }
      const sender = topicAddress(log.topics[1]!);
      const amount = BigInt(log.data);
      const blockNumber = quantity(log.blockNumber, "LOG_BLOCK");
      const logIndex = Number(quantity(log.logIndex, "LOG_INDEX"));
      if (!ADDRESS.test(sender) || amount <= 0n || !Number.isSafeInteger(logIndex) || blockNumber > toBlock) {
        throw new Error("INVALID_MANUAL_ABC_FUNDING_EVENT");
      }
      const [receipt, block] = await Promise.all([
        input.rpc("eth_getTransactionReceipt", [log.transactionHash]) as Promise<Receipt | null>,
        input.rpc("eth_getBlockByNumber", [log.blockNumber, false]) as Promise<{timestamp?: string} | null>,
      ]);
      if (!receipt || quantity(receipt.status, "RECEIPT_STATUS") !== 1n ||
          quantity(receipt.blockNumber, "RECEIPT_BLOCK") !== blockNumber ||
          !Array.isArray(receipt.logs) ||
          !receipt.logs.some((entry) => entry.transactionHash?.toLowerCase() === log.transactionHash!.toLowerCase() &&
            entry.logIndex?.toLowerCase() === log.logIndex!.toLowerCase() &&
            entry.address?.toLowerCase() === market.tokenAddress.toLowerCase() &&
            entry.data?.toLowerCase() === log.data!.toLowerCase() &&
            entry.topics?.map((topic) => topic.toLowerCase()).join(",") === log.topics!.map((topic) => topic.toLowerCase()).join(",")) ||
          !block || typeof block.timestamp !== "string") {
        throw new Error("MANUAL_ABC_FUNDING_RECEIPT_NOT_FINALIZED_OR_MISMATCHED");
      }
      const blockTimestamp = quantity(block.timestamp, "BLOCK_TIMESTAMP");
      // Any finalized ABC transfer into the approved ABC Treasury wallet is
      // eligible manual inventory funding, including top-ups sent by the
      // approved central wallet. Participant deposits to the central wallet
      // are not returned by this destination-filtered log query.
      const eventKey = "abc-manual-return-funding:" + log.transactionHash.toLowerCase() + ":" + logIndex;
      const inserted = await client.query(
        `INSERT INTO abc_private.treasury_abc_inventory_ledger
         (event_key,inventory_bucket,direction,source_type,cycle_id,buyback_cycle_id,amount_abc_atomic,
          transaction_hash,log_index,block_number,block_timestamp)
         VALUES($1,'TREASURY','CREDIT','MANUAL_RETURN_WALLET_FUNDING',NULL,NULL,$2,$3,$4,$5,
          to_timestamp($6))
         ON CONFLICT(event_key) DO NOTHING`,
        [eventKey, amount.toString(), log.transactionHash.toLowerCase(), logIndex, blockNumber.toString(),
          Number(blockTimestamp)]);
      credited += inserted.rowCount ?? 0;
      if (!inserted.rowCount) ignored++;
    }
    await client.query(
      "UPDATE abc_private.treasury_abc_funding_scan_cursor SET last_scanned_block=$1,updated_at=clock_timestamp() WHERE singleton_id=true",
      [toBlock.toString()]);
    await client.query("COMMIT");
    return { scannedBlocks: Number(toBlock - cursor), credited, ignored, status: "SCANNED" };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
    throw error;
  } finally { client.release(); }
}
