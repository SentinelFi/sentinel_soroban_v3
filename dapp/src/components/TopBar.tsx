import { useEffect, useRef, useState } from "react"
import { NavLink } from "react-router-dom"
import { BookOpen, Bot, Info, Settings as SettingsIcon, Trophy } from "lucide-react"
import { useWallet } from "../hooks/useWallet"
import { useNotification } from "../hooks/useNotification"
import { formatUsdc, mockUsdcClient, useUsdcBalance } from "../hooks/useContracts"
import { TrustlineBanner } from "./TrustlineNotice"
import { USDC_CLASSIC_ASSET } from "../contracts/asset"
import { stagedSigner, useTxFlow } from "../hooks/useTxFlow"
import { connectWallet, disconnectWallet } from "../util/wallet"
import { stellarNetwork } from "../contracts/util"
import { DOCS_URL } from "../config/links"
import { cn, txHashOf } from "../lib/utils"
import { useCopy } from "../copy"
import { useTheme } from "../providers/ThemeProvider"
import { PixelArt } from "./PixelArt"

const NAV = [
	{ to: "/", key: "markets" },
	{ to: "/markets", key: "globe" },
	{ to: "/policies", key: "policies" },
	{ to: "/earn", key: "earn" },
] as const

/** Split a brand name at its last dot so the suffix (".FUN") can carry the accent. */
function splitBrand(name: string): [string, string] {
	const i = name.lastIndexOf(".")
	return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ""]
}

function shortAddr(addr: string) {
	return `${addr.slice(0, 4)}…${addr.slice(-4)}`
}

/** Icon-only main-nav entry for the Seatbelters leaderboard — a trophy
 *  (pixel sprite in fun, line icon in serious). The label lives in
 *  aria-label/title so the bar spends exactly one glyph on it. */
function TrophyNavLink({ compact = false }: { compact?: boolean }) {
	const t = useCopy()
	const { theme } = useTheme()
	return (
		<NavLink
			to="/seatbelters"
			aria-label={t.nav.seatbelters}
			title={t.nav.seatbelters}
			data-testid="nav-seatbelters"
			className={({ isActive }) =>
				cn(
					// shrink-0 (link AND sprite): when the pixel-font nav row
					// gets tight, text links wrap their labels but a squeezed
					// image just collapses to 0 width and vanishes.
					"nav-link flex shrink-0 items-center self-stretch px-3",
					compact ? "py-0.5" : "py-1",
					// Active: serious gets the standard gold chip; fun keeps the
					// background transparent — a gold fill behind the gold
					// sprite just swallows it.
					isActive
						? theme === "serious"
							? "bg-gold text-page"
							: "bg-transparent"
						: "text-dim hover:bg-raised hover:text-ink",
				)
			}
		>
			{theme === "serious" ? (
				<Trophy size={14} aria-hidden="true" />
			) : (
				// shrink-0 so the sprite holds its size instead of collapsing
				// to 0 width when the row squeezes.
				<PixelArt name="trophy-win" className="h-4 w-4 shrink-0" />
			)}
		</NavLink>
	)
}

/** Connected-wallet chip: opens a small menu with copy-address / disconnect. */
function WalletMenu({ address }: { address: string }) {
	const [open, setOpen] = useState(false)
	const rootRef = useRef<HTMLDivElement>(null)
	const menuRef = useRef<HTMLDivElement>(null)
	const { addNotification } = useNotification()
	const t = useCopy()

	// close on outside click / Escape; focus the first item on open (the
	// menu role implies arrow-key navigation — handled below)
	useEffect(() => {
		if (!open) return
		menuRef.current
			?.querySelector<HTMLButtonElement>('[role="menuitem"]')
			?.focus()
		const onPointer = (e: MouseEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
		}
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false)
		}
		document.addEventListener("mousedown", onPointer)
		document.addEventListener("keydown", onKey)
		return () => {
			document.removeEventListener("mousedown", onPointer)
			document.removeEventListener("keydown", onKey)
		}
	}, [open])

	const onMenuKey = (e: React.KeyboardEvent) => {
		const items = Array.from(
			menuRef.current?.querySelectorAll<HTMLButtonElement>(
				'[role="menuitem"]',
			) ?? [],
		)
		if (items.length === 0) return
		const idx = items.indexOf(document.activeElement as HTMLButtonElement)
		let next: number
		if (e.key === "ArrowDown") next = (idx + 1) % items.length
		else if (e.key === "ArrowUp")
			next = idx <= 0 ? items.length - 1 : idx - 1
		else if (e.key === "Home") next = 0
		else if (e.key === "End") next = items.length - 1
		else return
		e.preventDefault()
		items[next].focus()
	}

	const copyAddress = async () => {
		setOpen(false)
		try {
			await navigator.clipboard.writeText(address)
			addNotification(t.wallet.copied, "success")
		} catch {
			addNotification(t.wallet.copyFailed, "error")
		}
	}

	const disconnect = () => {
		setOpen(false)
		void disconnectWallet()
	}

	return (
		<div ref={rootRef} className="relative">
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={t.wallet.menuAria}
				onClick={() => setOpen((o) => !o)}
				className="btn-px btn-ghost btn-sm"
			>
				{shortAddr(address)} ▾
			</button>
			{open && (
				<div
					ref={menuRef}
					role="menu"
					onKeyDown={onMenuKey}
					className="panel-raised absolute right-0 top-full z-30 mt-2 min-w-[11rem] p-1"
				>
					<button
						role="menuitem"
						type="button"
						onClick={() => void copyAddress()}
						className="block w-full px-3 py-2 text-left font-body text-fine font-semibold text-dim hover:bg-raised hover:text-ink"
					>
						{t.wallet.copyAddress}
					</button>
					<button
						role="menuitem"
						type="button"
						onClick={disconnect}
						className="block w-full px-3 py-2 text-left font-body text-fine font-semibold text-dim hover:bg-raised hover:text-loss"
					>
						{t.wallet.disconnect}
					</button>
				</div>
			)}
		</div>
	)
}

