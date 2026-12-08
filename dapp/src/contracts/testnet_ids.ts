/**
 * Contract addresses of the 2026-07-29 TESTNET deployment (mirrors
 * deployments/testnet.json). The 07-11 and 07-18 sets are abandoned.
 *
 * Plain constants with no `import.meta` so `vite.config.ts` can read them
 * too: non-PUBLIC builds fall back to these (see ./ids.ts), and the build
 * check rejects a PUBLIC build that names any of them.
 */
export const TESTNET_CONTRACT_IDS = {
	controller: "CBDJIPZOC7KH3ICK57MAUZMUXBQ5XF56WJLRP2OY6FF5V2HOFDOFXVY3",
	governanceModule: "CATUCJILWACDDEAIFXRL6HXSYDZ7TLOXHMUBKBG4URDOUJHEO7QAJ6NE",
	oracleAggregator: "CDMKBMNJ2YZTARAM4ZUU7HZJZA7UUYJU76ZOAN2SCR3WJYZSSHXV7ESW",
	riskVault: "CCJLBWEOPNUHIUNOGZMUDQ6EGO563SA3WSEX2NENEDCTJDZOKN3LLDKF",
	mockUsdc: "CDYZY5QA77SCNRKS7AOSVLCRKGI7TKYCWNAIHMOAKTZ5FLS3SR5MAE5Z",
	flightPoolManager: "CAA7DVZKQEA7JENAMI7DEKPGAWJQMPY6MKDED2DG2ZCK2G535X5V2PI7",
} as const
