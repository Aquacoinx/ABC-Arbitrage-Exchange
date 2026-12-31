import { createHash } from "node:crypto";
import { keccak256, type Hex } from "viem";

export interface ExecutionPolicy {
  environment: "production" | "test";
  chainId: number;
  executionEnabled: boolean;
  signingEnabled: boolean;
  broadcastingEnabled: boolean;
  quoteIssuanceEnabled: boolean;
  emergencyPaused: boolean;
  maxGasLimit: bigint;
  maxFeePerGasWei: bigint;
  maxPriorityFeePerGasWei: bigint;
  maxUsdGPerTransactionAtomic: bigint;
  allowedTargets: readonly string[];
  allowedFunctionSelectors: readonly string[];
}

export interface ExecutionRequest {
  chainId: number;
  to: string;
  data: string;
  valueWei: bigint;
  gasLimit: bigint;
  maxFeePerGasWei: bigint;
  maxPriorityFeePerGasWei: bigint;
  nonce: bigint;
  amountUsdGAtomic: bigint;
  expiresAtMs: number;
  idempotencyKey: string;
}

export interface SignerAdapter {
  signTransaction(input: {
    chainId: number;
    to: string;
    data: string;
    valueWei: bigint;
    gasLimit: bigint;
    maxFeePerGasWei: bigint;
    maxPriorityFeePerGasWei: bigint;
    nonce: bigint;
  }): Promise<string>;
}

export interface BroadcasterAdapter {
  broadcastRawTransaction(rawTransaction: string): Promise<string>;
}

export interface ExecutionJournal {
  reserve(key: string, requestHash: string, request: ExecutionRequest): Promise<"RESERVED" | "ALREADY_SUBMITTED" | "CONFLICT">;
  markSubmitted(key: string, transactionHash: string): Promise<void>;
  markFailed(key: string, reason: string): Promise<void>;
}

export type ExecutionResult =
  | { status: "SUBMITTED"; transactionHash: string }
  | { status: "ALREADY_SUBMITTED" };

function assertHexData(value: string): void {
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(value) || value.length < 10) {
    throw new Error("Execution calldata must contain a four-byte function selector and valid hex bytes");
  }
}

function canonicalRequest(request: ExecutionRequest): string {
  return [
    request.chainId, request.to.toLowerCase(), request.data.toLowerCase(),
    request.valueWei.toString(), request.gasLimit.toString(),
    request.maxFeePerGasWei.toString(), request.maxPriorityFeePerGasWei.toString(), request.nonce.toString(),
    request.amountUsdGAtomic.toString(), request.expiresAtMs,
  ].join(":");
}

function validate(policy: ExecutionPolicy, request: ExecutionRequest, nowMs: number): void {
  if (policy.environment !== "production") {
    throw new Error("Live transaction execution is forbidden outside the production environment");
  }
  if (policy.emergencyPaused) throw new Error("ABC emergency pause is active");
  if (!policy.executionEnabled || !policy.signingEnabled || !policy.broadcastingEnabled) {
    throw new Error("ABC live execution, signing and broadcasting must all be explicitly enabled");
  }
  if (policy.quoteIssuanceEnabled !== true) {
    throw new Error("Live execution requires quote issuance to be explicitly enabled");
  }
  if (!Number.isSafeInteger(policy.chainId) || policy.chainId !== 4663 ||
      request.chainId !== policy.chainId) {
    throw new Error("Execution is restricted to Robinhood Chain 4663");
  }
  if (!/^0x[0-9a-f]{40}$/i.test(request.to) ||
      !policy.allowedTargets.some((target) => target.toLowerCase() === request.to.toLowerCase())) {
    throw new Error("Transaction target is not allowlisted");
  }
  assertHexData(request.data);
  const selector = request.data.slice(0, 10).toLowerCase();
  if (!policy.allowedFunctionSelectors.some((allowed) => allowed.toLowerCase() === selector)) {
    throw new Error("Transaction function selector is not allowlisted");
  }
  if (request.valueWei !== 0n) throw new Error("Native-token value transfers are forbidden");
  if (request.gasLimit <= 0n || request.gasLimit > policy.maxGasLimit) {
    throw new Error("Transaction gas limit exceeds the configured cap");
  }
  if (request.maxFeePerGasWei <= 0n || request.maxFeePerGasWei > policy.maxFeePerGasWei) {
    throw new Error("Transaction fee exceeds the configured cap");
  }
  if (request.maxPriorityFeePerGasWei < 0n ||
      request.maxPriorityFeePerGasWei > request.maxFeePerGasWei ||
      request.maxPriorityFeePerGasWei > policy.maxPriorityFeePerGasWei) {
    throw new Error("Transaction priority fee exceeds the configured cap");
  }
  if (request.nonce < 0n || request.amountUsdGAtomic <= 0n ||
      request.amountUsdGAtomic > policy.maxUsdGPerTransactionAtomic) {
    throw new Error("Transaction nonce or USDG exposure is outside policy");
  }
  if (!Number.isSafeInteger(request.expiresAtMs) || request.expiresAtMs <= nowMs) {
    throw new Error("Execution authorization has expired");
  }
  if (!/^[A-Za-z0-9:_-]{16,128}$/.test(request.idempotencyKey)) {
    throw new Error("A stable execution idempotency key is required");
  }
}

