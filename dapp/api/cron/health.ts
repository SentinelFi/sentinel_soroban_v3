import type { VercelRequest, VercelResponse } from "@vercel/node";
import { signingKeysPresent } from "../_lib/config.js";
import { describeNetworkConfig, liveNetworkProblems } from "../_lib/network.js";
import { SorobanClient } from "../_lib/soroban_client.js";
import type { Config } from "../_lib/types.js";

/**
 * GET /api/cron/health — unauthenticated liveness/config probe.
 *
 * Reports which network + contract set the crons are wired to and whether
 * the three signing keys are configured — booleans only, secrets are
 * NEVER echoed.
 *
 * It reports what is CONFIGURED, never a default: an unset value is null.
 * `declaredNetwork` is the network this deployment says it is for,
 * `network` the passphrase the crons sign with, `rpcNetwork` the passphrase
 * the RPC endpoint itself answers with — all three must name one network.
 * Anything missing, malformed or inconsistent is listed in `configProblems`
 * and turns `ok` false (and `/api/status/alert` to 503), so a deployment
 * wired to the wrong network cannot look healthy. The probe still answers
 * 200: it is the thing you read to find out what is wrong.
 *
 * Also surfaces the protocol's single most important operational metric:
 * `pendingOutcomes` (oracle.get_pending_outcomes). Nonzero means the
 * vault's settlement barrier is engaged — every LP entry/exit is frozen
 * until the settler drains it. Monitors should alert on this staying
 * nonzero across more than ~2 settler cycles (10+ minutes), not merely on
 * cron success. Read is best-effort: null when the oracle key is unset or
 * the RPC read fails (the probe itself never errors on it).
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const net = describeNetworkConfig();
  const { problems: configProblems, rpcPassphrase } = await liveNetworkProblems();

  let pendingOutcomes: number | null = null;
  // Chain reads only against a config that passed: reading the barrier off
  // a half-configured or wrong-network endpoint would report a number that
  // means nothing.
  if (configProblems.length === 0 && process.env.ORACLE_SECRET_KEY) {
    try {
      // Minimal config — readContract only needs RPC + passphrase + the
      // oracle id/key; loadConfig() would demand all three keeper secrets.
      const cfg = {
        stellarRpcUrl: process.env.STELLAR_RPC_URL,
        networkPassphrase: net.passphrase,
        oracleAggregatorId: net.contractIds.oracleAggregator,
        oracleSecretKey: process.env.ORACLE_SECRET_KEY,
      } as Config;
      const client = new SorobanClient(cfg);
      pendingOutcomes = Number(
        (await client.readContract(cfg.oracleAggregatorId, "get_pending_outcomes")) ?? 0
      );
    } catch (err) {
      console.warn(`[health] pending-outcomes read failed: ${err}`);
      pendingOutcomes = null;
    }
  }

  res.status(200).json({
    ok: configProblems.length === 0,
    declaredNetwork: net.declaredNetwork,
    network: net.passphrase,
    // What the RPC endpoint reports; null = unreachable or not asked.
    rpcNetwork: rpcPassphrase,
    // Host only — a provider URL can carry an API key in its path/query.
    rpcHost: net.rpcHost,
    contractIds: net.contractIds,
    hasKeys: signingKeysPresent(),
    configProblems,
    // Settlement-barrier gauge: 0 = LP queues flowing; >0 = frozen until
    // settled; null = unreadable (no oracle key / RPC failure).
    pendingOutcomes,
    barrierEngaged: pendingOutcomes === null ? null : pendingOutcomes > 0,
    // Age tracking (ops_flags 'barrier', settler-written, best-effort):
    // the alert condition is the AGE, not the existence — see
    // /api/status/runs for the public stalled flag.
    barrierSince: await readBarrierSince(),
  });
}

async function readBarrierSince(): Promise<string | null> {
  if (!process.env.GOVERNANCE_DB_URL) return null;
  try {
    const { getDb } = await import("../_lib/governance/db.js");
    const rows = (await getDb()`
      select value, data from ops_flags where key = 'barrier'
    `) as unknown as Array<{ value: boolean; data: { since?: string } | null }>;
    return rows[0]?.value ? (rows[0].data?.since ?? null) : null;
  } catch {
    return null;
  }
}
