import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import {
	formatUsdc,
	parseUsdc,
	riskVaultClient,
	useClaimableBalance,
	useConvertToAssets,
	useDepositQueue,
	useFreeCapital,
	useLockedCapital,
	useProtocolStats,
	useTotalAssets,
	useUsdcBalance,
	useVaultBalance,
	useWithdrawalQueue,
} from "../hooks/useContracts"
import { useWallet } from "../hooks/useWallet"
import { stagedSigner, useTxFlow } from "../hooks/useTxFlow"
import { useTrustline } from "../hooks/useTrustline"
import { trustlineBlock } from "../lib/trustline"
import { TrustlinePointer } from "../components/TrustlineNotice"
import { connectWallet } from "../util/wallet"
import { txHashOf } from "../lib/utils"
import { humanizeTxError } from "../lib/errors"
import { unitsToInput } from "../lib/format"
import { useNotification } from "../hooks/useNotification"
import { PixelArt } from "../components/PixelArt"
import { SeriousIcon } from "../components/SeriousIcon"
import { HowItWorksBubble, InfoBubble } from "../components/InfoBubble"
import { TransactionButton } from "../components/TransactionButton"
import { TxProgress } from "../components/TxProgress"
import { SharePriceChart } from "../components/SharePriceChart"
import { useHeadlineSharePrice, useSharePriceSeries } from "../data"
import { useTheme } from "../providers/ThemeProvider"
import { useCopy } from "../copy"
import { BRIDGE_URL } from "../config/links"
import { AlertTriangle } from "lucide-react"

/** Vault writes touch balances and both queues. */
const VAULT_INVALIDATE = [["vault"], ["usdc"]]

/** Mirrors risk_vault's on-chain LP_PRICING_DELAY_SECS (6h, in
 *  contracts/risk_vault/src/constants.rs — no getter exposes it). Both
 *  queues process entries only after this delay, at the share price
 *  current at processing time. */
const LP_PRICING_DELAY_SECS = 6n * 3600n

/** "5h 42m" remaining until a queue entry's delay elapses. */
function fmtRemaining(secs: number): string {
	const h = Math.floor(secs / 3600)
	const m = Math.max(1, Math.ceil((secs % 3600) / 60))
	return h > 0 ? `${h}h ${m}m` : `${m}m`
}

/** Window the headline APR stat annualizes over, independent of the chart. */
const HEADLINE_WINDOW_DAYS = 90

interface Realized {
	anomaly: false
	days: number
	periodPct: number
	aprPct: number
	apyPct: number
}

/**
 * Annualize a share-price series, both ways.
 *
 * APR is the SIMPLE annualization (`move × 365/days`); APY compounds the
 * same move (`(1+move)^(365/days) − 1`). They diverge violently on short
 * windows — this vault's +0.836% over 2 days is 152% APR but 357% APY — so
 * the two are always computed from one series here rather than at call
 * sites, and the UI labels which one it is showing.
 *
 * NAV moves slowly (premium drift up, bounded payout drops), so a daily
 * ratio outside [0.5, 2] means a corrupt sample — report the anomaly
 * instead of annualizing garbage into a headline number.
 */
function realizedFrom(
	series: { points: Array<{ day: number; price: number }> } | undefined,
): Realized | { anomaly: true } | null {
	const points = (series?.points ?? []).filter((p) => p.price > 0)
	if (points.length < 2) return null
	const first = points[0]!
	const last = points[points.length - 1]!
	const days = last.day - first.day
	if (days <= 0 || first.price <= 0) return null
	const ratio = last.price / first.price
	if (Math.pow(ratio, 1 / days) < 0.5 || Math.pow(ratio, 1 / days) > 2) {
		return { anomaly: true as const }
	}
	return {
		anomaly: false as const,
		// Sample days are fractional (snapshot timestamps); the copy prints
		// this straight, so keep it to one decimal — "2.9583316782409383d"
		// is not a duration anyone reads. The annualization below still
		// uses the exact span.
		days: Math.round(days * 10) / 10,
		periodPct: (ratio - 1) * 100,
		aprPct: (ratio - 1) * (365 / days) * 100,
		apyPct: (Math.pow(ratio, 365 / days) - 1) * 100,
	}
}

