/**
 * The pause set — hermetic unit suite for scripts/ops/pause_plan.ts.
 *
 * Pins the property scripts/pause_all.ts is trusted for at 3am: no plan it
 * will execute passes through, or ends in, a combination of paused
 * contracts that makes an incident worse — checked exhaustively over all 32
 * starting states and every subset, not by example.
 *
 * Run: npm run test:ops   (from dapp/)
 */
import {
  CONTRACTS,
  PAUSE_ORDER,
  UNPAUSE_ORDER,
  planPause,
  planUnpause,
  stateViolations,
  stateWarnings,
  type ContractName,
  type PausedState,
} from "../../scripts/ops/pause_plan";
import { check, summarize } from "../../scripts/e2e/harness";

const state = (...paused: ContractName[]): PausedState =>
  Object.fromEntries(CONTRACTS.map((c) => [c, paused.includes(c)])) as PausedState;

const ALL_STATES: PausedState[] = Array.from({ length: 1 << CONTRACTS.length }, (_, bits) =>
  Object.fromEntries(CONTRACTS.map((c, i) => [c, Boolean(bits & (1 << i))])) as PausedState,
);
const ALL_SUBSETS: ContractName[][] = Array.from({ length: (1 << CONTRACTS.length) - 1 }, (_, i) =>
  CONTRACTS.filter((_, j) => (i + 1) & (1 << j)),
);
const LIVE = state();
const ALL_PAUSED = state(...CONTRACTS);

/** Replay a plan one transaction at a time; false if any state on the way is unsound. */
function soundThroughout(start: PausedState, steps: ContractName[], target: boolean): boolean {
  const s = { ...start };
  for (const c of steps) {
    s[c] = target;
    if (stateViolations(s).length > 0) return false;
  }
  return true;
}

console.log("\n── the invariant ────────────────────────────────────────");
check("everything live: sound", stateViolations(LIVE).length === 0);
check("everything paused: sound", stateViolations(ALL_PAUSED).length === 0);
check("oracle paused, controller live: unsound", stateViolations(state("oracle")).some((v) => v.includes("set_cancelled")));
check("governance paused, controller live: unsound", stateViolations(state("governance")).some((v) => v.includes("disable_route")));
check("controller alone paused: sound", stateViolations(state("controller")).length === 0);
check("controller + oracle + governance paused: sound", stateViolations(state("controller", "oracle", "governance")).length === 0);
check("vault alone paused: sound, with a warning", stateViolations(state("vault")).length === 0 && stateWarnings(state("vault")).length === 1);
check("pool alone paused: sound, with a warning", stateViolations(state("pool")).length === 0 && stateWarnings(state("pool")).length === 1);
check("vault paused under a paused controller: no warning", stateWarnings(state("controller", "vault")).length === 0);

console.log("\n── full pause / unpause ─────────────────────────────────");
const fullPause = planPause(LIVE);
check("pause all from live: five steps, controller first", fullPause.steps.join() === PAUSE_ORDER.join() && fullPause.steps[0] === "controller");
check("pause all: no violations, ends fully paused", fullPause.violations.length === 0 && CONTRACTS.every((c) => fullPause.finalState[c]));
const fullUnpause = planUnpause(ALL_PAUSED);
check("unpause all from paused: five steps, controller last", fullUnpause.steps.join() === UNPAUSE_ORDER.join() && fullUnpause.steps[4] === "controller");
check("unpause all: no violations, ends fully live", fullUnpause.violations.length === 0 && CONTRACTS.every((c) => !fullUnpause.finalState[c]));
check("unpause order is the exact reverse of pause order", [...PAUSE_ORDER].reverse().join() === UNPAUSE_ORDER.join());

console.log("\n── resuming a run that stopped halfway ──────────────────");
const half = planPause(state("controller", "oracle"));
check("pause all with two already paused: sends only the remaining three", half.steps.join() === "vault,pool,governance" && half.alreadyDone.join() === "controller,oracle");
check("pause all when all paused: nothing to do, no violations", planPause(ALL_PAUSED).steps.length === 0 && planPause(ALL_PAUSED).violations.length === 0);
const halfUp = planUnpause(state("oracle", "controller"));
check("unpause all with three already live: oracle then controller", halfUp.steps.join() === "oracle,controller" && halfUp.violations.length === 0);

