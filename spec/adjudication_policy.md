# Adjudication policy — flights the pipeline cannot resolve

What happens to a policy when the automated pipeline cannot establish whether
the flight was on time, delayed or cancelled.

## The decision

Two parts:

> 1. A flight whose outcome the pipeline cannot establish is **voided as
>    on-time** at day 14: no payout, the premium is not returned and becomes
>    vault yield, the locked collateral is released.
> 2. **Outcomes are decided by the automated pipeline only.** Nobody writes an
>    outcome by hand, and there are no appeals: a settled policy stays settled,
>    and an unresolved one is left to void.

This is what the contracts and crons already do on their own. The decision is
that this is the *policy*, not an accident of a timer — and that buyers are
told so before they buy. No contract change is involved.

Options considered and not chosen: refunding the premium (no on-chain path
today); paying the full payoff (every data gap becomes a claim on LP capital);
and letting an operator write a reviewed outcome on evidence (puts a person's
judgement, and a key holder's discretion, between the code and the money).

## What "cannot resolve" means

The fetcher asks the flight-data provider for each insured flight after its
scheduled arrival and writes an outcome only when the data is unambiguous.
It skips — and retries on the next run — when:

| Fetcher says | Meaning |
|---|---|
| `No AeroAPI data, will retry` | the provider has no record of the flight |
| `Uncorroborated cancellation` | `cancelled` flag set, but the status text does not say cancelled (the flag alone also means "tracking lost") |
| `Uncorroborated diversion` | `diverted` flag set with nothing else confirming it |
| `Still <status>` | the provider never reports the flight as arrived |
| `Landed without scheduled_in` | arrived, but no schedule to measure the delay against |
| `Past AeroAPI history window — awaiting void` | more than 10 days old; the provider no longer serves it |

Most of these clear on a later run. One that never clears voids.

## Timeline

Measured from the flight's scheduled arrival (or from the flight date, if no
flight data was ever recorded):

| When | What happens |
|---|---|
| arrival + settle delay | fetcher starts asking; normal flights settle here |
| day 10 | provider history ends; the fetcher stops asking |
| **day 14** | the next classification voids the flight. Settlement is terminal: there is no correction afterwards, by anyone. |

Pausing the controller stops classification and therefore the void, but the
14-day clock keeps running — see `incident_runbook.md`.

## What is enforced by code, and what is a rule we follow

- **Enforced by the contracts:** a settled flight cannot be re-opened or
  corrected. There is no function that does it.
- **A rule, not a lock:** before a flight is classified, the oracle key is
  *able* to write an outcome for it — that is how the fetcher works, and the
  contract cannot tell the cron from a person holding the same key. The policy
  is that only the automated pipeline uses that key. Removing the ability
  altogether would take a contract change, which is not planned.
- **Not an appeal route:** the owner-only `evict_missing_flight` /
  `settle_evicted_flight` pair exists to unwind a flight whose data has expired
  from chain storage. It settles with no payout and is not used to decide
  outcomes (`incident_runbook.md`).

## What buyers are told

- **Terms of Service** (`/terms`, "How the protocol works"): if the outcome
  cannot be established from the flight data within 14 days, the cover settles
  as on-time — no payout, premium not returned.
- **Docs** (`guides/buy-insurance`, `concepts/solvency-and-safety`): the same,
  with the mechanism, and that outcomes are automatic and final.
- Reports of a suspected bug are welcome as GitHub issues. They can lead to a
  better rule for future flights; they do not change an outcome.

## Consequences accepted with this decision

- **Some buyers who were owed a payout will not get one.** Worked example,
  ASA287 EWR→LAX on 2026-08-06 (testnet): the provider returned
  `cancelled: true` with status `result unknown`, no times and an empty
  position track, while the same flight number arrived normally on the three
  days before. The flight almost certainly did not operate; the pipeline could
  not confirm it, so the policy voids and the premium goes to the vault.
- **The remedy is a better automatic rule, not a manual fix.** The fetcher's
  rules are off-chain code and can be improved without touching the contracts
  — for ASA287, consulting the position track on the ambiguous branch. That
  work is tracked in `before_mainnet.md` → *Resolve and escalate
  "uncorroborated" flight outcomes*. It helps future flights only.
- **How often this happens is not measured.** Voids appear on the `/admin`
  diagnostics board (`voided`, `timed_out`), and the skip reasons in the
  fetcher's run log. Watching that rate is how to judge whether the rule above
  needs to move up the list.
