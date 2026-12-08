import { Address, StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import {
  DEFAULT_HORIZON_URL,
  NETWORK_VAR,
  SERVER_CONTRACT_VARS,
  looksLikeContractId,
  networkOfPassphrase,
  parseDeclaredNetwork,
  serverNetworkProblems,
  type DeclaredNetwork,
  type Env,
} from "./network_rules.js";

/**
 * The one place server-side code learns which network it is on and which
 * contracts it talks to. Every cron, admin endpoint and operator script
 * goes through `loadNetworkConfig()`; nothing reads these variables — or
 * supplies a default for them — on its own.
 *
 * FAIL CLOSED: there are no defaults. Missing, malformed or mutually
 * inconsistent settings throw before anything is signed or read. See
 * ./network_rules.ts for the rules and why they exist.
 */

export interface NetworkConfig {
  /** The declared network (`PUBLIC_STELLAR_NETWORK`). */
  network: DeclaredNetwork;
  networkPassphrase: string;
  stellarRpcUrl: string;
  contractIds: {
    oracleAggregator: string;
    controller: string;
    riskVault: string;
    governance: string;
    flightPoolManager: string;
  };
}

export class NetworkConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Network config is invalid — ${problems.join("; ")}`);
    this.name = "NetworkConfigError";
    this.problems = problems;
  }
}

/** Every problem with the server-side network config. Empty ⇒ valid. */
export function networkConfigProblems(env: Env = process.env): string[] {
  const problems = serverNetworkProblems(env);
  // The shared rules check an address's shape; the checksum needs the SDK.
  // A single mistyped character keeps the shape and fails here.
  for (const name of SERVER_CONTRACT_VARS) {
    const value = env[name];
    if (value && looksLikeContractId(value) && !StrKey.isValidContract(value)) {
      problems.push(`${name} is not a valid contract address (checksum mismatch)`);
    }
  }
  return problems;
}

/** The validated network config. Throws `NetworkConfigError` listing every problem. */
export function loadNetworkConfig(env: Env = process.env): NetworkConfig {
  const problems = networkConfigProblems(env);
  if (problems.length > 0) throw new NetworkConfigError(problems);
  return {
    // non-null: an undeclared or unrecognised network is one of the problems
    network: parseDeclaredNetwork(env[NETWORK_VAR])!,
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE!,
    stellarRpcUrl: env.STELLAR_RPC_URL!,
    contractIds: {
      oracleAggregator: env.ORACLE_AGGREGATOR_ID!,
      controller: env.CONTROLLER_ID!,
      riskVault: env.RISK_VAULT_ID!,
      governance: env.GOVERNANCE_ID!,
      flightPoolManager: env.FLIGHT_POOL_MANAGER_ID!,
    },
  };
}

/**
 * Horizon for the declared network: an explicit override, else SDF's public
 * instance for THAT network — never a fixed testnet host.
 */
export function horizonUrl(env: Env = process.env): string {
  const explicit = env.STELLAR_HORIZON_URL ?? env.PUBLIC_STELLAR_HORIZON_URL;
  const network = parseDeclaredNetwork(env[NETWORK_VAR]);
  const url = explicit || (network ? DEFAULT_HORIZON_URL[network] : undefined);
  if (!url) {
    throw new Error(
      `No Horizon URL: set STELLAR_HORIZON_URL, or declare ${NETWORK_VAR} as a network with a public Horizon`,
    );
  }
  return url.replace(/\/+$/, "");
}

/**
 * Non-throwing view of the network config for the health endpoint: what is
 * set, and what is wrong with it. Unset values are null, never defaulted.
 *
 * `rpcHost` is the host only. A paid RPC provider's URL commonly carries
 * its API key in the path or query, and this is served unauthenticated.
 */
export function describeNetworkConfig(env: Env = process.env): {
  declaredNetwork: string | null;
  passphrase: string | null;
  rpcHost: string | null;
  contractIds: Record<keyof NetworkConfig["contractIds"], string | null>;
  problems: string[];
} {
  let rpcHost: string | null = null;
  try {
    if (env.STELLAR_RPC_URL) rpcHost = new URL(env.STELLAR_RPC_URL).host;
  } catch {
    /* reported through `problems` */
  }
  return {
    declaredNetwork: parseDeclaredNetwork(env[NETWORK_VAR]),
    passphrase: env.STELLAR_NETWORK_PASSPHRASE || null,
    rpcHost,
    contractIds: {
      oracleAggregator: env.ORACLE_AGGREGATOR_ID || null,
      controller: env.CONTROLLER_ID || null,
      riskVault: env.RISK_VAULT_ID || null,
      governance: env.GOVERNANCE_ID || null,
      flightPoolManager: env.FLIGHT_POOL_MANAGER_ID || null,
    },
    problems: networkConfigProblems(env),
  };
}

const LIVE_CHECK_TIMEOUT_MS = 4_000;
const LIVE_CHECK_TTL_MS = 10 * 60_000;
let liveCache: { rpcUrl: string; passphrase: string; at: number } | null = null;

/**
 * The passphrase the RPC endpoint itself reports (`getNetwork`), or null if
 * it could not be asked in time. This is the check the static rules cannot
 * make: a URL says nothing reliable about which network is behind it.
 *
 * Cached per function instance — an endpoint does not change networks —
 * but only a real answer is cached, so an RPC blip is retried next call.
 */
export async function rpcNetworkPassphrase(rpcUrl: string): Promise<string | null> {
  if (liveCache && liveCache.rpcUrl === rpcUrl && Date.now() - liveCache.at < LIVE_CHECK_TTL_MS) {
    return liveCache.passphrase;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
    const answer = await Promise.race([
      server.getNetwork(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("getNetwork timed out")), LIVE_CHECK_TIMEOUT_MS);
      }),
    ]);
    liveCache = { rpcUrl, passphrase: answer.passphrase, at: Date.now() };
    return answer.passphrase;
  } catch (err) {
    console.warn(`[network] could not ask the RPC which network it serves: ${err}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let contractsCache: { key: string; at: number } | null = null;

/**
 * Which of the configured contract ids have NO contract behind them on the
 * network this RPC serves — one batched `getLedgerEntries` for the five
 * instance entries. Null when the RPC could not be asked.
 *
 * This is what tells a well-formed address apart from a right one: an id
 * copied from another network, or from an abandoned deployment whose
 * instance has since been archived, has a valid checksum and nothing there.
 * Only a clean bill of health is cached, so a missing contract is re-checked
 * on every call until it is fixed.
 */
export async function missingContracts(
  rpcUrl: string,
  ids: Record<string, string>,
): Promise<string[] | null> {
  const cacheKey = `${rpcUrl}|${Object.values(ids).join(",")}`;
  if (contractsCache && contractsCache.key === cacheKey && Date.now() - contractsCache.at < LIVE_CHECK_TTL_MS) {
    return [];
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const names = Object.keys(ids);
    const keys = names.map((name) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(ids[name]!).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      ),
    );
    const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
    const answer = await Promise.race([
      server.getLedgerEntries(...keys),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("getLedgerEntries timed out")), LIVE_CHECK_TIMEOUT_MS);
      }),
    ]);
    const found = new Set(answer.entries.map((e) => e.key.toXDR("base64")));
    const missing = names.filter((_, i) => !found.has(keys[i]!.toXDR("base64")));
    if (missing.length === 0) contractsCache = { key: cacheKey, at: Date.now() };
    return missing;
  } catch (err) {
    console.warn(`[network] could not check the configured contracts exist: ${err}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const CONTRACT_VAR: Record<keyof NetworkConfig["contractIds"], string> = {
  oracleAggregator: "ORACLE_AGGREGATOR_ID",
  controller: "CONTROLLER_ID",
  riskVault: "RISK_VAULT_ID",
  governance: "GOVERNANCE_ID",
  flightPoolManager: "FLIGHT_POOL_MANAGER_ID",
};

/**
 * Static problems plus the live ones, which only the endpoint can answer:
 * the RPC serving a different network than the one configured, and a
 * configured contract id with no contract behind it on that network. An
 * unreachable RPC is NOT reported here — it says nothing about the config,
 * and the crons' own failed runs already raise it.
 */
export async function liveNetworkProblems(env: Env = process.env): Promise<{
  problems: string[];
  /** What the RPC reports, or null when it was not (or could not be) asked. */
  rpcPassphrase: string | null;
}> {
  const problems = networkConfigProblems(env);
  const rpcUrl = env.STELLAR_RPC_URL;
  const configured = env.STELLAR_NETWORK_PASSPHRASE;
  let rpcPassphrase: string | null = null;
  // Only ask an endpoint the static rules accept as a URL.
  if (rpcUrl && configured && !problems.some((p) => p.startsWith("STELLAR_RPC_URL"))) {
    rpcPassphrase = await rpcNetworkPassphrase(rpcUrl);
    if (rpcPassphrase !== null && rpcPassphrase !== configured) {
      const serves = networkOfPassphrase(rpcPassphrase);
      problems.push(
        `STELLAR_RPC_URL serves ${serves ? `the ${serves} network` : "an unrecognised network"}, ` +
          `which is not the network STELLAR_NETWORK_PASSPHRASE names`,
      );
    }
  }
  // Contracts are looked up only on a config that is otherwise sound and an
  // endpoint confirmed to be the right network — "not found" means nothing
  // against the wrong one.
  if (problems.length === 0 && rpcUrl && rpcPassphrase !== null) {
    const { contractIds } = loadNetworkConfig(env);
    const missing = await missingContracts(rpcUrl, contractIds);
    for (const name of missing ?? []) {
      problems.push(
        `${CONTRACT_VAR[name as keyof typeof CONTRACT_VAR]} names no contract on the network STELLAR_RPC_URL serves`,
      );
    }
  }
  return { problems, rpcPassphrase };
}