console.log("\n── subsets ──────────────────────────────────────────────");
check("--only vault from live: allowed (the oracle-outage first response), warned", planPause(LIVE, ["vault"]).violations.length === 0 && planPause(LIVE, ["vault"]).warnings.length === 1);
check("--only controller from live: allowed", planPause(LIVE, ["controller"]).violations.length === 0);
check("--only oracle from live: REFUSED", planPause(LIVE, ["oracle"]).violations.length === 1);
check("--only governance from live: REFUSED", planPause(LIVE, ["governance"]).violations.length === 1);
check("--only oracle,governance from live: REFUSED on both counts", planPause(LIVE, ["oracle", "governance"]).violations.length === 2);
check("--only oracle once the controller is paused: allowed", planPause(state("controller"), ["oracle"]).violations.length === 0);
check(
  "--only oracle,controller: allowed, and the controller still goes first whatever order was typed",
  planPause(LIVE, ["oracle", "controller"]).steps.join() === "controller,oracle" && planPause(LIVE, ["oracle", "controller"]).violations.length === 0,
);
check("unpause --only controller while oracle is paused: REFUSED", planUnpause(ALL_PAUSED, ["controller"]).violations.some((v) => v.includes("oracle paused")));
check("unpause --only controller while governance is paused: REFUSED", planUnpause(state("controller", "governance"), ["controller"]).violations.some((v) => v.includes("governance paused")));
check("unpause --only controller,oracle,governance: allowed, controller last", planUnpause(ALL_PAUSED, ["controller", "oracle", "governance"]).steps.join() === "governance,oracle,controller");
check("unpause --only vault under a paused controller: allowed", planUnpause(ALL_PAUSED, ["vault"]).violations.length === 0);

console.log("\n── exhaustive: every start state × every subset ─────────");
let plans = 0;
let transitFailures = 0;
let unreported = 0;
let orderFailures = 0;
for (const start of ALL_STATES) {
  for (const subset of [undefined, ...ALL_SUBSETS]) {
    for (const action of ["pause", "unpause"] as const) {
      const p = action === "pause" ? planPause(start, subset) : planUnpause(start, subset);
      plans++;
      const target = action === "pause";
      const startedSound = stateViolations(start).length === 0;
      const transitSound = soundThroughout(start, p.steps, target);
      const endSound = stateViolations(p.finalState).length === 0;
      // A plan with no reported violations must be sound at every step and at the end.
      if (p.violations.length === 0 && !(transitSound && endSound)) transitFailures++;
      // Anything unsound on the way or at the end must be reported.
      if ((!transitSound || !endSound) && p.violations.length === 0) unreported++;
      // From a sound start, an unforced plan never passes through an unsound state.
      if (startedSound && p.violations.length === 0 && !transitSound) transitFailures++;
      const order = action === "pause" ? PAUSE_ORDER : UNPAUSE_ORDER;
      const positions = p.steps.map((c) => order.indexOf(c));
      if (positions.some((pos, i) => i > 0 && pos < positions[i - 1]!)) orderFailures++;
      if (p.steps.some((c) => start[c] === target)) orderFailures++; // never re-sends a done step
    }
  }
}
check(`${plans} plans: a plan with no violations is sound after every single transaction`, transitFailures === 0, String(transitFailures));
check("…and every unsound intermediate or final state is reported", unreported === 0, String(unreported));
check("…and steps always follow the canonical order and never repeat a finished contract", orderFailures === 0, String(orderFailures));
check(
  "full pause and full unpause are violation-free from EVERY sound state",
  ALL_STATES.filter((s) => stateViolations(s).length === 0).every((s) => planPause(s).violations.length === 0 && planUnpause(s).violations.length === 0),
);

process.exit(summarize());
