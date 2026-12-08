import type { VercelRequest, VercelResponse } from "@vercel/node";
import { isBlockedRequest } from "./_lib/geo.js";

/**
 * GET /api/geo — { allowed: boolean }.
 *
 * Tells the frontend whether to show the "not available in your region"
 * notice instead of the storefront. The notice is a courtesy; the refusal
 * that matters is the one in /api/sale-auth/request, which a blocked
 * visitor cannot get past by ignoring the frontend.
 *
 * The answer depends on who is asking, so it must never be cached by a
 * shared cache. Nothing about the caller is returned, stored or logged.
 */
export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).json({ allowed: !isBlockedRequest(req) });
}
