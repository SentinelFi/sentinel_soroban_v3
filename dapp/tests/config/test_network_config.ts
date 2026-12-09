/**
 * Fail-closed network config — hermetic unit suite (no network, no DB).
 *
 * Pins the property the mainnet cutover depends on: there is no path by
 * which a missing, misspelled or half-switched network setting resolves to
 * a working config. Every case below is a real way to misconfigure a
 * deployment; each must be REFUSED, with a message that names the variable
 * and never echoes its value.
 *
 * Covers api/_lib/network_rules.ts (shared rules, also run by vite.config.ts
 * at build time), api/_lib/network.ts, and the two config loaders.
 *
 * Run: npm run test:config   (from dapp/)
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Asset, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { loadConfig, loadPublicConfig } from "../../api/_lib/config";
import { loadGovConfig } from "../../api/_lib/governance/config";
import { exposureContractIds } from "../../api/_lib/governance/exposure_collector";
import {
  NetworkConfigError,
  describeNetworkConfig,
  horizonUrl,
  liveNetworkProblems,
  loadNetworkConfig,
  networkConfigProblems,
} from "../../api/_lib/network";
import {
  CANONICAL_PASSPHRASE,
  frontendBuildProblems,
  serverNetworkProblems,
  type Env,
} from "../../api/_lib/network_rules";
import { TESTNET_CONTRACT_IDS } from "../../src/contracts/testnet_ids";
import { TEST_NETWORK_ENV, check, summarize } from "../../scripts/e2e/harness";

/** A fresh, valid contract address (random payload, real checksum). */
const freshContractId = (): string => StrKey.encodeContract(Keypair.random().rawPublicKey());

const TESTNET: Env = { ...TEST_NETWORK_ENV };

const MAINNET: Env = {
  PUBLIC_STELLAR_NETWORK: "PUBLIC",
  STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.PUBLIC,
  STELLAR_RPC_URL: "https://rpc.provider.example/v1/SECRET-API-KEY",
  ORACLE_AGGREGATOR_ID: freshContractId(),
  CONTROLLER_ID: freshContractId(),
  RISK_VAULT_ID: freshContractId(),
  GOVERNANCE_ID: freshContractId(),
  FLIGHT_POOL_MANAGER_ID: freshContractId(),
};

const SERVER_VARS = [
  "PUBLIC_STELLAR_NETWORK",
  "STELLAR_NETWORK_PASSPHRASE",
  "STELLAR_RPC_URL",
  "ORACLE_AGGREGATOR_ID",
  "CONTROLLER_ID",
  "RISK_VAULT_ID",
  "GOVERNANCE_ID",
  "FLIGHT_POOL_MANAGER_ID",
];

const mentions = (problems: string[], needle: string): boolean => problems.some((p) => p.includes(needle));

function throwsNetworkError(fn: () => unknown): NetworkConfigError | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof NetworkConfigError ? err : null;
  }
}

