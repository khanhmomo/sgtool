import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { connectDB } from "@/lib/db";
import { TelemetryError } from "@/lib/models";
import { withTelemetry } from "@/lib/api-telemetry";
import { TELEMETRY_ENV } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

// PATCH /api/admin/errors — acknowledge or resolve an error group.
// Resolution of a reappearing error is automatically reopened by the
// ingestion path (regression detection), so this is safe operational state.
async function PATCH_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const fingerprint = String(body?.fingerprint || "");
  const action = String(body?.action || "");
  if (!fingerprint || !["ack", "resolve", "reopen"].includes(action)) {
    return NextResponse.json({ error: "fingerprint + action (ack|resolve|reopen) required" }, { status: 400 });
  }
  await connectDB();
  const set: Record<string, unknown> = {};
  if (action === "ack") set.ackedAt = new Date();
  if (action === "resolve") { set.resolvedAt = new Date(); }
  if (action === "reopen") { set.resolvedAt = null; set.ackedAt = null; }
  const res = await TelemetryError.updateOne({ fingerprint, env: TELEMETRY_ENV }, { $set: set });
  if (!res.matchedCount) return NextResponse.json({ error: "error group not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export const PATCH = withTelemetry("/api/admin/errors", PATCH_handler);
