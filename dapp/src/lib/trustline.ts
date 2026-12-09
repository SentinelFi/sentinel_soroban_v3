/**
 * Trustline rules — pure functions, no imports, no network.
 *
 * Why this exists. The settlement asset is one of two very different
 * things depending on the deployment:
 *
 *   - a contract-only token (the testnet faucet token). Any address can
 *     hold it; there is nothing to set up;
 *   - a classic Stellar asset reached through its Stellar Asset Contract
 *     (real USDC on mainnet). A wallet account can only hold it after it
 *     has opened a TRUSTLINE to the issuer, which also locks 0.5 XLM of
 *     reserve for as long as the trustline exists.
 *
 * Without a trustline every transfer TO the wallet fails: a payout claim,
 * a vault collect, a cancelled deposit's refund. The contract error that
 * comes back says nothing a traveller can act on, and it lands on the
 * people who just won. So the app works the answer out up front, from the
 * two ledger entries involved, and says what to do.
 *
 * All amounts are bigint base units: stroops for XLM, and the asset's own
 * 7-decimal units for the trustline (classic assets always have 7).
 */

/** 1 XLM (and 1 unit of any classic asset) in base units. */
export const STROOPS_PER_UNIT = 10_000_000n

/** The network's base reserve: 0.5 XLM per ledger entry an account owns. */
export const BASE_RESERVE_STROOPS = 5_000_000n

/**
 * XLM kept aside for fees on top of the new reserve. One classic
 * transaction costs 100 stroops at the minimum fee; this leaves room for
 * surge pricing and for the transactions that follow.
 */
export const FEE_BUFFER_STROOPS = 100_000n

/** XLM that must be spendable before a trustline can be added. */
export const ADD_TRUSTLINE_COST_STROOPS = BASE_RESERVE_STROOPS + FEE_BUFFER_STROOPS

/** What a brand-new account needs: 2 base reserves, the trustline, fees. */
export const NEW_ACCOUNT_COST_STROOPS = 2n * BASE_RESERVE_STROOPS + ADD_TRUSTLINE_COST_STROOPS

/** The account ledger entry, reduced to what the reserve maths needs. */
export interface AccountView {
	/** Native balance, in stroops. */
	xlm: bigint
	/** Ledger entries the account owns (trustlines, offers, signers, data). */
	subentries: number
	/** Reserves this account pays for others. */
	numSponsoring: number
	/** Reserves others pay for this account. */
	numSponsored: number
	/** XLM committed to open sell offers. */
	xlmSellingLiabilities: bigint
}

/** The trustline ledger entry, reduced to what a transfer depends on. */
export interface TrustlineView {
	balance: bigint
	limit: bigint
	/** Asset committed to arrive through open buy offers. */
	buyingLiabilities: bigint
	/** False when the issuer has not authorized, or has frozen, the line. */
	authorized: boolean
}

export type TrustlineStatus =
	/** The asset needs no trustline (contract token, or a contract address). */
	| { kind: "not-required" }
	/** The account does not exist on the network yet (never funded). */
	| { kind: "unfunded"; xlmNeeded: bigint }
	/** Account exists, trustline does not. `xlmShort` is 0 when it can be added now. */
	| { kind: "missing"; xlmSpendable: bigint; xlmShort: bigint }
	/** Trustline exists but the issuer has not authorized it (or froze it). */
	| { kind: "unauthorized" }
	/** Trustline exists and can receive up to `headroom` more. */
	| { kind: "ready"; headroom: bigint }

/**
 * XLM the account can actually spend: balance minus the minimum balance
 * the network enforces, minus anything tied up in sell offers.
 * Never negative.
 */
export function spendableXlm(account: AccountView): bigint {
	const reserveEntries =
		2n +
		BigInt(account.subentries) +
		BigInt(account.numSponsoring) -
		BigInt(account.numSponsored)
	const minimum = reserveEntries * BASE_RESERVE_STROOPS
	const spendable = account.xlm - minimum - account.xlmSellingLiabilities
	return spendable > 0n ? spendable : 0n
}

/**
 * Where a wallet stands, from its two ledger entries (`null` = the entry
 * does not exist). Only call this for an asset that needs a trustline.
 */
export function trustlineStatus(
	account: AccountView | null,
	line: TrustlineView | null,
): TrustlineStatus {
	if (!account) return { kind: "unfunded", xlmNeeded: NEW_ACCOUNT_COST_STROOPS }
	if (!line) {
		const xlmSpendable = spendableXlm(account)
		const xlmShort =
			xlmSpendable >= ADD_TRUSTLINE_COST_STROOPS
				? 0n
				: ADD_TRUSTLINE_COST_STROOPS - xlmSpendable
		return { kind: "missing", xlmSpendable, xlmShort }
	}
	if (!line.authorized) return { kind: "unauthorized" }
	const headroom = line.limit - line.balance - line.buyingLiabilities
	return { kind: "ready", headroom: headroom > 0n ? headroom : 0n }
}

/** Why a USDC action cannot go ahead, or null when nothing is in the way. */
export type TrustlineBlock = "unfunded" | "missing" | "unauthorized" | "limit"

/**
 * Whether the wallet's trustline stands in the way of an action.
 *
 * `receives` is what the action pays INTO the wallet (a claim's payoff, a
 * collect), in the asset's base units; omit it for actions that only pay
 * out of the wallet.
 *
 * An unknown status (`undefined` — still loading, or the read failed)
 * never blocks: the chain stays the final judge, and a flaky read must not
 * lock a user out of a working app.
 */
export function trustlineBlock(
	status: TrustlineStatus | undefined,
	receives?: bigint,
): TrustlineBlock | null {
	if (!status || status.kind === "not-required") return null
	if (status.kind !== "ready") return status.kind
	if (receives !== undefined && receives > status.headroom) return "limit"
	return null
}

/** True when the one-click fix can run right now. */
export function canAddTrustline(status: TrustlineStatus | undefined): boolean {
	return status?.kind === "missing" && status.xlmShort === 0n
}

/**
 * Stroops → a short XLM figure for prose ("0.51", "2", "1.5"), rounded UP
 * to two decimals so a user who tops up by the number shown always has
 * enough.
 */
export function formatXlm(stroops: bigint): string {
	const cents = (stroops + 99_999n) / 100_000n // ceil to 0.01 XLM
	const whole = cents / 100n
	const frac = cents % 100n
	if (frac === 0n) return whole.toString()
	const text = frac.toString().padStart(2, "0").replace(/0$/, "")
	return `${whole}.${text}`
}
