import { createHash } from "node:crypto";
import { encodeFunctionData, keccak256, type Hex } from "viem";
import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import type { SignerAdapter } from "./execution-controller.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createSettlementVerifier } from "./settlement-verifier.js";
import { recordFinalizedParticipantAbcReturn } from "./abc-inventory-lifecycle.js";

const transferAbi = [{
  type: "function", name: "transfer", stateMutability: "nonpayable",
  inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }],
  outputs: [{ name: "success", type: "bool" }],
}] as const;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const word = (v: unknown, name: string): bigint => {
  if (typeof v !== "string" || !/^0x[0-9a-f]+$/i.test(v)) throw new Error("Invalid RPC " + name);
  return BigInt(v);
};
const addressWord = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const balanceOfData = (wallet: string) => "0x70a08231" + addressWord(wallet).slice(2);

interface TransferRow {
  cycle_id: string; wallet_address: string; status: string;
  deposit_amount_abc_atomic: string | null; return_amount_abc_atomic: string | null;
  reservation_amount: string | null; reservation_status: string | null;
}
interface JournalRow {
  id: string; idempotency_key: string; transaction_hash: string; request_payload: {
    rawTransaction?: string; cycleId?: string; walletAddress?: string; amountAbcAtomic?: string;
    cancellationRefund?: boolean; chainId?: number; tokenAddress?: string; sourceWallet?: string;
  } | null;
}

/**
 * ABC-native participant transfer worker. Participant returns leave the dedicated
 * manually funded ABC return wallet; cancellation refunds leave central Treasury.
 * Signed raw transactions and their deterministic
 * hashes are durably journaled before broadcast, so ambiguous RPC outcomes are retried
 * with the exact same transaction rather than creating a second transfer.
 */
