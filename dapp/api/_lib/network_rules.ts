/**
 * The rules a deployment's network configuration must satisfy — pure
 * functions over an env map, with NO imports.
 *
 * Dependency-free on purpose: the same rules are applied by the serverless
 * functions and CLI scripts (via ./network.ts), and by `vite.config.ts` at
 * build time, which cannot pull in the function runtime's module graph.
 *
 * Why this exists. Every network setting used to fall back to the testnet
 * deployment when its env var was missing: RPC URL, passphrase, all five
 * contract IDs. That is convenient on testnet and exactly wrong anywhere
 * else — one missing or misspelled variable on a mainnet project and the
 * crons sign against testnet, settlements stop, and every health surface
 * keeps reporting green because nothing actually errored. So:
 *
 *   - nothing here has a default. A setting that is not set is a problem;
 *   - the deployment DECLARES its network once (`PUBLIC_STELLAR_NETWORK`,
 *     the same variable the frontend build keys its faucet gate, explorer
 *     links and wallet-mismatch banner on), and everything else has to
 *     agree with that declaration;
 *   - where the frontend build's settings are visible next to the server's
 *     (they are, on Vercel), the two halves have to agree with each other —
 *     a frontend on one network and crons on another is the failure this
 *     is here to make impossible to miss.
 *
 * Problems are returned as a list, never thrown one at a time: an operator
 * fixing a deployment should see everything that is wrong in one pass.
 *
 * Messages name variables and networks only. They NEVER echo a variable's
 * value — some of these strings reach unauthenticated endpoints, and a
 * secret pasted into the wrong field must not be read back to the world.
 */

export type DeclaredNetwork = "PUBLIC" | "TESTNET" | "FUTURENET" | "LOCAL";

export type Env = Record<string, string | undefined>;

/** The variable that declares which network a deployment is meant for. */
export const NETWORK_VAR = "PUBLIC_STELLAR_NETWORK";

export const CANONICAL_PASSPHRASE: Record<DeclaredNetwork, string> = {
  PUBLIC: "Public Global Stellar Network ; September 2015",
  TESTNET: "Test SDF Network ; September 2015",
  FUTURENET: "Test SDF Future Network ; October 2022",
  LOCAL: "Standalone Network ; February 2017",
};

/** SDF's public Horizon per network; LOCAL has none worth assuming. */
export const DEFAULT_HORIZON_URL: Partial<Record<DeclaredNetwork, string>> = {
  PUBLIC: "https://horizon.stellar.org",
  TESTNET: "https://horizon-testnet.stellar.org",
  FUTURENET: "https://horizon-futurenet.stellar.org",
};

/** Server-side contract-ID variables, and the frontend twin of each. */
export const SERVER_CONTRACT_VARS = [
  "ORACLE_AGGREGATOR_ID",
  "CONTROLLER_ID",
  "RISK_VAULT_ID",
  "GOVERNANCE_ID",
  "FLIGHT_POOL_MANAGER_ID",
] as const;

/** Frontend contract-ID variables (the five above, plus the asset). */
export const FRONTEND_CONTRACT_VARS = [
  "PUBLIC_ORACLE_AGGREGATOR_ID",
  "PUBLIC_CONTROLLER_ID",
  "PUBLIC_RISK_VAULT_ID",
  "PUBLIC_GOVERNANCE_ID",
  "PUBLIC_FLIGHT_POOL_MANAGER_ID",
  "PUBLIC_MOCK_USDC_ID",
] as const;

/** The variable holding the settlement asset's contract address. */
export const ASSET_CONTRACT_VAR = "PUBLIC_MOCK_USDC_ID";

/**
 * The settlement asset's classic issuer, and its asset code (default USDC).
 *
 * Set the issuer exactly when the asset is a classic Stellar asset reached
 * through its Stellar Asset Contract — real USDC. Wallets then need a
 * trustline to hold it, and the app checks for one and offers to add it.
 * Leave it unset for a contract-only token (the testnet faucet token),
 * which needs none.
 */
export const ASSET_ISSUER_VAR = "PUBLIC_USDC_ISSUER";
export const ASSET_CODE_VAR = "PUBLIC_USDC_CODE";
export const DEFAULT_ASSET_CODE = "USDC";

const NETWORK_NAMES = ["PUBLIC", "TESTNET", "FUTURENET", "LOCAL"] as const;

/** `PUBLIC_STELLAR_NETWORK` as a known network, or null. */
export function parseDeclaredNetwork(raw: string | undefined): DeclaredNetwork | null {
  // STANDALONE is the frontend's long-standing alias for a local network.
  const name = raw === "STANDALONE" ? "LOCAL" : raw;
  return (NETWORK_NAMES as readonly string[]).includes(name ?? "")
    ? (name as DeclaredNetwork)
    : null;
}

