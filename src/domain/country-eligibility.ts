/**
 * Countries with a current, directly relevant prohibition on the crypto-asset
 * trading / investment activity offered by the ABC participant programme.
 *
 * Review basis: official regulator / government material checked 2027-01-01.
 * This is a programme access restriction, not a claim that every crypto
 * activity is prohibited in every listed jurisdiction.
 */
export const ABC_RESTRICTED_COUNTRY_CODES = Object.freeze([
  "AF", // Afghanistan: Da Afghanistan Bank says online exchange activity is illegal.
  "DZ", // Algeria: Law 25-10 prohibits buying, selling, holding and trading virtual assets.
  "BD", // Bangladesh: Bangladesh Bank prohibits transactions to/from Bangladesh to obtain virtual assets.
  "CN", // China: eight-department 2026 notice maintains prohibition on virtual-currency business activity.
  "EG", // Egypt: Law 194/2020 prohibits crypto trading absent Central Bank approval.
  "KW", // Kuwait: virtual-asset investment services and commercial VASP licensing are prohibited.
  "NP", // Nepal: Nepal Rastra Bank states cryptocurrency trading is illegal.
] as const);

const restricted = new Set<string>(ABC_RESTRICTED_COUNTRY_CODES);

export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export function isAbcParticipantCountryRestricted(value: unknown): boolean {
  const code = normalizeCountryCode(value);
  return code !== null && restricted.has(code);
}
