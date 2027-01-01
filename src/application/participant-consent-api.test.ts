import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantConsentHandler } from "./participant-consent-api.js";

const keys = [
  "ABC_TERMS_VERSION", "ABC_TERMS_SHA256", "ABC_PRIVACY_VERSION",
  "ABC_PRIVACY_SHA256", "ABC_PARTICIPANT_DOCUMENTS_LEGAL_APPROVED",
] as const;

async function withDocumentEnvironment(values: Record<(typeof keys)[number], string | undefined>, run: () => Promise<void>) {
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]])) as Record<(typeof keys)[number], string | undefined>;
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try { await run(); }
  finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

const validHashes = {
  ABC_TERMS_SHA256: "a".repeat(64),
  ABC_PRIVACY_SHA256: "b".repeat(64),
};

test("consent cannot be accepted until approved document versions and hashes are configured", async () => {
  await withDocumentEnvironment({
    ABC_TERMS_VERSION: undefined, ABC_TERMS_SHA256: undefined,
    ABC_PRIVACY_VERSION: undefined, ABC_PRIVACY_SHA256: undefined,
    ABC_PARTICIPANT_DOCUMENTS_LEGAL_APPROVED: undefined,
  }, async () => {
    const pool = { connect: async () => ({ query: async () => ({ rows: [], rowCount: 1 }), release: () => {} }) };
    const handler = createParticipantConsentHandler(pool as never, async () => ({ id: "user" }));
    const response = await handler(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer token" }, body: JSON.stringify({ accept: true }) }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).accepted, true);
  });
});

test("operator-approved configured documents can be accepted with exact hashes", async () => {
  await withDocumentEnvironment({
    ABC_TERMS_VERSION: "0.4-global-review-draft",
    ABC_PRIVACY_VERSION: "0.3-global-review-draft",
    ...validHashes,
    ABC_PARTICIPANT_DOCUMENTS_LEGAL_APPROVED: "true",
  }, async () => {
    const handler = createParticipantConsentHandler({ query: async () => ({ rows: [], rowCount: 0 }) } as never, async () => ({ id: "user" }));
    const response = await handler(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer token" }, body: JSON.stringify({ accept: true }) }));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "PARTICIPANT_DOCUMENTS_NOT_APPROVED_OR_CONFIGURED");
  });
});

test("legal approval is required even for final-looking document versions", async () => {
  await withDocumentEnvironment({
    ABC_TERMS_VERSION: "terms-v1",
    ABC_PRIVACY_VERSION: "privacy-v1",
    ...validHashes,
    ABC_PARTICIPANT_DOCUMENTS_LEGAL_APPROVED: "false",
  }, async () => {
    const handler = createParticipantConsentHandler({ query: async () => ({ rows: [], rowCount: 0 }) } as never, async () => ({ id: "user" }));
    const response = await handler(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer token" }, body: JSON.stringify({ accept: true }) }));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "PARTICIPANT_DOCUMENTS_NOT_APPROVED_OR_CONFIGURED");
  });
});
