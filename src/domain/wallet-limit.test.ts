import test from "node:test";
import assert from "node:assert/strict";
import { releaseWalletUsage, reserveWalletRollingLimit, WALLET_LIMIT_WINDOW_MS, type WalletTradeUsage } from "./wallet-limit.js";

const policy = { maxRolling24hUsdGAtomic: 100_000n };
const candidate = { id: "trade-2", wallet: "0xAbC", acceptedAt: 50_000, amountUsdG: 40_000n };

test("reserves USDG atomic units within a rolling 24-hour wallet cap", () => {
  const first: WalletTradeUsage = { id: "trade-1", wallet: "0xabc", acceptedAt: 10_000, amountUsdG: 50_000n, status: "COMPLETED" };
  const result = reserveWalletRollingLimit([first], candidate, policy, 50_000);
  assert.equal(result.accepted, true);
  if (result.accepted) {
    assert.equal(result.usedUsdGAtomic, 90_000n);
    assert.equal(result.remainingUsdGAtomic, 10_000n);
    assert.equal(result.usage.at(-1)?.status, "RESERVED");
  }
});

test("rejects a trade that would exceed the rolling 24-hour cap", () => {
  const first: WalletTradeUsage = { id: "trade-1", wallet: "0xabc", acceptedAt: 10_000, amountUsdG: 70_000n, status: "COMPLETED" };
  const result = reserveWalletRollingLimit([first], candidate, policy, 50_000);
  assert.equal(result.accepted, false);
});

test("excludes usage at or before the rolling-window cutoff and other wallets", () => {
  const now = 100_000_000;
  const currentCandidate = { ...candidate, acceptedAt: now };
  const history: WalletTradeUsage[] = [
    { id: "old", wallet: "0xabc", acceptedAt: now - WALLET_LIMIT_WINDOW_MS, amountUsdG: 90_000n, status: "COMPLETED" },
    { id: "other", wallet: "0xdef", acceptedAt: now - 1_000, amountUsdG: 90_000n, status: "COMPLETED" },
  ];
  const result = reserveWalletRollingLimit(history, currentCandidate, policy, now);
  assert.equal(result.accepted, true);
});

test("released reservations no longer consume the rolling allowance", () => {
  const held: WalletTradeUsage = { id: "held", wallet: "0xabc", acceptedAt: 40_000, amountUsdG: 90_000n, status: "RESERVED" };
  const released = releaseWalletUsage([held], "held");
  const result = reserveWalletRollingLimit(released, candidate, policy, 50_000);
  assert.equal(result.accepted, true);
});

test("validates configured atomic limit and rejects duplicate usage identities", () => {
  assert.throws(() => reserveWalletRollingLimit([], candidate, { maxRolling24hUsdGAtomic: 0n }, 50_000));
  assert.throws(() => reserveWalletRollingLimit([{ ...candidate, status: "COMPLETED" }], candidate, policy, 50_000));
});
