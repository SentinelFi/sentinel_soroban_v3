---
sidebar_position: 1
title: Buy Insurance
---

# Buy Insurance

This guide describes the traveler flow.

## Prerequisites

- A funded Stellar account (testnet accounts can be funded with [Friendbot](https://developers.stellar.org/docs/build/guides/basics/create-account)).
- USDC to pay the premium. On testnet, Mock USDC has a permissionless `faucet` function that mints 10,000 USDC per call.
- On mainnet, a **USDC trustline**. USDC there is a classic Stellar asset, and an account can only hold a classic asset after opting in to it; the opt-in is called a trustline and sets aside 0.5 XLM of the account's balance for as long as it exists. Without one you cannot pay a premium, and a payout cannot be sent to you. The app detects a missing trustline when you connect and offers to add it in one signature; most wallets can also add it themselves ("add asset" → USDC). Keep a few XLM in the account for this reserve and for fees. The testnet token needs no trustline.
- The flight you want to insure must be on a whitelisted route, and the purchase must happen before the minimum lead time (1 hour on testnet) ahead of departure.
- The flight's sale window must be open: the oracle periodically attests that each sellable flight instance is scheduled and not cancelled, and purchases without a live attestation are rejected. Check `is_sale_open(flight_id, date)` on the Oracle Aggregator (frontends do this for you). A closed window usually means the flight is cancelled, too far out for the schedule provider to verify, or awaiting the next attestation pass.

## Buying a policy

Call `buy_insurance` on the Controller with your address, the flight number, origin, destination, and departure date. The Controller will:

1. Verify the route is whitelisted and resolve its terms (premium, payoff, delay threshold). If the flight instance already has buyers, you transact at the terms locked by its first buyer — re-validated against the current governance term limits, so every buyer of one physical flight gets identical, still-authorized pricing.
2. Check the lead time, the flight's sale window (a live oracle attestation that it is scheduled and not cancelled), and vault solvency.
3. Transfer the premium from your account to the Flight Pool Manager.
4. Lock the payoff amount in the Risk Vault and register you as a buyer.

Example with the Stellar CLI on testnet:

```bash
stellar contract invoke \
  --id <CONTROLLER_ADDRESS> \
  --source <YOUR_KEY> \
  --network testnet \
  -- buy_insurance \
  --traveler <YOUR_ADDRESS> \
  --flight_id FL123 \
  --origin JFK \
  --dest LAX \
  --date 1785542400
```

The `date` is the departure date as a Unix timestamp aligned to midnight UTC (a multiple of 86400 — here 2026-08-01 00:00 UTC); other values are rejected with `DateNotDayAligned`.

Contract addresses are listed in [Testnet Addresses](../developers/testnet-addresses).

## After the flight

- **On time**: nothing to do. The premium stays with the protocol.
- **Delayed beyond the threshold, or cancelled**: once settlement runs (automated, usually within minutes of landing data arriving), call `claim` on the Flight Pool Manager:

```bash
stellar contract invoke \
  --id <FLIGHT_POOL_MANAGER_ADDRESS> \
  --source <YOUR_KEY> \
  --network testnet \
  -- claim \
  --traveler <YOUR_ADDRESS> \
  --flight_id FL123 \
  --date 1785542400
```

The full payoff is transferred to your account. Each policy can be claimed once.

:::warning[Claim window]
Claims expire after the claim window (60 days on testnet). Unclaimed payouts after expiry are swept into a recovery balance. Claim promptly.
:::

:::warning[If the outcome cannot be established]
Settlement relies on third-party flight data. If that data never shows what happened to your flight (no record, a tracking gap, a cancellation that is not confirmed), the policy is **voided as on-time 14 days after the flight: no payout, and the premium is not returned.** This is the protocol's stated default, not an error state. Outcomes are decided automatically and are final: there is no manual review and no appeal.
:::

## Checking your policies

- `get_flights_for_traveler(address)` on the Controller lists your insured flights.
- `has_policy` and `has_claimed` on the Flight Pool Manager report per-flight status.
- `get_flight_data` on the Oracle Aggregator shows the current flight status.
