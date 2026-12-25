import test from "node:test";
import assert from "node:assert/strict";
import { canStartAnalysis, estimatedWaitMs, queuePosition, summarizeQueue, type QueueEntry } from "./queue.js";
const entries: QueueEntry[] = [
 { id:"a", wallet:"w1", enqueuedAt:100, status:"WAITING", waitingPeriodMs:60_000, startedAt:100 },
 { id:"b", wallet:"w2", enqueuedAt:200, status:"QUEUED", waitingPeriodMs:60_000 },
 { id:"c", wallet:"w3", enqueuedAt:300, status:"COMPLETED", waitingPeriodMs:60_000, startedAt:300, completedAt:90_300 },
 { id:"d", wallet:"w4", enqueuedAt:400, status:"CANCELLED", waitingPeriodMs:60_000 }
];
test("queue position is FIFO and excludes inactive entries",()=>{assert.equal(queuePosition(entries,"b"),2);assert.equal(queuePosition(entries,"c"),null);});
test("waiting period must elapse before analysis",()=>{assert.equal(canStartAnalysis(entries[0]!,60_099),false);assert.equal(canStartAnalysis(entries[0]!,60_100),true);});
test("wait estimate and queue statistics are deterministic",()=>{assert.equal(estimatedWaitMs(2,4),1_800_000);const s=summarizeQueue(entries,4);assert.equal(s.activeCount,2);assert.equal(s.completedCount,1);assert.equal(s.cancelledCount,1);assert.equal(s.averageWaitMs,90_000);});
