import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const WORD = 64;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const HOOK_FEE_TOPIC = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";

interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  logIndex: string;
  transactionHash?: string;
}
interface TxReceipt {
  transactionHash: string;
  status: string;
  from: string;
  blockNumber: string;
  transactionIndex?: string;
  gasUsed: string;
  effectiveGasPrice?: string;
  logs: RpcLog[];
}
interface RpcBlock { number: string; timestamp: string; }
export interface VerifiedParticipantLegs {
  buyTxHash: string;
  buySwapLogIndex: number;
  buyAbcLogIndex: number;
  buyUsdGLogIndices: number[];
  transferTxHash: string;
  transferLogIndex: number;
  actualPurchaseCostUsdGAtomic: bigint;
  actualAbcAcquiredAtomic: bigint;
  actualAbcTransferredAtomic: bigint;
  buyGasCostWei: bigint;
  transferGasCostWei: bigint;
  buyExecutionCostUsdGAtomic: bigint;
  transferExecutionCostUsdGAtomic: bigint;
  buyBlockNumber: bigint;
  transferBlockNumber: bigint;
  buyBlockTimestamp: number;
  transferBlockTimestamp: number;
}
export interface VerifiedTreasuryPayout {
  payoutTxHash: string;
  payoutLogIndex: number;
  payoutAmountUsdGAtomic: bigint;
  payoutGasCostWei: bigint;
  payoutExecutionCostUsdGAtomic: bigint;
  payoutBlockNumber: bigint;
  payoutBlockTimestamp: number;
}
export interface VerifiedAbcTransfer {
  transactionHash: string;
  logIndex: number;
  amountAbcAtomic: bigint;
  gasCostWei: bigint;
  executionCostUsdGAtomic: bigint;
  blockNumber: bigint;
  blockTimestamp: number;
}

function parseWord(data: string, index: number): bigint {
  const hex = data.replace(/^0x/, "").slice(index * WORD, (index + 1) * WORD);
  if (hex.length !== WORD) throw new Error("Malformed EVM log or RPC word");
  return BigInt("0x" + hex);
}
function signedWord(data: string, index: number): bigint {
  const value = parseWord(data, index);
  return value >= (1n << 255n) ? value - (1n << 256n) : value;
}
function topicAddress(topic: string): string {
  if (!/^0x[0-9a-f]{64}$/i.test(topic)) throw new Error("Malformed indexed address topic");
  return "0x" + topic.slice(-40).toLowerCase();
}
function logIndex(log: RpcLog): number {
  const value = Number(BigInt(log.logIndex));
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid EVM log index");
  return value;
}
function validTxHash(value: string): boolean {
  return /^0x[0-9a-f]{64}$/i.test(value);
}
function receiptTransactionIndex(receipt: TxReceipt): bigint {
  if (typeof receipt.transactionIndex !== "string") throw new Error("Transaction receipt is missing its transaction index");
  const index = BigInt(receipt.transactionIndex);
  if (index < 0n) throw new Error("Transaction receipt has an invalid transaction index");
  return index;
}
function asReceipt(value: unknown, txHash: string): TxReceipt {
  if (!value || typeof value !== "object") throw new Error("Transaction receipt not found");
  const receipt = value as TxReceipt;
  if (receipt.transactionHash?.toLowerCase() !== txHash.toLowerCase() ||
      receipt.status !== "0x1" || !receipt.from || !receipt.blockNumber ||
      !receipt.gasUsed || !Array.isArray(receipt.logs)) {
    throw new Error("Transaction did not succeed or receipt is incomplete");
  }
  return receipt;
}
interface RpcTransaction {
  hash: string;
  from: string;
  to: string;
  input: string;
  value: string;
  gasPrice?: string;
}
function asTransaction(value: unknown, txHash: string): RpcTransaction {
  if (!value || typeof value !== "object") throw new Error("Treasury payout transaction is unavailable");
  const tx = value as RpcTransaction;
  if (tx.hash?.toLowerCase() !== txHash.toLowerCase() ||
      typeof tx.from !== "string" || !tx.from || typeof tx.to !== "string" || !tx.to || !/^0x[0-9a-f]*$/i.test(tx.input ?? "") ||
      typeof tx.value !== "string") {
    throw new Error("Treasury payout transaction fields are incomplete");
  }
  return tx;
}
function erc20TransferCalldata(recipient: string, amount: bigint): string {
  if (!/^0x[0-9a-f]{40}$/i.test(recipient) || amount <= 0n || amount >= (1n << 256n)) {
    throw new Error("Invalid exact USDG payout transaction terms");
  }
  return "0xa9059cbb" +
    recipient.slice(2).toLowerCase().padStart(64, "0") +
    amount.toString(16).padStart(64, "0");
}
function asBlock(value: unknown): RpcBlock {
  if (!value || typeof value !== "object") throw new Error("Required finalized block is unavailable");
  const block = value as RpcBlock;
  if (!block.number || !block.timestamp) throw new Error("RPC returned an incomplete block");
  return block;
}
function transferLogs(receipt: TxReceipt, token: string): RpcLog[] {
  return receipt.logs.filter((log) =>
    log.address.toLowerCase() === token.toLowerCase() &&
    log.topics[0]?.toLowerCase() === TRANSFER_TOPIC &&
    log.topics.length >= 3
  );
}
export function gasCostWei(receipt: TxReceipt, transaction: unknown): bigint {
  const tx = transaction && typeof transaction === "object" ? transaction as { gasPrice?: string } : {};
  const effective = receipt.effectiveGasPrice ?? tx.gasPrice;
  if (!effective) throw new Error("Transaction gas price is unavailable");
  const cost = BigInt(receipt.gasUsed) * BigInt(effective);
  if (cost <= 0n) throw new Error("Transaction gas cost is invalid");
  return cost;
}
export async function readGasCostUsdGAtomic(
  rpc: RpcTransport,
  gasCost: bigint,
  blockNumber: bigint,
  blockTimestamp: bigint,
): Promise<bigint> {
  const readAt = async (blockTag: string, referenceTimestamp: bigint) => {
    const [ethDecimalsRaw, usdgDecimalsRaw, ethRoundRaw, usdgRoundRaw] = await Promise.all([
      rpc("eth_call", [{ to: market.ethUsdFeedAddress, data: "0x313ce567" }, blockTag]),
      rpc("eth_call", [{ to: market.usdgUsdFeedAddress, data: "0x313ce567" }, blockTag]),
      rpc("eth_call", [{ to: market.ethUsdFeedAddress, data: "0xfeaf968c" }, blockTag]),
      rpc("eth_call", [{ to: market.usdgUsdFeedAddress, data: "0xfeaf968c" }, blockTag]),
    ]);
    if (Number(BigInt(String(ethDecimalsRaw))) !== 8 || Number(BigInt(String(usdgDecimalsRaw))) !== 8) {
      throw new Error("Settlement gas oracle decimal precision mismatch");
    }
    const ethRound = String(ethRoundRaw), usdgRound = String(usdgRoundRaw);
    const ethAnswer = signedWord(ethRound, 1), usdgAnswer = signedWord(usdgRound, 1);
    const ethUpdatedAt = parseWord(ethRound, 3), usdgUpdatedAt = parseWord(usdgRound, 3);
    if (ethAnswer <= 0n || usdgAnswer <= 0n ||
        ethUpdatedAt > referenceTimestamp || usdgUpdatedAt > referenceTimestamp ||
        referenceTimestamp - ethUpdatedAt > 86_400n || referenceTimestamp - usdgUpdatedAt > 86_400n) {
      throw new Error("Settlement gas oracle answer is invalid or stale");
    }
    return gasCost * ethAnswer * (10n ** 6n) / ((10n ** 18n) * usdgAnswer);
  };

  // Prefer transaction-block pricing for an auditable historical cost. Some
  // RPC plans do not retain historical contract state; in that case use fresh
  // on-chain prices at verification time and apply a 2x cost margin. This
  // keeps purchase verification available without understating Treasury costs.
  try {
    return await readAt("0x" + blockNumber.toString(16), blockTimestamp);
  } catch {
    try {
      const now = BigInt(Math.floor(Date.now() / 1000));
      return (await readAt("latest", now)) * 2n;
    } catch {
      throw new Error("Historical and current gas oracle data are unavailable or stale");
    }
  }
}

