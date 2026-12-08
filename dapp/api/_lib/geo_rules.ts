/**
 * Where this deployment refuses to serve purchases — the rules, with no I/O
 * so they can be tested without a request.
 *
 * The list is the set of places under comprehensive, territory-wide
 * sanctions. It is the operator's list, kept deliberately short and
 * conservative; it is not a legal determination, and changing it is a
 * decision for whoever answers for this deployment.
 *
 * Location comes from the hosting platform's IP lookup, which is
 * approximate — coarse for whole countries, unreliable for the regions of
 * Ukraine below. This is a best-effort block at the storefront, not proof
 * of where anyone is.
 */

/** ISO 3166-1 alpha-2. */
export const BLOCKED_COUNTRIES: readonly string[] = [
  "CU", // Cuba
  "IR", // Iran
  "KP", // North Korea
  "SY", // Syria
];

/** ISO 3166-2 subdivision codes (the part after the country), per country. */
export const BLOCKED_REGIONS: Readonly<Record<string, readonly string[]>> = {
  UA: [
    "43", // Crimea
    "40", // Sevastopol
    "14", // Donetsk
    "09", // Luhansk
  ],
};

/**
 * True when the location is on the list. An unknown location is NOT blocked:
 * the platform sets the country on every production request, and its absence
 * means a local or test run, not a hidden visitor.
 */
export function isBlockedLocation(country: string | undefined, region: string | undefined): boolean {
  const c = country?.trim().toUpperCase();
  if (!c) return false;
  if (BLOCKED_COUNTRIES.includes(c)) return true;

  const regions = BLOCKED_REGIONS[c];
  if (!regions) return false;
  // Accept both the bare subdivision ("43") and the full code ("UA-43").
  const r = region?.trim().toUpperCase().replace(new RegExp(`^${c}-`), "");
  return Boolean(r) && regions.includes(r as string);
}
