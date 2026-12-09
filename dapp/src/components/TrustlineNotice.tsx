import { useCopy } from "../copy"
import { useAddTrustline } from "../hooks/useAddTrustline"
import { useTrustline } from "../hooks/useTrustline"
import { useWallet } from "../hooks/useWallet"
import { formatUsdc } from "../lib/format"
import {
	type TrustlineStatus,
	canAddTrustline,
	formatXlm,
	trustlineBlock,
} from "../lib/trustline"
import { cn } from "../lib/utils"
import { TransactionButton } from "./TransactionButton"

/**
 * "Your wallet can't hold USDC yet" — shown only where the settlement asset
 * is real USDC (a classic Stellar asset) and the connected wallet has no
 * usable trustline for it. On a contract-only token (testnet) every
 * component here renders nothing and makes no network call.
 *
 * Three shapes, so a page never shows the fix twice:
 *   - TrustlineBanner  — in the sticky top bar; carries the one-click fix.
 *   - TrustlineInline  — the same notice boxed, for a modal that covers the
 *                        top bar (the bet slip).
 *   - TrustlinePointer — one line beside a disabled action on a page where
 *                        the banner is already visible.
 */

/** The sentence for a wallet's standing, or null when nothing is wrong. */
function useNoticeText(
	status: TrustlineStatus | undefined,
	detail: "short" | "long",
): string | null {
	const t = useCopy()
	switch (status?.kind) {
		case "missing":
			if (status.xlmShort > 0n) {
				return t.trustline.needXlm(formatXlm(status.xlmShort))
			}
			return detail === "long" ? t.trustline.missing : t.trustline.missingShort
		case "unfunded":
			return t.trustline.unfunded(formatXlm(status.xlmNeeded))
		case "unauthorized":
			return t.trustline.unauthorized
		default:
			return null
	}
}

function AddButton({ className }: { className?: string }) {
	const { networkMismatch } = useWallet()
	const t = useCopy()
	const { flow, add } = useAddTrustline()
	return (
		<TransactionButton
			state={flow.state}
			onClick={add}
			disabled={networkMismatch}
			className={cn("btn-gold btn-sm", className)}
			data-testid="trustline-add"
		>
			{t.trustline.addCta}
		</TransactionButton>
	)
}

/** Sticky strip under the nav. Rendered inside the top bar's <header>. */
export function TrustlineBanner() {
	const { address } = useWallet()
	const t = useCopy()
	const { status } = useTrustline(address)
	const text = useNoticeText(status, "short")
	if (!text) return null
	return (
		<div
			role="alert"
			data-testid="trustline-banner"
			className="border-t border-amber-500/40 bg-amber-500/15 px-4 py-2"
		>
			<div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-4 gap-y-2 text-center font-body text-meta text-amber-200">
				<p>
					<strong className="font-bold">{t.trustline.title}.</strong> {text}
				</p>
				{canAddTrustline(status) && <AddButton />}
			</div>
		</div>
	)
}

/** Boxed notice with the fix, for a modal that hides the top bar. */
export function TrustlineInline({ className }: { className?: string }) {
	const { address } = useWallet()
	const t = useCopy()
	const { status } = useTrustline(address)
	const text = useNoticeText(status, "long")
	if (!text) return null
	return (
		<div
			role="alert"
			data-testid="trustline-inline"
			className={cn(
				"box-soft space-y-2 border-2 border-gold bg-inset p-3",
				className,
			)}
		>
			<p className="label-px text-gold">{t.trustline.title}</p>
			<p className="font-body text-meta text-dim">{text}</p>
			{canAddTrustline(status) && <AddButton className="w-full" />}
		</div>
	)
}

/**
 * One line explaining why an action next to it is disabled. `receives` is
 * what that action would pay into the wallet, so a trustline limit that is
 * too low for it is caught as well.
 */
export function TrustlinePointer({
	receives,
	className,
}: {
	receives?: bigint
	className?: string
}) {
	const { address } = useWallet()
	const t = useCopy()
	const { status } = useTrustline(address)
	const block = trustlineBlock(status, receives)
	if (!block) return null
	return (
		<p
			data-testid="trustline-pointer"
			className={cn("font-body text-meta text-loss", className)}
		>
			{block === "missing"
				? t.trustline.pointer
				: t.trustline.blocked(
						block,
						receives !== undefined ? formatUsdc(receives) : "",
					)}
		</p>
	)
}