export function createSettlementVerifier(rpc: RpcTransport) {
  async function finalizedBlockNumber(): Promise<bigint> {
    // Robinhood RPC providers may expose the consensus-safe head but not the
    // finalized tag. Accept the safe head as a conservative finality boundary;
    // never fall back to "latest", which could admit a reorgable transaction.
    const finalized = await rpc("eth_getBlockByNumber", ["finalized", false]).catch(() => null);
    if (finalized) return BigInt(asBlock(finalized).number);
    const safe = await rpc("eth_getBlockByNumber", ["safe", false]).catch(() => null);
    if (safe) return BigInt(asBlock(safe).number);
    throw new Error("RPC provides neither finalized nor safe block tags");
  }
  async function readFinalReceipt(txHash: string): Promise<{ receipt: TxReceipt; block: RpcBlock; transaction: unknown; gasWei: bigint; gasUsdG: bigint }> {
    const chainId = BigInt(String(await rpc("eth_chainId", [])));
    if (chainId !== BigInt(market.chainId)) throw new Error("Settlement RPC is connected to the wrong chain; Robinhood Chain 4663 is required");
    if (!validTxHash(txHash)) throw new Error("A valid transaction hash is required");
    const receipt = asReceipt(await rpc("eth_getTransactionReceipt", [txHash]), txHash);
    const blockNumber = BigInt(receipt.blockNumber);
    if (blockNumber > await finalizedBlockNumber()) throw new Error("Transaction has not reached finalized chain state");
    const [blockRaw, transaction] = await Promise.all([
      rpc("eth_getBlockByNumber", [receipt.blockNumber, false]),
      rpc("eth_getTransactionByHash", [txHash]),
    ]);
    const block = asBlock(blockRaw);
    const gasWei = gasCostWei(receipt, transaction);
    const gasUsdG = await readGasCostUsdGAtomic(rpc, gasWei, blockNumber, BigInt(block.timestamp));
    return { receipt, block, transaction, gasWei, gasUsdG };
  }

  return {
    /** Verifies a finalized participant-to-project ABC deposit (no USDG settlement semantics). */
    async verifyParticipantAbcDeposit(input: {
      participantWallet: string; expectedAmountAbcAtomic: bigint; transactionHash: string;
    }): Promise<VerifiedAbcTransfer> {
      const wallet=input.participantWallet.toLowerCase();
      if(!/^0x[0-9a-f]{40}$/.test(wallet)||input.expectedAmountAbcAtomic<=0n) throw new Error("Invalid participant ABC deposit terms");
      const deposit=await readFinalReceipt(input.transactionHash);
      const tx=asTransaction(deposit.transaction,input.transactionHash);
      if(deposit.receipt.from.toLowerCase()!==wallet||tx.from.toLowerCase()!==wallet||
         tx.to.toLowerCase()!==market.tokenAddress||tx.input.toLowerCase()!==erc20TransferCalldata(market.centralWallet,input.expectedAmountAbcAtomic).toLowerCase()||
         BigInt(tx.value)!==0n) throw new Error("Participant ABC deposit transaction does not match exact token, sender, project recipient and amount");
      const transfers=transferLogs(deposit.receipt,market.tokenAddress).filter(log=>
        topicAddress(log.topics[1]!).toLowerCase()===wallet&&
        topicAddress(log.topics[2]!).toLowerCase()===market.centralWallet.toLowerCase()&&
        parseWord(log.data,0)===input.expectedAmountAbcAtomic
      );
      if(transfers.length!==1) throw new Error("Finalized ABC deposit receipt lacks one exact participant-to-project transfer");
      return {transactionHash:input.transactionHash.toLowerCase(),logIndex:logIndex(transfers[0]!),
        amountAbcAtomic:input.expectedAmountAbcAtomic,gasCostWei:deposit.gasWei,
        executionCostUsdGAtomic:deposit.gasUsdG,blockNumber:BigInt(deposit.receipt.blockNumber),
        blockTimestamp:Number(BigInt(deposit.block.timestamp))};
    },

    /** Verifies a finalized Treasury ABC return or exact-principal custody refund. */
    async verifyTreasuryAbcTransfer(input: {
      sourceWallet: string; participantWallet: string; amountAbcAtomic: bigint; transactionHash: string;
    }): Promise<VerifiedAbcTransfer> {
      const source=input.sourceWallet.toLowerCase(),wallet=input.participantWallet.toLowerCase();
      const permittedSources=[market.marketBuybackWallet.toLowerCase(),market.centralWallet.toLowerCase()];
      if(!permittedSources.includes(source)||!/^0x[0-9a-f]{40}$/.test(wallet)||input.amountAbcAtomic<=0n) {
        throw new Error("Invalid Treasury ABC transfer terms");
      }
      const transfer=await readFinalReceipt(input.transactionHash);
      const tx=asTransaction(transfer.transaction,input.transactionHash);
      if(transfer.receipt.from.toLowerCase()!==source||tx.from.toLowerCase()!==source||
         tx.to.toLowerCase()!==market.tokenAddress||tx.input.toLowerCase()!==erc20TransferCalldata(wallet,input.amountAbcAtomic).toLowerCase()||
         BigInt(tx.value)!==0n) throw new Error("Treasury ABC transfer does not match exact source, token, participant and amount");
      const logs=transferLogs(transfer.receipt,market.tokenAddress).filter(log=>
        topicAddress(log.topics[1]!).toLowerCase()===source&&
        topicAddress(log.topics[2]!).toLowerCase()===wallet&&
        parseWord(log.data,0)===input.amountAbcAtomic
      );
      if(logs.length!==1) throw new Error("Finalized Treasury ABC receipt lacks one exact participant transfer");
      return {transactionHash:input.transactionHash.toLowerCase(),logIndex:logIndex(logs[0]!),
        amountAbcAtomic:input.amountAbcAtomic,gasCostWei:transfer.gasWei,
        executionCostUsdGAtomic:transfer.gasUsdG,blockNumber:BigInt(transfer.receipt.blockNumber),
        blockTimestamp:Number(BigInt(transfer.block.timestamp))};
    },

    /** Verifies the participant's finalized ABC-to-USDG sale in the configured Pons pool. */
    async verifyParticipantAbcSale(input: {
      participantWallet: string;
      transactionHash: string;
      returnTransactionHash: string;
      expectedReturnAmountAbcAtomic: bigint;
    }): Promise<{
      transactionHash: string; saleLogIndex: number; abcSpentAtomic: bigint;
      usdGReceivedAtomic: bigint; gasCostWei: bigint; executionCostUsdGAtomic: bigint;
      blockNumber: bigint; blockTimestamp: number;
    }> {
      const wallet=input.participantWallet.toLowerCase();
      if(!/^0x[0-9a-f]{40}$/.test(wallet)) throw new Error("Invalid participant ABC sale wallet");
      if(!validTxHash(input.returnTransactionHash)||input.expectedReturnAmountAbcAtomic<=0n)
        throw new Error("Invalid finalized ABC return evidence for sale verification");
      const [sale,returned]=await Promise.all([
        readFinalReceipt(input.transactionHash),readFinalReceipt(input.returnTransactionHash),
      ]);
      const returnTx=asTransaction(returned.transaction,input.returnTransactionHash);
      if(returned.receipt.from.toLowerCase()!==market.marketBuybackWallet.toLowerCase()||
         returnTx.from.toLowerCase()!==market.marketBuybackWallet.toLowerCase()||
         returnTx.to.toLowerCase()!==market.tokenAddress.toLowerCase()||
         returnTx.input.toLowerCase()!==erc20TransferCalldata(wallet,input.expectedReturnAmountAbcAtomic).toLowerCase()||
         BigInt(returnTx.value)!==0n)
        throw new Error("Stored ABC return receipt does not prove the exact dedicated-wallet transfer");
      const returnedLogs=transferLogs(returned.receipt,market.tokenAddress).filter(log=>
        topicAddress(log.topics[1]!).toLowerCase()===market.marketBuybackWallet.toLowerCase()&&
        topicAddress(log.topics[2]!).toLowerCase()===wallet&&
        parseWord(log.data,0)===input.expectedReturnAmountAbcAtomic);
      if(returnedLogs.length!==1||BigInt(sale.receipt.blockNumber)<=BigInt(returned.receipt.blockNumber))
        throw new Error("Participant sale must follow the exact finalized ABC return");
      const tx=asTransaction(sale.transaction,input.transactionHash);
      if(sale.receipt.from.toLowerCase()!==wallet||tx.from.toLowerCase()!==wallet||
         tx.to.toLowerCase()!==market.universalRouterAddress.toLowerCase()||BigInt(tx.value)!==0n) {
        throw new Error("Participant ABC sale was not sent by the participant through the configured Pons router");
      }
      const swaps=sale.receipt.logs.filter(log=>
        log.address.toLowerCase()===market.poolManagerAddress.toLowerCase()&&
        log.topics[0]?.toLowerCase()===SWAP_TOPIC&&log.topics[1]?.toLowerCase()===market.poolId.toLowerCase());
      const hookFees=sale.receipt.logs.filter(log=>
        log.address.toLowerCase()===market.hookAddress.toLowerCase()&&
        log.topics[0]?.toLowerCase()===HOOK_FEE_TOPIC&&log.topics[1]?.toLowerCase()===market.poolId.toLowerCase());
      if(swaps.length!==1||hookFees.length<1) throw new Error("Participant sale receipt does not prove one Pons ABC/USDG swap");
      let swapAbcInput=0n,swapUsdGOutput=0n;
      for(const log of swaps){
        const amount0=signedWord(log.data,0),amount1=signedWord(log.data,1);
        if(amount0>=0n||amount1<=0n) throw new Error("Pons swap was not in the ABC-to-USDG sell direction");
        swapAbcInput+=-amount0;swapUsdGOutput+=amount1;
      }
      for(const log of hookFees){
        const currency="0x"+log.data.slice(2,66).slice(24);
        if(currency.toLowerCase()!==market.quoteAssetAddress.toLowerCase())
          throw new Error("Pons sale hook fee was not denominated in USDG");
      }
      const abc=transferLogs(sale.receipt,market.tokenAddress);
      const abcOut=abc.filter(log=>topicAddress(log.topics[1]!).toLowerCase()===wallet);
      const abcIn=abc.filter(log=>topicAddress(log.topics[2]!).toLowerCase()===wallet);
      const abcSpent=abcOut.reduce((n,log)=>n+parseWord(log.data,0),0n)-abcIn.reduce((n,log)=>n+parseWord(log.data,0),0n);
      const usdg=transferLogs(sale.receipt,market.quoteAssetAddress);
      const usdgIn=usdg.filter(log=>topicAddress(log.topics[2]!).toLowerCase()===wallet);
      const usdgOut=usdg.filter(log=>topicAddress(log.topics[1]!).toLowerCase()===wallet);
      const usdGReceived=usdgIn.reduce((n,log)=>n+parseWord(log.data,0),0n)-usdgOut.reduce((n,log)=>n+parseWord(log.data,0),0n);
      if(abcSpent!==input.expectedReturnAmountAbcAtomic||abcSpent<swapAbcInput||usdGReceived<=0n||usdGReceived<swapUsdGOutput)
        throw new Error("Participant sale receipt does not prove actual ABC spend and USDG proceeds");
      return {transactionHash:input.transactionHash.toLowerCase(),saleLogIndex:logIndex(swaps[0]!),
        abcSpentAtomic:abcSpent,usdGReceivedAtomic:usdGReceived,gasCostWei:sale.gasWei,
        executionCostUsdGAtomic:sale.gasUsdG,blockNumber:BigInt(sale.receipt.blockNumber),
        blockTimestamp:Number(BigInt(sale.block.timestamp))};
    },

    async verifyParticipantPurchase(input: {
      participantWallet: string;
      purchaseTxHash: string;
      maximumPurchaseCostUsdGAtomic: bigint;
    }): Promise<{
      purchaseTxHash: string;
      purchaseSwapLogIndex: number;
      purchaseAbcLogIndex: number;
      purchaseUsdGLogIndices: number[];
      purchaseCostUsdGAtomic: bigint;
      abcAcquiredAtomic: bigint;
      purchaseGasCostWei: bigint;
      purchaseExecutionCostUsdGAtomic: bigint;
      purchaseBlockNumber: bigint;
      purchaseBlockTimestamp: number;
    }> {
      const wallet = input.participantWallet.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet) ||
          input.maximumPurchaseCostUsdGAtomic <= 0n) {
        throw new Error("Invalid participant purchase identity or maximum amount");
      }
      const buy = await readFinalReceipt(input.purchaseTxHash);
      if (buy.receipt.from.toLowerCase() !== wallet) {
        throw new Error("ABC purchase transaction was not sent by the authenticated participant");
      }
      const swaps = buy.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.poolManagerAddress &&
        log.topics[0]?.toLowerCase() === SWAP_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      const hookFees = buy.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.hookAddress &&
        log.topics[0]?.toLowerCase() === HOOK_FEE_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      if (!swaps.length || !hookFees.length) {
        throw new Error("Purchase receipt does not prove a Pons ABC/USDG pool swap");
      }
      let swapInputUsdG = 0n, swapOutputAbc = 0n;
      for (const log of swaps) {
        const amount0 = signedWord(log.data, 0), amount1 = signedWord(log.data, 1);
        if (amount0 <= 0n || amount1 >= 0n) {
          throw new Error("Pons swap was not in the USDG-to-ABC buy direction");
        }
        swapOutputAbc += amount0;
        swapInputUsdG += -amount1;
      }
      for (const log of hookFees) {
        const currency = "0x" + log.data.slice(2, 66).slice(24);
        if (currency.toLowerCase() !== market.quoteAssetAddress) {
          throw new Error("Pons purchase hook fee was not denominated in USDG");
        }
      }
      const abcLogs = transferLogs(buy.receipt, market.tokenAddress);
      const abcIn = abcLogs.filter((log) => topicAddress(log.topics[2]!).toLowerCase() === wallet);
      const abcOut = abcLogs.filter((log) => topicAddress(log.topics[1]!).toLowerCase() === wallet);
      const abcAcquiredAtomic = abcIn.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        abcOut.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (abcAcquiredAtomic <= 0n || abcAcquiredAtomic < swapOutputAbc) {
        throw new Error("Participant did not receive the ABC purchased in the Pons swap");
      }
      const usdgLogs = transferLogs(buy.receipt, market.quoteAssetAddress);
      const usdgOut = usdgLogs.filter((log) => topicAddress(log.topics[1]!).toLowerCase() === wallet);
      const usdgIn = usdgLogs.filter((log) => topicAddress(log.topics[2]!).toLowerCase() === wallet);
      const purchaseCostUsdGAtomic = usdgOut.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        usdgIn.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (purchaseCostUsdGAtomic <= 0n ||
          purchaseCostUsdGAtomic < swapInputUsdG ||
          purchaseCostUsdGAtomic > input.maximumPurchaseCostUsdGAtomic) {
        throw new Error("Actual USDG purchase spend is outside the permitted per-cycle limit");
      }
      const swapLog = swaps[0], abcLog = abcIn[0];
      if (!swapLog || !abcLog) throw new Error("Required Pons purchase evidence is missing");
      return {
        purchaseTxHash: input.purchaseTxHash.toLowerCase(),
        purchaseSwapLogIndex: logIndex(swapLog),
        purchaseAbcLogIndex: logIndex(abcLog),
        purchaseUsdGLogIndices: usdgOut.map(logIndex),
        purchaseCostUsdGAtomic, abcAcquiredAtomic,
        purchaseGasCostWei: buy.gasWei,
        purchaseExecutionCostUsdGAtomic: buy.gasUsdG,
        purchaseBlockNumber: BigInt(buy.receipt.blockNumber),
        purchaseBlockTimestamp: Number(BigInt(buy.block.timestamp)),
      };
    },

    async verifyParticipantReturn(input: {
      participantWallet: string;
      purchaseTxHash: string;
      purchaseBlockNumber: bigint;
      purchaseBlockTimestamp: number;
      abcQuantityAtomic: bigint;
      returnQuoteExpiresAtMs: number;
      returnTxHash: string;
    }): Promise<{
      returnTxHash: string;
      returnLogIndex: number;
      abcReturnedAtomic: bigint;
      returnGasCostWei: bigint;
      returnExecutionCostUsdGAtomic: bigint;
      returnBlockNumber: bigint;
      returnBlockTimestamp: number;
    }> {
      const wallet = input.participantWallet.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet) || input.purchaseBlockNumber <= 0n ||
          !Number.isSafeInteger(input.purchaseBlockTimestamp) || input.purchaseBlockTimestamp <= 0 ||
          !Number.isSafeInteger(input.returnQuoteExpiresAtMs) || input.returnQuoteExpiresAtMs <= 0 ||
          input.abcQuantityAtomic <= 0n) {
        throw new Error("Invalid participant ABC return identity");
      }
      const [purchase, returned] = await Promise.all([
        readFinalReceipt(input.purchaseTxHash),
        readFinalReceipt(input.returnTxHash),
      ]);
      if (purchase.receipt.from.toLowerCase() !== wallet ||
          BigInt(purchase.receipt.blockNumber) !== input.purchaseBlockNumber ||
          Number(BigInt(purchase.block.timestamp)) !== input.purchaseBlockTimestamp) {
        throw new Error("Stored participant purchase evidence does not match finalized chain data");
      }
      if (returned.receipt.from.toLowerCase() !== wallet) {
        throw new Error("ABC return transaction was not sent by the authenticated participant");
      }
      const purchaseTimestampMs = input.purchaseBlockTimestamp * 1_000;
      const returnTimestampMs = Number(BigInt(returned.block.timestamp) * 1_000n);
      const purchaseBlock = BigInt(purchase.receipt.blockNumber);
      const returnBlock = BigInt(returned.receipt.blockNumber);
      const sameBlockOutOfOrder = returnBlock === purchaseBlock &&
        receiptTransactionIndex(returned.receipt) <= receiptTransactionIndex(purchase.receipt);
      if (returnTimestampMs < purchaseTimestampMs + 60 * 60 * 1_000) {
        throw new Error("ABC must remain in the participant wallet for at least one hour before treasury return");
      }
      if (returnTimestampMs > input.returnQuoteExpiresAtMs) {
        throw new Error("ABC return transaction occurred after the reserved quote expiry");
      }
      if (returnBlock < purchaseBlock || sameBlockOutOfOrder) {
        throw new Error("ABC treasury return occurred before the finalized purchase");
      }
      const treasuryTransfers = transferLogs(returned.receipt, market.tokenAddress).filter((log) =>
        topicAddress(log.topics[1]!).toLowerCase() === wallet &&
        topicAddress(log.topics[2]!).toLowerCase() === market.centralWallet
      );
      const abcReturnedAtomic = treasuryTransfers.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (abcReturnedAtomic !== input.abcQuantityAtomic || treasuryTransfers.length !== 1) {
        throw new Error("Participant must return exactly the ABC amount acquired in the verified purchase");
      }
      const outgoingLogsRaw = await rpc("eth_getLogs", [{
        address: market.tokenAddress,
        fromBlock: "0x" + purchaseBlock.toString(16),
        toBlock: "0x" + returnBlock.toString(16),
        topics: [TRANSFER_TOPIC, "0x" + wallet.slice(2).padStart(64, "0")],
      }]);
      if (!Array.isArray(outgoingLogsRaw)) {
        throw new Error("ABC hold-period transfer history is unavailable");
      }
      const returnedLogIndex = logIndex(treasuryTransfers[0]!);
      let verifiedReturnLog = false;
      for (const log of outgoingLogsRaw as RpcLog[]) {
        if (!log || typeof log.transactionHash !== "string" || !validTxHash(log.transactionHash) ||
            log.address.toLowerCase() !== market.tokenAddress ||
            log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC ||
            topicAddress(log.topics[1]!).toLowerCase() !== wallet) {
          throw new Error("ABC hold-period transfer history is incomplete");
        }
        if (log.transactionHash.toLowerCase() === input.returnTxHash.toLowerCase()) {
          if (logIndex(log) !== returnedLogIndex ||
              topicAddress(log.topics[2]!).toLowerCase() !== market.centralWallet) {
            throw new Error("Final ABC return log does not match the exact treasury transfer");
          }
          verifiedReturnLog = true;
          continue;
        }
        throw new Error("Participant transferred ABC out of their wallet during the one-hour hold period");
      }
      if (!verifiedReturnLog) throw new Error("Final ABC return is missing from complete hold-period transfer history");
      return {
        returnTxHash: input.returnTxHash.toLowerCase(),
        returnLogIndex: returnedLogIndex,
        abcReturnedAtomic,
        returnGasCostWei: returned.gasWei,
        returnExecutionCostUsdGAtomic: returned.gasUsdG,
        returnBlockNumber: returnBlock,
        returnBlockTimestamp: Number(BigInt(returned.block.timestamp)),
      };
    },

    async verifyParticipantLegs(input: {
      participantWallet: string;
      quoteIssuedAtMs: number;
      quoteExpiresAtMs: number;
      quotePurchaseCostUsdGAtomic: bigint;
      quoteAbcQuantityAtomic: bigint;
      buyTxHash: string;
      transferTxHash: string;
    }): Promise<VerifiedParticipantLegs> {
      const wallet = input.participantWallet.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet) ||
          input.quotePurchaseCostUsdGAtomic <= 0n || input.quoteAbcQuantityAtomic <= 0n ||
          !Number.isFinite(input.quoteIssuedAtMs) || !Number.isFinite(input.quoteExpiresAtMs) ||
          input.quoteExpiresAtMs <= input.quoteIssuedAtMs) throw new Error("Invalid participant settlement identity or quote window");

      const buy = await readFinalReceipt(input.buyTxHash);
      if (buy.receipt.from.toLowerCase() !== wallet) throw new Error("ABC purchase transaction was not sent by the authenticated participant");
      const buyTimestampMs = Number(BigInt(buy.block.timestamp) * 1000n);
      if (buyTimestampMs < input.quoteIssuedAtMs || buyTimestampMs > input.quoteExpiresAtMs) {
        throw new Error("ABC purchase occurred outside the issued quote window");
      }
      const swaps = buy.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.poolManagerAddress &&
        log.topics[0]?.toLowerCase() === SWAP_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      const hookFees = buy.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.hookAddress &&
        log.topics[0]?.toLowerCase() === HOOK_FEE_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      if (!swaps.length || !hookFees.length) throw new Error("Purchase receipt does not prove a Pons ABC/USDG pool swap");
      let swapInputUsdG = 0n, swapOutputAbc = 0n;
      for (const log of swaps) {
        const amount0 = signedWord(log.data, 0), amount1 = signedWord(log.data, 1);
        // PoolManager Swap deltas are from the caller's perspective:
        // buying ABC means ABC (currency0) is received (+) and USDG
        // (currency1) is paid (-) for this configured token ordering.
        if (amount0 <= 0n || amount1 >= 0n) throw new Error("Pons swap was not in the USDG-to-ABC buy direction");
        swapOutputAbc += amount0;
        swapInputUsdG += -amount1;
      }
      for (const log of hookFees) {
        const currency = "0x" + log.data.slice(2, 66).slice(24);
        if (currency.toLowerCase() !== market.quoteAssetAddress) throw new Error("Pons purchase hook fee was not denominated in USDG");
      }
      const abcLogs = transferLogs(buy.receipt, market.tokenAddress);
      const abcIn = abcLogs.filter((log) => topicAddress(log.topics[2]!).toLowerCase() === wallet);
      const abcOut = abcLogs.filter((log) => topicAddress(log.topics[1]!).toLowerCase() === wallet);
      const actualAbcAcquired = abcIn.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        abcOut.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (actualAbcAcquired < input.quoteAbcQuantityAtomic || actualAbcAcquired < swapOutputAbc) {
        throw new Error("Participant did not receive the quoted minimum ABC amount");
      }
      const usdgLogs = transferLogs(buy.receipt, market.quoteAssetAddress);
      const usdgOut = usdgLogs.filter((log) => topicAddress(log.topics[1]!).toLowerCase() === wallet);
      const usdgIn = usdgLogs.filter((log) => topicAddress(log.topics[2]!).toLowerCase() === wallet);
      const actualPurchaseCost = usdgOut.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        usdgIn.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (actualPurchaseCost <= 0n || actualPurchaseCost > input.quotePurchaseCostUsdGAtomic ||
          actualPurchaseCost < swapInputUsdG) {
        throw new Error("Actual USDG purchase spend is outside the quoted input amount");
      }
      const buyAbcLog = abcIn[0];
      const buySwapLog = swaps[0];
      if (!buyAbcLog || !buySwapLog) throw new Error("Required purchase transfer or swap log is missing");

      const transfer = await readFinalReceipt(input.transferTxHash);
      if (transfer.receipt.from.toLowerCase() !== wallet) throw new Error("ABC transfer transaction was not sent by the authenticated participant");
      const transferTimestampMs = Number(BigInt(transfer.block.timestamp) * 1000n);
      const buyBlockNumber = BigInt(buy.receipt.blockNumber);
      const transferBlockNumber = BigInt(transfer.receipt.blockNumber);
      const sameBlockOutOfOrder = transferBlockNumber === buyBlockNumber &&
        receiptTransactionIndex(transfer.receipt) <= receiptTransactionIndex(buy.receipt);
      const minimumReturnTimestampMs = buyTimestampMs + 60 * 60 * 1_000;
      if (transferTimestampMs < minimumReturnTimestampMs ||
          transferBlockNumber < buyBlockNumber || sameBlockOutOfOrder) {
        throw new Error("ABC must remain in the participant wallet for at least one hour before treasury return");
      }
      // ERC-20 balances are fungible. Require a complete token Transfer-log
      // scan across the hold interval and reject every outgoing ABC transfer
      // except the exact final return to the configured treasury. This is
      // deliberately fail-closed when the RPC cannot identify log tx hashes.
      const outgoingLogsRaw = await rpc("eth_getLogs", [{
        address: market.tokenAddress,
        fromBlock: "0x" + buyBlockNumber.toString(16),
        toBlock: "0x" + transferBlockNumber.toString(16),
        topics: [TRANSFER_TOPIC, "0x" + wallet.slice(2).padStart(64, "0")],
      }]);
      if (!Array.isArray(outgoingLogsRaw)) throw new Error("ABC hold-period transfer history is unavailable");
      const outgoingLogs = outgoingLogsRaw as RpcLog[];
      for (const log of outgoingLogs) {
        if (!log || typeof log.transactionHash !== "string" || !validTxHash(log.transactionHash) ||
            log.address.toLowerCase() !== market.tokenAddress ||
            log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC ||
            topicAddress(log.topics[1]!).toLowerCase() !== wallet) {
          throw new Error("ABC hold-period transfer history is incomplete");
        }
        if (log.transactionHash.toLowerCase() === input.transferTxHash.toLowerCase()) continue;
        throw new Error("Participant transferred ABC out of their wallet during the one-hour hold period");
      }
      const treasuryTransfers = transferLogs(transfer.receipt, market.tokenAddress).filter((log) =>
        topicAddress(log.topics[1]!).toLowerCase() === wallet &&
        topicAddress(log.topics[2]!).toLowerCase() === market.centralWallet
      );
      const actualAbcTransferred = treasuryTransfers.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (actualAbcTransferred !== input.quoteAbcQuantityAtomic || treasuryTransfers.length !== 1) {
        throw new Error("Participant must transfer exactly the quoted ABC amount to the central treasury");
      }
      return {
        buyTxHash: input.buyTxHash.toLowerCase(),
        buySwapLogIndex: logIndex(buySwapLog),
        buyAbcLogIndex: logIndex(buyAbcLog),
        buyUsdGLogIndices: usdgOut.map(logIndex),
        transferTxHash: input.transferTxHash.toLowerCase(),
        transferLogIndex: logIndex(treasuryTransfers[0]!),
        actualPurchaseCostUsdGAtomic: actualPurchaseCost,
        actualAbcAcquiredAtomic: actualAbcAcquired,
        actualAbcTransferredAtomic: actualAbcTransferred,
        buyGasCostWei: buy.gasWei,
        transferGasCostWei: transfer.gasWei,
        buyExecutionCostUsdGAtomic: buy.gasUsdG,
        transferExecutionCostUsdGAtomic: transfer.gasUsdG,
        buyBlockNumber: BigInt(buy.receipt.blockNumber),
        transferBlockNumber: BigInt(transfer.receipt.blockNumber),
        buyBlockTimestamp: Number(BigInt(buy.block.timestamp)),
        transferBlockTimestamp: Number(BigInt(transfer.block.timestamp)),
      };
    },

    async verifyTreasuryMarketBuyback(input: {
      executorWallet: string;
      maximumUsdGSpendAtomic: bigint;
      minimumAbcOutputAtomic: bigint;
      expectedTransactionData: string;
      transactionHash: string;
    }): Promise<{
      transactionHash: string;
      actualUsdGSpentAtomic: bigint;
      actualAbcReceivedAtomic: bigint;
      swapLogIndex: number;
      abcTransferLogIndex: number;
      usdGTransferLogIndices: number[];
      gasCostWei: bigint;
      executionCostUsdGAtomic: bigint;
      blockNumber: bigint;
      blockTimestamp: number;
    }> {
      const wallet = input.executorWallet.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet) ||
          wallet !== market.marketBuybackWallet ||
          input.maximumUsdGSpendAtomic <= 0n ||
          input.minimumAbcOutputAtomic <= 0n ||
          !/^0x(?:[0-9a-f]{2})+$/i.test(input.expectedTransactionData)) {
        throw new Error("Invalid Treasury market-buyback verification terms");
      }
      const buyback = await readFinalReceipt(input.transactionHash);
      const transaction = asTransaction(buyback.transaction, input.transactionHash);
      if (buyback.receipt.from.toLowerCase() !== wallet ||
          transaction.from.toLowerCase() !== wallet ||
          transaction.to.toLowerCase() !== market.universalRouterAddress ||
          transaction.input.toLowerCase() !== input.expectedTransactionData.toLowerCase() ||
          BigInt(transaction.value) !== 0n) {
        throw new Error("Treasury buyback transaction does not match the configured executor and exact approved Pons swap calldata");
      }
      const swaps = buyback.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.poolManagerAddress &&
        log.topics[0]?.toLowerCase() === SWAP_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      const hookFees = buyback.receipt.logs.filter((log) =>
        log.address.toLowerCase() === market.hookAddress &&
        log.topics[0]?.toLowerCase() === HOOK_FEE_TOPIC &&
        log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
      );
      if (swaps.length !== 1 || hookFees.length < 1) {
        throw new Error("Treasury buyback receipt does not prove exactly one swap in the configured Pons pool");
      }
      let swapUsdGInput = 0n;
      let swapAbcOutput = 0n;
      for (const log of swaps) {
        const amount0 = signedWord(log.data, 0);
        const amount1 = signedWord(log.data, 1);
        if (amount0 <= 0n || amount1 >= 0n) {
          throw new Error("Treasury market buyback was not a USDG-to-ABC swap");
        }
        swapAbcOutput += amount0;
        swapUsdGInput += -amount1;
      }
      for (const log of hookFees) {
        const currency = "0x" + log.data.slice(2, 66).slice(24);
        if (currency.toLowerCase() !== market.quoteAssetAddress) {
          throw new Error("Treasury market buyback hook fee was not denominated in USDG");
        }
      }
      const abcTransfers = transferLogs(buyback.receipt, market.tokenAddress);
      const abcReceived = abcTransfers.filter((log) =>
        topicAddress(log.topics[2]!).toLowerCase() === wallet
      );
      const abcSpent = abcTransfers.filter((log) =>
        topicAddress(log.topics[1]!).toLowerCase() === wallet
      );
      const actualAbcReceivedAtomic =
        abcReceived.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        abcSpent.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (actualAbcReceivedAtomic < input.minimumAbcOutputAtomic ||
          actualAbcReceivedAtomic < swapAbcOutput || abcReceived.length !== 1 || abcSpent.length !== 0) {
        throw new Error("Treasury executor did not receive the exact minimum ABC output from the Pons buyback");
      }
      const usdGTransfers = transferLogs(buyback.receipt, market.quoteAssetAddress);
      const usdGSpent = usdGTransfers.filter((log) =>
        topicAddress(log.topics[1]!).toLowerCase() === wallet
      );
      const usdGReceived = usdGTransfers.filter((log) =>
        topicAddress(log.topics[2]!).toLowerCase() === wallet
      );
      const actualUsdGSpentAtomic =
        usdGSpent.reduce((sum, log) => sum + parseWord(log.data, 0), 0n) -
        usdGReceived.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
      if (actualUsdGSpentAtomic <= 0n ||
          actualUsdGSpentAtomic > input.maximumUsdGSpendAtomic ||
          actualUsdGSpentAtomic < swapUsdGInput || usdGSpent.length !== 1 || usdGReceived.length !== 0) {
        throw new Error("Treasury market buyback USDG spend is outside the approved spend cap");
      }
      return {
        transactionHash: input.transactionHash.toLowerCase(),
        actualUsdGSpentAtomic,
        actualAbcReceivedAtomic,
        swapLogIndex: logIndex(swaps[0]!),
        abcTransferLogIndex: logIndex(abcReceived[0]!),
        usdGTransferLogIndices: usdGSpent.map(logIndex),
        gasCostWei: buyback.gasWei,
        executionCostUsdGAtomic: buyback.gasUsdG,
        blockNumber: BigInt(buyback.receipt.blockNumber),
        blockTimestamp: Number(BigInt(buyback.block.timestamp)),
      };
    },

    async verifyTreasuryPayout(input: {
      participantWallet: string;
      minimumBlockNumber: bigint;
      participantTransferTxHash: string;
      buybackAmountUsdGAtomic: bigint;
      payoutTxHash: string;
    }): Promise<VerifiedTreasuryPayout> {
      const wallet = input.participantWallet.toLowerCase();
      const payout = await readFinalReceipt(input.payoutTxHash);
      const transaction = asTransaction(payout.transaction, input.payoutTxHash);
      if (payout.receipt.from.toLowerCase() !== market.centralWallet ||
          transaction.from.toLowerCase() !== market.centralWallet) {
        throw new Error("USDG payout was not sent by the configured central treasury wallet");
      }
      if (transaction.to.toLowerCase() !== market.quoteAssetAddress ||
          transaction.input.toLowerCase() !== erc20TransferCalldata(wallet, input.buybackAmountUsdGAtomic) ||
          BigInt(transaction.value) !== 0n) {
        throw new Error("Treasury payout transaction does not match the exact USDG token, recipient, amount and zero native value");
      }
      if (!validTxHash(input.participantTransferTxHash)) throw new Error("Participant transfer transaction hash is required");
      const participantTransferReceipt = asReceipt(
        await rpc("eth_getTransactionReceipt", [input.participantTransferTxHash]),
        input.participantTransferTxHash,
      );
      const transferBlockNumber = BigInt(participantTransferReceipt.blockNumber);
      const payoutBlockNumber = BigInt(payout.receipt.blockNumber);
      if (transferBlockNumber !== input.minimumBlockNumber ||
          transferBlockNumber > await finalizedBlockNumber() ||
          payoutBlockNumber < transferBlockNumber ||
          (payoutBlockNumber === transferBlockNumber &&
           receiptTransactionIndex(payout.receipt) <= receiptTransactionIndex(participantTransferReceipt))) {
        throw new Error("Treasury payout occurred before the participant transferred ABC");
      }
      const transfers = transferLogs(payout.receipt, market.quoteAssetAddress).filter((log) =>
        topicAddress(log.topics[1]!).toLowerCase() === market.centralWallet &&
        topicAddress(log.topics[2]!).toLowerCase() === wallet &&
        parseWord(log.data, 0) === input.buybackAmountUsdGAtomic
      );
      if (transfers.length !== 1) throw new Error("Finalized payout receipt does not contain the exact central-to-participant USDG transfer");
      return {
        payoutTxHash: input.payoutTxHash.toLowerCase(),
        payoutLogIndex: logIndex(transfers[0]!),
        payoutAmountUsdGAtomic: parseWord(transfers[0]!.data, 0),
        payoutGasCostWei: payout.gasWei,
        payoutExecutionCostUsdGAtomic: payout.gasUsdG,
        payoutBlockNumber: BigInt(payout.receipt.blockNumber),
        payoutBlockTimestamp: Number(BigInt(payout.block.timestamp)),
      };
    },
  };
}
