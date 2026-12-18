import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { getMonitoringData } from "@/lib/monitoring";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

// short server-side cache — the aggregation runs several Mongo queries, so
// polling views share one computation. 15s is fresher than the 30s client
// poll interval; nothing operational is lost.
const TTL = 15_000;
const cache = new Map<string, { at: number; data: unknown }>();

// GET /api/admin/monitoring?range=24h — admin-only technical observability data
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const range = new URL(req.url).searchParams.get("range") || "24h";
  const hit = cache.get(range);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.data);
  const data = await getMonitoringData(range);
  cache.set(range, { at: Date.now(), data });
  return NextResponse.json(data);
}

export const GET = withTelemetry("/api/admin/monitoring", GET_handler);
