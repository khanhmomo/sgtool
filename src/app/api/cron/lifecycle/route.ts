import { NextResponse } from "next/server";
import { reconcileAll } from "@/lib/lifecycle-engine";
import { logServerError } from "@/lib/errors";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";
// reconciliation over many events can exceed microsecond endpoints — give it room
export const maxDuration = 60;

/**
 * GET /api/cron/lifecycle — the scheduled reconciliation endpoint.
 *
 * Security: requires the CRON_SECRET bearer token. Vercel Cron sends this
 * automatically when the CRON_SECRET env var is set; external schedulers
 * (cron-job.org, GitHub Actions, a VPS cron) can do the same:
 *
 *   curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/lifecycle
 *
 * The endpoint is intentionally safe to hit repeatedly and concurrently:
 * transitions are conditional atomic writes, so duplicate executions no-op.
 */
async function GET_handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }
  const auth = req.headers.get("authorization") || "";
  if (auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // per-minute tick doubles as the health-probe scheduler: dependency
    // reachability is measured on a fixed cadence independent of user
    // traffic, which is what makes availability over time calculable.
    const { runAllProbes } = await import("@/lib/health-probes");
    const { bufferHealth, flushTelemetry } = await import("@/lib/telemetry");
    const [result, probes] = await Promise.all([
      reconcileAll({ source: "cron" }),
      runAllProbes(),
    ]);
    for (const pr of probes) {
      bufferHealth({ ts: new Date(), service: pr.service, ok: pr.ok, durMs: pr.durMs, detail: pr.detail });
    }
    await flushTelemetry(); // cron is a reliable drain point even in zero-traffic periods
    return NextResponse.json({ ok: !result.error, ...result, probes: probes.map((p) => ({ service: p.service, ok: p.ok })) });
  } catch (err) {
    void logServerError("/api/cron/lifecycle", err);
    return NextResponse.json({ error: "reconciliation failed" }, { status: 500 });
  }
}

export const GET = withTelemetry("/api/cron/lifecycle", GET_handler);
