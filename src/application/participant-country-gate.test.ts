import test from "node:test";
import assert from "node:assert/strict";
import { checkParticipantCountry } from "./participant-country-gate.js";

test("restricted countries are denied even if included in the approved schedule", () => {
  const result = checkParticipantCountry(new Headers({ "x-vercel-ip-country": "CN" }), true, "CN,NG");
  assert.deepEqual(result, { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode: "CN" });
});

test("missing country evidence fails closed in production", () => {
  const result = checkParticipantCountry(new Headers(), true, "NG");
  assert.deepEqual(result, { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" });
});

test("missing approved country schedule fails closed in production", () => {
  const result = checkParticipantCountry(new Headers({ "x-vercel-ip-country": "NG" }), true, "");
  assert.deepEqual(result, { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_SCHEDULE_NOT_CONFIGURED" });
});

test("a country outside the approved schedule is denied", () => {
  const result = checkParticipantCountry(new Headers({ "x-vercel-ip-country": "NG" }), true, "GB,US");
  assert.deepEqual(result, { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_NOT_APPROVED", countryCode: "NG" });
});

test("an approved country remains eligible", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "x-vercel-ip-country": "NG" }), true, "NG,GB"), { allowed: true, countryCode: "NG" });
});

test("missing country evidence is permitted in local non-production tests", () => {
  assert.deepEqual(checkParticipantCountry(new Headers(), false, ""), { allowed: true, countryCode: "UNKNOWN" });
});

test("a client-supplied country field is not used", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "content-type": "application/json" }), true, "NG"), { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" });
});

test("worldwide approved schedule allows non-restricted countries", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "x-vercel-ip-country": "NG" }), true, "*"), { allowed: true, countryCode: "NG" });
});

test("worldwide approved schedule still denies restricted countries", () => {
  assert.deepEqual(checkParticipantCountry(new Headers({ "x-vercel-ip-country": "CN" }), true, "*"), { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode: "CN" });
});