/** Which network a passphrase belongs to, or null when it is none we know. */
export function networkOfPassphrase(passphrase: string | undefined): DeclaredNetwork | null {
  for (const name of NETWORK_NAMES) {
    if (CANONICAL_PASSPHRASE[name] === passphrase) return name;
  }
  return null;
}

/** Contract StrKey shape. The checksum is verified server-side (network.ts). */
const CONTRACT_ID_SHAPE = /^C[A-Z2-7]{55}$/;

export function looksLikeContractId(value: string): boolean {
  return CONTRACT_ID_SHAPE.test(value);
}

/** Account StrKey shape (an asset issuer is an account). */
const ACCOUNT_ID_SHAPE = /^G[A-Z2-7]{55}$/;

/** Classic asset codes: 1–12 alphanumeric characters. */
const ASSET_CODE_SHAPE = /^[A-Za-z0-9]{1,12}$/;

/**
 * Derives a classic asset's Stellar Asset Contract address. Injected by
 * the caller (this file has no imports); a build that cannot supply one
 * skips only the address comparison.
 */
export type SacIdOf = (code: string, issuer: string, passphrase: string) => string;

/**
 * Everything wrong with the settlement-asset settings.
 *
 * Getting this wrong fails late and badly: with no issuer named, the app
 * believes the asset needs no trustline, shows no warning, and the first
 * user to win a payout cannot receive it. So a PUBLIC build must name the
 * issuer, and wherever an issuer is named it has to be the one the asset
 * contract address actually belongs to — the address is derived from
 * (code, issuer, network), so the two cannot both be right and disagree.
 */
export function assetProblems(
  env: Env,
  network: DeclaredNetwork | null,
  sacIdOf?: SacIdOf,
): string[] {
  const issuer = env[ASSET_ISSUER_VAR];
  const code = env[ASSET_CODE_VAR];
  if (!issuer) {
    const problems: string[] = [];
    if (network === "PUBLIC") {
      problems.push(
        `${ASSET_ISSUER_VAR} is not set — a PUBLIC build must name the settlement asset's issuer, ` +
          "or the app cannot tell users they need a trustline to be paid",
      );
    }
    if (code) problems.push(`${ASSET_CODE_VAR} is set but ${ASSET_ISSUER_VAR} is not`);
    return problems;
  }
  if (!ACCOUNT_ID_SHAPE.test(issuer)) return [`${ASSET_ISSUER_VAR} is not an account address`];
  if (code && !ASSET_CODE_SHAPE.test(code)) return [`${ASSET_CODE_VAR} is not a valid asset code`];

  const contractId = env[ASSET_CONTRACT_VAR];
  if (!contractId) {
    // On PUBLIC the missing address is already reported with the others.
    // Off mainnet the bundle would fall back to the testnet faucet token,
    // which is not this issuer's asset — the pair can never be consistent.
    return network === "PUBLIC"
      ? []
      : [`${ASSET_ISSUER_VAR} is set but ${ASSET_CONTRACT_VAR} is not — set both, or neither`];
  }
  const passphrase = env.PUBLIC_STELLAR_NETWORK_PASSPHRASE;
  if (!sacIdOf || !passphrase || !looksLikeContractId(contractId)) return [];
  let derived: string;
  try {
    derived = sacIdOf(code || DEFAULT_ASSET_CODE, issuer, passphrase);
  } catch {
    return [`${ASSET_ISSUER_VAR} is not a valid account address`];
  }
  return derived === contractId
    ? []
    : [
        `${ASSET_CONTRACT_VAR} is not the asset contract of ${ASSET_CODE_VAR}:${ASSET_ISSUER_VAR} on this network — ` +
          "the issuer and the contract address describe different assets",
      ];
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function declaredNetworkProblems(env: Env): { network: DeclaredNetwork | null; problems: string[] } {
  const raw = env[NETWORK_VAR];
  if (!raw) {
    return {
      network: null,
      problems: [`${NETWORK_VAR} is not set — a deployment must declare its network (TESTNET or PUBLIC)`],
    };
  }
  const network = parseDeclaredNetwork(raw);
  if (!network) {
    return {
      network: null,
      problems: [`${NETWORK_VAR} is not a recognised network (expected ${NETWORK_NAMES.join(", ")})`],
    };
  }
  return { network, problems: [] };
}

function passphraseProblems(name: string, value: string | undefined, network: DeclaredNetwork | null): string[] {
  if (!value) return [`${name} is not set`];
  if (!network) return [];
  if (value === CANONICAL_PASSPHRASE[network]) return [];
  const actual = networkOfPassphrase(value);
  return [
    `${name} is ${actual ? `the ${actual} passphrase` : "not a known network passphrase"}, ` +
      `but ${NETWORK_VAR} declares ${network}`,
  ];
}

function rpcUrlProblems(name: string, value: string | undefined, network: DeclaredNetwork | null): string[] {
  if (!value) return [`${name} is not set`];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [`${name} is not a valid URL`];
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    return [`${name} must be https (plain http is allowed only to a loopback host)`];
  }
  // Host-name heuristics only — the authoritative check is asking the
  // endpoint which network it serves (network.ts, surfaced by the health
  // and alert endpoints). These catch the obvious paste at config time.
  if (network === "PUBLIC" && /testnet|futurenet/i.test(url.hostname)) {
    return [`${name} points at a test-network host, but ${NETWORK_VAR} declares PUBLIC`];
  }
  if (network === "PUBLIC" && loopback) {
    return [`${name} points at a loopback host, but ${NETWORK_VAR} declares PUBLIC`];
  }
  if (network === "TESTNET" && /mainnet|pubnet/i.test(url.hostname)) {
    return [`${name} points at a mainnet host, but ${NETWORK_VAR} declares TESTNET`];
  }
  return [];
}

