import { isAbcParticipantCountryRestricted, normalizeCountryCode } from "../domain/country-eligibility.js";

export type ParticipantCountryDecision =
  | { allowed: true; countryCode: string }
  | { allowed: false; status: 403 | 451; error: "PARTICIPANT_COUNTRY_RESTRICTED" | "PARTICIPANT_COUNTRY_UNVERIFIED"; countryCode?: string };

/** Uses only the hosting platform's edge-derived country header, never client JSON. */
export function checkParticipantCountry(
  headers: Headers,
  production: boolean,
): ParticipantCountryDecision {
  const countryCode = normalizeCountryCode(headers.get("x-vercel-ip-country"));
  if (!countryCode && production) {
    return { allowed: false, status: 451, error: "PARTICIPANT_COUNTRY_UNVERIFIED" };
  }
  if (isAbcParticipantCountryRestricted(countryCode)) {
    return { allowed: false, status: 403, error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode: countryCode! };
  }
  return { allowed: true, countryCode: countryCode ?? "UNKNOWN" };
}
