import test from "node:test";
import assert from "node:assert/strict";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createSettlementVerifier } from "./settlement-verifier.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const HOOK_FEE = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";
const participant = "0x00000000000000000000000000000000000000ab";
const router = "0x00000000000000000000000000000000000000cd";
const baseTime = BigInt(Math.floor(Date.now() / 1000));

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const topicAddress = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const signed = (n: bigint) => word(n < 0n ? (1n << 256n) + n : n);
const transfer = (token: string, from: string, to: string, amount: bigint, index: number) => ({
  address: token, topics: [TRANSFER, topicAddress(from), topicAddress(to)],
  data: "0x" + word(amount), logIndex: "0x" + index.toString(16),
});
const receipt = (hash: string, from: string, block: number, logs: any[], transactionIndex = 0) => ({
  transactionHash: hash, status: "0x1", from, blockNumber: "0x" + block.toString(16),
  transactionIndex: "0x" + transactionIndex.toString(16),
  gasUsed: "0x5208", effectiveGasPrice: "0x1312d00", logs,
});
const round = (answer: bigint, timestamp: bigint) => "0x" + [
  word(1n), word(answer), word(timestamp), word(timestamp), word(1n),
].join("");

function fixture(overrides: {
  finalized?: number; safe?: number; finalizedUnavailable?: boolean; buyTimestamp?: bigint; transferTo?: string; payoutFrom?: string;
  transferBlock?: number; payoutBlock?: number; buyIndex?: number; transferIndex?: number; payoutIndex?: number;
  chainId?: string; transferToken?: string; payoutToken?: string; payoutAmount?: bigint;
  payoutTransactionTo?: string; payoutRecipient?: string; payoutValue?: string;
  outgoingDuringHold?: boolean; transferTimestamp?: bigint; returnAmount?: bigint; historicalOracleUnavailable?: boolean;
} = {}) {
  const buyHash = "0x" + "11".repeat(32), transferHash = "0x" + "22".repeat(32), payoutHash = "0x" + "33".repeat(32), saleHash = "0x" + "55".repeat(32), treasuryReturnHash = "0x" + "66".repeat(32);
  const buyTimestamp = overrides.buyTimestamp ?? baseTime + 5n;
  const transferTimestamp = overrides.transferTimestamp ?? buyTimestamp + 3_600n, payoutTimestamp = transferTimestamp + 4n;
  const swapLog = {
    address: market.poolManagerAddress, topics: [SWAP, market.poolId, topicAddress(router)],
    data: "0x" + [signed(110n), signed(-95n), word(1n), word(1n), word(0n), word(0n)].join(""),
    logIndex: "0x1",
  };
  const hookLog = {
    address: market.hookAddress, topics: [HOOK_FEE, market.poolId],
    data: "0x" + [addressWord(market.quoteAssetAddress), word(1n), word(2n)].join(""),
    logIndex: "0x2",
  };
  const buyReceipt = receipt(buyHash, participant, 16, [
    swapLog, hookLog,
    transfer(market.tokenAddress, router, participant, 110n, 3),
    transfer(market.quoteAssetAddress, participant, router, 100n, 4),
  ], overrides.buyIndex ?? 0);
  const transferBlock = overrides.transferBlock ?? 17;
  const payoutBlock = overrides.payoutBlock ?? 18;
  const transferReceipt = receipt(transferHash, participant, transferBlock, [
    transfer(overrides.transferToken ?? market.tokenAddress, participant, overrides.transferTo ?? market.centralWallet, overrides.returnAmount ?? 100n, 5),
  ], overrides.transferIndex ?? 1);
  const payoutReceipt = receipt(payoutHash, overrides.payoutFrom ?? market.centralWallet, payoutBlock, [
    transfer(overrides.payoutToken ?? market.quoteAssetAddress, overrides.payoutFrom ?? market.centralWallet, participant, overrides.payoutAmount ?? 102n, 6),
  ], overrides.payoutIndex ?? 2);
  transferReceipt.logs.forEach((log: any) => { log.transactionHash = transferHash; });
  const saleReceipt = receipt(saleHash, participant, 21, [
    { address: market.poolManagerAddress, topics: [SWAP, market.poolId, topicAddress(router)],
      data: "0x" + [signed(-150n), signed(53n), word(1n), word(1n), word(0n), word(0n)].join(""), logIndex: "0x7" },
    { address: market.hookAddress, topics: [HOOK_FEE, market.poolId],
      data: "0x" + [addressWord(market.quoteAssetAddress), word(1n), word(2n)].join(""), logIndex: "0x8" },
    transfer(market.tokenAddress, participant, router, 150n, 9),
    transfer(market.quoteAssetAddress, router, participant, 53n, 10),
  ]);
  const treasuryReturnReceipt=receipt(treasuryReturnHash,market.marketBuybackWallet,20,[
    transfer(market.tokenAddress,market.marketBuybackWallet,participant,150n,11),
  ]);
  const receipts = new Map([[buyHash, buyReceipt], [transferHash, transferReceipt], [payoutHash, payoutReceipt], [saleHash, saleReceipt], [treasuryReturnHash,treasuryReturnReceipt]]);
  const blocks = new Map([
    ["0x10", { number: "0x10", timestamp: "0x" + buyTimestamp.toString(16) }],
    ["0x11", { number: "0x11", timestamp: "0x" + transferTimestamp.toString(16) }],
    ["0x12", { number: "0x12", timestamp: "0x" + payoutTimestamp.toString(16) }],
    ["0x13", { number: "0x13", timestamp: "0x" + (payoutTimestamp+4n).toString(16) }],
    ["0x14", { number: "0x14", timestamp: "0x" + (payoutTimestamp+8n).toString(16) }],
    ["0x15", { number: "0x15", timestamp: "0x" + (payoutTimestamp+12n).toString(16) }],
  ]);
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_chainId") return overrides.chainId ?? "0x1237";
    if (method === "eth_getBlockByNumber") {
      const tag = params[0] as string;
      if (tag === "finalized") {
        if (overrides.finalizedUnavailable) throw new Error("finalized tag unsupported");
        const final = overrides.finalized ?? 32;
        return { number: "0x" + final.toString(16), timestamp: "0x" + (baseTime + 30n).toString(16) };
      }
      if (tag === "safe") {
        const safe = overrides.safe ?? overrides.finalized ?? 32;
        return { number: "0x" + safe.toString(16), timestamp: "0x" + (baseTime + 30n).toString(16) };
      }
      return blocks.get(tag) ?? null;
    }
    if (method === "eth_getTransactionReceipt") return receipts.get(params[0] as string) ?? null;
    if (method === "eth_getLogs") {
      const logs = [...transferReceipt.logs];
      if (overrides.outgoingDuringHold) logs.unshift({
        ...transfer(market.tokenAddress, participant, router, 1n, 7),
        transactionHash: "0x" + "44".repeat(32),
      });
      const filter = params[0] as { address?: string; topics?: string[] };
      return logs.filter((log) =>
        (!filter.address || log.address.toLowerCase() === filter.address.toLowerCase()) &&
        (!filter.topics?.[0] || log.topics[0]?.toLowerCase() === filter.topics[0].toLowerCase()) &&
        (!filter.topics?.[1] || log.topics[1]?.toLowerCase() === filter.topics[1].toLowerCase())
      );
    }
    if (method === "eth_getTransactionByHash") {
      const txHash = String(params[0]).toLowerCase();
      if (txHash === treasuryReturnHash.toLowerCase()) return {
        hash:treasuryReturnHash,from:market.marketBuybackWallet,to:market.tokenAddress,
        input:"0xa9059cbb"+addressWord(participant)+word(150n),value:"0x0",nonce:"0x3",gasPrice:"0x1312d00",
      };
      if (txHash === saleHash.toLowerCase()) return {
        hash:saleHash,from:participant,to:market.universalRouterAddress,input:"0x1234",value:"0x0",
        nonce:"0x2",gasPrice:"0x1312d00",
      };
      if (txHash === payoutHash.toLowerCase()) {
        const amount = overrides.payoutAmount ?? 102n;
        return {
          hash: payoutHash,
          from: overrides.payoutFrom ?? market.centralWallet,
          to: overrides.payoutTransactionTo ?? market.quoteAssetAddress,
          input: "0xa9059cbb" + addressWord(overrides.payoutRecipient ?? participant) + word(amount),
          value: overrides.payoutValue ?? "0x0",
          nonce: "0x1",
          gasPrice: "0x1312d00",
        };
      }
      return null;
    }
    if (method === "eth_call") {
      if (overrides.historicalOracleUnavailable && params[1] !== "latest") {
        throw new Error("historical state unavailable");
      }
      const call = params[0] as { to: string; data: string };
      if (call.data === "0x313ce567") return "0x" + word(8n);
      if (call.data === "0xfeaf968c") {
        const block = blocks.get(params[1] as string);
        const timestamp = block ? BigInt(block.timestamp) : BigInt(Math.floor(Date.now() / 1000));
        return round(call.to.toLowerCase() === market.ethUsdFeedAddress.toLowerCase() ? 157_650_558_944n : 99_999_000n, timestamp);
      }
    }
    return null;
  };
  return { rpc, buyHash, transferHash, payoutHash, saleHash, treasuryReturnHash };
}
function addressWord(address: string) { return address.slice(2).toLowerCase().padStart(64, "0"); }

