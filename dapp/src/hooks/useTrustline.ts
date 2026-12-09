import { useQuery } from "@tanstack/react-query"
import { rpc } from "@stellar/stellar-sdk"
import { USDC_CLASSIC_ASSET } from "../contracts/asset"
import { allowHttpRpc, rpcUrl } from "../contracts/util"
import type { TrustlineStatus } from "../lib/trustline"
import { isClassicAccount, readTrustlineStatus } from "../lib/trustlineChain"

const NOT_REQUIRED: TrustlineStatus = { kind: "not-required" }

let server: rpc.Server | undefined
/** One RPC client for trustline reads and the add-trustline transaction. */
export function trustlineRpc(): rpc.Server {
	server ??= new rpc.Server(rpcUrl, { allowHttp: allowHttpRpc })
	return server
}

/**
 * Whether the connected wallet can hold the settlement asset.
 *
 * `status` is:
 *   - `{ kind: "not-required" }` straight away, with no network call, when
 *     the asset is a contract-only token (testnet) or the address is a
 *     contract;
 *   - `undefined` while loading, with no wallet, or when the read failed.
 *     Callers treat undefined as "do not block" (see `trustlineBlock`):
 *     the chain stays the final judge;
 *   - otherwise the wallet's real standing, re-read every 30s and after
 *     any transaction that invalidates the `["usdc"]` query keys.
 */
export function useTrustline(address: string | undefined): {
	status: TrustlineStatus | undefined
} {
	const asset = USDC_CLASSIC_ASSET
	const needed = asset !== null && !!address && isClassicAccount(address)
	const { data } = useQuery({
		queryKey: ["usdc", "trustline", address],
		queryFn: () => {
			if (!asset || !address) return NOT_REQUIRED
			return readTrustlineStatus(trustlineRpc(), asset, address)
		},
		enabled: needed,
		refetchInterval: 30_000,
		retry: 1,
	})
	if (!address) return { status: undefined }
	return { status: needed ? data : NOT_REQUIRED }
}
