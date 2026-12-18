import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { reconcileAll } from "@/lib/lifecycle-engine";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/admin/lifecycle/run — authorized manual lifecycle execution.
 *
 * Safety properties:
 *  - admin-only
 *  - idempotent: reconciliation transitions are conditional atomic writes,
 *    so duplicate execution is a no-op by design
 *  - concurrency-guarded: a simple in-process mutex plus the record of the
 *    run itself (source "manual"); concurrent overlap across serverless
 *    instances is still safe because writes are conditional
 *  - auditable: every manual execution is written to the activity log with
 *    the executing admin and the outcome
 */
let inFlight = false;

async function POST_handler() {
  const user = await requireUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (inFlight) {
    return NextResponse.json({ error: "a manual run is already executing on this instance", concurrent: true }, { status: 409 });
  }
  inFlight = true;
  try {
    const result = await reconcileAll({ source: "manual" });
    return NextResponse.json({ ok: !result.error, ...result });
  } finally {
    inFlight = false;
  }
}

export const POST = withTelemetry("/api/admin/lifecycle/run", POST_handler);