test("verifies finalized Pons buy, exact ABC treasury transfer and exact central USDG payout", async () => {
  const f = fixture();
  const verifier = createSettlementVerifier(f.rpc);
  const legs = await verifier.verifyParticipantLegs({
    participantWallet: participant,
    quoteIssuedAtMs: Number(baseTime + 1n) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000,
    quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n,
    buyTxHash: f.buyHash,
    transferTxHash: f.transferHash,
  });
  assert.equal(legs.actualPurchaseCostUsdGAtomic, 100n);
  assert.equal(legs.actualAbcAcquiredAtomic, 110n);
  assert.equal(legs.actualAbcTransferredAtomic, 100n);
  assert.ok(legs.buyExecutionCostUsdGAtomic > 0n);
  assert.ok(legs.transferExecutionCostUsdGAtomic > 0n);
  const payout = await verifier.verifyTreasuryPayout({
    participantWallet: participant,
    minimumBlockNumber: legs.transferBlockNumber,
    participantTransferTxHash: f.transferHash,
    buybackAmountUsdGAtomic: 102n,
    payoutTxHash: f.payoutHash,
  });
  assert.equal(payout.payoutAmountUsdGAtomic, 102n);
  assert.ok(payout.payoutExecutionCostUsdGAtomic > 0n);
});

