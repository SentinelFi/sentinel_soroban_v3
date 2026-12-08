import { useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { useLocation } from "react-router-dom"
import { useCopy } from "../copy"
import { useRegionBlocked } from "../hooks/useRegionBlocked"

/**
 * "Not available in your region" notice.
 *
 * The server decides (GET /api/geo, from the location the hosting platform
 * attaches to the request) and this only shows the answer. It is a courtesy,
 * not the control: the purchase endpoint refuses a blocked visitor on its
 * own, so hiding or bypassing this notice buys nothing.
 *
 * Fails OPEN — if the question cannot be answered (API down, local run with
 * no location), the app is shown. A visitor from a blocked place then still
 * cannot buy, and everyone else is not locked out by an outage.
 */

// Same footprint as the agreement notice: only where money moves. The legal
// pages, status and docs links stay readable from anywhere.
const GATED_PATHS = ["/", "/earn"]

export function RegionGate() {
	const t = useCopy()
	const { pathname } = useLocation()
	const blocked = useRegionBlocked()
	const show = blocked && GATED_PATHS.includes(pathname)
	const panelRef = useRef<HTMLElement>(null)

	useEffect(() => {
		if (!show) return
		panelRef.current?.focus()
		const prevOverflow = document.body.style.overflow
		document.body.style.overflow = "hidden"
		return () => {
			document.body.style.overflow = prevOverflow
		}
	}, [show])

	if (!show) return null

	const legalLinks: Array<{ href: string; label: string }> = [
		{ href: "/terms", label: t.agreement.termsLink },
		{ href: "/disclaimers", label: t.agreement.disclaimersLink },
		{ href: "/privacy", label: t.agreement.privacyLink },
	]

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
			{/* scrim — not clickable; there is nothing to dismiss */}
			<div aria-hidden="true" className="absolute inset-0 bg-page/90" />
			<section
				ref={panelRef}
				role="alertdialog"
				aria-modal="true"
				aria-labelledby="region-title"
				aria-describedby="region-body"
				data-testid="region-gate"
				tabIndex={-1}
				className="panel-raised relative z-10 flex w-full max-w-xl flex-col gap-4 p-6"
			>
				<div>
					<p className="label-px text-gold">{t.region.eyebrow}</p>
					<h2 id="region-title" className="h-display mt-1 text-body text-ink">
						{t.region.title}
					</h2>
				</div>
				<p id="region-body" className="font-body text-meta leading-relaxed text-dim">
					{t.region.body}
				</p>
				<p className="font-body text-fine leading-relaxed text-mute">
					{t.region.note}
				</p>
				<p className="font-body text-meta leading-relaxed text-dim">
					{legalLinks.map((l, i) => (
						<span key={l.href}>
							<a
								href={l.href}
								className="text-sky underline underline-offset-2 hover:text-ink"
							>
								{l.label}
							</a>
							{i < legalLinks.length - 1 ? " · " : ""}
						</span>
					))}
				</p>
			</section>
		</div>,
		document.body,
	)
}