function testServerRules(): void {
  console.log("\n── server rules ─────────────────────────────────────────");
  check("valid testnet env: no problems", networkConfigProblems(TESTNET).length === 0, networkConfigProblems(TESTNET).join(" | "));
  check("valid mainnet env: no problems", networkConfigProblems(MAINNET).length === 0, networkConfigProblems(MAINNET).join(" | "));

  const empty = networkConfigProblems({});
  check(
    "empty env: every one of the 8 settings is reported, nothing defaulted",
    SERVER_VARS.every((v) => mentions(empty, v)),
    empty.join(" | "),
  );

  // The original failure: ONE variable missing on an otherwise-mainnet project.
  for (const name of SERVER_VARS) {
    const env = { ...MAINNET, [name]: undefined };
    const problems = networkConfigProblems(env);
    check(`mainnet missing ${name}: refused`, mentions(problems, name), problems.join(" | "));
    check(`mainnet missing ${name}: loadNetworkConfig throws`, throwsNetworkError(() => loadNetworkConfig(env)) !== null);
  }
  for (const name of SERVER_VARS) {
    const env = { ...MAINNET, [name]: "" };
    check(`mainnet with empty ${name}: refused`, mentions(networkConfigProblems(env), name));
  }

  // Half-switched deployments.
  const testnetPassphrase = networkConfigProblems({ ...MAINNET, STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.TESTNET });
  check(
    "declared PUBLIC, testnet passphrase: refused and named",
    mentions(testnetPassphrase, "the TESTNET passphrase") && mentions(testnetPassphrase, "declares PUBLIC"),
    testnetPassphrase.join(" | "),
  );
  check(
    "declared TESTNET, mainnet passphrase: refused",
    mentions(networkConfigProblems({ ...TESTNET, STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.PUBLIC }), "the PUBLIC passphrase"),
  );
  check(
    "typo'd passphrase: refused",
    mentions(networkConfigProblems({ ...MAINNET, STELLAR_NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015 " }), "not a known network passphrase"),
  );
  check(
    "unrecognised declared network: refused",
    mentions(networkConfigProblems({ ...MAINNET, PUBLIC_STELLAR_NETWORK: "MAINNET" }), "not a recognised network"),
  );
  check(
    "declared PUBLIC, testnet RPC host: refused",
    mentions(networkConfigProblems({ ...MAINNET, STELLAR_RPC_URL: "https://soroban-testnet.stellar.org" }), "test-network host"),
  );
  check(
    "declared TESTNET, mainnet RPC host: refused",
    mentions(networkConfigProblems({ ...TESTNET, STELLAR_RPC_URL: "https://mainnet.sorobanrpc.com" }), "mainnet host"),
  );
  check(
    "plain-http RPC to a public host: refused",
    mentions(networkConfigProblems({ ...MAINNET, STELLAR_RPC_URL: "http://rpc.provider.example" }), "must be https"),
  );
  check(
    "http RPC to loopback on a LOCAL network: allowed",
    networkConfigProblems({
      ...TESTNET,
      PUBLIC_STELLAR_NETWORK: "LOCAL",
      STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.LOCAL,
      STELLAR_RPC_URL: "http://localhost:8000/rpc",
    }).length === 0,
  );
  check("RPC that is not a URL: refused", mentions(networkConfigProblems({ ...MAINNET, STELLAR_RPC_URL: "soroban rpc" }), "not a valid URL"));

  // Contract addresses.
  const good = MAINNET.CONTROLLER_ID!;
  const flipped = good.slice(0, 20) + (good[20] === "A" ? "B" : "A") + good.slice(21);
  check(
    "one mistyped character in a contract id: refused on checksum",
    mentions(networkConfigProblems({ ...MAINNET, CONTROLLER_ID: flipped }), "CONTROLLER_ID is not a valid contract address"),
  );
  check(
    "truncated contract id: refused",
    mentions(networkConfigProblems({ ...MAINNET, RISK_VAULT_ID: good.slice(0, 40) }), "RISK_VAULT_ID is not a contract address"),
  );
  check(
    "an account address where a contract id belongs: refused",
    mentions(networkConfigProblems({ ...MAINNET, GOVERNANCE_ID: Keypair.random().publicKey() }), "GOVERNANCE_ID is not a contract address"),
  );
  check(
    "two roles on one address: refused",
    mentions(networkConfigProblems({ ...MAINNET, RISK_VAULT_ID: MAINNET.CONTROLLER_ID }), "are the same address"),
  );

  // Frontend half vs server half, where both are visible.
  check(
    "frontend and cron contract ids disagree: refused",
    mentions(networkConfigProblems({ ...MAINNET, PUBLIC_CONTROLLER_ID: freshContractId() }), "PUBLIC_CONTROLLER_ID and CONTROLLER_ID disagree"),
  );
  check(
    "frontend and cron passphrases disagree: refused",
    mentions(
      networkConfigProblems({ ...MAINNET, PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.TESTNET }),
      "PUBLIC_STELLAR_NETWORK_PASSPHRASE and STELLAR_NETWORK_PASSPHRASE disagree",
    ),
  );
  check(
    "frontend twins that agree: no problems",
    networkConfigProblems({
      ...MAINNET,
      PUBLIC_STELLAR_NETWORK_PASSPHRASE: MAINNET.STELLAR_NETWORK_PASSPHRASE,
      PUBLIC_CONTROLLER_ID: MAINNET.CONTROLLER_ID,
    }).length === 0,
  );

  // Messages reach unauthenticated endpoints: names only, never values.
  const leaky: Env = {
    PUBLIC_STELLAR_NETWORK: "S3CRET-NETWORK",
    STELLAR_NETWORK_PASSPHRASE: "S3CRET-PASSPHRASE",
    STELLAR_RPC_URL: "http://S3CRET-HOST.example/S3CRET-PATH",
    ORACLE_AGGREGATOR_ID: "S3CRET-ID",
    CONTROLLER_ID: "S3CRET-ID",
    RISK_VAULT_ID: "S3CRET-ID",
    GOVERNANCE_ID: "S3CRET-ID",
    FLIGHT_POOL_MANAGER_ID: "S3CRET-ID",
    PUBLIC_CONTROLLER_ID: "S3CRET-OTHER",
  };
  const leakyProblems = [...networkConfigProblems(leaky), ...serverNetworkProblems({ ...MAINNET, ...{ STELLAR_RPC_URL: leaky.STELLAR_RPC_URL } })];
  check("problem messages never echo a variable's value", !leakyProblems.some((p) => /S3CRET/i.test(p)), leakyProblems.join(" | "));
}

function testNetworkModule(): void {
  console.log("\n── network.ts ───────────────────────────────────────────");
  const net = loadNetworkConfig(MAINNET);
  check(
    "loadNetworkConfig returns exactly what was configured",
    net.network === "PUBLIC" &&
      net.networkPassphrase === CANONICAL_PASSPHRASE.PUBLIC &&
      net.stellarRpcUrl === MAINNET.STELLAR_RPC_URL &&
      net.contractIds.controller === MAINNET.CONTROLLER_ID &&
      net.contractIds.flightPoolManager === MAINNET.FLIGHT_POOL_MANAGER_ID,
  );
  const err = throwsNetworkError(() => loadNetworkConfig({}));
  check("loadNetworkConfig({}) throws listing every problem at once", (err?.problems.length ?? 0) >= 8, String(err?.problems.length));

  const view = describeNetworkConfig(MAINNET);
  check("health view: rpc host only — no path, no API key", view.rpcHost === "rpc.provider.example", String(view.rpcHost));
  check("health view: nothing in it carries the RPC key", !JSON.stringify(view).includes("SECRET-API-KEY"));
  const blank = describeNetworkConfig({});
  check(
    "health view of an empty env: nulls, never defaults",
    blank.declaredNetwork === null &&
      blank.passphrase === null &&
      blank.rpcHost === null &&
      Object.values(blank.contractIds).every((v) => v === null) &&
      blank.problems.length >= 8,
  );

  check("horizon: PUBLIC → SDF mainnet Horizon", horizonUrl({ PUBLIC_STELLAR_NETWORK: "PUBLIC" }) === "https://horizon.stellar.org");
  check("horizon: TESTNET → SDF testnet Horizon", horizonUrl({ PUBLIC_STELLAR_NETWORK: "TESTNET" }) === "https://horizon-testnet.stellar.org");
  check(
    "horizon: explicit override wins, trailing slash trimmed",
    horizonUrl({ PUBLIC_STELLAR_NETWORK: "PUBLIC", STELLAR_HORIZON_URL: "https://horizon.provider.example/" }) === "https://horizon.provider.example",
  );
  let horizonThrew = false;
  try {
    horizonUrl({});
  } catch {
    horizonThrew = true;
  }
  check("horizon: undeclared network and no override → throws (no testnet fallback)", horizonThrew);
}

function testLoaders(): void {
  console.log("\n── config loaders (process.env) ─────────────────────────");
  const saved = { ...process.env };
  const reset = (env: Env): void => {
    for (const k of Object.keys(process.env)) delete process.env[k];
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  };
  const SECRETS: Env = {
    ORACLE_SECRET_KEY: Keypair.random().secret(),
    KEEPER_SECRET_KEY: Keypair.random().secret(),
    TTL_EXTENDER_SECRET_KEY: Keypair.random().secret(),
    GOVERNANCE_ADMIN_SECRET_KEY: Keypair.random().secret(),
  };
  try {
    // Secrets present, network absent: the old code returned a full testnet
    // config here. This is THE regression the gate exists for.
    reset(SECRETS);
    check("loadConfig with keys but no network env: throws", throwsNetworkError(() => loadConfig()) !== null);
    check("loadGovConfig with keys but no network env: throws", throwsNetworkError(() => loadGovConfig()) !== null);
    check("loadPublicConfig with no network env: throws", throwsNetworkError(() => loadPublicConfig()) !== null);
    check("exposureContractIds with no network env: throws", throwsNetworkError(() => exposureContractIds()) !== null);

    reset({ ...SECRETS, ...MAINNET });
    const cfg = loadConfig();
    check(
      "loadConfig on a valid mainnet env: mainnet passphrase and the configured ids",
      cfg.networkPassphrase === CANONICAL_PASSPHRASE.PUBLIC &&
        cfg.stellarRpcUrl === MAINNET.STELLAR_RPC_URL &&
        cfg.oracleAggregatorId === MAINNET.ORACLE_AGGREGATOR_ID &&
        cfg.controllerId === MAINNET.CONTROLLER_ID &&
        cfg.riskVaultId === MAINNET.RISK_VAULT_ID &&
        cfg.governanceId === MAINNET.GOVERNANCE_ID &&
        cfg.flightPoolManagerId === MAINNET.FLIGHT_POOL_MANAGER_ID,
    );
    const testnetIds: string[] = Object.values(TESTNET_CONTRACT_IDS);
    check(
      "…and none of it is a testnet address",
      ![cfg.oracleAggregatorId, cfg.controllerId, cfg.riskVaultId, cfg.governanceId, cfg.flightPoolManagerId].some((id) => testnetIds.includes(id)),
    );
    const gov = loadGovConfig();
    check(
      "loadGovConfig on a valid mainnet env: same network, configured governance id",
      gov.networkPassphrase === CANONICAL_PASSPHRASE.PUBLIC && gov.governanceId === MAINNET.GOVERNANCE_ID,
    );
    const ids = exposureContractIds();
    check(
      "exposureContractIds: the configured pool / vault / controller",
      ids.poolId === MAINNET.FLIGHT_POOL_MANAGER_ID && ids.vaultId === MAINNET.RISK_VAULT_ID && ids.controllerId === MAINNET.CONTROLLER_ID,
    );

    // The network problem must outrank a missing key in what gets reported.
    reset({ ...MAINNET, STELLAR_RPC_URL: undefined });
    check("network problem is reported before a missing signing key", throwsNetworkError(() => loadConfig()) !== null);
  } finally {
    reset(saved);
  }
}

function testFrontendBuildRules(): void {
  console.log("\n── frontend build rules (vite.config.ts) ────────────────");
  const testnetContractIds: string[] = Object.values(TESTNET_CONTRACT_IDS);
  const sacIdOf = (code: string, issuer: string, passphrase: string) => new Asset(code, issuer).contractId(passphrase);
  const local = { deployed: false, testnetContractIds, sacIdOf };
  const deployed = { deployed: true, testnetContractIds, sacIdOf };
  // A mainnet build settles in a classic asset: it names the issuer, and the
  // asset contract address is the one derived from it (tests/trustline).
  const usdcIssuer = Keypair.random().publicKey();

  const TESTNET_BUILD: Env = {
    PUBLIC_STELLAR_NETWORK: "TESTNET",
    PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.TESTNET,
    PUBLIC_STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  };
  const MAINNET_BUILD: Env = {
    PUBLIC_STELLAR_NETWORK: "PUBLIC",
    PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.PUBLIC,
    PUBLIC_STELLAR_RPC_URL: "https://rpc.provider.example",
    PUBLIC_ORACLE_AGGREGATOR_ID: freshContractId(),
    PUBLIC_CONTROLLER_ID: freshContractId(),
    PUBLIC_RISK_VAULT_ID: freshContractId(),
    PUBLIC_GOVERNANCE_ID: freshContractId(),
    PUBLIC_FLIGHT_POOL_MANAGER_ID: freshContractId(),
    PUBLIC_MOCK_USDC_ID: sacIdOf("USDC", usdcIssuer, CANONICAL_PASSPHRASE.PUBLIC),
    PUBLIC_USDC_ISSUER: usdcIssuer,
  };
  const ID_VARS = Object.keys(MAINNET_BUILD).filter((k) => k.endsWith("_ID"));

  check("no env, local build: allowed (LOCAL defaults)", frontendBuildProblems({}, local).length === 0);
  check("no env, hosted build: refused", mentions(frontendBuildProblems({}, deployed), "PUBLIC_STELLAR_NETWORK is not set"));
  check("testnet build without contract ids: allowed (bundled testnet fallback)", frontendBuildProblems(TESTNET_BUILD, deployed).length === 0);
  check("complete mainnet build: allowed", frontendBuildProblems(MAINNET_BUILD, deployed).length === 0, frontendBuildProblems(MAINNET_BUILD, deployed).join(" | "));

  for (const name of ID_VARS) {
    const problems = frontendBuildProblems({ ...MAINNET_BUILD, [name]: undefined }, deployed);
    check(`mainnet build missing ${name}: refused`, mentions(problems, `${name} is not set`), problems.join(" | "));
  }
  check(
    "mainnet build with NO contract ids: all six reported",
    ID_VARS.every((v) =>
      mentions(frontendBuildProblems({ ...MAINNET_BUILD, ...Object.fromEntries(ID_VARS.map((k) => [k, undefined])) }, deployed), v),
    ),
  );
  check(
    "mainnet build naming a testnet contract: refused",
    mentions(
      frontendBuildProblems({ ...MAINNET_BUILD, PUBLIC_RISK_VAULT_ID: TESTNET_CONTRACT_IDS.riskVault }, deployed),
      "PUBLIC_RISK_VAULT_ID is a testnet contract address",
    ),
  );
  check(
    "mainnet build with the testnet passphrase: refused",
    mentions(
      frontendBuildProblems({ ...MAINNET_BUILD, PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.TESTNET }, deployed),
      "the TESTNET passphrase",
    ),
  );
  check(
    "mainnet build with no passphrase (app would default to Standalone): refused",
    mentions(frontendBuildProblems({ ...MAINNET_BUILD, PUBLIC_STELLAR_NETWORK_PASSPHRASE: undefined }, deployed), "PUBLIC_STELLAR_NETWORK_PASSPHRASE is not set"),
  );
  check(
    "mainnet build with a testnet RPC: refused",
    mentions(frontendBuildProblems({ ...MAINNET_BUILD, PUBLIC_STELLAR_RPC_URL: "https://soroban-testnet.stellar.org" }, deployed), "test-network host"),
  );
  check(
    "mainnet build with no RPC (app would default to localhost): refused",
    mentions(frontendBuildProblems({ ...MAINNET_BUILD, PUBLIC_STELLAR_RPC_URL: undefined }, deployed), "PUBLIC_STELLAR_RPC_URL is not set"),
  );
  check(
    "testnet build with no passphrase: refused",
    mentions(frontendBuildProblems({ ...TESTNET_BUILD, PUBLIC_STELLAR_NETWORK_PASSPHRASE: undefined }, local), "PUBLIC_STELLAR_NETWORK_PASSPHRASE is not set"),
  );
}

/** The ledger entry a deployed contract's instance key resolves to. */
function instanceEntry(key: xdr.LedgerKey): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: key.contractData().contract(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
          storage: null,
        }),
      ),
    }),
  ).toXDR("base64");
}