/** Animated hamburger at the far right: opens a small menu → Settings. */
function HamburgerMenu() {
	const [open, setOpen] = useState(false)
	const rootRef = useRef<HTMLDivElement>(null)
	const t = useCopy()

	// same dismissal contract as WalletMenu: outside click / Escape
	useEffect(() => {
		if (!open) return
		const onPointer = (e: MouseEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
		}
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false)
		}
		document.addEventListener("mousedown", onPointer)
		document.addEventListener("keydown", onKey)
		return () => {
			document.removeEventListener("mousedown", onPointer)
			document.removeEventListener("keydown", onKey)
		}
	}, [open])

	// shared look for every entry in the dropdown
	const itemClass =
		"flex w-full items-center gap-2 px-3 py-2 text-left font-body text-fine font-semibold text-dim hover:bg-raised hover:text-ink"

	return (
		// `flex` (not a plain block) — an inline-flex button inside a block
		// wrapper sits on the text baseline and renders a few px lower than
		// its top-bar siblings
		<div ref={rootRef} className="relative flex">
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="App menu"
				data-testid="topbar-hamburger"
				onClick={() => setOpen((o) => !o)}
				className="btn-px btn-ghost btn-sm"
			>
				<span
					aria-hidden="true"
					className="flex h-3.5 w-4 flex-col justify-between"
				>
					<span
						className={cn(
							"h-[2px] w-full bg-current transition-transform duration-200",
							open && "translate-y-[6px] rotate-45",
						)}
					/>
					<span
						className={cn(
							"h-[2px] w-full bg-current transition-opacity duration-200",
							open && "opacity-0",
						)}
					/>
					<span
						className={cn(
							"h-[2px] w-full bg-current transition-transform duration-200",
							open && "-translate-y-[6px] -rotate-45",
						)}
					/>
				</span>
			</button>
			{open && (
				<div
					role="menu"
					className="panel-raised absolute right-0 top-full z-30 mt-2 min-w-[11rem] p-1"
				>
					<NavLink
						role="menuitem"
						to="/settings"
						data-testid="menu-settings"
						onClick={() => setOpen(false)}
						className={itemClass}
					>
						<SettingsIcon size={14} aria-hidden="true" />
						{t.nav.settings}
					</NavLink>
					<NavLink
						role="menuitem"
						to="/information"
						data-testid="menu-information"
						onClick={() => setOpen(false)}
						className={itemClass}
					>
						<Info size={14} aria-hidden="true" />
						{t.nav.information}
					</NavLink>
					<NavLink
						role="menuitem"
						to="/keepers"
						data-testid="menu-keepers"
						onClick={() => setOpen(false)}
						className={itemClass}
					>
						<Bot size={14} aria-hidden="true" />
						{t.nav.keepers}
					</NavLink>
					<a
						role="menuitem"
						href={DOCS_URL}
						target="_blank"
						rel="noopener noreferrer"
						data-testid="menu-docs"
						onClick={() => setOpen(false)}
						className={itemClass}
					>
						<BookOpen size={14} aria-hidden="true" />
						{t.nav.docs} ↗
					</a>
				</div>
			)}
		</div>
	)
}