export async function processDueAbcTreasuryTransfers(input: {
  pool: SqlPool; rpc: RpcTransport; sourceWallet: string; refundSourceWallet?: string;
  signer?: SignerAdapter; refundSigner?: SignerAdapter;
  enabled: boolean; maxGasLimit?: bigint; maxFeePerGasWei?: bigint; maxPriorityFeePerGasWei?: bigint;
  limit?: number;
}): Promise<{ scanned: number; depositRequests: number; submitted: number; finalized: number; pending: number; skipped: number; failed: number; status: string }> {
  const limit = input.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error("Invalid ABC transfer batch size");
  const refundSourceWallet = input.refundSourceWallet ?? market.centralWallet;
  if (!ADDRESS.test(input.sourceWallet) || input.sourceWallet.toLowerCase() !== market.marketBuybackWallet.toLowerCase()) {
    throw new Error("ABC participant returns must originate from the dedicated ABC return wallet");
  }
  if (!ADDRESS.test(refundSourceWallet) || refundSourceWallet.toLowerCase() !== market.centralWallet.toLowerCase()) {
    throw new Error("ABC cancellation refunds must originate from central Treasury");
  }
  if (BigInt(String(await input.rpc("eth_chainId", []))) !== 4663n) throw new Error("ABC transfer RPC must be Robinhood Chain 4663");

  const tokenCode = await input.rpc("eth_getCode", [market.tokenAddress, "latest"]);
  if (typeof tokenCode !== "string" || !/^0x[0-9a-f]+$/i.test(tokenCode) || tokenCode === "0x") {
    throw new Error("Configured ABC token contract is not deployed on Robinhood Chain");
  }
  const verifier = createSettlementVerifier(input.rpc);
  let finalized = 0, pending = 0, submitted = 0, skipped = 0, failed = 0;

  // Reconcile every previously submitted ABC transfer, even while new execution is disabled.
  const journalClient = await input.pool.connect();
  let submittedRows: JournalRow[];
  try {
    const r = await journalClient.query<JournalRow>(
      `SELECT j.id,j.idempotency_key,j.transaction_hash,j.request_payload
         FROM abc_private.execution_journal j
         LEFT JOIN abc_private.execution_receipt_reconciliations r ON r.execution_journal_id=j.id
        WHERE j.status='SUBMITTED' AND j.idempotency_key LIKE 'abc-abc-transfer:%'
          AND r.execution_journal_id IS NULL
        ORDER BY j.submitted_at LIMIT $1`, [Math.max(limit, 25)]);
    submittedRows = r.rows;
  } finally { journalClient.release(); }

  for (const entry of submittedRows) {
    try {
      const p = entry.request_payload;
      const match = /^abc-abc-transfer:([0-9a-f-]{36})$/i.exec(entry.idempotency_key);
      if (!match || !p || p.cycleId !== match[1] || p.chainId !== 4663 ||
          typeof p.tokenAddress !== "string" || p.tokenAddress.toLowerCase() !== market.tokenAddress.toLowerCase() ||
          typeof p.sourceWallet !== "string" || p.sourceWallet.toLowerCase() !==
            (p.cancellationRefund ? refundSourceWallet : input.sourceWallet).toLowerCase() ||
          typeof p.walletAddress !== "string" || !ADDRESS.test(p.walletAddress) || typeof p.amountAbcAtomic !== "string" ||
          !/^[1-9][0-9]*$/.test(p.amountAbcAtomic) || typeof p.cancellationRefund !== "boolean" ||
          typeof p.rawTransaction !== "string" || !/^0x[0-9a-f]+$/i.test(p.rawTransaction) ||
          keccak256(p.rawTransaction as Hex).toLowerCase() !== entry.transaction_hash.toLowerCase()) {
        throw new Error("ABC transfer journal evidence is malformed");
      }
      const receipt = await input.rpc("eth_getTransactionReceipt", [entry.transaction_hash]);
      if (!receipt) {
        if (input.enabled) {
          const rebroadcast = await input.rpc("eth_sendRawTransaction", [p.rawTransaction]);
          if (typeof rebroadcast !== "string" || rebroadcast.toLowerCase() !== entry.transaction_hash.toLowerCase()) {
            throw new Error("ABC transfer rebroadcast hash mismatch");
          }
          submitted++;
        } else pending++;
        continue;
      }
      const verified = await verifier.verifyTreasuryAbcTransfer({
        sourceWallet: p.sourceWallet!, participantWallet: p.walletAddress,
        amountAbcAtomic: BigInt(p.amountAbcAtomic), transactionHash: entry.transaction_hash,
      });
      await recordFinalizedParticipantAbcReturn({
        pool: input.pool, cycleId: match[1]!, transactionHash: verified.transactionHash,
        logIndex: verified.logIndex, blockNumber: verified.blockNumber,
        blockTimestamp: new Date(verified.blockTimestamp * 1000),
        actualAmountAbcAtomic: verified.amountAbcAtomic, cancellationRefund: p.cancellationRefund,
      });
      const receiptSave = await input.pool.connect();
      try {
        await receiptSave.query(
          `INSERT INTO abc_private.execution_receipt_reconciliations
             (execution_journal_id,transaction_hash,receipt_evidence)
           VALUES($1,$2,$3::jsonb) ON CONFLICT(execution_journal_id) DO NOTHING`,
          [entry.id,entry.transaction_hash,JSON.stringify(verified,(_key,value)=>typeof value==="bigint"?value.toString():value)]);
      } finally { receiptSave.release(); }
      finalized++;
    } catch (error) {
      pending++;
      console.warn(JSON.stringify({ event: "ABC_TRANSFER_RECONCILIATION_PENDING", key: entry.idempotency_key,
        reason: String(error instanceof Error ? error.message : error).slice(0, 180) }));
    }
  }

  if (!input.enabled) return { scanned: submittedRows.length, depositRequests: 0, submitted, finalized, pending, skipped, failed, status: "DISABLED" };
  if (!input.signer || !input.maxGasLimit || !input.maxFeePerGasWei || input.maxPriorityFeePerGasWei === undefined) {
    throw new Error("ABC return-wallet signer and transaction fee caps are required when participant returns are enabled");
  }

  // A session advisory lock serializes nonce allocation across overlapping cron invocations.
  let rows: TransferRow[] = [];
  const lock = await input.pool.connect();
  let lockHeld = false;
  try {
    await lock.query("SELECT pg_advisory_lock(hashtextextended('abc-central-treasury-participant-transfers',0))");
    lockHeld = true;
    const client = await input.pool.connect();
    try {
      const r = await client.query<TransferRow>(
        `SELECT s.cycle_id::text,s.wallet_address,s.status,s.deposit_amount_abc_atomic::text,s.return_amount_abc_atomic::text,
                r.amount_abc_atomic::text AS reservation_amount,r.status AS reservation_status
           FROM abc_private.participant_abc_cycle_state s
           LEFT JOIN abc_private.participant_abc_inventory_reservations r ON r.cycle_id=s.cycle_id
          WHERE s.status IN ('RETURN_QUEUED','CANCEL_REFUND_QUEUED')
            AND (s.status='CANCEL_REFUND_QUEUED' OR
                 (r.status='ACTIVE' AND r.amount_abc_atomic=s.return_amount_abc_atomic))
            AND EXISTS (SELECT 1 FROM abc_private.treasury_abc_inventory_ledger l
              WHERE l.cycle_id=s.cycle_id AND l.source_type='PARTICIPANT_DEPOSIT'
                AND l.direction='CREDIT' AND l.amount_abc_atomic=s.deposit_amount_abc_atomic)
            AND NOT EXISTS (SELECT 1 FROM abc_private.execution_journal j
              WHERE j.idempotency_key='abc-abc-transfer:'||s.cycle_id::text)
          ORDER BY s.expires_at,s.cycle_id LIMIT $1 FOR UPDATE OF s SKIP LOCKED`, [limit]);
      rows = r.rows;
    } finally { client.release(); }

    const reservedGasByWallet = new Map<string, bigint>();
    for (const row of rows) {
      try {
        if (!UUID.test(row.cycle_id) || !ADDRESS.test(row.wallet_address)) { skipped++; continue; }
        const cancellationRefund = row.status === "CANCEL_REFUND_QUEUED";
        const amount = cancellationRefund ? BigInt(row.deposit_amount_abc_atomic ?? "0") : BigInt(row.return_amount_abc_atomic ?? "0");
        const sourceWallet = cancellationRefund ? refundSourceWallet : input.sourceWallet;
        const signer = cancellationRefund ? input.refundSigner : input.signer;
        if (!signer) { skipped++; continue; }
        if (amount <= 0n || (!cancellationRefund && row.status !== "RETURN_QUEUED")) { skipped++; continue; }
        if (!cancellationRefund && (row.reservation_status !== "ACTIVE" || row.reservation_amount !== amount.toString())) {
          throw new Error("Verified ABC inventory reservation does not match the queued return");
        }
        if (cancellationRefund && (!row.deposit_amount_abc_atomic || amount !== BigInt(row.deposit_amount_abc_atomic))) {
          throw new Error("ABC cancellation refund must equal the verified participant deposit principal");
        }
        if (!cancellationRefund && row.deposit_amount_abc_atomic && amount <= BigInt(row.deposit_amount_abc_atomic)) {
          throw new Error("ABC return must exceed the verified participant deposit");
        }
        const balance = word(await input.rpc("eth_call", [{ to: market.tokenAddress, data: balanceOfData(sourceWallet) }, "latest"]), "ABC source-wallet balance");
        if (balance < amount) throw new Error("Configured ABC source wallet has insufficient on-chain ABC for this transfer");
        const data = encodeFunctionData({ abi: transferAbi, functionName: "transfer",
          args: [row.wallet_address as `0x${string}`, amount] });
        const [nonceRaw, gasRaw, priorityRaw, blockRaw] = await Promise.all([
          input.rpc("eth_getTransactionCount", [sourceWallet, "pending"]),
          input.rpc("eth_estimateGas", [{ from: sourceWallet, to: market.tokenAddress, data, value: "0x0" }]),
          input.rpc("eth_maxPriorityFeePerGas", []),
          input.rpc("eth_getBlockByNumber", ["latest", false]),
        ]);
        if (!blockRaw || typeof blockRaw !== "object" || !("baseFeePerGas" in blockRaw)) throw new Error("Latest block base fee unavailable");
        const priority = word(priorityRaw, "priority fee");
        const baseFee = word((blockRaw as {baseFeePerGas: unknown}).baseFeePerGas, "base fee");
        const estimate = word(gasRaw, "gas estimate");
        const gasLimit = (estimate * 125n + 99n) / 100n;
        const maxFee = baseFee * 2n + priority;
        if (gasLimit > input.maxGasLimit || maxFee > input.maxFeePerGasWei ||
            priority > input.maxPriorityFeePerGasWei || priority > maxFee) throw new Error("ABC transfer gas terms exceed configured caps");
        const sourceWalletKey = sourceWallet.toLowerCase();
        const alreadyReservedGas = reservedGasByWallet.get(sourceWalletKey) ?? 0n;
        const nativeBalance = word(await input.rpc("eth_getBalance", [sourceWallet, "latest"]), "ABC source-wallet native balance");
        const maximumGasCost = gasLimit * maxFee;
        if (nativeBalance < alreadyReservedGas + maximumGasCost) {
          throw new Error("Configured ABC source wallet has insufficient native ETH for the maximum transaction gas cost");
        }
        // Reserve the worst-case gas locally for this batch so multiple queued transfers cannot overcommit one wallet.
        reservedGasByWallet.set(sourceWalletKey, alreadyReservedGas + maximumGasCost);
        const raw = await signer.signTransaction({
          chainId: 4663, to: market.tokenAddress, data, valueWei: 0n, gasLimit,
          maxFeePerGasWei: maxFee, maxPriorityFeePerGasWei: priority, nonce: word(nonceRaw, "pending nonce"),
        });
        if (!/^0x[0-9a-f]+$/i.test(raw)) throw new Error("ABC signer returned malformed transaction bytes");
        const txHash = keccak256(raw as Hex);
        const key = "abc-abc-transfer:" + row.cycle_id;
        const payload = {
          chainId: 4663, tokenAddress: market.tokenAddress, sourceWallet,
          walletAddress: row.wallet_address, amountAbcAtomic: amount.toString(),
          cancellationRefund, cycleId: row.cycle_id, rawTransaction: raw,
        };
        const requestHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
        const save = await input.pool.connect();
        try {
          await save.query("BEGIN");
          const locked = await save.query<{status:string}>(
            "SELECT status FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 FOR UPDATE", [row.cycle_id]);
          if (locked.rows[0]?.status !== row.status) throw new Error("ABC cycle changed before transfer reservation");
          await save.query(
            `INSERT INTO abc_private.execution_journal(idempotency_key,request_hash,request_payload,status,transaction_hash,submitted_at)
             VALUES($1,$2,$3::jsonb,'SUBMITTED',$4,clock_timestamp())`, [key,requestHash,JSON.stringify(payload),txHash]);
          const updated = await save.query(
            `UPDATE abc_private.participant_abc_cycle_state
                SET status=$2,return_transaction_hash=$3,updated_at=clock_timestamp()
              WHERE cycle_id=$1 AND status=$4`,
            [row.cycle_id,cancellationRefund?"CANCEL_REFUND_SUBMITTED":"RETURN_SUBMITTED",txHash,row.status]);
          if (updated.rowCount !== 1) throw new Error("ABC cycle status changed during transfer reservation");
          await save.query("COMMIT");
        } catch (error) {
          try { await save.query("ROLLBACK"); } catch {}
          throw error;
        } finally { save.release(); }
        const broadcast = await input.rpc("eth_sendRawTransaction", [raw]);
        if (typeof broadcast !== "string" || broadcast.toLowerCase() !== txHash.toLowerCase()) {
          throw new Error("ABC transfer broadcast hash differs from persisted signed transaction hash");
        }
        submitted++;
      } catch (error) {
        failed++;
        console.warn(JSON.stringify({ event: "ABC_TRANSFER_ROW_FAILED", cycleId: row.cycle_id,
          reason: String(error instanceof Error ? error.message : error).replace(/0x[0-9a-f]{64,}/gi,"[redacted]").slice(0,180) }));
      }
    }
  } finally {
    if (lockHeld) { try { await lock.query("SELECT pg_advisory_unlock(hashtextextended('abc-central-treasury-participant-transfers',0))"); } catch {} }
    lock.release();
  }
  return { scanned: submittedRows.length + rows.length, depositRequests: 0, submitted, finalized, pending, skipped, failed, status: "AUTOMATED" };
}
