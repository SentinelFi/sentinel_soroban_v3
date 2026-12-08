/**
 * pause_all — the protocol's emergency stop, and its release.
 *
 *   cd dapp
 *   npm run pause:status
 *   npm run pause:all   -- --source <owner-identity> --network <TESTNET|PUBLIC> --yes
 *   npm run unpause:all -- --source <owner-identity> --network <TESTNET|PUBLIC> --yes
 *
 * Pausing is five owner-signed transactions — controller, oracle, vault,
 * pool, governance — with an order that matters and combinations that make
 * things worse (./ops/pause_plan.ts has the rules and the why).
 * This script exists so that nobody has to remember either at 3am:
 *
 *   - `status` reads all five and says whether the current combination is a
 *     sound one. Read-only; needs no key.
 *   - `pause` sends the transactions controller-FIRST; `unpause` sends them
 *     controller-LAST. Contracts already in the target state are skipped, so
 *     a run that died halfway is resumed by running the same command again.
 *   - Without `--yes` nothing is sent: it prints the plan and the exact
 *     `stellar` commands, which is also how to run them by hand from a
 *     machine that holds the key when this one does not.
 *   - A subset (`--only vault` — the first response to a long oracle outage)
 *     is planned against the same rules and refused if it would leave a
 *     harmful combination. `--force` overrides, for the case the rules did
 *     not foresee; it prints what it is overriding.
 *
 * The OWNER key never enters this process. Transactions are signed by the
 * `stellar` CLI from the named local identity (`stellar keys ls`); before
 * the first one is sent, that identity's address is checked against every
 * target contract's on-chain owner, so a wrong identity fails before
 * anything is paused rather than after two of five.
 *
 * The network comes from the validated config (api/_lib/network.ts — no
 * defaults), and executing requires `--network` to name it: a pause that
 * lands on testnet while mainnet is the one on fire is the failure this
 * guards against.
 *
 * The contract IDs come from the same config, and are cross-checked against
 * the committed deployment manifest (deployments/<network>.json) when one
 * exists. A local .env outlives deployments: IDs left over from an earlier
 * one still resolve to real, owner-matching contracts, so without this the
 * script would pause an abandoned deployment and report success.
 *
 * Runbook: spec/incident_runbook.md.
 */
import { spawnSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { rpc } from "@stellar/stellar-sdk";
import { loadDotEnv } from "./env";
loadDotEnv();
import { loadNetworkConfig, type NetworkConfig } from "../api/_lib/network";
import { simulateRead } from "../api/_lib/sim_read";
import {
  CONTRACTS,
  isContractName,
  planPause,
  planUnpause,
  stateViolations,
  stateWarnings,
  type ContractName,
  type PausePlan,
  type PausedState,
} from "./ops/pause_plan";

const USAGE = `usage (from dapp/):
  npm run pause:status
  npm run pause:all   -- --source <owner-identity> --network <TESTNET|PUBLIC> [--only a,b] [--yes] [--force]
  npm run unpause:all -- --source <owner-identity> --network <TESTNET|PUBLIC> [--only a,b] [--yes] [--force]

  contracts: ${CONTRACTS.join(", ")}
  without --yes: prints the plan and the commands, sends nothing`;

const CONFIRM_TIMEOUT_MS = 30_000;

const MANIFEST_FILE: Partial<Record<NetworkConfig["network"], string>> = {
  TESTNET: "testnet.json",
  PUBLIC: "mainnet.json",
};
const MANIFEST_KEY: Record<ContractName, string> = {
  controller: "controller",
  oracle: "oracle_aggregator",
  vault: "risk_vault",
  pool: "flight_pool_manager",
  governance: "governance_module",
};

/**
 * Contracts whose configured ID differs from the committed manifest.
 * `null` when there is no manifest for this network to check against.
 */
function manifestDrift(net: NetworkConfig): string[] | null {
  const file = MANIFEST_FILE[net.network];
  if (!file) return null;
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "deployments", file);
  if (!existsSync(path)) return null;
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { contracts?: Record<string, { address?: string }> };
  return CONTRACTS.filter((name) => manifest.contracts?.[MANIFEST_KEY[name]]?.address !== contractId(net, name)).map(
    (name) => `${name}: configured ${contractId(net, name)} ≠ manifest ${manifest.contracts?.[MANIFEST_KEY[name]]?.address ?? "(absent)"}`,
  );
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function contractId(net: NetworkConfig, name: ContractName): string {
  const ids: Record<ContractName, string> = {
    controller: net.contractIds.controller,
    oracle: net.contractIds.oracleAggregator,
    vault: net.contractIds.riskVault,
    pool: net.contractIds.flightPoolManager,
    governance: net.contractIds.governance,
  };
  return ids[name];
}

interface Chain {
  paused: PausedState;
  owners: Record<ContractName, string>;
  /** Public-but-unsettled outcomes; >0 means the vault's settlement barrier is engaged. */
  pendingOutcomes: number | null;
}

async function readChain(net: NetworkConfig): Promise<Chain> {
  const server = new rpc.Server(net.stellarRpcUrl, { allowHttp: net.stellarRpcUrl.startsWith("http://") });
  const read = (name: ContractName, method: string) =>
    simulateRead(server, net.networkPassphrase, contractId(net, name), method);

  const paused = {} as PausedState;
  const owners = {} as Record<ContractName, string>;
  await Promise.all(
    CONTRACTS.map(async (name) => {
      const [p, owner] = await Promise.all([read(name, "paused"), read(name, "get_owner")]);
      if (typeof p !== "boolean") throw new Error(`${name}.paused() did not return a boolean`);
      if (typeof owner !== "string") throw new Error(`${name}.get_owner() did not return an address`);
      paused[name] = p;
      owners[name] = owner;
    }),
  );

  let pendingOutcomes: number | null = null;
  try {
    pendingOutcomes = Number(await read("oracle", "get_pending_outcomes"));
  } catch {
    /* informational only */
  }
  return { paused, owners, pendingOutcomes };
}

function printState(net: NetworkConfig, chain: Chain): void {
  console.log(`\nNetwork: ${net.network}   (${net.networkPassphrase})`);
  for (const name of CONTRACTS) {
    console.log(`  ${name.padEnd(11)} ${chain.paused[name] ? "PAUSED" : "live  "}  ${contractId(net, name)}`);
  }
  const owners = [...new Set(Object.values(chain.owners))];
  console.log(`  owner       ${owners.length === 1 ? owners[0] : `DIFFERS PER CONTRACT: ${JSON.stringify(chain.owners)}`}`);
  if (chain.pendingOutcomes !== null) {
    console.log(
      `  pending outcomes: ${chain.pendingOutcomes}` +
        (chain.pendingOutcomes > 0 ? "  — settlement barrier ENGAGED (LP entry/exit frozen until settled)" : ""),
    );
  }
}

/** The command as an operator would type it — env-var references, never the values. */
function commandFor(net: NetworkConfig, action: "pause" | "unpause", name: ContractName, source: string, owner: string): string {
  return [
    "stellar contract invoke",
    `--id ${contractId(net, name)}`,
    `--source-account ${source}`,
    '--rpc-url "$STELLAR_RPC_URL"',
    '--network-passphrase "$STELLAR_NETWORK_PASSPHRASE"',
    "--",
    action,
    `--caller ${owner}`,
  ].join(" ");
}

function stellar(args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("stellar", args, { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  return { ok: r.status === 0 && !r.error, out: r.error ? `${r.error.message}\n${out}` : out };
}

async function waitForState(net: NetworkConfig, name: ContractName, target: boolean): Promise<boolean> {
  const server = new rpc.Server(net.stellarRpcUrl, { allowHttp: net.stellarRpcUrl.startsWith("http://") });
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  for (;;) {
    try {
      if ((await simulateRead(server, net.networkPassphrase, contractId(net, name), "paused")) === target) return true;
    } catch {
      /* keep trying until the deadline */
    }
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 2_000));
  }
}

function printPlan(plan: PausePlan): void {
  const verb = plan.action === "pause" ? "Pause" : "Unpause";
  if (plan.alreadyDone.length > 0) {
    console.log(`\nAlready ${plan.action === "pause" ? "paused" : "live"} (skipped): ${plan.alreadyDone.join(", ")}`);
  }
  console.log(plan.steps.length > 0 ? `\n${verb}, in this order: ${plan.steps.join(" → ")}` : `\nNothing to ${plan.action}.`);
  for (const w of plan.warnings) console.log(`\n  ! ${w}`);
  for (const v of plan.violations) console.log(`\n  ✗ ${v}`);
}

async function main(): Promise<number> {
  const verb = process.argv[2];
  if (verb !== "status" && verb !== "pause" && verb !== "unpause") {
    console.error(USAGE);
    return 2;
  }

  // No defaults: an incomplete or inconsistent env stops here, before this
  // can report on — or pause — a network the operator did not mean.
  const net = loadNetworkConfig();
  const chain = await readChain(net);
  printState(net, chain);

  const drift = manifestDrift(net);
  if (drift === null) {
    console.log(`\n  ! no deployments manifest for ${net.network} to cross-check the contract IDs against`);
  } else if (drift.length > 0) {
    console.log("\n  ✗ CONTRACT IDS DO NOT MATCH deployments/ — this is probably NOT the live deployment:");
    for (const d of drift) console.log(`      ${d}`);
    if (verb !== "status" && !flag("force")) {
      console.error("\nRefused. Fix the *_ID variables (stale values in dapp/.env?), or --force if the manifest is the one out of date.");
      return 2;
    }
  }

  if (verb === "status") {
    const violations = stateViolations(chain.paused);
    for (const v of violations) console.log(`\n  ✗ UNSOUND COMBINATION — ${v}`);
    for (const w of stateWarnings(chain.paused)) console.log(`\n  ! ${w}`);
    return violations.length > 0 || (drift?.length ?? 0) > 0 ? 1 : 0;
  }

  let only: ContractName[] | undefined;
  const onlyRaw = option("only");
  if (flag("only") && !onlyRaw) {
    console.error("--only needs a comma-separated list of contracts");
    return 2;
  }
  if (onlyRaw) {
    const names = onlyRaw.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = names.filter((n) => !isContractName(n));
    if (unknown.length > 0 || names.length === 0) {
      console.error(`--only: unknown contract(s) ${unknown.join(", ")} — expected ${CONTRACTS.join(", ")}`);
      return 2;
    }
    only = names as ContractName[];
  }

  const plan = verb === "pause" ? planPause(chain.paused, only) : planUnpause(chain.paused, only);
  printPlan(plan);

  if (plan.violations.length > 0) {
    if (!flag("force")) {
      console.error("\nRefused: this would leave a harmful combination (see ✗ above). --force overrides.");
      return 2;
    }
    console.log("\n--force: proceeding DESPITE the ✗ above.");
  }
  if (plan.steps.length === 0) return 0;

  const source = option("source");
  if (!source) {
    console.error("\n--source <owner-identity> is required (a local `stellar keys` identity holding the owner key).");
    return 2;
  }

  // The identity must be the owner of every contract about to be touched —
  // checked up front so a wrong key cannot pause two of five and then fail.
  const who = stellar(["keys", "address", source]);
  const sourceAddress = who.out.split(/\s+/).pop() ?? "";
  if (!who.ok || !/^G[A-Z2-7]{55}$/.test(sourceAddress)) {
    console.error(`\nNo usable local identity "${source}" (stellar keys address failed). See \`stellar keys ls\`.`);
    return 2;
  }
  const notOwned = plan.steps.filter((name) => chain.owners[name] !== sourceAddress);
  if (notOwned.length > 0) {
    console.error(
      `\nIdentity "${source}" is ${sourceAddress}, which is NOT the owner of: ${notOwned.join(", ")}.\n` +
        `Nothing was sent. The owner is ${chain.owners[notOwned[0]!]}.`,
    );
    return 2;
  }

  console.log("\nCommands:");
  for (const name of plan.steps) console.log(`  ${commandFor(net, plan.action, name, source, sourceAddress)}`);

  if (!flag("yes")) {
    console.log("\nNothing sent. Re-run with --yes (and --network) to execute.");
    return 0;
  }
  if (option("network") !== net.network) {
    console.error(
      `\nRefused: this environment is configured for ${net.network}. Pass --network ${net.network} to confirm that is the network you mean` +
        (option("network") ? ` (you passed --network ${option("network")}).` : "."),
    );
    return 2;
  }

  const record: string[] = [];
  for (const name of plan.steps) {
    const target = plan.action === "pause";
    process.stdout.write(`\n${plan.action} ${name} … `);
    const r = stellar([
      "contract", "invoke",
      "--id", contractId(net, name),
      "--source-account", source,
      "--rpc-url", net.stellarRpcUrl,
      "--network-passphrase", net.networkPassphrase,
      "--",
      plan.action,
      "--caller", sourceAddress,
    ]);
    const confirmed = r.ok && (await waitForState(net, name, target));
    const tx = r.out.match(/\b[0-9a-f]{64}\b/)?.[0] ?? "(hash not reported)";
    if (!confirmed) {
      console.log("FAILED");
      console.error(r.out);
      console.error(
        `\nStopped at ${name}; nothing after it was sent. Check \`status\`, then re-run the same command — ` +
          "contracts already done are skipped.",
      );
      printState(net, await readChain(net));
      return 1;
    }
    console.log(`done  tx ${tx}`);
    record.push(`${new Date().toISOString()}  ${plan.action} ${name}  ${contractId(net, name)}  tx ${tx}`);
  }

  const after = await readChain(net);
  printState(net, after);
  for (const v of stateViolations(after.paused)) console.log(`\n  ✗ UNSOUND COMBINATION — ${v}`);

  console.log("\nChange record (paste into the incident log):");
  console.log(`  network ${net.network} · signer ${sourceAddress} (${source})`);
  for (const line of record) console.log(`  ${line}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
