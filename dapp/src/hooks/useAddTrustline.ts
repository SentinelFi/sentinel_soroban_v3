import { USDC_CLASSIC_ASSET } from "../contracts/asset"
import { networkPassphrase } from "../contracts/util"
import { useCopy } from "../copy"
import { buildAddTrustlineXdr, submitSignedXdr } from "../lib/trustlineChain"
import { trustlineRpc } from "./useTrustline"
import { stagedSigner, useTxFlow } from "./useTxFlow"
import { useWallet } from "./useWallet"

/**
 * The one-click fix for a missing USDC trustline: build the change-trust
 * transaction, have the wallet sign it, submit it, and refresh everything
 * keyed under `["usdc"]` (the trustline status and the balance chip).
 *
 * A classic transaction rather than a contract call, so it does not go
 * through a generated contract client — but it runs through the same
 * useTxFlow state machine as every other signing flow, so the button
 * states, toasts and the wrong-network guard behave identically.
 */
export function useAddTrustline() {
	const { address, signTransaction, updateBalances } = useWallet()
	const t = useCopy()
	const flow = useTxFlow({
		invalidateKeys: [["usdc"]],
		errorFallback: t.trustline.addFailed,
		notifyError: true,
	})

	const add = () => {
		const asset = USDC_CLASSIC_ASSET
		if (!asset || !address) return
		void flow.run(async (step) => {
			step("verifying")
			const server = trustlineRpc()
			const unsigned = await buildAddTrustlineXdr(
				server,
				asset,
				address,
				networkPassphrase,
			)
			const { signedTxXdr } = await stagedSigner(step, signTransaction)(
				unsigned,
				{ networkPassphrase, address },
			)
			const txHash = await submitSignedXdr(server, signedTxXdr, networkPassphrase)
			void updateBalances()
			return { message: t.trustline.added, txHash }
		})
	}

	return { flow, add }
}