/** USDC balance chip with inline testnet faucet mint (+10,000 mock USDC). */
function CoinChip() {
	const { address, signTransaction, networkMismatch } = useWallet()
	const { data: usdcBalance, isError: usdcError } = useUsdcBalance(address)
	const { theme } = useTheme()
	const t = useCopy()
	const mintFlow = useTxFlow({
		invalidateKeys: [["usdc"]],
		errorFallback: t.notify.mintFailed,
		notifyError: true,
	})
	const minting =
		mintFlow.state === "verifying" ||
		mintFlow.state === "awaiting" ||
		mintFlow.state === "confirming"

	if (!address) return null

	const mint = () =>
		mintFlow.run(async (step) => {
			step("verifying")
			const tx = await mockUsdcClient.faucet({ to: address })
			const sent = await tx.signAndSend({
				signTransaction: stagedSigner(step, signTransaction),
			})
			return { message: t.notify.mintSuccess, txHash: txHashOf(sent) }
		})

	return (
		// hidden again on md–lg: with the inline nav there the chip is what
		// pushes the single-row bar past the viewport
		<div className="hidden items-center gap-2 border-2 border-line bg-raised px-3 py-1.5 sm:flex md:hidden lg:flex">
			{theme === "fun" ? (
				<PixelArt
					key={usdcBalance?.toString() ?? "loading"}
					name="coin-usdc"
					className="coin-flip h-4 w-4"
				/>
			) : (
				<span className="font-body text-fine font-bold text-gold">$</span>
			)}
			<span
				data-testid="topbar-balance"
				className="board-figure text-[18px] text-ink"
				title={usdcError ? "Balance failed to load — retrying" : undefined}
			>
				{usdcError
					? "—"
					: usdcBalance != null
						? formatUsdc(usdcBalance)
						: "…"}
			</span>
			<span className="label-px">USDC</span>
			{/* faucet is a test-token affordance — never rendered against
			    a mainnet deployment (mock USDC does not exist there), nor
			    against any classic asset, which has no faucet to call */}
			{stellarNetwork !== "PUBLIC" && !USDC_CLASSIC_ASSET && (
				<button
					type="button"
					data-testid="topbar-mint"
					onClick={() => void mint()}
					disabled={minting || networkMismatch}
					className="ml-1 border-l-2 border-line px-2 font-body text-fine font-bold tracking-[0.06em] text-win hover:text-ink disabled:opacity-50"
					title="Mint 10,000 test USDC"
				>
					{minting ? "MINTING…" : "+MINT"}
				</button>
			)}
		</div>
	)
}

export function TopBar() {
	const { address } = useWallet()
	const t = useCopy()
	const [brandHead, brandTail] = splitBrand(t.brand.name)

	return (
		<header
			data-tour="nav"
			className="topbar sticky top-0 z-20 border-b-2 border-line bg-page"
		>
			{/* phones may wrap the wallet group to its own line; from md up the
		    bar stays a single row — squeezed items wrap their own text
		    ("MY POLICIES" → two lines) instead of breaking the row */}
		<div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-3 md:flex-nowrap">
				{/* logo block */}
				<NavLink to="/" className="flex items-center gap-3">
					<span className="floaty font-display text-[16px] text-gold">
						✈
					</span>
					<span className="flex flex-col">
						<span className="brand-name font-display text-meta leading-none text-ink">
							{brandHead}
							<span className="text-gold">{brandTail}</span>
						</span>
						<span className="brand-tagline mt-1 font-body text-[10px] font-semibold tracking-[0.14em] text-sky">
							{t.brand.tagline}
						</span>
					</span>
				</NavLink>

				{/* nav — multi-word labels ("MY POLICIES") wrap to two centered
				    lines when squeezed, keeping the whole bar on one row */}
				<nav className="ml-6 hidden items-center gap-1 md:flex">
					{NAV.map((item) => (
						<NavLink
							key={item.to}
							to={item.to}
							end={item.to === "/"}
							className={({ isActive }) =>
								cn(
									"nav-link px-3 py-2 text-center font-display text-[10px] leading-[1.6] tracking-[0.04em]",
									isActive
										? "bg-gold text-page"
										: "text-dim hover:bg-raised hover:text-ink",
								)
							}
						>
							{t.nav[item.key]}
						</NavLink>
					))}
					<TrophyNavLink />
				</nav>

				<div className="ml-auto flex items-center gap-3">
					<CoinChip />
					{address ? (
						<WalletMenu address={address} />
					) : (
						<button
							type="button"
							data-testid="topbar-connect"
							onClick={() => void connectWallet()}
							className="btn-px btn-gold btn-sm whitespace-normal text-center lg:whitespace-nowrap"
						>
							{t.wallet.connect}
						</button>
					)}
					<HamburgerMenu />
				</div>
			</div>

			{/* mobile nav */}
			<nav className="flex flex-wrap items-center justify-center gap-1 border-t-2 border-line px-4 py-2 md:hidden">
				{NAV.map((item) => (
					<NavLink
						key={item.to}
						to={item.to}
						end={item.to === "/"}
						className={({ isActive }) =>
							cn(
								"nav-link whitespace-nowrap px-3 py-1.5 font-display text-[10px]",
								isActive
									? "bg-gold text-page"
									: "text-dim hover:text-ink",
							)
						}
					>
						{t.nav[item.key]}
					</NavLink>
				))}
				<TrophyNavLink compact />
			</nav>

			{/* inside the sticky header on purpose: a wallet that cannot be
			    paid is the one thing that must stay in view while scrolling */}
			<TrustlineBanner />
		</header>
	)
}
