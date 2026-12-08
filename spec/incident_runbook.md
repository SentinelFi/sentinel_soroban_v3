# Incident runbook

What to do when something is wrong with the live protocol. Read it once before
you need it; during an incident, start at **First five minutes**.

Everything here is run from `dapp/` on a machine that has the repo, the
`stellar` CLI, and the **owner** key as a local identity (`stellar keys ls`).
The environment (`dapp/.env`) must describe the network you mean — the tool
refuses to guess.

## First five minutes

1. **Look.** `npm run pause:status` — the five contracts, paused or live, and
   `pending outcomes`. Then `/api/status/alert` (what is failing) and
   `/api/cron/health` (`ok`, `configProblems`, `pendingOutcomes`).
2. **Decide: is user money at risk right now?** Wrong payouts, purchases that
   should not be possible, a leaked key, a contract behaving differently from
   its spec → **pause everything** (below), then diagnose. A pause is cheap and
   fully reversible; an hour of bad settlements is not.
3. **Write down the time and what you saw** before touching anything. The tool
   prints a change record when it finishes — paste it under your notes.

| Situation | First move |
|---|---|
| Unknown defect, money possibly at risk | `pause:all` — all five |
| Oracle pipeline down (AeroAPI, fetcher failing) | nothing yet → vault before 6h → controller before day 14 ([below](#oracle-outage)) |
| Oracle key leaked | `pause:all`, then rotate, then stay paused 24h ([below](#oracle-key-compromise)) |
| Automated route pausing misbehaving | admin freeze switch — no chain transaction ([below](#admin-freeze-switch)) |
| Wrong network / config on a deploy | the build and crons already refuse to run; fix the env, redeploy |

## The pause tool

```sh
cd dapp
npm run pause:status
npm run pause:all   -- --source <owner-identity> --network <TESTNET|PUBLIC> --yes
npm run unpause:all -- --source <owner-identity> --network <TESTNET|PUBLIC> --yes
```

- **Without `--yes` nothing is sent.** It prints the plan and the exact
  `stellar contract invoke` commands. Run it that way first if you have ten
  seconds; copy the commands to another machine if this one lacks the key.
- **`--network` must name the network the environment is configured for.**
  It is the "are you sure this is mainnet / testnet" check.
- **`--only vault`** (or `controller,oracle`, …) pauses a subset. The tool
  refuses subsets that make things worse — see the next section.
- **It is safe to re-run.** Contracts already in the target state are skipped,
  so if it stops halfway (RPC error, fee bump), run the same command again.
- **It refuses before sending anything** if the identity is not the on-chain
  owner of every contract it is about to touch, or if the contract IDs in the
  environment differ from `deployments/<network>.json` (a stale `.env` would
  otherwise pause an abandoned deployment and report success).
- The owner key never enters the script; the `stellar` CLI signs.

Source: `dapp/scripts/pause_all.ts`; the rules live in
`dapp/scripts/ops/pause_plan.ts` and are tested by `npm run test:ops`.

**Fallback — the `/admin` pause board.** *Direct controls → Contract pause*
has one button per contract, signed by the connected owner wallet. Use it when
the owner key is only in a wallet. **It does not enforce the order** — you
must: pause *Controller* first, then the rest; unpause *Controller* last.

## The pause-set rule

Pausing is five separate owner-signed transactions, and the switches are not
independent. One rule covers the dangerous combinations:

> **If the controller is live, the oracle and governance must be live too.**

- *Oracle paused, controller live* — recording a cancellation
  (`set_cancelled`) is switched off, while sale windows that are already open
  (up to 24h) keep letting people buy. A publicly cancelled flight stays
  purchasable.
- *Governance paused, controller live* — `disable_route` is switched off.
  That is the write every automated breaker (exposure, weather, cancellation)
  uses to pull a route, so the brakes are cut while sales continue.

So the controller is always paused **first** and unpaused **last**. The tool
enforces this after every single transaction, not only at the end, because a
run can stop halfway and that half-way state is live.

Pausing the **vault or pool alone** is allowed (the tool warns): purchases and
settlement then fail by reverting, and anything left unsettled keeps LP entry
and exit frozen. Vault-alone is the right first step in an oracle outage.

### What a full pause stops — and what it does not

| | While paused |
|---|---|
| New purchases | stopped |
| Classification, settlement, **the 14-day void** | stopped — the controller pause covers all of them. **The 14-day clock keeps running**; see the unpause checklist. |
| Buyers claiming an already-settled payout (`claim`) | **still works** — deliberately not gated |
| Sweeping expired claims (`sweep_expired`) | still works |
| LP `request_deposit` / `cancel_deposit` / `request_withdrawal` / `collect` | stopped. **Deposits already escrowed but not yet minted have no exit until unpause** — an open decision in `before_mainnet.md`. Keep pauses short or announce. |
| Oracle writes | stopped, except `close_sale` (deliberately not gated) |
| Cron jobs | keep running and fail every cycle; `/api/status/alert` goes 503. Expected — it is the alert doing its job. |

**There is no "stop sales but keep settling" switch.** Pausing the controller
stops both. The only way to stop sales alone is to disable routes through
governance, one route at a time — too slow for an incident. If the defect is in
purchasing only, pause everything, fix, and unpause; settlement resumes where
it stopped.

## Oracle outage

The oracle pipeline (AeroAPI → fetcher cron → on-chain status) is how real
outcomes reach the chain. Symptoms: `fetcher` failing on `/status`, alert 503,
flights staying `Active` past their arrival.

Two deadlines, both measured from when outcomes stopped arriving:

1. **Before 6 hours — pause the vault.**
   `npm run pause:all -- --only vault --source … --network … --yes`
   LP deposits and withdrawals are priced after a 6-hour delay, on the
   assumption that any outcome public in the real world reaches the chain
   within that time. Once the outage is longer than the delay, someone who
   knows which flights were delayed can enter or leave the vault ahead of the
   losses. Pausing the vault closes that door. Buys will revert while it is
   paused — that is acceptable; if the outage is that long you should not be
   selling against unknown outcomes anyway. Consider pausing the controller at
   the same time.
2. **Well before day 14 — pause the controller.**
   A flight with no terminal outcome 14 days after its scheduled arrival (or
   departure, if no data was ever recorded) is voided the next time it is
   classified: settled as on-time, premium to the vault, **no payout**. That
   is correct for a flight that never existed and wrong for a real delayed
   flight the oracle merely failed to record. Classification is paused with
   the controller, so pausing it stops the voids. Do it with days to spare.

**Recovery order matters.** The oracle must catch up *before* the controller
can classify:

1. Fix the pipeline.
2. Unpause everything **except** the controller:
   `npm run unpause:all -- --only governance,pool,vault,oracle --source … --network … --yes`
   (If the vault should stay closed to LPs until settlement has caught up,
   leave it out here as well and unpause it together with the controller.)
3. Let the fetcher backfill — wait a cron cycle or run `npm run bot -- fetcher`
   — and confirm on `/admin` that the overdue flights now carry real outcomes.
4. Only then: `npm run unpause:all -- --only controller …`. Anything still
   bare and older than 14 days is voided on the first classification.

## Oracle key compromise

*Interim procedure. `before_mainnet.md` still has the open decision between
this and a `close_sale` sweep tool.*

A leaked oracle key can open sale windows and write flight outcomes.

1. **`pause:all`** — all five. The controller pause stops purchases and
   settlements; the oracle pause stops the leaked key writing anything further.
2. **Rotate the signer:** owner calls `set_oracle(new_address)` on the
   **oracle aggregator**, and the new secret goes into the deployment's
   environment (redeploy — env changes only apply to new deployments).
   This is *not* `risk_vault.set_oracle`; that one points the vault at an
   oracle *contract* and is not part of a key rotation.
3. **Keep the controller paused for at least 24 hours after the oracle was
   paused.** Rotation does not revoke sale windows the old key already opened;
   they live up to 24h and cannot be listed on-chain. Waiting them out is the
   only complete answer today.
4. **Before unpausing the controller, review every status the oracle wrote
   since the suspected leak** (the oracle contract's events). A falsified
   outcome settles exactly as written once the controller is live, and there
   is no documented way to correct one afterwards — if you find one, stop and
   escalate rather than unpausing.

## A flight the pipeline cannot resolve

Not an incident by itself. The decided policy is that it **voids as on-time at
day 14** (no payout, premium kept) and that **nobody writes an outcome by
hand** — see `adjudication_policy.md`. Leave it. Do not pause the controller to
hold a void off: the clock keeps running and everything else stops settling.

## Never evict a flight with a pending outcome

`oracle.evict_missing_flight` → `controller.settle_evicted_flight` exists for
one case: a flight's data row has expired from chain storage and cannot be
settled normally. It is **always a pair** — the first call alone strands the
buyers' premiums and the vault's collateral forever — and the second call
cannot check on-chain that the first happened or what it declared.

- The pair settles with **void semantics: no payout.** If the flight's last
  public status was Landed, Cancelled or awaiting settlement
  (`outcome_pending = true`), buyers who were owed money lose it.
- **Prefer restoring the row and settling normally**, whenever the row is
  restorable. Evict only when it is not.
- If you must: quote the `FlightEvicted` event, including its
  `outcome_pending` flag, in the change record *before* running step two, and
  confirm from the flight's status history that no payout was owed.
- Step two calls the pool and vault, so both must be unpaused.

## Admin freeze switch

The automated guards (exposure, weather, cancellation) pause and revive routes
on their own. If *they* are the problem — pausing healthy routes, flapping —
freeze them without touching the chain. While frozen the guards take no action
at all; routes stay as they are. It takes effect on the next run and needs no
redeploy.

There is no button for it on `/admin` yet. Two ways to flip it:

- **Supabase SQL editor** (fastest):

  ```sql
  insert into ops_flags (key, value, note, updated_at)
  values ('gov_frozen', true, '<why> — <your name>', now())
  on conflict (key) do update
    set value = excluded.value, note = excluded.note, updated_at = now();
  ```

  Same statement with `false` to release it.
- **API:** `POST /api/admin/freeze` with body `{ "frozen": true, "note": "why" }`
  and your admin session as `Authorization: Bearer <token>`. `GET` on the same
  path reads the current state.

Remember it is on. A frozen guard does not protect anything.

## Unpause checklist

Do not unpause because the fix "should work". Before `unpause:all`:

- [ ] Root cause understood and written down; fix deployed and verified.
- [ ] `npm run pause:status` shows the state you expect, and the IDs match the
      manifest (the tool says so if they do not).
- [ ] `/api/cron/health` → `ok: true`, no `configProblems`.
- [ ] Paused for more than a few hours? Use the two-step recovery from
      [Oracle outage](#oracle-outage): everything but the controller, let the
      oracle catch up, then the controller. Check for flights near day 14.
- [ ] Oracle key incident? 24 hours have passed and the writes are reviewed.
- [ ] Admin freeze switch back to the state you intend.
- [ ] After unpausing: `/api/status/alert` returns to 200 within one cron
      cycle, and `pending outcomes` is falling. A number that is nonzero and
      not falling means settlement is stuck and LPs are frozen — that is the
      next incident, not the end of this one.

## Change record

```
Incident:      <one line>
Network:       <TESTNET | PUBLIC>
Detected:      <UTC time, how>
Decided by:    <name>
Actions:       <paste the tool's "Change record" block — time, action, contract, tx>
State after:   <paste `npm run pause:status`>
Cause:         <what was wrong>
Resolved:      <UTC time; paste the unpause change record>
Follow-ups:    <what must change so this does not recur>
```

## Rehearsal log

The pause and unpause must have been run for real, by the person who will be
on call, before mainnet — and again after any change to the pause tool or the
contracts' pause gating.

| Date (UTC) | Network | Who | What | Result |
|---|---|---|---|---|
| 2026-12-08 | testnet | — | `status` and dry-run plans (full pause, vault only, oracle only, wrong identity, missing/wrong `--network`, stale contract IDs) | Plans and refusals as designed; no transaction sent |
| 2026-12-08 | testnet | maintainer, with the owner key as a local `stellar` identity | full `pause:all` → `pause:status` → `unpause:all` | Passed. All five paused in 19s, confirmed paused by a fresh `status` and by a direct `stellar … -- paused` read, all five live again 65s after the first pause. Re-running `pause:all` while paused was a no-op; unpausing the controller alone was refused. Record below. |

**2026-12-08 rehearsal record** (testnet, signer `GCEODBNVUGJVYQKWY7NMU4U3EIYQOXA7LADMQOPNB5PBBKMYCQJ7E6KD`):

```
19:54:31Z  pause   controller  tx ad92431325434810bdb56d5a89b5120654c531608e658b13d934ffb1d53e1f0a
19:54:36Z  pause   oracle      tx ff3cfcb0087ad670a28313c66a4244420f10d5025e699a4f2894844888244f81
19:54:41Z  pause   vault       tx 1e074f4b6be130f1f5d70489804d21746f01d1e4bb4d61d6403b799f22c76cd2
19:54:46Z  pause   pool        tx 0779e301f5a403d13d837765cdeb7b8ce472a976ab53813ec52f146c024f4b4f
19:54:50Z  pause   governance  tx 1ca8245c828591955a5eed9aa856ee274bd7221f86d70a9ad849304b287dda6d
19:55:17Z  unpause governance  tx 77bbd49759fba374f85164255ea08fb5a20003186a01b8da881220fe934cf00b
19:55:20Z  unpause pool        tx c1aca769cba82e5ee0f2ad40dcf6ce1d8c9e45db7149e3523f5b45ad6ea6265b
19:55:25Z  unpause vault       tx 148f38ae5dfca1cec106749f0c324f3b3d73e375226eb119b6f77dae21e9982f
19:55:30Z  unpause oracle      tx fb7c82c2749adbd85521e0cfd3848802d51472556382f9d29a174db17f49687e
19:55:36Z  unpause controller  tx 452183d30177650b6f6f4f8a6cb866090ede6380f911c2ad57a7b895bcb91664
```

Not covered by this rehearsal: a pause held long enough for a cron cycle to
fail and `/api/status/alert` to page; the `/admin` wallet board; a run by
whoever is on call at mainnet, from the machine they will actually use.