/**
 * Guarded execution coordinator. It has no default signer, broadcaster or
 * journal: production wiring must supply an independently managed signer and
 * durable journal. Every call re-reads policy and fails closed by default.
 */
export function createControlledExecutor(dependencies: {
  getPolicy: () => Promise<ExecutionPolicy>;
  signer: SignerAdapter;
  broadcaster: BroadcasterAdapter;
  journal: ExecutionJournal;
  now?: () => number;
}) {
  return {
    async execute(request: ExecutionRequest): Promise<ExecutionResult> {
      const policy = await dependencies.getPolicy();
      validate(policy, request, (dependencies.now ?? Date.now)());
      const requestHash = createHash("sha256").update(canonicalRequest(request)).digest("hex");
      const reservation = await dependencies.journal.reserve(request.idempotencyKey, requestHash, request);
      if (reservation === "ALREADY_SUBMITTED") return { status: "ALREADY_SUBMITTED" };
      if (reservation === "CONFLICT") throw new Error("Execution idempotency key was reused with different transaction terms");
      let raw: string;
      try {
        raw = await dependencies.signer.signTransaction({
          chainId: request.chainId,
          to: request.to,
          data: request.data,
          valueWei: request.valueWei,
          gasLimit: request.gasLimit,
          maxFeePerGasWei: request.maxFeePerGasWei,
          maxPriorityFeePerGasWei: request.maxPriorityFeePerGasWei,
          nonce: request.nonce,
        });
        if (!/^0x[0-9a-f]+$/i.test(raw) || raw.length < 20) {
          throw new Error("Signer returned a malformed signed transaction");
        }
      } catch (error) {
        // Signing failed before any broadcast attempt, so this reservation can
        // safely be closed. Once broadcasting starts, network errors are
        // ambiguous and must remain reserved until chain reconciliation.
        const reason = error instanceof Error ? error.message : "Unknown signing failure";
        await dependencies.journal.markFailed(request.idempotencyKey, reason);
        throw error;
      }
      // Persist the locally-derived Ethereum transaction hash before the RPC
      // broadcast. If the RPC times out after accepting the raw transaction,
      // reconciliation can still query this exact hash without risking a retry.
      const expectedTransactionHash = keccak256(raw as Hex);
      await dependencies.journal.markSubmitted(request.idempotencyKey, expectedTransactionHash);
      const transactionHash = await dependencies.broadcaster.broadcastRawTransaction(raw);
      if (!/^0x[0-9a-f]{64}$/i.test(transactionHash) ||
          transactionHash.toLowerCase() !== expectedTransactionHash.toLowerCase()) {
        // The journal already contains the deterministic hash; leave it submitted
        // so the receipt worker can resolve an ambiguous provider response.
        throw new Error("Broadcaster response does not match the signed transaction hash");
      }
      return { status: "SUBMITTED", transactionHash };
    },
  };
}

export function assertExecutionPolicy(policy: ExecutionPolicy, request: ExecutionRequest, nowMs = Date.now()): void {
  validate(policy, request, nowMs);
}
