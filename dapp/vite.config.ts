import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { createLogger, defineConfig, loadEnv, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import wasm from "vite-plugin-wasm"
import { Asset } from "@stellar/stellar-sdk"
import { execSync } from "node:child_process"
import pkg from "./package.json"
import { frontendBuildProblems } from "./api/_lib/network_rules"
import { TESTNET_CONTRACT_IDS } from "./src/contracts/testnet_ids"

/**
 * The commit this bundle was built from — surfaced on the Information page
 * so anyone can tell what production is actually running.
 *
 * Three sources, in order, because no single one covers every build:
 *   1. VERCEL_GIT_COMMIT_SHA — set only on Vercel's OWN git-triggered
 *      builds. Note `||`, not `??`: a CLI deploy without a git integration
 *      sets this to the EMPTY STRING, which `??` happily passes through —
 *      that is why production shipped a blank SHA and a dead
 *      `github.com/.../commit/` link.
 *   2. COMMIT_SHA — what our deploy workflow injects, since a `vercel --prod`
 *      build has no git context of its own.
 *   3. `git rev-parse` — local builds, so `npm run build` is self-describing.
 * Falling all the way through means no git and no env: report "unknown"
 * rather than a plausible-looking lie.
 */
function resolveCommitSha(): string {
	const fromEnv = process.env.VERCEL_GIT_COMMIT_SHA || process.env.COMMIT_SHA
	if (fromEnv) return fromEnv
	try {
		return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim()
	} catch {
		return "unknown"
	}
}

// The SPA polls /api on intervals, so while `npm run dev:api` is down every
// tick logs a full proxy-error stack. Collapse them to one line per 10s.
const logger = createLogger()
const logError = logger.error.bind(logger)
let nextProxyErrorAt = 0
logger.error = (msg, options) => {
	if (!msg.includes("http proxy error")) return logError(msg, options)
	if (Date.now() < nextProxyErrorAt) return
	nextProxyErrorAt = Date.now() + 10_000
	// eslint-disable-next-line no-control-regex
	const firstLine = msg.replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0]
	logError(`${firstLine} — is \`npm run dev:api\` running? (repeats muted for 10s)`, {
		timestamp: true,
	})
}

/**
 * Refuse to build (or serve) a bundle whose network settings do not add up.
 *
 * `PUBLIC_STELLAR_NETWORK` is a correctness variable, not a label: it hides
 * the +MINT faucet, picks the explorer, and drives the wallet-mismatch
 * banner — while the addresses and RPC the bundle actually uses come from
 * OTHER variables, each of which used to fall back silently. So a build
 * that declares a network must be complete and self-consistent for it:
 * passphrase and RPC present and matching, and on PUBLIC every contract
 * address set, none of them a testnet one, and the settlement asset's
 * issuer named and matching its contract address.
 * Rules: api/_lib/network_rules.ts.
 *
 * An undeclared network stays allowed for local work (the app's LOCAL
 * defaults) but not for a hosted build, where it would ship a site pointed
 * at localhost.
 */
function assertNetworkConfig(): Plugin {
	return {
		name: "assert-network-config",
		config(userConfig, { mode }) {
			const root = userConfig.root ?? process.cwd()
			// loadEnv merges the .env files with process.env, process.env winning —
			// the same view of PUBLIC_* the bundle is about to be built from.
			const env = loadEnv(mode, userConfig.envDir || root, "PUBLIC_")
			const problems = frontendBuildProblems(env, {
				deployed: Boolean(process.env.VERCEL),
				testnetContractIds: Object.values(TESTNET_CONTRACT_IDS),
				sacIdOf: (code, issuer, passphrase) =>
					new Asset(code, issuer).contractId(passphrase),
			})
			if (problems.length > 0) {
				throw new Error(
					["Network config is invalid — refusing to build:", ...problems.map((p) => `  - ${p}`)].join("\n"),
				)
			}
		},
	}
}

// https://vite.dev/config/
export default defineConfig({
	customLogger: logger,
	plugins: [
		assertNetworkConfig(),
		tailwindcss(),
		react(),
		nodePolyfills({
			include: ["buffer"],
			globals: {
				Buffer: true,
			},
		}),
		wasm(),
	],
	build: {
		target: "esnext",
	},
	resolve: {
		// The generated binding packages each declare their own stellar-sdk
		// dependency — if their version ever drifts from the root's, npm
		// nests per-package copies and the bundle ships the SDK N times.
		// Dedupe pins every import to the single root copy.
		dedupe: ["@stellar/stellar-sdk", "@stellar/stellar-base"],
	},
	define: {
		global: "window",
		// Release identity, shown on the Information page: semver from
		// package.json (bump minor per release) + the exact commit the
		// deploy was built from.
		__APP_VERSION__: JSON.stringify(pkg.version),
		__COMMIT_SHA__: JSON.stringify(resolveCommitSha()),
	},
	envPrefix: "PUBLIC_",
	server: {
		port: 5175,
		strictPort: true,
		proxy: {
			// api/**/*.ts only run under Vercel's function runtime — vite dev
			// serves the SPA, `npm run dev:api` (scripts/dev_api.ts) serves /api.
			// E2E_PROXY_TARGET points a local UI at a deployed backend (the
			// soak harness drives the real UI against the real Vercel API);
			// changeOrigin is required there — Vercel routes by Host header.
			"/api": process.env.E2E_PROXY_TARGET
				? {
						target: process.env.E2E_PROXY_TARGET,
						changeOrigin: true,
					}
				: "http://localhost:3000",
		},
	},
})
