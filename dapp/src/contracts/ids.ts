/**
 * The single edit point for contract addresses. A redeploy (see the
 * vault-redeploy runbook) means updating ./testnet_ids.ts — or, without a
 * code change, setting the matching PUBLIC_*_ID env vars at build time.
 *
 * Off mainnet, an unset variable falls back to the testnet deployment.
 * On a PUBLIC (mainnet) build there is NO fallback: every address must be
 * set, and a missing one throws at load. A mainnet page quietly reading
 * testnet addresses would show a dead market and send wallets to contracts
 * that do not exist on that network — a blank page with the reason in the
 * console is the better failure. `vite.config.ts` enforces the same rule at
 * build time, so this should never be reached in a shipped bundle.
 */
import { TESTNET_CONTRACT_IDS } from "./testnet_ids"

const env = import.meta.env
const isPublicNetwork = env.PUBLIC_STELLAR_NETWORK === "PUBLIC"

function contractId(
	envVar: string,
	key: keyof typeof TESTNET_CONTRACT_IDS,
): string {
	const fromEnv = env[envVar] as string | undefined
	if (fromEnv) return fromEnv
	if (isPublicNetwork) {
		throw new Error(
			`${envVar} is not set — a PUBLIC (mainnet) build has no default contract addresses`,
		)
	}
	return TESTNET_CONTRACT_IDS[key]
}

export const CONTRACT_IDS = {
	controller: contractId("PUBLIC_CONTROLLER_ID", "controller"),
	governanceModule: contractId("PUBLIC_GOVERNANCE_ID", "governanceModule"),
	oracleAggregator: contractId("PUBLIC_ORACLE_AGGREGATOR_ID", "oracleAggregator"),
	riskVault: contractId("PUBLIC_RISK_VAULT_ID", "riskVault"),
	mockUsdc: contractId("PUBLIC_MOCK_USDC_ID", "mockUsdc"),
	flightPoolManager: contractId("PUBLIC_FLIGHT_POOL_MANAGER_ID", "flightPoolManager"),
} as const