/** Asset value of a queued share amount, with the share count on hover. */
function QueueWorth({ shares }: { shares: bigint }) {
	const { data: worth } = useConvertToAssets(shares)
	return (
		<span title={`${formatUsdc(shares)} shares`}>
			{worth !== undefined ? `${formatUsdc(worth)} USDC` : "…"}
		</span>
	)
}

/**
 * One chip in the cash-out line: queue position + what the entry is WORTH.
 *
 * The queue stores shares, and shares are ~1000× denser than assets, so
 * rendering `formatUsdc(entry.shares)` next to the word CASH-OUT printed
 * "2,000,000.00" for a request worth ~2,018 USDC. Convert through the vault's
 * own convert_to_assets so the number matches what the entry will actually
 * pay; the raw share count moves to the tooltip. Queries are keyed by share
 * amount, so identical entries share one read.
 */
function QueueChip({
	shares,
	position,
	mine,
	mineLabel,
}: {
	shares: bigint
	position: number
	mine: boolean
	mineLabel: string
}) {
	const { data: worth } = useConvertToAssets(shares)
	return (
		<div
			role="listitem"
			data-testid="house-queue-row"
			data-shares={shares.toString()}
			className={`w3-queue-chip${mine ? " is-mine" : ""}`}
			title={`${formatUsdc(shares)} shares${mine ? ` · ${mineLabel}` : ""}`}
		>
			<span className="w3-queue-pos">
				{mine ? `#${position} · ${mineLabel}` : `#${position}`}
			</span>
			<span className="w3-queue-shares">
				{worth !== undefined ? `${formatUsdc(worth)} USDC` : "…"}
			</span>
		</div>
	)
}

function StatTile({
	label,
	value,
	valueTestId,
	info,
	valueTitle,
}: {
	label: string
	value: string
	/** Inert automation hook stamped on the value element. */
	valueTestId?: string
	/** Optional explainer rendered as a "?" bubble beside the label. */
	info?: React.ReactNode
	/** Native tooltip on the value — a secondary figure, shown on hover. */
	valueTitle?: string
}) {
	return (
		<div className="panel flex flex-col p-4">
			<p className="label-px flex items-center gap-2 text-sky">
				{label}
				{info && <InfoBubble>{info}</InfoBubble>}
			</p>
			<p
				data-testid={valueTestId}
				title={valueTitle}
				className="board-figure mt-2 text-[26px]"
			>
				{value}
			</p>
		</div>
	)
}