/**
 * A loopback JSON-RPC endpoint: answers `getNetwork` with `passphrase`, and
 * `getLedgerEntries` as a chain on which every requested contract exists
 * except the addresses in `absent`.
 */
async function fakeRpc(
  passphrase: string,
  absent: string[] = [],
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const call = JSON.parse(body || "{}") as { id?: unknown; method?: string; params?: { keys?: string[] } };
      let result: unknown = { passphrase, protocolVersion: 23, friendbotUrl: "" };
      if (call.method === "getLedgerEntries") {
        const entries = (call.params?.keys ?? [])
          .map((k) => ({ k, key: xdr.LedgerKey.fromXDR(k, "base64") }))
          .filter(({ key }) => !absent.includes(StrKey.encodeContract(key.contractData().contract().contractId() as unknown as Buffer)))
          .map(({ k, key }) => ({ key: k, xdr: instanceEntry(key), lastModifiedLedgerSeq: 1, liveUntilLedgerSeq: 999_999 }));
        result = { entries, latestLedger: 100 };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id ?? 1, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The check the static rules cannot make: asking the endpoint itself. A
 * local network is the only one allowed a loopback RPC, so the env is a
 * LOCAL one and the fake endpoint plays either that network or another.
 */
async function testLiveCheck(): Promise<void> {
  console.log("\n── live RPC check (getNetwork) ───────────────────────────");
  const LOCAL: Env = { ...TESTNET, PUBLIC_STELLAR_NETWORK: "LOCAL", STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.LOCAL };

  const honest = await fakeRpc(CANONICAL_PASSPHRASE.LOCAL);
  const wrong = await fakeRpc(CANONICAL_PASSPHRASE.PUBLIC);
  try {
    const ok = await liveNetworkProblems({ ...LOCAL, STELLAR_RPC_URL: honest.url });
    check("RPC serves the configured network: no problems", ok.problems.length === 0, ok.problems.join(" | "));
    check("…and its passphrase is reported", ok.rpcPassphrase === CANONICAL_PASSPHRASE.LOCAL, String(ok.rpcPassphrase));

    // Every static rule passes here — only the endpoint's own answer gives it away.
    const bad = await liveNetworkProblems({ ...LOCAL, STELLAR_RPC_URL: wrong.url });
    check(
      "RPC serves a DIFFERENT network than configured: refused",
      bad.problems.length === 1 && mentions(bad.problems, "STELLAR_RPC_URL serves the PUBLIC network"),
      bad.problems.join(" | "),
    );
    check("…static rules alone had passed that env", networkConfigProblems({ ...LOCAL, STELLAR_RPC_URL: wrong.url }).length === 0);
  } finally {
    await honest.close();
    await wrong.close();
  }

  // Right network, well-formed address, nothing deployed there: an id from
  // another network or an abandoned deployment.
  const partial = await fakeRpc(CANONICAL_PASSPHRASE.LOCAL, [TESTNET.RISK_VAULT_ID!]);
  try {
    const gone = await liveNetworkProblems({ ...LOCAL, STELLAR_RPC_URL: partial.url });
    check(
      "a configured contract id with no contract behind it: refused, and named",
      gone.problems.length === 1 && mentions(gone.problems, "RISK_VAULT_ID names no contract"),
      gone.problems.join(" | "),
    );
  } finally {
    await partial.close();
  }

  // Unreachable is not a CONFIG problem (and must not flap the alert on an RPC blip).
  const dead = await fakeRpc(CANONICAL_PASSPHRASE.LOCAL);
  await dead.close();
  const unreachable = await liveNetworkProblems({ ...LOCAL, STELLAR_RPC_URL: dead.url });
  check(
    "unreachable RPC: not reported as a config problem, passphrase null",
    unreachable.problems.length === 0 && unreachable.rpcPassphrase === null,
    unreachable.problems.join(" | "),
  );

  const invalid = await liveNetworkProblems({ ...LOCAL, STELLAR_RPC_URL: "not a url" });
  check("an RPC URL the static rules reject is never contacted", invalid.rpcPassphrase === null && mentions(invalid.problems, "not a valid URL"));
}

async function main(): Promise<number> {
  testServerRules();
  testNetworkModule();
  testLoaders();
  testFrontendBuildRules();
  await testLiveCheck();
  return summarize();
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
