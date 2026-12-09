/**
 * Trustline chain access — reading the two ledger entries the rules in
 * ./trustline.ts work from, and building / submitting the one transaction
 * that opens a trustline.
 *
 * Everything goes through Soroban RPC, the same endpoint every other
 * transaction in the app uses, so the answer cannot disagree with the
 * network the app is about to submit to and there is no second service to
 * provision. Nothing here reads build configuration: the server, asset and
 * passphrase are passed in, which is what lets the suite in
 * tests/trustline exercise this file directly.
 */
import {
	type Asset,
	Keypair,
	Operation,
	TransactionBuilder,
	type rpc,
	xdr,
} from "@stellar/stellar-sdk"
import {
	type AccountView,
	type TrustlineStatus,
	type TrustlineView,
	trustlineStatus,
} from "./trustline"

/** Only a classic (G…) account can hold a trustline; contracts need none. */
export function isClassicAccount(address: string): boolean {
	return address.startsWith("G")
}

const toBig = (v: { toString(): string }): bigint => BigInt(v.toString())

/** `AUTHORIZED_FLAG` on a trustline: the holder may receive and send. */
const AUTHORIZED_FLAG = 1

export function accountViewOf(entry: xdr.AccountEntry): AccountView {
	let xlmSellingLiabilities = 0n
	let numSponsoring = 0
	let numSponsored = 0
	const ext = entry.ext()
	if (ext.switch() === 1) {
		const v1 = ext.v1()
		xlmSellingLiabilities = toBig(v1.liabilities().selling())
		const ext1 = v1.ext()
		if (ext1.switch() === 2) {
			numSponsoring = ext1.v2().numSponsoring()
			numSponsored = ext1.v2().numSponsored()
		}
	}
	return {
		xlm: toBig(entry.balance()),
		subentries: entry.numSubEntries(),
		numSponsoring,
		numSponsored,
		xlmSellingLiabilities,
	}
}

export function trustlineViewOf(entry: xdr.TrustLineEntry): TrustlineView {
	const ext = entry.ext()
	return {
		balance: toBig(entry.balance()),
		limit: toBig(entry.limit()),
		buyingLiabilities:
			ext.switch() === 1 ? toBig(ext.v1().liabilities().buying()) : 0n,
		authorized: (entry.flags() & AUTHORIZED_FLAG) !== 0,
	}
}

/**
 * Where `address` stands with `asset`, from one `getLedgerEntries` call.
 * Throws when the RPC call fails — the caller decides what an unknown
 * answer means (the hook treats it as "do not block").
 */
export async function readTrustlineStatus(
	server: rpc.Server,
	asset: Asset,
	address: string,
): Promise<TrustlineStatus> {
	if (!isClassicAccount(address)) return { kind: "not-required" }
	const accountId = Keypair.fromPublicKey(address).xdrPublicKey()
	const res = await server.getLedgerEntries(
		xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
		xdr.LedgerKey.trustline(
			new xdr.LedgerKeyTrustLine({
				accountId,
				asset: asset.toTrustLineXDRObject(),
			}),
		),
	)
	// The response lists only the entries that exist, in no promised order.
	let account: AccountView | null = null
	let line: TrustlineView | null = null
	for (const entry of res.entries) {
		const kind = entry.val.switch().name
		if (kind === "account") account = accountViewOf(entry.val.account())
		else if (kind === "trustline") line = trustlineViewOf(entry.val.trustLine())
	}
	return trustlineStatus(account, line)
}

/**
 * Fee offered for the change-trust transaction, in stroops: ten times the
 * network minimum, so mild congestion does not strand it. Only the going
 * rate is actually charged.
 */
const CHANGE_TRUST_FEE = "1000"

/** The unsigned transaction that opens a trustline to `asset`, as XDR. */
export async function buildAddTrustlineXdr(
	server: rpc.Server,
	asset: Asset,
	address: string,
	networkPassphrase: string,
): Promise<string> {
	const account = await server.getAccount(address)
	return new TransactionBuilder(account, {
		fee: CHANGE_TRUST_FEE,
		networkPassphrase,
	})
		// No limit given = the maximum, which is what every wallet's own
		// "add asset" does. A lower limit would only create a second way
		// for a payout to bounce.
		.addOperation(Operation.changeTrust({ asset }))
		.setTimeout(180)
		.build()
		.toXDR()
}

/**
 * Submit a signed classic transaction and wait for it to land.
 * Resolves with the transaction hash; throws with a readable reason
 * otherwise.
 */
export async function submitSignedXdr(
	server: rpc.Server,
	signedXdr: string,
	networkPassphrase: string,
): Promise<string> {
	const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase)
	const sent = await server.sendTransaction(tx)
	if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
		const code = sent.errorResult?.result().switch().name
		throw new Error(
			code === "txInsufficientBalance"
				? "Not enough XLM in this wallet to cover the network reserve and fee."
				: `The network refused the transaction (${code ?? sent.status}).`,
		)
	}
	const done = await server.pollTransaction(sent.hash, {
		attempts: 30,
		sleepStrategy: () => 1000,
	})
	if (done.status === "SUCCESS") return sent.hash
	if (done.status === "FAILED") {
		throw new Error("The transaction failed on the network.")
	}
	throw new Error(
		"The network timed out — the transaction may not have gone through. Check your wallet before retrying.",
	)
}
