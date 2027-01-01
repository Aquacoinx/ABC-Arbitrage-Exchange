import { isAbcParticipantCountryRestricted, normalizeCountryCode } from "../domain/country-eligibility.js";

export type ParticipantCountryDecision =
  | { allowed: true; countryCode: string }
  | { allowed: false; status: 403 | 451; error: "PARTICIPANT_COUNTRY_RESTRICTED" | "PARTICIPANT_COUNTRY_UNVERIFIED" | "PARTICIPANT_COUNTRY_NOT_APPROVED" | "PARTICIPANT_COUNTRY_SCHEDULE_NOT_CONFIGURED"; countryCode?: string };

/** Uses only the hosting platform's edge-derived country header, never client JSON. */
export function checkParticipantCountry(
  headers: Headers,
  production: boolean,
  approvedCountryCodes = process.env.ABC_ALLOWED_COUNTRY_CODES ?? "",
): ParticipantCountryDecision {
  const countryCode = normalizeCountryCode(headers.get("x-vercel-ip-country"));
  if (!countryCode && production) {
    return { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" };
  }
  if (isAbcParticipantCountryRestricted(countryCode)) {
    return { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode: countryCode! };
  }
  if (production) {
    const schedule = approvedCountryCodes.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean);
    if (schedule.length === 0 || (schedule.includes("*") ? schedule.length !== 1 : schedule.some((value) => !/^[A-Z]{2}$/.test(value)))) {
      return { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_SCHEDULE_NOT_CONFIGURED" };
    }
    if (!countryCode || (!schedule.includes("*") && !schedule.includes(countryCode))) {
      return { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_NOT_APPROVED", ...(countryCode ? { countryCode } : {}) };
    }
  }
  return { allowed: true, countryCode: countryCode ?? "UNKNOWN" };
}
