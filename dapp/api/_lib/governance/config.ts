import type { VercelRequest, VercelResponse } from "@vercel/node";
import { isAuthorized } from "../handler.js";
import { loadNetworkConfig } from "../network.js";
import type { RunLogEntry } from "../types.js";
import { cronTrigger, recordRun } from "./runs.js";

/**
 * Config + handler wrapper for the governance crons (gov-reconcile,
 * gov-signals, …). Separate from ../config.ts on purpose: those jobs
 * require oracle/keeper/ttl secrets that the governance crons never
 * touch — a gov cron must not 500 because an unrelated key is unset.
 *
 * Env:
 * - the network settings (RPC URL, passphrase, contract IDs) — required
 *   and validated by ../network.ts, exactly as for ../config.ts. No
 *   defaults: a gov cron signs with the governance-admin key, and must
 *   refuse to start rather than guess which network that is.
 * - GOVERNANCE_ADMIN_SECRET_KEY — the gov-admin key (sentinel-governor)
 * - GOVERNANCE_DB_URL — checked by db.ts at first query
 * - GOV_DRY_RUN=true — compute and log decisions, submit nothing and
 *   write no DB state; for pre-add_admin testing and safe rollouts.
 */

export interface GovConfig {
  stellarRpcUrl: string;
  networkPassphrase: string;
  governanceId: string;
  govAdminSecretKey: string;
  dryRun: boolean;
}

export function loadGovConfig(): GovConfig {
  // Network first — see loadConfig: the network problem outranks a missing key.
  const net = loadNetworkConfig();
  const secret = process.env.GOVERNANCE_ADMIN_SECRET_KEY;
  if (!secret) {
    throw new Error("Missing required env var: GOVERNANCE_ADMIN_SECRET_KEY");
  }
  return {
    stellarRpcUrl: net.stellarRpcUrl,
    networkPassphrase: net.networkPassphrase,
    governanceId: net.contractIds.governance,
    govAdminSecretKey: secret,
    dryRun: process.env.GOV_DRY_RUN === "true",
  };
}

/** Same contract as makeCronHandler, but for GovConfig jobs. */
export function makeGovCronHandler(run: (config: GovConfig) => Promise<RunLogEntry>) {
  return async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
    if (!isAuthorized(req)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    let config: GovConfig;
    try {
      config = loadGovConfig();
    } catch (err) {
      res.status(500).json({ error: `Config error: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }

    try {
      const entry = await run(config);
      await recordRun(entry, cronTrigger(req.headers));
      res.status(entry.success ? 200 : 500).json(entry);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  };
}
