import test from "node:test";
import assert from "node:assert/strict";
import { productionGateEnabled } from "./vercel-runtime.js";

test("ABC participant return API gate requires both explicit enablement and emergency pause release",()=>{
 assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED",{ABC_PARTICIPANT_RETURN_ENABLED:"true",ABC_EMERGENCY_PAUSED:"false"} as NodeJS.ProcessEnv),true);
 assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED",{ABC_PARTICIPANT_RETURN_ENABLED:"true",ABC_EMERGENCY_PAUSED:"true"} as NodeJS.ProcessEnv),false);
 assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED",{ABC_PARTICIPANT_RETURN_ENABLED:"false",ABC_EMERGENCY_PAUSED:"false"} as NodeJS.ProcessEnv),false);
 assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED",{} as NodeJS.ProcessEnv),false);
});
