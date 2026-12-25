import test from "node:test";
import assert from "node:assert/strict";
import { canStartAnalysis, estimatedWaitMs, isValidTradeWaitingPeriod, MIN_TRADE_WAITING_PERIOD_MS, MAX_TRADE_WAITING_PERIOD_MS, queuePosition, summarizeQueue, type QueueEntry } from "./queue.js";
const entries: QueueEntry[] = [
 { id:"a", wallet:"w1", enqueuedAt:100, status:"WAITING", waitingPeriodMs:MIN_TRADE_WAITING_PERIOD_MS, startedAt:100 },
 { id:"b", wallet:"w2", enqueuedAt:200, status:"QUEUED", waitingPeriodMs:MIN_TRADE_WAITING_PERIOD_MS },
 { id:"c", wallet:"w3", enqueuedAt:300, status:"COMPLETED", waitingPeriodMs:MIN_TRADE_WAITING_PERIOD_MS, startedAt:300, completedAt:90_300 },
 { id:"d", wallet:"w4", enqueuedAt:400, status:"CANCELLED", waitingPeriodMs:MIN_TRADE_WAITING_PERIOD_MS }
];
test("queue position is FIFO and excludes inactive entries",()=>{assert.equal(queuePosition(entries,"b"),2);assert.equal(queuePosition(entries,"c"),null);});
test("waiting period must elapse before analysis",()=>{assert.equal(canStartAnalysis(entries[0]!,3_600_099),false);assert.equal(canStartAnalysis(entries[0]!,3_600_100),true);});
test("wait estimate and queue statistics are deterministic",()=>{assert.equal(estimatedWaitMs(2,4),1_800_000);const s=summarizeQueue(entries,4);assert.equal(s.activeCount,2);assert.equal(s.completedCount,1);assert.equal(s.cancelledCount,1);assert.equal(s.averageWaitMs,90_000);});

test("trade waiting period is constrained to 1 through 24 hours",()=>{
 assert.equal(isValidTradeWaitingPeriod(MIN_TRADE_WAITING_PERIOD_MS),true);
 assert.equal(isValidTradeWaitingPeriod(MAX_TRADE_WAITING_PERIOD_MS),true);
 assert.equal(isValidTradeWaitingPeriod(MIN_TRADE_WAITING_PERIOD_MS-1),false);
 assert.equal(isValidTradeWaitingPeriod(MAX_TRADE_WAITING_PERIOD_MS+1),false);
 assert.equal(isValidTradeWaitingPeriod(1.5),false);
});
test("analysis cannot start when a stored waiting period is outside policy",()=>{
 const invalid={...entries[0]!,waitingPeriodMs:0};
 assert.equal(canStartAnalysis(invalid,Number.MAX_SAFE_INTEGER),false);
});

import { estimateParticipantWait } from "./queue.js";

test("queued participants do not appear to have started their mandatory wait", () => {
 const e = estimateParticipantWait("QUEUED", 1, 2, MIN_TRADE_WAITING_PERIOD_MS, null, 10_000);
 assert.equal(e.estimatedQueueDelayMs, 3_600_000);
 assert.equal(e.estimatedWaitMs, 7_200_000);
 assert.equal(e.waitingTimeRemainingMs, null);
});

test("waiting participants see only the actual mandatory wait remaining", () => {
 const e = estimateParticipantWait("WAITING", 0, 2, MIN_TRADE_WAITING_PERIOD_MS, 1_000, 3_601_000);
 assert.equal(e.estimatedQueueDelayMs, 0);
 assert.equal(e.estimatedWaitMs, 0);
 assert.equal(e.waitingTimeRemainingMs, 0);
});

test("queued wait remains unavailable when there is no completed-cycle throughput history", () => {
 const e = estimateParticipantWait("QUEUED", 0, 0, MIN_TRADE_WAITING_PERIOD_MS, null, 10_000);
 assert.equal(e.estimatedWaitMs, null);
 assert.equal(e.estimatedQueueDelayMs, null);
 assert.equal(e.waitingTimeRemainingMs, null);
});
