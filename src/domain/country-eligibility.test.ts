import test from "node:test";
import assert from "node:assert/strict";
import {
  ABC_RESTRICTED_COUNTRY_CODES,
  isAbcParticipantCountryRestricted,
  normalizeCountryCode,
} from "./country-eligibility.js";

test("restricted jurisdictions are normalized and denied", () => {
  for (const code of ABC_RESTRICTED_COUNTRY_CODES) {
    assert.equal(isAbcParticipantCountryRestricted(code.toLowerCase()), true);
  }
});

test("countries without a directly established prohibition are not blanket-blocked", () => {
  for (const code of ["NG", "GB", "US", "CA", "ZA", "AE", "IN", "BR"]) {
    assert.equal(isAbcParticipantCountryRestricted(code), false);
  }
});

test("invalid or missing country evidence is not misclassified as a country", () => {
  assert.equal(normalizeCountryCode("XX"), "XX");
  assert.equal(normalizeCountryCode("NGA"), null);
  assert.equal(normalizeCountryCode(undefined), null);
  assert.equal(isAbcParticipantCountryRestricted(undefined), false);
});