test("uses the safe consensus head when the RPC does not expose the finalized tag", async () => {
  const f = fixture({ finalizedUnavailable: true, safe: 32 });
  const verified = await createSettlementVerifier(f.rpc).verifyParticipantPurchase({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    maximumPurchaseCostUsdGAtomic: 200n,
  });
  assert.equal(verified.purchaseCostUsdGAtomic, 100n);
  assert.equal(verified.abcAcquiredAtomic, 110n);
});

test("uses a fresh on-chain gas oracle with a 2x margin when historical RPC state is unavailable", async () => {
  const f = fixture({ historicalOracleUnavailable: true });
  const verified = await createSettlementVerifier(f.rpc).verifyParticipantPurchase({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    maximumPurchaseCostUsdGAtomic: 200n,
  });
  assert.equal(verified.purchaseCostUsdGAtomic, 100n);
  assert.equal(verified.abcAcquiredAtomic, 110n);
  assert.ok(verified.purchaseExecutionCostUsdGAtomic > 0n);
});

test("rejects same-block participant transfer or payout when transaction order is reversed", async () => {
  const transferBeforeBuy = fixture({ transferBlock: 16, buyIndex: 1, transferIndex: 0 });
  await assert.rejects(createSettlementVerifier(transferBeforeBuy.rpc).verifyParticipantLegs({
    participantWallet: participant, quoteIssuedAtMs: Number(baseTime) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000, quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n, buyTxHash: transferBeforeBuy.buyHash,
    transferTxHash: transferBeforeBuy.transferHash,
  }), /before purchase|at least one hour/);

  const payoutBeforeTransfer = fixture({ payoutBlock: 17, transferIndex: 1, payoutIndex: 0 });
  await assert.rejects(createSettlementVerifier(payoutBeforeTransfer.rpc).verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: payoutBeforeTransfer.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: payoutBeforeTransfer.payoutHash,
  }), /before the participant transferred ABC/);
});

test("accepts a same-block payout only when its transaction index follows the participant transfer", async () => {
  const later = fixture({ payoutBlock: 17, transferIndex: 1, payoutIndex: 2 });
  const verifier = createSettlementVerifier(later.rpc);
  const payout = await verifier.verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: later.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: later.payoutHash,
  });
  assert.equal(payout.payoutBlockNumber, 17n);

  const missingIndex = fixture({ payoutBlock: 17, transferIndex: 1, payoutIndex: 2 });
  const rpcWithoutPayoutIndex: RpcTransport = async (method, params) => {
    const result = await missingIndex.rpc(method, params);
    if (method === "eth_getTransactionReceipt" && params[0] === missingIndex.payoutHash && result && typeof result === "object") {
      const { transactionIndex: _ignored, ...receiptWithoutIndex } = result as Record<string, unknown>;
      return receiptWithoutIndex;
    }
    return result;
  };
  await assert.rejects(createSettlementVerifier(rpcWithoutPayoutIndex).verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: missingIndex.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: missingIndex.payoutHash,
  }), /missing its transaction index/);
});

