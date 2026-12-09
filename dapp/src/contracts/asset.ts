/**
 * The settlement asset, as far as trustlines are concerned.
 *
 * `PUBLIC_USDC_ISSUER` says what kind of token `CONTRACT_IDS.mockUsdc`
 * points at:
 *
 *   - unset → a contract-only token (the testnet faucet token). Wallets
 *     hold it without any setup, and every trustline check in the app is
 *     a no-op;
 *   - set → a classic Stellar asset reached through its Stellar Asset
 *     Contract (real USDC on mainnet). A wallet needs a trustline to that
 *     issuer before it can be paid, so the app checks for one and offers
 *     to add it (hooks/useTrustline.ts, components/TrustlineNotice.tsx).
 *
 * Fail closed, like ./ids.ts: a PUBLIC build with no issuer would run with
 * the checks silently off and strand the first payout, and an issuer that
 * does not match the asset contract would have users open a trustline to
 * the wrong asset. Both throw at load. `vite.config.ts` enforces the same
 * rules at build time (api/_lib/network_rules.ts), so neither should be
 * reachable in a shipped bundle.
 */
import { Asset } from "@stellar/stellar-sdk"
import { CONTRACT_IDS } from "./ids"
import { networkPassphrase } from "./util"

const env = import.meta.env

function resolveClassicAsset(): Asset | null {
	const issuer = env.PUBLIC_USDC_ISSUER as string | undefined
	const code = (env.PUBLIC_USDC_CODE as string | undefined) || "USDC"
	if (!issuer) {
		if (env.PUBLIC_STELLAR_NETWORK === "PUBLIC") {
			throw new Error(
				"PUBLIC_USDC_ISSUER is not set — a PUBLIC (mainnet) build must name the settlement asset's issuer",
			)
		}
		return null
	}
	const asset = new Asset(code, issuer)
	// The asset contract's address is derived from (code, issuer, network),
	// so a mismatch means the two settings describe different assets.
	if (asset.contractId(networkPassphrase) !== CONTRACT_IDS.mockUsdc) {
		throw new Error(
			"PUBLIC_USDC_ISSUER does not match PUBLIC_MOCK_USDC_ID — the issuer and the asset contract describe different assets",
		)
	}
	return asset
}

/** The classic asset wallets must trust, or null when no trustline is needed. */
export const USDC_CLASSIC_ASSET: Asset | null = resolveClassicAsset()
