/**
 * e2e_live config — env from dapp/.env.e2e_live (never admin secrets),
 * contract IDs defaulting to deployments/testnet.json.
 *
 * The harness holds NO admin keys by design (spec: locked decisions) —
 * it can fund actors (friendbot), mint mock USDC (permissionless), and
 * drive the UI; every admin-gated step stays with the user.
 */
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DAPP_ROOT = join(__dirname, "..", "..");
export const REPO_ROOT = join(DAPP_ROOT, "..");
export const RUNS_DIR = join(__dirname, "runs");

function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"#]*)"?\s*(#.*)?$/);
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2]!.trim();
  }
}

export interface LiveConfig {
  /** Deployed frontend (Vercel) — smoke target. */
  appUrl: string;
  /** Deployed backend origin for /api/* (usually same as appUrl). */
  backendUrl: string;
  /** ML service liveness probe (the service has no /health — use /docs). */
  renderHealthUrl: string;
  governanceDbUrl?: string;
  rpcUrl: string;
  networkPassphrase: string;
  horizonUrl: string;
  contracts: {
    controller: string;
    oracle: string;
    riskVault: string;
    governance: string;
    flightPoolManager: string;
    mockUsdc: string;
  };
  maxPolicies: number;
  headful: boolean;
  adminJwt?: string;
  /** Soak window in hours (reporting bound, not a hard stop). */
  soakHours: number;
}

/**
 * Contract IDs: `deployments/testnet.json` is the source of truth, env vars
 * may override — but NEVER silently. `dapp/.env` is a local dev file that
 * outlives deployments, so an ambient `*_ID` from an older deploy would point
 * the harness's whole chain-truth layer at a dead contract while the deployed
 * backend talks to the live one: every route reads `Unknown`, and the soak's
 * evidence is worthless rather than absent. Observed 2026-12-08 — `.env` held
 * a pre-07-29 set, so `route_status` returned `Unknown` for seeded routes that
 * `/api/routes` resolved fine.
 *
 * So: a differing override is a hard stop unless it is declared deliberate
 * with `E2E_ALLOW_CONTRACT_OVERRIDE=1` (for a soak against a fresh deploy
 * whose manifest is not committed yet).
 */
function resolveContracts(c: Record<string, { address: string }>): LiveConfig["contracts"] {
  const spec = [
    ["controller", "CONTROLLER_ID", "controller"],
    ["oracle", "ORACLE_AGGREGATOR_ID", "oracle_aggregator"],
    ["riskVault", "RISK_VAULT_ID", "risk_vault"],
    ["governance", "GOVERNANCE_ID", "governance_module"],
    ["flightPoolManager", "FLIGHT_POOL_MANAGER_ID", "flight_pool_manager"],
    ["mockUsdc", "MOCK_USDC_ID", "mock_usdc"],
  ] as const;

  const out = {} as Record<string, string>;
  const drift: string[] = [];
  for (const [field, envVar, manifestKey] of spec) {
    const manifest = c[manifestKey]!.address;
    const override = process.env[envVar];
    if (override && override !== manifest) drift.push(`  ${envVar}: env ${override} ≠ manifest ${manifest}`);
    out[field] = override ?? manifest;
  }
  if (drift.length > 0 && process.env.E2E_ALLOW_CONTRACT_OVERRIDE !== "1") {
    throw new Error(
      `contract IDs in the environment disagree with deployments/testnet.json:\n${drift.join("\n")}\n` +
        `Unset them (they are probably stale values in dapp/.env — pin the ones you want in ` +
        `dapp/.env.e2e_live, which is read first), or set E2E_ALLOW_CONTRACT_OVERRIDE=1 if the override is deliberate.`,
    );
  }
  return out as unknown as LiveConfig["contracts"];
}

export function loadLiveConfig(): LiveConfig {
  loadEnvFile(join(DAPP_ROOT, ".env.e2e_live"));
  loadEnvFile(join(DAPP_ROOT, ".env")); // fallback: GOVERNANCE_DB_URL etc.
  const deployment = JSON.parse(
    readFileSync(join(REPO_ROOT, "deployments", "testnet.json"), "utf8"),
  ) as { contracts: Record<string, { address: string }> };
  const c = deployment.contracts;
  const appUrl = process.env.DEPLOYED_APP_URL ?? "https://sentinel-dapp.vercel.app";
  return {
    appUrl,
    backendUrl: process.env.DEPLOYED_BACKEND_URL ?? appUrl,
    renderHealthUrl:
      process.env.RENDER_HEALTH_URL ?? "https://flight-delay-predictions.onrender.com/docs",
    governanceDbUrl: process.env.GOVERNANCE_DB_URL || undefined,
    rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
    networkPassphrase:
      process.env.STELLAR_NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
    horizonUrl: process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
    contracts: resolveContracts(c),
    maxPolicies: Number(process.env.E2E_MAX_POLICIES ?? 56), // 50 planned + retry headroom
    headful: process.env.E2E_HEADFUL === "1",
    adminJwt: process.env.ADMIN_JWT || undefined,
    soakHours: Number(process.env.E2E_SOAK_HOURS ?? 48),
  };
}

export const USDC_UNITS = 10_000_000n; // 7 decimals
export const PAYOFF_UNITS = 100n * USDC_UNITS;
