/**
 * `fetch` for the app's own `/api/*` READ endpoints, with a deadline.
 *
 * A bare `fetch` has no timeout: when the backend stalls, the promise stays
 * pending for as long as the platform lets the function run, the query
 * behind it never leaves "loading", and whatever the page renders for that
 * state is what the visitor is left looking at. A deadline turns a stall
 * into an ordinary failure the UI already knows how to show and retry.
 *
 * The signal also covers reading the body, so a response that starts and
 * then stalls is cut off the same way.
 *
 * Sized above the server's own worst case for a degraded answer (rate-limit
 * budget + one DB read budget, see api/_lib/governance/db.ts), so a backend
 * that gives up cleanly is heard out rather than raced.
 *
 * Reads only — a request that changes state must not be abandoned
 * client-side while the server may still be carrying it out.
 */
export const API_TIMEOUT_MS = 10_000

/** Did this request die on `apiFetch`'s deadline (rather than fail fast)? */
export function isApiTimeout(err: unknown): boolean {
	return err instanceof DOMException && err.name === "TimeoutError"
}

export function apiFetch(
	input: string,
	init: RequestInit = {},
	timeoutMs: number = API_TIMEOUT_MS,
): Promise<Response> {
	return fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
}
