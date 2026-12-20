import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { connectDB } from "@/lib/db";
import { TelemetryRequest } from "@/lib/models";
import { TELEMETRY_ENV } from "@/lib/telemetry";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/monitoring/samples?endpoint=GET /api/events/[id]&range=24h
 *
 * Deep investigation: actual recorded request samples for one endpoint,
 * slowest first, INCLUDING their measured waterfall spans (auth, db ops with
 * real timings). These are real traces — never reconstructions. Sample count
 * is bounded by the sampling rate; absence of samples is reported honestly.
 */
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const url = new URL(req.url);
  const endpoint = url.searchParams.get("endpoint") || "";
  const rangeMs = { "1h": 3600e3, "6h": 21600e3, "24h": 86400e3, "7d": 604800e3 }[url.searchParams.get("range") || "24h"] || 86400e3;
  if (!endpoint) return NextResponse.json({ error: "endpoint required" }, { status: 400 });
  const sp = endpoint.indexOf(" ");
  const method = sp > 0 ? endpoint.slice(0, sp) : "";
  const route = sp > 0 ? endpoint.slice(sp + 1) : endpoint;
  await connectDB();
  const rows = await TelemetryRequest.find({
    env: TELEMETRY_ENV, kind: "api", route,
    ...(method ? { method } : {}),
    ts: { $gte: new Date(Date.now() - rangeMs) },
  }).sort({ durMs: -1 }).limit(20).lean();
  return NextResponse.json({
    endpoint, range: url.searchParams.get("range") || "24h",
    samples: rows.map((r) => ({
      reqId: r.reqId, ts: r.ts, status: r.status, durMs: r.durMs,
      category: (r as { category?: string }).category || null,
      spans: ((r as { spans?: unknown[] }).spans || []) as unknown[],
      eventId: r.eventId || null,
    })),
    note: rows.length === 0
      ? "no recorded samples — either no traffic, or routine fast rows were beyond the per-minute diagnostic cap in the window (errors and slow rows are always kept)"
      : rows.some((r) => !(r as { spans?: unknown[] }).spans?.length)
        ? "span capture was added recently — older samples carry no waterfall data"
        : null,
  });
}

export const GET = withTelemetry("/api/admin/monitoring/samples", GET_handler);
