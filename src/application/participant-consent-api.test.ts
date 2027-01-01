import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantConsentHandler } from "./participant-consent-api.js";

test("consent cannot be accepted until approved document versions and hashes are configured", async () => {
  const previous = { tv: process.env.ABC_TERMS_VERSION, th: process.env.ABC_TERMS_SHA256, pv: process.env.ABC_PRIVACY_VERSION, ph: process.env.ABC_PRIVACY_SHA256 };
  delete process.env.ABC_TERMS_VERSION; delete process.env.ABC_TERMS_SHA256; delete process.env.ABC_PRIVACY_VERSION; delete process.env.ABC_PRIVACY_SHA256;
  try {
    const handler = createParticipantConsentHandler({ query: async () => ({ rows: [], rowCount: 0 }) } as never, async () => ({ id: "user" }));
    const response = await handler(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer token" }, body: JSON.stringify({ accept: true }) }));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "PARTICIPANT_DOCUMENTS_NOT_APPROVED_OR_CONFIGURED");
  } finally {
    for (const [key, value] of [["ABC_TERMS_VERSION", previous.tv], ["ABC_TERMS_SHA256", previous.th], ["ABC_PRIVACY_VERSION", previous.pv], ["ABC_PRIVACY_SHA256", previous.ph]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