test("rejects non-final transactions, wrong ABC recipient and wrong payout sender", async () => {
  const notFinal = fixture({ finalized: 16 });
  await assert.rejects(createSettlementVerifier(notFinal.rpc).verifyParticipantLegs({
    participantWallet: participant, quoteIssuedAtMs: Number(baseTime) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000, quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n, buyTxHash: notFinal.buyHash, transferTxHash: notFinal.transferHash,
  }), /finalized chain state/);

  const wrongRecipient = fixture({ transferTo: router });
  await assert.rejects(createSettlementVerifier(wrongRecipient.rpc).verifyParticipantLegs({
    participantWallet: participant, quoteIssuedAtMs: Number(baseTime) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000, quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n, buyTxHash: wrongRecipient.buyHash, transferTxHash: wrongRecipient.transferHash,
  }), /exactly the quoted ABC amount|hold-period transfer history is incomplete/);

  const wrongPayer = fixture({ payoutFrom: participant });
  const verifier = createSettlementVerifier(wrongPayer.rpc);
  await assert.rejects(verifier.verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: wrongPayer.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: wrongPayer.payoutHash,
  }), /configured central treasury wallet/);
});

test("rejects settlement receipts served by a different EVM chain", async () => {
  const wrongChain = fixture({ chainId: "0x1" });
  await assert.rejects(createSettlementVerifier(wrongChain.rpc).verifyParticipantLegs({
    participantWallet: participant,
    quoteIssuedAtMs: Number(baseTime) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000,
    quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n,
    buyTxHash: wrongChain.buyHash,
    transferTxHash: wrongChain.transferHash,
  }), /wrong chain.*Robinhood Chain 4663/i);
});

test("rejects synthetic receipts with the wrong token or payout amount", async () => {
  // These are deliberately synthetic parser fixtures, not historical on-chain transactions.
  const wrongTransferToken = fixture({ transferToken: market.quoteAssetAddress });
  await assert.rejects(createSettlementVerifier(wrongTransferToken.rpc).verifyParticipantLegs({
    participantWallet: participant, quoteIssuedAtMs: Number(baseTime) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000, quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n, buyTxHash: wrongTransferToken.buyHash,
    transferTxHash: wrongTransferToken.transferHash,
  }), /exactly the quoted ABC amount|hold-period transfer history is incomplete/);

  const wrongPayoutToken = fixture({ payoutToken: market.tokenAddress });
  await assert.rejects(createSettlementVerifier(wrongPayoutToken.rpc).verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: wrongPayoutToken.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: wrongPayoutToken.payoutHash,
  }), /exact central-to-participant USDG transfer|does not match the exact USDG token/);

  const wrongPayoutAmount = fixture({ payoutAmount: 101n });
  await assert.rejects(createSettlementVerifier(wrongPayoutAmount.rpc).verifyTreasuryPayout({
    participantWallet: participant, minimumBlockNumber: 17n,
    participantTransferTxHash: wrongPayoutAmount.transferHash,
    buybackAmountUsdGAtomic: 102n, payoutTxHash: wrongPayoutAmount.payoutHash,
  }), /exact central-to-participant USDG transfer|does not match the exact USDG token/);
});


test("requires the treasury payout transaction to target USDG with the exact recipient and zero native value", async () => {
  for (const overrides of [
    { payoutTransactionTo: market.tokenAddress },
    { payoutRecipient: "0x00000000000000000000000000000000000000ee" },
    { payoutValue: "0x1" },
  ]) {
    const bad = fixture(overrides);
    await assert.rejects(createSettlementVerifier(bad.rpc).verifyTreasuryPayout({
      participantWallet: participant, minimumBlockNumber: 17n,
      participantTransferTxHash: bad.transferHash,
      buybackAmountUsdGAtomic: 102n, payoutTxHash: bad.payoutHash,
    }), /does not match the exact USDG token/);
  }
});

test("rejects return before the full one-hour ABC hold has elapsed", async () => {
  const early = fixture({ transferTimestamp: baseTime + 3_604n });
  await assert.rejects(createSettlementVerifier(early.rpc).verifyParticipantLegs({
    participantWallet: participant,
    quoteIssuedAtMs: Number(baseTime + 1n) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000,
    quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n,
    buyTxHash: early.buyHash,
    transferTxHash: early.transferHash,
  }), /at least one hour/);
});

