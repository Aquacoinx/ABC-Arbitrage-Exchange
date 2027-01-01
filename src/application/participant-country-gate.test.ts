import test from "node:test";
import assert from "node:assert/strict";
import { checkParticipantCountry } from "./participant-country-gate.js";

test("restricted countries are denied using the edge country header", () => {
  const result = checkParticipantCountry(new Headers({ "x-vercel-ip-country": "CN" }), true);
  assert.deepEqual(result, { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode: "CN" });
});

test("missing country evidence fails closed in production", () => {
  const result = checkParticipantCountry(new Headers(), true);
  assert.deepEqual(result, { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" });
});

test("missing country evidence is permitted in local non-production tests", () => {
  assert.deepEqual(checkParticipantCountry(new Headers(), false), { allowed: true, countryCode: "UNKNOWN" });
});

test("ordinary country codes remain eligible under this restriction schedule", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "x-vercel-ip-country": "NG" }), true), { allowed: true, countryCode: "NG" });
});

test("a client-supplied country field is not used", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "content-type": "application/json" }), true), { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" });
});
