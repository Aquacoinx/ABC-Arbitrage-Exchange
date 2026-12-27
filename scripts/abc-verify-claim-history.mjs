#!/usr/bin/env node
/**
 * Verify one creator-fee escrow claim using only the selected transaction's
 * receipt. Never aggregate token transfers by block: unrelated transfers in
 * the same block cannot satisfy this check.
 *
 * Required environment:
 *   ABC_RPC_URL
 *   ABC_CLAIM_TX_HASH
 *   ABC_FEE_ESCROW_ADDRESS
 *   ABC_USDG_TOKEN_ADDRESS
 *   ABC_CENTRAL_WALLET_ADDRESS
 * Optional:
 *   ABC_EXPECTED_CLAIM_USDG_ATOMIC
 */
const rpcEndpoints = process.env.ABC_RPC_URL
  ? [process.env.ABC_RPC_URL]
  : [
      "https://rpc.mainnet.chain.robinhood.com",
      "https://robinhood.drpc.org",
      "https://triport.io/public/robinhood",
    ];
const txHash = (process.env.ABC_CLAIM_TX_HASH ??
  "0xfc03914638521027b9c1d38a97696eeba317c44e1de48d4bd77a20d60c9200b8").toLowerCase();
const escrow = (process.env.ABC_FEE_ESCROW_ADDRESS ??
  "0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c").toLowerCase();
const token = (process.env.ABC_USDG_TOKEN_ADDRESS ??
  "0x5fc5360d0400a0fd4f2af552add042d716f1d168").toLowerCase();
const treasury = (process.env.ABC_CENTRAL_WALLET_ADDRESS ??
  "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa").toLowerCase();
const expectedAmount = process.env.ABC_EXPECTED_CLAIM_USDG_ATOMIC ?? "26255820";
const hashPattern = /^0x[0-9a-f]{64}$/;
const addressPattern = /^0x[0-9a-f]{40}$/;
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
if (!hashPattern.test(txHash)) throw new Error("ABC_CLAIM_TX_HASH is invalid");
for (const [name, value] of [["ABC_FEE_ESCROW_ADDRESS", escrow], ["ABC_USDG_TOKEN_ADDRESS", token], ["ABC_CENTRAL_WALLET_ADDRESS", treasury]]) {
  if (!addressPattern.test(value)) throw new Error(name + " is invalid");
}
if (!/^\\d+$/.test(expectedAmount)) throw new Error("ABC_EXPECTED_CLAIM_USDG_ATOMIC must be an integer");

let rpcId = 0;
async function rpc(method, params) {
  let last;
  for (const url of rpcEndpoints) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("RPC HTTP " + response.status);
      const payload = await response.json();
      if (payload.error || payload.result === undefined) {
        throw new Error(payload.error?.message ?? "RPC result missing");
      }
      return payload.result;
    } catch (error) {
      last = error;
    }
  }
  throw new Error("All configured read-only Robinhood RPC endpoints failed for " + method + ": " + String(last));
}
function indexedAddress(topic) {
  if (typeof topic !== "string" || !/^0x[0-9a-f]{64}$/i.test(topic)) throw new Error("Malformed Transfer address topic");
  return "0x" + topic.slice(-40).toLowerCase();
}
function quantity(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) throw new Error("Invalid " + label);
  return BigInt(value);
}

const receipt = await rpc("eth_getTransactionReceipt", [txHash]);
if (!receipt || receipt.transactionHash?.toLowerCase() !== txHash || receipt.status !== "0x1") {
  throw new Error("Selected claim transaction is missing, mismatched, or unsuccessful");
}
if (!receipt.blockNumber || !receipt.transactionIndex || !receipt.blockHash) {
  throw new Error("Selected claim receipt lacks block or transaction ordering evidence");
}
const blockNumber = quantity(receipt.blockNumber, "receipt block number");
const transactionIndex = quantity(receipt.transactionIndex, "receipt transaction index");
const [finalized, block] = await Promise.all([
  rpc("eth_getBlockByNumber", ["finalized", false]),
  rpc("eth_getBlockByNumber", [receipt.blockNumber, true]),
]);
if (!finalized?.number || block?.hash?.toLowerCase() !== receipt.blockHash.toLowerCase()) {
  throw new Error("Claim block is unavailable or receipt block hash does not match");
}
if (blockNumber > quantity(finalized.number, "finalized block number")) {
  throw new Error("Claim transaction has not reached finalized chain state");
}
if (!Array.isArray(block.transactions) || block.transactions[Number(transactionIndex)]?.hash?.toLowerCase() !== txHash) {
  throw new Error("Claim transaction index does not match the selected block transaction");
}

// Critical attribution rule: inspect only the selected claim transaction's
// receipt. A matching transfer elsewhere in the same block is irrelevant.
const matches = receipt.logs.filter((log) =>
  log.address?.toLowerCase() === token &&
  log.topics?.[0]?.toLowerCase() === transferTopic &&
  log.topics.length === 3 &&
  indexedAddress(log.topics[1]) === escrow &&
  indexedAddress(log.topics[2]) === treasury
);
if (matches.length !== 1) {
  throw new Error(`Selected claim receipt must contain exactly one escrow-to-treasury USDG transfer; found ${matches.length}`);
}
const amount = quantity(matches[0].data, "USDG transfer amount");
if (amount <= 0n || amount !== BigInt(expectedAmount)) {
  throw new Error("Selected claim receipt transfer amount is zero or does not match the expected amount");
}
const logIndex = quantity(matches[0].logIndex, "transfer log index");
process.stdout.write(JSON.stringify({
  status: "VERIFIED",
  transactionHash: txHash,
  blockNumber: blockNumber.toString(),
  transactionIndex: transactionIndex.toString(),
  transferLogIndex: logIndex.toString(),
  token,
  escrow,
  treasury,
  amountUsdGAtomic: amount.toString(),
  attribution: "selected_transaction_receipt_only",
}, null, 2) + "\\n");