export default function House() {
	const { address, signTransaction, networkMismatch } = useWallet()
	const queryClient = useQueryClient()
	const { addNotification } = useNotification()
	const t = useCopy()
	const { theme } = useTheme()
	const serious = theme === "serious"
	const connected = Boolean(address)

	const [depositAmount, setDepositAmount] = useState("")
	const [withdrawAmount, setWithdrawAmount] = useState("")
	const [cancelingId, setCancelingId] = useState<bigint | null>(null)
	const [cancelingDepositId, setCancelingDepositId] = useState<bigint | null>(
		null,
	)
	// One flow instance per write, so a failed deposit never bleeds into
	// the withdraw/collect steppers (and vice versa). Errors also raise
	// a sticky toast — the inline stepper self-resets after 4s.
	const flowOpts = {
		invalidateKeys: VAULT_INVALIDATE,
		notifyError: true,
		resetDelayMs: 3000,
		errorResetDelayMs: 4000,
	}
	// Deposits pay USDC out of the wallet and collects pay it in; a
	// withdrawal request only moves vault shares, so it needs no USDC.
	const usdcFlowOpts = { ...flowOpts, needsUsdc: true }
	const depositFlow = useTxFlow(usdcFlowOpts)
	const requestFlow = useTxFlow(flowOpts)
	const collectFlow = useTxFlow(usdcFlowOpts)
	// Real USDC only — see hooks/useTrustline.ts.
	const { status: trustline } = useTrustline(address)
	const usdcBlocked = trustlineBlock(trustline) !== null
	const [cancelDepositError, setCancelDepositError] = useState<string | null>(
		null,
	)
	const [cancelWithdrawError, setCancelWithdrawError] = useState<
		string | null
	>(null)

	// ─── reads ───
	const { data: totalAssets, isError: totalAssetsError } = useTotalAssets()
	const { data: locked, isError: lockedError } = useLockedCapital()
	const { data: free, isError: freeError } = useFreeCapital()
	const { data: protocolStats } = useProtocolStats()
	const { data: usdcBalance } = useUsdcBalance(address)
	const { data: shares } = useVaultBalance(address)
	const { data: positionAssets } = useConvertToAssets(shares)
	const { data: withdrawalQueue } = useWithdrawalQueue()
	const { data: depositQueue } = useDepositQueue()
	const { data: claimable } = useClaimableBalance(address)
	// "…" means loading; a failed read shows "—" plus one shared note —
	// numbers that silently never resolve read as broken trust.
	const statsUnavailable = totalAssetsError || lockedError || freeError

	// Minute-ish clock driving the queue countdowns below.
	const [nowSecs, setNowSecs] = useState(() => Math.floor(Date.now() / 1000))
	useEffect(() => {
		const id = setInterval(
			() => setNowSecs(Math.floor(Date.now() / 1000)),
			30_000,
		)
		return () => clearInterval(id)
	}, [])

	/** "UNLOCKS IN ~5h 42m" while the 6h delay runs, then "READY". */
	function queueEtaLabel(requestedAt: bigint): string {
		const eligibleAt = Number(requestedAt + LP_PRICING_DELAY_SECS)
		const remaining = eligibleAt - nowSecs
		return remaining > 0
			? t.house.queueEta(fmtRemaining(remaining))
			: t.house.queueReady
	}

	// trend series — real vault history once the mirror has samples,
	// labelled illustrative fallback until then
	// 3 / 7 / 30-day windows over ONE fetched series: the range buttons
	// slice what is already loaded, so switching never waits on the backend.
	const [sharePriceDays, setSharePriceDays] = useState(3)
	const {
		data: sharePrice,
		status: sharePriceStatus,
		retry: retrySharePrice,
	} = useSharePriceSeries(sharePriceDays)

	// Realized yield from share-price drift across the visible window.
	const realizedYield = useMemo(() => realizedFrom(sharePrice), [sharePrice])

	// The headline stat reads a FIXED 90-day window, deliberately decoupled
	// from the chart's 3/7/30 selector. A short window annualizes a single
	// settlement into a headline: the same vault printed +357% APY, then a
	// dash, then −55% APY inside four days while its share price moved a
	// total of +1.0%. 90 days is long enough that one payout cannot dominate.
	//
	// Sourced from the vault_history mirror (one http call), NOT the chart's
	// on-chain snapshot reads: those carry a 30-day TTL, so RPC cannot serve
	// a 90-day window at any price.
	const headlineSeries = useHeadlineSharePrice(HEADLINE_WINDOW_DAYS)
	const headline = useMemo(
		() => realizedFrom({ points: headlineSeries.points }),
		[headlineSeries.points],
	)

	// APR leads (simple annualization — the honest "what did it earn"
	// number); APY rides along on hover for anyone who wants the compounded
	// figure. "…" = series still loading, "—" = not measurable.
	const aprStat = headlineSeries.loading
		? "…"
		: headline === null || headline.anomaly
			? "—"
			: `${headline.aprPct >= 0 ? "+" : ""}${headline.aprPct.toFixed(1)}%`
	const aprHoverTitle =
		headline && !headline.anomaly
			? t.house.aprHover(
					`${headline.apyPct >= 0 ? "+" : ""}${headline.apyPct.toFixed(1)}`,
					Math.max(1, Math.round(headline.days)),
				)
			: undefined

	const depositAssets = parseUsdc(depositAmount)
	const withdrawShares = parseUsdc(withdrawAmount)
	const insufficientShares = shares !== undefined && withdrawShares > shares
	const insufficientBalance =
		usdcBalance !== undefined && depositAssets > usdcBalance
	// Live USDC preview for the shares-denominated withdraw input.
	const { data: withdrawPreview } = useConvertToAssets(
		withdrawShares > 0n && !insufficientShares ? withdrawShares : undefined,
	)

	const withdrawalQueueRows = withdrawalQueue ?? []
	const hasQueue = withdrawalQueueRows.length > 0
	const myQueueEntries = address
		? withdrawalQueueRows.filter((entry) => entry.owner === address)
		: []
	const myDepositEntries =
		depositQueue && address
			? depositQueue.filter((entry) => entry.owner === address)
			: []
	const hasClaimable = claimable !== undefined && claimable > 0n

	// Vault-utilization warning: a redeem would exceed available free capital
	// when capital is locked into policies and free capital can't cover them.
	// Inform (not block): a request would queue until capital frees up.
	const fullyUtilized =
		free !== undefined &&
		locked !== undefined &&
		locked > 0n &&
		free <= 0n

	function invalidate() {
		void queryClient.invalidateQueries({ queryKey: ["vault"] })
		void queryClient.invalidateQueries({ queryKey: ["usdc"] })
	}

	// ─── writes ───
	function handleDeposit() {
		if (!address || depositAssets <= 0n || insufficientBalance || usdcBlocked)
			return
		void depositFlow.run(async (step) => {
			step("verifying")
			// Two-phase LP entry: escrow assets now; the queue-maintenance
			// cron mints shares at the post-delay share price.
			const tx = await riskVaultClient.request_deposit({
				caller: address,
				assets: depositAssets,
			})
			const sent = await tx.signAndSend({
				signTransaction: stagedSigner(step, signTransaction),
			})
			setDepositAmount("")
			return { message: t.notify.depositQueued, txHash: txHashOf(sent) }
		})
	}

	async function handleCancelDeposit(requestId: bigint, assets: bigint) {
		if (!address || cancelingDepositId !== null) return
		// Cancelling refunds the escrowed USDC to the wallet.
		const block = trustlineBlock(trustline, assets)
		if (block) {
			setCancelDepositError(t.trustline.blocked(block, formatUsdc(assets)))
			return
		}
		setCancelingDepositId(requestId)
		setCancelDepositError(null)
		try {
			const tx = await riskVaultClient.cancel_deposit({
				caller: address,
				request_id: requestId,
			})
			await tx.signAndSend({ signTransaction })
			addNotification(t.notify.depositCancelled, "secondary")
			invalidate()
		} catch (err) {
			console.error("Cancel deposit failed:", err)
			setCancelDepositError(humanizeTxError(err))
		} finally {
			setCancelingDepositId(null)
		}
	}

	function handleRequestWithdrawal() {
		if (!address || withdrawShares <= 0n) return
		void requestFlow.run(async (step) => {
			step("verifying")
			const tx = await riskVaultClient.request_withdrawal({
				caller: address,
				shares: withdrawShares,
			})
			const sent = await tx.signAndSend({
				signTransaction: stagedSigner(step, signTransaction),
			})
			setWithdrawAmount("")
			return { message: t.notify.withdrawQueued, txHash: txHashOf(sent) }
		})
	}

	async function handleCancel(requestId: bigint) {
		if (!address || cancelingId !== null) return
		setCancelingId(requestId)
		setCancelWithdrawError(null)
		try {
			const tx = await riskVaultClient.cancel_withdrawal({
				caller: address,
				request_id: requestId,
			})
			await tx.signAndSend({ signTransaction })
			addNotification(t.notify.withdrawCancelled, "secondary")
			invalidate()
		} catch (err) {
			console.error("Cancel withdrawal failed:", err)
			setCancelWithdrawError(humanizeTxError(err))
		} finally {
			setCancelingId(null)
		}
	}

	function handleCollect() {
		if (!address) return
		void collectFlow.run(async (step) => {
			step("verifying")
			const tx = await riskVaultClient.collect({ caller: address })
			const sent = await tx.signAndSend({
				signTransaction: stagedSigner(step, signTransaction),
			})
			return { message: t.notify.collected, txHash: txHashOf(sent) }
		}, { receives: claimable })
	}

	return (
		<div
			data-tour="house"
			className="mx-auto max-w-5xl space-y-8 px-4 py-8"
		>
			{/* hero */}
			<section
				className={
					serious
						? "hero-serious relative py-6"
						: "grid items-center gap-6 md:grid-cols-[1fr_260px]"
				}
			>
				<div>
					<h1 className="h-display flex items-center gap-3 text-[22px] leading-[1.35] sm:text-[28px]">
						{serious ? (
							<span className="hero-serious-title text-[40px] font-bold tracking-[-0.02em] sm:text-[52px]">
								<span className="hero-grad">
									{t.house.heroLine1}
								</span>{" "}
								{t.house.heroLine2}
							</span>
						) : (
							t.house.heroLine1
						)}{" "}
						<HowItWorksBubble />
					</h1>
					{!serious && (
						<p className="mt-2 font-display text-meta leading-[1.35] text-win sm:text-body">
							{t.house.heroLine2}
						</p>
					)}
					<p className="mt-4 max-w-lg font-body text-body leading-relaxed text-dim sm:text-[16px]">
						{t.house.sub}
					</p>
				</div>
				{!serious && (
					<PixelArt name="vault-house" className="h-36 w-full" />
				)}
			</section>

			{/* underwriter calculator — run the numbers before you deposit */}
			<Link
				to="/calculator"
				className="calc-cta group flex flex-wrap items-center justify-between gap-3 border-2 border-gold bg-surface px-5 py-4 shadow-[0_4px_0_0_#07102a] hover:bg-raised"
			>
				<span className="h-display text-meta sm:text-body">
					{t.house.calcCtaHead}
				</span>
				<span className="font-display text-[10px] text-gold">
					{t.house.calcCtaTail}
				</span>
			</Link>

			{/* pool stats */}
			<section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
				<StatTile
					label={t.house.statTvl}
					value={
						totalAssetsError
							? "—"
							: totalAssets !== undefined
								? formatUsdc(totalAssets)
								: "…"
					}
					valueTestId="house-tvl"
				/>
				<StatTile
					label={t.house.statBacking}
					value={
						lockedError
							? "—"
							: locked !== undefined
								? formatUsdc(locked)
								: "…"
					}
					valueTestId="house-locked"
				/>
				<StatTile
					label={t.house.statFree}
					value={
						freeError ? "—" : free !== undefined ? formatUsdc(free) : "…"
					}
					valueTestId="house-free"
				/>
				<StatTile
					label={t.house.statApr}
					value={aprStat}
					valueTestId="house-apr"
					valueTitle={aprHoverTitle}
					info={t.house.aprInfo}
				/>
			</section>
			{statsUnavailable && (
				<p role="status" className="font-body text-meta text-gold">
					{t.house.statsUnavailable}
				</p>
			)}

			{/* share-price history — real snapshots where available, else
			    a labelled illustrative series.
			    The card and its range buttons are ALWAYS mounted: the body
			    alone changes between loading / chart / unavailable. Tying the
			    whole card to "has data" made it vanish — buttons included —
			    whenever the history was slow, with nothing left to say why. */}
			<section className="w3-chart-card" data-testid="share-price-card">
				<div className="mb-3 flex items-center justify-between gap-3">
					<div>
						<p className="label-px text-sky">
							{t.house.sharePriceTitle}
						</p>
						<p className="mt-1 font-body text-fine text-mute">
							{t.house.sharePriceSub(sharePriceDays)}
						</p>
					</div>
					<div className="flex items-center gap-2">
						{sharePrice?.illustrative && (
							<span className="w3-illustrative">
								{t.house.illustrative}
							</span>
						)}
						<div role="group" aria-label="Share price window" className="flex gap-1">
							{[3, 7, 30].map((d) => (
								<button
									key={d}
									type="button"
									aria-pressed={sharePriceDays === d}
									onClick={() => setSharePriceDays(d)}
									className={`btn-px btn-sm ${sharePriceDays === d ? "btn-gold" : "btn-ghost"}`}
								>
									{d}D
								</button>
							))}
						</div>
					</div>
				</div>
				{sharePrice ? (
					<>
						{realizedYield && (
							<p
								className={`mb-2 font-body text-fine ${
									realizedYield.anomaly
										? "text-gold"
										: realizedYield.aprPct >= 0
											? "text-win"
											: "text-loss"
								}`}
							>
								{realizedYield.anomaly
									? ""
									: t.house.realizedYield(
											`${realizedYield.periodPct >= 0 ? "+" : ""}${realizedYield.periodPct.toFixed(3)}`,
											realizedYield.days,
											`${realizedYield.aprPct >= 0 ? "+" : ""}${realizedYield.aprPct.toFixed(1)}`,
											`${realizedYield.apyPct >= 0 ? "+" : ""}${realizedYield.apyPct.toFixed(1)}`
										)}
							</p>
						)}
						{/* chart renders identically in both themes (no CRT overlay) */}
						<SharePriceChart points={sharePrice.points} />
					</>
				) : sharePriceStatus === "loading" ? (
					// same 320×96 box the chart occupies, so nothing below
					// jumps when the series lands
					<div
						role="status"
						data-testid="share-price-loading"
						className="skeleton flex items-center justify-center"
						style={{ aspectRatio: "320 / 96" }}
					>
						<span className="font-body text-fine text-mute">
							{t.house.sharePriceLoading}
						</span>
					</div>
				) : (
					<div
						role="status"
						data-testid="share-price-unavailable"
						className="flex flex-col items-center justify-center gap-3 px-4 text-center"
						style={{ aspectRatio: "320 / 96" }}
					>
						<p className="max-w-md font-body text-meta text-gold">
							{t.house.sharePriceUnavailable}
						</p>
						<button
							type="button"
							className="btn-px btn-sm btn-ghost"
							onClick={retrySharePrice}
						>
							{t.policies.retry}
						</button>
					</div>
				)}
			</section>

			<div className="grid gap-6 lg:grid-cols-2">
				{/* deposit */}
				<section className="panel p-5">
					<h2 className="h-section mb-4 flex items-center gap-2">
						{serious ? (
							<SeriousIcon
								name="coin"
								className="h-5 w-5 text-gold"
							/>
						) : (
							<PixelArt name="coin-usdc" icon className="h-6 w-6" />
						)}{" "}
						{t.house.deposit}
					</h2>
					<label className="block">
						<span className="label-px mb-1 block">
							{t.house.depositAmount}
						</span>
						<div className="flex gap-2">
							<input
								type="number"
								name="deposit-amount"
								data-testid="house-amount"
								data-amount-for="deposit"
								min="0"
								placeholder="0.00"
								className="field-px"
								value={depositAmount}
								onChange={(e) => setDepositAmount(e.target.value)}
							/>
							<button
								type="button"
								className="btn-px btn-ghost btn-sm"
								disabled={!usdcBalance || usdcBalance <= 0n}
								onClick={() =>
									usdcBalance !== undefined &&
									setDepositAmount(unitsToInput(usdcBalance))
								}
							>
								{t.house.maxBtn}
							</button>
						</div>
					</label>
					{insufficientBalance && (
						<p className="mt-2 font-body text-meta text-loss">
							{t.house.insufficientBalance}
						</p>
					)}
					<p className="mt-2 font-body text-meta text-mute">
						{t.house.walletBalance}{" "}
						<span className="text-dim">
							{usdcBalance != null ? formatUsdc(usdcBalance) : "…"} USDC
						</span>{" "}
						{t.house.walletHint}{" "}
						<span aria-hidden="true" className="text-mute/50">
							·
						</span>{" "}
						<a
							href={BRIDGE_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="footer-link"
						>
							{t.house.bridgeLink}
						</a>
					</p>
					<TransactionButton
						state={depositFlow.state}
						onClick={() =>
							void (connected ? handleDeposit() : connectWallet())
						}
						disabled={
							connected &&
							(depositAssets <= 0n ||
								insufficientBalance ||
								usdcBlocked ||
								networkMismatch)
						}
						className="btn-win mt-4 w-full"
						data-testid="house-deposit"
					>
						{connected ? t.house.depositCta : t.house.connectWallet}
					</TransactionButton>
					<TxProgress state={depositFlow.state} steps={["verifying", "awaiting", "confirming"]} error={depositFlow.error} errorTestId="house-deposit-error" />
					<TrustlinePointer className="mt-2" />
					<p className="mt-2 font-body text-meta text-mute">
						{t.house.depositQueueHint}
					</p>

					{/* my escrowed deposits, cancellable until processed */}
					{myDepositEntries.length > 0 && (
						<div className="mt-3 space-y-2">
							{myDepositEntries.map((entry) => (
								<div
									key={entry.request_id.toString()}
									className="box-soft flex items-center justify-between border-2 border-line bg-inset px-3 py-2"
								>
									<span className="flex flex-col">
										<span className="font-board text-[18px] text-ink">
											{t.house.depositQueued(
												formatUsdc(entry.assets),
											)}
										</span>
										<span className="label-px text-gold">
											{queueEtaLabel(entry.requested_at)}
										</span>
									</span>
									<button
										type="button"
										data-testid="house-cancel-deposit"
										onClick={() =>
											void handleCancelDeposit(
												entry.request_id,
												entry.assets,
											)
										}
										disabled={
											cancelingDepositId !== null ||
											networkMismatch ||
											trustlineBlock(trustline, entry.assets) !==
												null
										}
										className="btn-px btn-ghost btn-sm text-loss"
									>
										{cancelingDepositId === entry.request_id
											? "…"
											: t.house.cancel}
									</button>
								</div>
							))}
						</div>
					)}
					{cancelDepositError && (
						<p
							data-testid="house-cancel-deposit-error"
							className="mt-2 break-words font-body text-meta text-loss"
						>
							{cancelDepositError}
						</p>
					)}
				</section>

				{/* position */}
				<section className="panel p-5">
					<h2 className="h-section mb-4">{t.house.position}</h2>
					<div className="space-y-3">
						<div className="flex items-baseline justify-between">
							<span className="label-px">{t.house.poolShares}</span>
							<span className="board-figure text-[24px] text-ink">
								{shares !== undefined ? formatUsdc(shares) : "…"}
							</span>
						</div>
						<div className="flex items-baseline justify-between">
							<span className="label-px">{t.house.currentValue}</span>
							<span
								data-testid="house-share-price"
								className="board-figure text-[24px]"
							>
								{positionAssets !== undefined
									? `${formatUsdc(positionAssets)} USDC`
									: "…"}
							</span>
						</div>
						<div className="flex items-baseline justify-between border-t-2 border-dashed border-line-mid pt-3">
							<span className="label-px text-win">
								{t.house.premiumsEarned}
							</span>
							<span className="board-figure text-[20px] text-win">
								{protocolStats !== undefined
									? `+${formatUsdc(protocolStats.totalPremiumsCollected)} USDC`
									: "…"}
							</span>
						</div>
					</div>
				</section>
			</div>

			{/* cash out */}
			<section className="panel p-5">
				<h2 className="h-section mb-4">{t.house.cashOut}</h2>
				<div className="grid gap-6 md:grid-cols-2">
					<div>
						<label className="block">
							<span className="label-px mb-1 block">
								{t.house.cashOutAmount}
							</span>
							<div className="flex gap-2">
								<input
									type="number"
									name="withdraw-shares"
									data-testid="house-amount"
									data-amount-for="withdraw"
									min="0"
									placeholder="0.00"
									className="field-px"
									value={withdrawAmount}
									onChange={(e) => setWithdrawAmount(e.target.value)}
								/>
								<button
									type="button"
									className="btn-px btn-ghost btn-sm"
									disabled={!shares || shares <= 0n}
									onClick={() =>
										shares !== undefined &&
										setWithdrawAmount(unitsToInput(shares))
									}
								>
									{t.house.maxBtn}
								</button>
							</div>
						</label>
						{insufficientShares && (
							<p className="mt-2 font-body text-meta text-loss">
								{t.house.insufficient}
							</p>
						)}
						{withdrawShares > 0n &&
							!insufficientShares &&
							withdrawPreview !== undefined && (
								<p className="mt-2 font-body text-meta text-dim">
									{t.house.withdrawPreview(
										formatUsdc(withdrawPreview),
									)}
								</p>
							)}
						{fullyUtilized && (
							<div className="w3-util-warn mt-3">
								{serious ? (
									<AlertTriangle
										className="h-5 w-5 flex-none text-gold"
										strokeWidth={1.8}
									/>
								) : (
									<span
										className="w3-util-warn-glyph"
										aria-hidden="true"
									>
										▲
									</span>
								)}
								<p className="font-body text-meta leading-snug text-dim">
									{t.house.utilWarn}
								</p>
							</div>
						)}
						<TransactionButton
							state={requestFlow.state}
							onClick={() =>
								void (
									connected
										? handleRequestWithdrawal()
										: connectWallet()
								)
							}
							disabled={
								connected &&
								(withdrawShares <= 0n ||
									insufficientShares ||
									networkMismatch)
							}
							className="btn-blip mt-4 w-full"
							data-testid="house-request-withdrawal"
						>
							{connected ? t.house.queueCta : t.house.connectWallet}
						</TransactionButton>
						<TxProgress state={requestFlow.state} steps={["verifying", "awaiting", "confirming"]} error={requestFlow.error} errorTestId="house-request-withdrawal-error" />
						<p className="mt-2 font-body text-meta text-mute">
							{t.house.queueHint}
						</p>
					</div>

					<div>
						<h3 className="label-px mb-2">{t.house.queueRail}</h3>
						{!hasQueue ? (
							<p className="font-board text-[18px] text-mute">
								{t.house.queueRailEmpty}
							</p>
						) : (
							<>
								{/* the whole withdrawal LINE, positions in order —
								    yours highlighted. FUN = arcade ticket row,
								    SERIOUS = numbered timeline (see wave3.css) */}
								<div className="w3-queue-line" role="list">
									{withdrawalQueueRows.map((entry, i) => (
										<QueueChip
											key={entry.request_id.toString()}
											shares={entry.shares}
											position={i + 1}
											mine={!!address && entry.owner === address}
											mineLabel={t.house.queueMine}
										/>
									))}
								</div>

								{/* cancel controls for MY entries */}
								{myQueueEntries.length > 0 && (
									<div className="mt-3 space-y-2">
										{myQueueEntries.map((entry) => {
											const position =
												withdrawalQueueRows.findIndex(
													(e) =>
														e.request_id ===
														entry.request_id,
												) + 1
											return (
												<div
													key={entry.request_id.toString()}
													className="box-soft flex items-center justify-between border-2 border-line bg-inset px-3 py-2"
												>
													<span className="flex flex-col">
														{/* worth, not share count — same
														    reasoning as QueueChip; the two
														    must not quote one request
														    differently */}
														<span className="font-board text-[18px] text-ink">
															<QueueWorth
																shares={entry.shares}
															/>
															<span className="ml-2 text-mute">
																{t.house.queuePosition(
																	position,
																)}
															</span>
														</span>
														<span className="label-px text-gold">
															{queueEtaLabel(
																entry.requested_at,
															)}
														</span>
													</span>
													<button
														type="button"
														data-testid="house-cancel-withdrawal"
														onClick={() =>
															void handleCancel(
																entry.request_id,
															)
														}
														disabled={
															cancelingId !== null ||
															networkMismatch
														}
														className="btn-px btn-ghost btn-sm text-loss"
													>
														{cancelingId ===
														entry.request_id
															? "…"
															: t.house.cancel}
													</button>
												</div>
											)
										})}
									</div>
								)}
								{cancelWithdrawError && (
									<p
										data-testid="house-cancel-withdrawal-error"
										className="mt-2 break-words font-body text-meta text-loss"
									>
										{cancelWithdrawError}
									</p>
								)}
							</>
						)}

						<h3 className="label-px mb-2 mt-5">
							{t.house.readyToCollect}
						</h3>
						{hasClaimable ? (
							<div className="box-soft border-2 border-win bg-surface p-3">
								<p className="board-figure text-[24px] text-win">
									{claimable !== undefined
										? formatUsdc(claimable)
										: "0.00"}{" "}
									USDC
								</p>
								<TransactionButton
									state={collectFlow.state}
									onClick={handleCollect}
									disabled={
										!connected ||
										networkMismatch ||
										trustlineBlock(trustline, claimable) !== null
									}
									className="btn-win mt-3 w-full"
									data-testid="house-collect"
								>
									{t.house.collectCta}
								</TransactionButton>
								<TxProgress state={collectFlow.state} steps={["verifying", "awaiting", "confirming"]} error={collectFlow.error} errorTestId="house-collect-error" />
								<TrustlinePointer receives={claimable} className="mt-2" />
							</div>
						) : (
							<p className="font-board text-[18px] text-mute">
								{t.house.nothingToCollect}
							</p>
						)}
					</div>
				</div>

			</section>

			<p className="font-body text-meta text-mute">
				{t.house.fineprint}
			</p>
		</div>
	)
}
