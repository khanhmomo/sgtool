import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { getMonitoringData } from "@/lib/monitoring";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

// Shared cross-instance cache: the computed payload is stored in MongoDB so
// all application instances serve one computation instead of each repeating
// the aggregation. A single-flight lease prevents duplicate computation when
// several instances miss the cache simultaneously; losers serve the previous
// payload (stale-while-revalidate) rather than queueing or duplicating work.
// 15s freshness is still fresher than the 30s client poll interval, and the
// payload carries its own generatedAt so staleness is always visible.
const TTL_MS = 15_000;
const LEASE_MS = 60_000;
// short per-process memo on top: avoids a Mongo round trip per poll without
// changing the shared freshness semantics
const MEMO_MS = 5_000;
const memo = new Map<string, { at: number; data: unknown }>();

async function computeAndStore(key: string, range: string) {
  const { MonitoringCache } = await import("@/lib/models");
  const data = await getMonitoringData(range);
  const now = new Date();
  await MonitoringCache.updateOne(
    { key },
    { $set: { key, payload: data, computedAt: now, computing: false, leaseUntil: null } },
    { upsert: true }
  ).catch(() => null);
  return data;
}

// GET /api/admin/monitoring?range=24h — admin-only technical observability data
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const range = new URL(req.url).searchParams.get("range") || "24h";
  const hit = memo.get(range);
  if (hit && Date.now() - hit.at < MEMO_MS) return NextResponse.json(hit.data);

  const { connectDB } = await import("@/lib/db");
  const { MonitoringCache } = await import("@/lib/models");
  const { TELEMETRY_ENV } = await import("@/lib/telemetry");
  await connectDB();
  const key = `${TELEMETRY_ENV}:${range}`;
  const now = Date.now();
  const cached = (await MonitoringCache.findOne({ key }).lean().catch(() => null)) as {
    payload?: unknown; computedAt?: Date | null; computing?: boolean; leaseUntil?: Date | null;
  } | null;
  const freshMs = cached?.computedAt ? now - new Date(cached.computedAt).getTime() : Infinity;
  if (cached?.payload && freshMs < TTL_MS) {
    memo.set(range, { at: now, data: cached.payload });
    return NextResponse.json(cached.payload);
  }

  // stale or absent — try to become the single computing instance
  const leaseUntil = new Date(now + LEASE_MS);
  const acquired = await MonitoringCache.findOneAndUpdate(
    {
      key,
      $or: [
        { computing: { $ne: true } },
        { leaseUntil: { $lt: new Date(now) } },
        { leaseUntil: null },
      ],
    },
    { $set: { computing: true, leaseUntil }, $setOnInsert: { key } },
    { upsert: true, new: false }
  ).catch(() => null);

  if (acquired !== null || !cached) {
    // we hold the lease (or there is nothing cached to fall back on — compute
    // directly rather than serving nothing on cold start)
    const data = await computeAndStore(key, range);
    memo.set(range, { at: Date.now(), data });
    return NextResponse.json(data);
  }

  // another instance is computing — serve the stale payload honestly; its
  // generatedAt timestamp shows the true data age
  if (cached?.payload) {
    memo.set(range, { at: now, data: cached.payload });
    return NextResponse.json(cached.payload);
  }
  const data = await computeAndStore(key, range);
  memo.set(range, { at: Date.now(), data });
  return NextResponse.json(data);
}

export const GET = withTelemetry("/api/admin/monitoring", GET_handler);
