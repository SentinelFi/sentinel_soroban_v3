/**
 * The pause set — which contracts may be paused together, and in what order.
 * Pure planning logic for scripts/pause_all.ts: no I/O, so the rules can be
 * tested without a chain.
 *
 * Pausing is five owner-signed transactions, one per contract, and the five
 * switches are NOT independent. Each contract's pause gating is sensible on
 * its own; some combinations of them make an incident worse:
 *
 *   ORACLE paused, CONTROLLER live.
 *     `set_cancelled` is pause-gated on the oracle, while sale windows that
 *     are already open (temporary storage, up to 24h) stay readable and
 *     `buy_insurance` runs on the controller. A flight that is publicly
 *     cancelled in that window can still be bought into, and the write that
 *     would record the cancellation is the one that is switched off.
 *
 *   GOVERNANCE paused, CONTROLLER live.
 *     `disable_route` is pause-gated on governance. That is the write the
 *     exposure, weather and cancellation breakers use to pull a route, so
 *     this disarms every automated brake while purchases continue.
 *
 * Both reduce to one invariant, which must hold in the final state AND after
 * every individual transaction on the way there:
 *
 *     controller live  ⇒  oracle live  ∧  governance live
 *
 * which is why the controller is always paused FIRST and unpaused LAST.
 *
 * A softer rule: the VAULT or POOL paused under a live controller is not
 * dangerous, but buys and settlement then fail by reverting cross-contract
 * instead of being refused, and a stalled settlement keeps the vault's
 * settlement barrier engaged. Reported as a warning, not refused — pausing
 * the vault alone is the documented first response to a long oracle outage.
 */

export const CONTRACTS = ["controller", "oracle", "vault", "pool", "governance"] as const;
export type ContractName = (typeof CONTRACTS)[number];

/** true = paused. */
export type PausedState = Record<ContractName, boolean>;

/** Controller first: purchases stop before any protective write is disabled. */
export const PAUSE_ORDER: readonly ContractName[] = ["controller", "oracle", "vault", "pool", "governance"];

/** The mirror image — controller last: purchases resume only once every protective write works again. */
export const UNPAUSE_ORDER: readonly ContractName[] = ["governance", "pool", "vault", "oracle", "controller"];

export interface PausePlan {
  action: "pause" | "unpause";
  /** Transactions to send, in order. Empty when everything is already in the target state. */
  steps: ContractName[];
  /** Asked for, but already in the target state — skipped, so a run is safe to repeat. */
  alreadyDone: ContractName[];
  /** The state once every step has landed. */
  finalState: PausedState;
  /** Reasons this plan must not run as asked. Non-empty ⇒ refuse (unless forced). */
  violations: string[];
  /** Worth knowing, not worth refusing over. */
  warnings: string[];
}

export function isContractName(name: string): name is ContractName {
  return (CONTRACTS as readonly string[]).includes(name);
}

/** Why `state` is a harmful combination; empty when it is a sound one. */
export function stateViolations(state: PausedState): string[] {
  const violations: string[] = [];
  if (!state.controller && state.oracle) {
    violations.push(
      "oracle paused while the controller is live: set_cancelled is blocked, but sale windows already open (up to 24h) keep authorising purchases — pause the controller with it",
    );
  }
  if (!state.controller && state.governance) {
    violations.push(
      "governance paused while the controller is live: disable_route is blocked, so the exposure / weather / cancellation breakers cannot pull a route while purchases continue — pause the controller with it",
    );
  }
  return violations;
}

/** Combinations that work against the operator without being dangerous. */
export function stateWarnings(state: PausedState): string[] {
  const warnings: string[] = [];
  if (!state.controller && (state.vault || state.pool)) {
    const which = [state.vault ? "vault" : null, state.pool ? "pool" : null].filter(Boolean).join(" and ");
    warnings.push(
      `${which} paused while the controller is live: purchases and settlement fail by reverting rather than being refused, and unsettled outcomes keep the vault's settlement barrier engaged`,
    );
  }
  return warnings;
}

function plan(
  action: "pause" | "unpause",
  current: PausedState,
  only: readonly ContractName[] | undefined,
): PausePlan {
  const target = action === "pause";
  const order = action === "pause" ? PAUSE_ORDER : UNPAUSE_ORDER;
  const wanted = order.filter((c) => (only ? only.includes(c) : true));

  const steps = wanted.filter((c) => current[c] !== target);
  const alreadyDone = wanted.filter((c) => current[c] === target);

  // Walk the steps: the invariant has to hold after EVERY transaction, not
  // only at the end — a run can stop halfway, and that state is live.
  const violations = new Set<string>();
  const state: PausedState = { ...current };
  for (const c of steps) {
    state[c] = target;
    for (const v of stateViolations(state)) violations.add(v);
  }
  // …and at the end even when there was nothing to do (a state that was
  // already unsound stays reported).
  for (const v of stateViolations(state)) violations.add(v);

  return {
    action,
    steps,
    alreadyDone,
    finalState: state,
    violations: [...violations],
    warnings: stateWarnings(state),
  };
}

/** Plan pausing every contract, or just `only`. Already-paused contracts are skipped. */
export function planPause(current: PausedState, only?: readonly ContractName[]): PausePlan {
  return plan("pause", current, only);
}

/** Plan unpausing every contract, or just `only`. Already-live contracts are skipped. */
export function planUnpause(current: PausedState, only?: readonly ContractName[]): PausePlan {
  return plan("unpause", current, only);
}