function contractIdProblems(vars: readonly string[], env: Env, required: boolean): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const name of vars) {
    const value = env[name];
    if (!value) {
      if (required) problems.push(`${name} is not set`);
      continue;
    }
    if (!looksLikeContractId(value)) {
      problems.push(`${name} is not a contract address`);
      continue;
    }
    // Two roles on one address is always a paste error, and one that
    // otherwise surfaces as a confusing contract-level failure much later.
    const twin = seen.get(value);
    if (twin) problems.push(`${name} and ${twin} are the same address`);
    else seen.set(value, name);
  }
  return problems;
}

/**
 * Everything wrong with the SERVER-side network configuration.
 * Empty list ⇒ safe to build a config from.
 */
export function serverNetworkProblems(env: Env): string[] {
  const { network, problems } = declaredNetworkProblems(env);
  problems.push(
    ...passphraseProblems("STELLAR_NETWORK_PASSPHRASE", env.STELLAR_NETWORK_PASSPHRASE, network),
    ...rpcUrlProblems("STELLAR_RPC_URL", env.STELLAR_RPC_URL, network),
    ...contractIdProblems(SERVER_CONTRACT_VARS, env, true),
  );

  // The frontend build's settings, where they are visible in this
  // environment. Compared only when present: a host that scopes build
  // variables away from the function runtime must not read as a mismatch.
  const frontendPassphrase = env.PUBLIC_STELLAR_NETWORK_PASSPHRASE;
  if (
    frontendPassphrase &&
    env.STELLAR_NETWORK_PASSPHRASE &&
    frontendPassphrase !== env.STELLAR_NETWORK_PASSPHRASE
  ) {
    problems.push("PUBLIC_STELLAR_NETWORK_PASSPHRASE and STELLAR_NETWORK_PASSPHRASE disagree");
  }
  for (const name of SERVER_CONTRACT_VARS) {
    const frontend = env[`PUBLIC_${name}`];
    if (frontend && env[name] && frontend !== env[name]) {
      problems.push(`PUBLIC_${name} and ${name} disagree — the frontend and the crons point at different contracts`);
    }
  }
  return problems;
}

/**
 * Everything wrong with the FRONTEND build's network configuration.
 *
 * `deployed`: this build is headed for a hosted deployment, where an
 * undeclared network is not a harmless local default but a site that ships
 * pointing at localhost.
 *
 * `testnetContractIds`: the testnet addresses the bundle falls back to on
 * non-PUBLIC builds. A PUBLIC build must not name any of them.
 *
 * `sacIdOf`: derives a classic asset's contract address, so the asset's
 * issuer and contract address can be checked against each other.
 */
export function frontendBuildProblems(
  env: Env,
  opts: { deployed: boolean; testnetContractIds: readonly string[]; sacIdOf?: SacIdOf },
): string[] {
  if (!env[NETWORK_VAR]) {
    return opts.deployed
      ? [`${NETWORK_VAR} is not set — a deployed build must declare its network (TESTNET or PUBLIC)`]
      : []; // local dev: the app's own LOCAL defaults apply
  }
  const { network, problems } = declaredNetworkProblems(env);
  if (!network || network === "LOCAL") return problems;

  problems.push(
    ...passphraseProblems("PUBLIC_STELLAR_NETWORK_PASSPHRASE", env.PUBLIC_STELLAR_NETWORK_PASSPHRASE, network),
    ...rpcUrlProblems("PUBLIC_STELLAR_RPC_URL", env.PUBLIC_STELLAR_RPC_URL, network),
    // Off mainnet the bundle carries testnet addresses to fall back on; on
    // mainnet there is nothing to fall back to, so every one is required.
    ...contractIdProblems(FRONTEND_CONTRACT_VARS, env, network === "PUBLIC"),
    ...assetProblems(env, network, opts.sacIdOf),
  );
  if (network === "PUBLIC") {
    for (const name of FRONTEND_CONTRACT_VARS) {
      const value = env[name];
      if (value && opts.testnetContractIds.includes(value)) {
        problems.push(`${name} is a testnet contract address, but ${NETWORK_VAR} declares PUBLIC`);
      }
    }
  }
  return problems;
}
