import type { VercelRequest } from "@vercel/node";
import { isBlockedLocation } from "./geo_rules.js";

/** Shown to a visitor the storefront will not serve. Names no country. */
export const REGION_BLOCKED_MESSAGE = "This service is not available in your region.";

function header(req: VercelRequest, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * True when the request comes from a place this deployment does not serve
 * (see geo_rules.ts). Reads the country and region the hosting platform
 * attaches to every request; never stores or logs them.
 */
export function isBlockedRequest(req: VercelRequest): boolean {
  return isBlockedLocation(header(req, "x-vercel-ip-country"), header(req, "x-vercel-ip-country-region"));
}
