import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { getAdminDashboardData, type DashboardData, type DashFilters } from "@/lib/admin-dashboard";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/admin/dashboard — the command-center dataset as JSON.
 *
 * Server-side TTL cache: the aggregation costs ~2s of distant-DB round
 * trips, while the dashboard's own refresh cycle is 60s — sub-minute
 * freshness is indistinguishable from live. A 30s cache means concurrent
 * viewers and rapid tab/filter navigation share ONE computation instead of
 * each paying it. Mutations (event PATCHes) invalidate the cache so
 * operational truth never lags beyond the normal refresh cycle.
 *
 * Cache key includes the filter tuple — different filter combinations cache
 * independently. Cache is per serverless instance; worst case is a repeated
 * computation, never wrong data.
 */

const TTL_MS = 30000;
const cache = new Map<string, { at: number; data: DashboardData }>();
let inflight: { key: string; promise: Promise<DashboardData> } | null = null;

/** Drop every cached entry — called from event mutation routes. */
export function invalidateDashboardCache() {
  cache.clear();
}

async function compute(filters: DashFilters, key: string): Promise<DashboardData> {
  // request deduplication: concurrent viewers share the same in-flight compute
  if (inflight && inflight.key === key) return inflight.promise;
  const promise = getAdminDashboardData(filters);
  inflight = { key, promise };
  try {
    const data = await promise;
    cache.set(key, { at: Date.now(), data });
    // bound the map — filter combinations are finite but don't grow forever
    if (cache.size > 40) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      cache.delete(oldest[0]);
    }
    return data;
  } finally {
    if (inflight?.key === key) inflight = null;
  }
}

async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if ((user as { role?: string }).role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const filters: DashFilters = {
    range: url.searchParams.get("range") || "7d",
    type: url.searchParams.get("type") || "",
    country: url.searchParams.get("country") || "",
    tl: url.searchParams.get("tl") || "",
    status: url.searchParams.get("status") || "",
  };
  const key = JSON.stringify(filters);

  const hit = cache.get(key);
  const fresh = url.searchParams.get("fresh") === "1";
  if (hit && !fresh && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json(hit.data, { headers: { "x-dashboard-cache": "hit" } });
  }
  const data = await compute(filters, key);
  return NextResponse.json(data, { headers: { "x-dashboard-cache": "miss" } });
}

export const GET = withTelemetry("/api/admin/dashboard", GET_handler);
