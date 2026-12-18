"use client";

import useSWR from "swr";
import type { DashboardData, DashFilters } from "@/lib/admin-dashboard";

const fetcher = async (url: string): Promise<DashboardData> => {
  const r = await fetch(url, { credentials: "include" });
  if (!r.ok) throw new Error(`dashboard fetch failed: ${r.status}`);
  return r.json();
};

export function dashboardKey(filters: DashFilters, fresh = false): string {
  const p = new URLSearchParams();
  if (filters.range && filters.range !== "7d") p.set("range", filters.range);
  if (filters.type) p.set("type", filters.type);
  if (filters.country) p.set("country", filters.country);
  if (filters.tl) p.set("tl", filters.tl);
  if (filters.status) p.set("status", filters.status);
  if (fresh) p.set("fresh", "1");
  const qs = p.toString();
  return `/api/admin/dashboard${qs ? `?${qs}` : ""}`;
}

/**
 * Command-center data with stale-while-revalidate semantics:
 * - cached data renders INSTANTLY on return visits while revalidating
 * - 60s background refresh, automatically paused when the tab is hidden
 *   (SWR default) and revalidated on focus — monitoring continuity without
 *   wasting requests nobody watches
 * - keepPreviousData: filter changes never blank the board — the previous
 *   dataset stays visible until the new one arrives
 * - request deduplication and obsolete-request cancellation are built in
 */
export function useDashboardData(filters: DashFilters) {
  const swr = useSWR<DashboardData>(dashboardKey(filters), fetcher, {
    refreshInterval: 60000,
    revalidateOnFocus: true,
    keepPreviousData: true,
    dedupingInterval: 2000,
    errorRetryCount: 2,
  });
  return {
    data: swr.data ?? null,
    // true only when NOTHING has ever loaded — first paint. Subsequent
    // revalidations keep the existing board visible.
    initialLoading: !swr.data && !swr.error && swr.isLoading,
    revalidating: swr.isValidating,
    error: swr.error ?? null,
    refresh: () => swr.mutate(),
  };
}
