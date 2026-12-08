import { loadNetworkConfig } from "./network.js";
import type { Config } from "./types.js";

/**
 * Env-driven config for the serverless cron functions.
 *
 * Env var names inherited from the legacy centralized_cron executor, so
 * an old .env still works without renaming.
 *
 * NOTHING network-related is defaulted. The RPC URL, the passphrase and
 * all five contract IDs come from `loadNetworkConfig()`, which requires
 * every one of them and checks them against the declared network — a
 * missing or wrong value throws here, before a job reads or signs
 * anything. Secrets are likewise required and never defaulted.
 *
 * These are SERVER-SIDE vars (Vercel project env) — no PUBLIC_ prefix,
 * never bundled into the browser build.
 */

// Real AeroAPI (the executor defaulted to its local mock; that makes no
// sense in a serverless deployment). Override for mock-api testing. Not a
// network setting: the same host serves every Stellar network.
const AEROAPI_BASE_URL_DEFAULT = "https://aeroapi.flightaware.com/aeroapi";

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

export function loadConfig(): Config {
  // First, and before any secret is read: a wrong-network deployment must
  // report the network problem, not a missing key.
  const net = loadNetworkConfig();
  return {
    stellarRpcUrl: net.stellarRpcUrl,
    networkPassphrase: net.networkPassphrase,
    oracleAggregatorId: net.contractIds.oracleAggregator,
    controllerId: net.contractIds.controller,
    riskVaultId: net.contractIds.riskVault,
    governanceId: net.contractIds.governance,
    // Phase 3 — replaces RECOVERY_POOL_ID; recovery accounting is now
    // folded into FlightPoolManager.
    flightPoolManagerId: net.contractIds.flightPoolManager,
    oracleSecretKey: requireEnv("ORACLE_SECRET_KEY"),
    keeperSecretKey: requireEnv("KEEPER_SECRET_KEY"),
    ttlExtenderSecretKey: requireEnv("TTL_EXTENDER_SECRET_KEY"),
    // Optional 4th identity: GovernanceModule admin for the governance
    // jobs and the intake scripts. Never the owner key.
    governanceAdminSecretKey: process.env.GOVERNANCE_ADMIN_SECRET_KEY || undefined,
    aeroApiBaseUrl: process.env.AEROAPI_BASE_URL || AEROAPI_BASE_URL_DEFAULT,
    aeroApiKey: process.env.AEROAPI_KEY ?? "",
    // Settle cron: first AeroAPI look at an insured flight comes this long
    // after its scheduled arrival (public promise: settled within 24h of
    // ETA). Default 5h.
    settleAfterEtaSecs: parsePositiveInt(process.env.SETTLE_AFTER_ETA_SECS, 18_000),
    // JIT sale authorization. 0/unset horizon falls back to the routes
    // file's sale_horizon_days.
    saleAuthHorizonDays: parsePositiveInt(process.env.SALE_AUTH_HORIZON_DAYS, 0),
    saleAuthValiditySecs: Math.min(
      parsePositiveInt(process.env.SALE_AUTH_VALIDITY_SECS, 21_600), // 6h
      86_400 // on-chain cap — larger values would revert every open_sale
    ),
    // Purchase cutoff vs the scheduled departure. Default 24h.
    saleMinLeadSecs: parsePositiveInt(process.env.SALE_MIN_LEAD_SECS, 86_400),
    agentBaseUrl: process.env.AGENT_BASE_URL || undefined,
    agentToken: process.env.AGENT_TOKEN || undefined,
    weatherBaseUrl: process.env.WEATHER_BASE_URL ?? "https://api.open-meteo.com/v1/forecast",
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * Non-secret view of the validated config for the admin read endpoints
 * (`network` is the passphrase — the name predates the declared network).
 * Throws like `loadConfig` on an invalid network config; unlike it, never
 * on missing secrets, whose presence it reports as booleans only.
 *
 * The health endpoint does NOT use this: it has to answer even when the
 * config is broken, so it reads `describeNetworkConfig()` instead.
 */
export function loadPublicConfig(): {
  network: string;
  rpcUrl: string;
  contractIds: {
    oracleAggregator: string;
    controller: string;
    riskVault: string;
    governance: string;
    flightPoolManager: string;
  };
  hasKeys: { oracle: boolean; keeper: boolean; ttl: boolean };
} {
  const net = loadNetworkConfig();
  return {
    network: net.networkPassphrase,
    rpcUrl: net.stellarRpcUrl,
    contractIds: net.contractIds,
    hasKeys: signingKeysPresent(),
  };
}

/** Which signing keys are configured — booleans only, never the keys. */
export function signingKeysPresent(): { oracle: boolean; keeper: boolean; ttl: boolean } {
  return {
    oracle: Boolean(process.env.ORACLE_SECRET_KEY),
    keeper: Boolean(process.env.KEEPER_SECRET_KEY),
    ttl: Boolean(process.env.TTL_EXTENDER_SECRET_KEY),
  };
}