test("rejects any intermediate outgoing ABC transfer during the hold interval", async () => {
  const moved = fixture({ outgoingDuringHold: true });
  await assert.rejects(createSettlementVerifier(moved.rpc).verifyParticipantLegs({
    participantWallet: participant,
    quoteIssuedAtMs: Number(baseTime + 1n) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000,
    quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n,
    buyTxHash: moved.buyHash,
    transferTxHash: moved.transferHash,
  }), /during the one-hour hold period/);
});

test("allows the one-hour hold and treasury return after the purchase quote expiry", async () => {
  const held = fixture();
  const legs = await createSettlementVerifier(held.rpc).verifyParticipantLegs({
    participantWallet: participant,
    quoteIssuedAtMs: Number(baseTime + 1n) * 1000,
    quoteExpiresAtMs: Number(baseTime + 20n) * 1000,
    quotePurchaseCostUsdGAtomic: 100n,
    quoteAbcQuantityAtomic: 100n,
    buyTxHash: held.buyHash,
    transferTxHash: held.transferHash,
  });
  assert.equal(legs.actualAbcTransferredAtomic, 100n);
  assert.ok(legs.transferBlockTimestamp - legs.buyBlockTimestamp >= 3_600);
});


test("separately verifies a finalized Pons purchase and its one-hour-held ABC return", async () => {
  const f = fixture({ returnAmount: 110n });
  const verifier = createSettlementVerifier(f.rpc);
  const purchase = await verifier.verifyParticipantPurchase({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    maximumPurchaseCostUsdGAtomic: 100n,
  });
  assert.equal(purchase.purchaseCostUsdGAtomic, 100n);
  assert.equal(purchase.abcAcquiredAtomic, 110n);
  const returned = await verifier.verifyParticipantReturn({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    purchaseBlockNumber: purchase.purchaseBlockNumber,
    purchaseBlockTimestamp: purchase.purchaseBlockTimestamp,
    abcQuantityAtomic: purchase.abcAcquiredAtomic,
    returnQuoteExpiresAtMs: Number(baseTime + 3_700n) * 1_000,
    returnTxHash: f.transferHash,
  });
  assert.equal(returned.abcReturnedAtomic, purchase.abcAcquiredAtomic);
  assert.ok(returned.returnBlockTimestamp - purchase.purchaseBlockTimestamp >= 3_600);
});

test("separate purchase verifier enforces the $100 per-cycle maximum from actual receipt spend", async () => {
  const f = fixture();
  await assert.rejects(createSettlementVerifier(f.rpc).verifyParticipantPurchase({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    maximumPurchaseCostUsdGAtomic: 99n,
  }), /per-cycle limit/);
});


test("rejects an ABC return mined after its reserved quote expiry", async () => {
  const f = fixture();
  const verifier = createSettlementVerifier(f.rpc);
  const purchase = await verifier.verifyParticipantPurchase({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    maximumPurchaseCostUsdGAtomic: 100n,
  });
  await assert.rejects(verifier.verifyParticipantReturn({
    participantWallet: participant,
    purchaseTxHash: f.buyHash,
    purchaseBlockNumber: purchase.purchaseBlockNumber,
    purchaseBlockTimestamp: purchase.purchaseBlockTimestamp,
    abcQuantityAtomic: purchase.abcAcquiredAtomic,
    returnQuoteExpiresAtMs: Number(baseTime + 3_604n) * 1_000,
    returnTxHash: f.transferHash,
  }), /after the reserved quote expiry/);
});


test("verifies finalized participant ABC sale and measures actual USDG proceeds", async () => {
  const f=fixture();
  const verified=await createSettlementVerifier(f.rpc).verifyParticipantAbcSale({
    participantWallet:participant,transactionHash:f.saleHash,
      returnTransactionHash:f.treasuryReturnHash,expectedReturnAmountAbcAtomic:150n,
  });
  assert.equal(verified.abcSpentAtomic,150n);
  assert.equal(verified.usdGReceivedAtomic,53n);
  assert.ok(verified.executionCostUsdGAtomic>0n);
});



test("verifies finalized ABC return from the dedicated return wallet to the exact participant",async()=>{
 const f=fixture();
 const verified=await createSettlementVerifier(f.rpc).verifyTreasuryAbcTransfer({
  sourceWallet:market.marketBuybackWallet,participantWallet:participant,
  amountAbcAtomic:150n,transactionHash:f.treasuryReturnHash,
 });
 assert.equal(verified.amountAbcAtomic,150n);
 assert.equal(verified.logIndex,11);
});
