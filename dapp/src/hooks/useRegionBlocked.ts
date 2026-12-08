import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "../util/apiFetch"

/** Reactive "is this visitor in a place the storefront does not serve?". */
export function useRegionBlocked(): boolean {
	const q = useQuery({
		queryKey: ["geo"],
		queryFn: async () => {
			const res = await apiFetch("/api/geo")
			if (!res.ok) throw new Error(`geo ${res.status}`)
			return (await res.json()) as { allowed?: boolean }
		},
		staleTime: Infinity,
		gcTime: Infinity,
		retry: 1,
		refetchOnWindowFocus: false,
	})
	return q.data?.allowed === false
}
