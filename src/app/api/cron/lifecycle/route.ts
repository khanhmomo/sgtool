import { NextResponse } from "next/server";
import { reconcileAll } from "@/lib/lifecycle-engine";
import { scanTacticHistoryRetention } from "@/lib/tactic-retention";
import { connectDB } from "@/lib/db";
import { logServerError } from "@/lib/errors";
import { withTelemetry } from "@/lib/api-telemetry";
import { claimMaintenanceRun, reportMaintenanceOutcome } from "@/lib/maintenance-scheduler";

export const dynamic = "force-dynamic";
// reconciliation over many events can exceed microsecond endpoints — give it room
export const maxDuration = 60;

// Cadence gates — the tick fires every minute because lifecycle transitions
// are minute-sensitive. Everything else runs at the frequency its correctness
// actually requires, claimed durably so missed ticks self-heal and overlapping
// instances cannot duplicate work. Intervals are env-tunable for testing.
//
//  - rollup reconciliation: minute rollups are a derived cache for the admin
//    dashboard. The durable cursor makes coverage exact regardless of pass
//    frequency; the interval only bounds dashboard staleness, so 5 minutes
//    trades imperceptible freshness for a 5x cost reduction.
//  - health probes: availability-over-time only needs a regular cadence.
//  - tactic-history retention: eligibility is computed in whole event-local
//    DAYS; a six-hour scan can never be late.
//  - orphan-file scan: the age floor is 24h, so hours-scale scanning is ample.
const ROLLUP_RECONCILE_INTERVAL_MS = Math.max(60000, Number(process.env.TELEMETRY_RECONCILE_INTERVAL_MS ?? "300000") || 300000);
const PROBE_INTERVAL_MS = Math.max(60000, Number(process.env.HEALTH_PROBE_INTERVAL_MS ?? "300000") || 300000);
const TACTIC_RETENTION_SCAN_INTERVAL_MS = Math.max(60000, Number(process.env.TACTIC_HISTORY_SCAN_INTERVAL_MS ?? String(6 * 3600000)) || 6 * 3600000);
const ORPHAN_SCAN_INTERVAL_MS = Math.max(60000, Number(process.env.ORPHAN_FILE_SCAN_INTERVAL_MS ?? String(6 * 3600000)) || 6 * 3600000);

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
 * transitions are conditional atomic writes, so duplicate executions no-op,
 * and maintenance stages are claimed atomically per cadence gate.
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
    const { bufferHealth, flushTelemetry } = await import("@/lib/telemetry");

    // Establish the connection once so the gate claims below don't each pay
    // server-selection latency on a cold instance.
    await connectDB();
    const now = new Date();
    const [rollupDue, probesDue, tacticRetentionDue, orphanScanDue] = await Promise.all([
      claimMaintenanceRun("telemetry-rollup-reconcile", ROLLUP_RECONCILE_INTERVAL_MS, now),
      claimMaintenanceRun("health-probes", PROBE_INTERVAL_MS, now),
      claimMaintenanceRun("tactic-history-retention-scan", TACTIC_RETENTION_SCAN_INTERVAL_MS, now),
      claimMaintenanceRun("orphan-file-scan", ORPHAN_SCAN_INTERVAL_MS, now),
    ]);

    // Lifecycle transitions run on EVERY tick — race-day status timing is the
    // minute-sensitive heart of the scheduler. Everything else is gated.
    const lifecyclePass = reconcileAll({ source: "cron" });

    const probesPass = probesDue
      ? import("@/lib/health-probes").then(({ runAllProbes }) => runAllProbes())
      : Promise.resolve(null);

    const tacticRetentionPass = tacticRetentionDue
      ? scanTacticHistoryRetention()
      : Promise.resolve(null);

    const orphanScanPass = orphanScanDue
      ? import("@/lib/files").then(({ scanOrphanFileRetention }) => scanOrphanFileRetention().catch(() => null))
      : Promise.resolve(null);

    // Continuous durable rollup repair: the reconciler persists its newest
    // fully-reconciled minute in MongoDB, so scheduler jitter or missed
    // invocations only delay — never skip — coverage, and catch-up is bounded
    // per invocation. The cadence gate controls pass frequency only; coverage
    // exactness is unaffected because every pass resumes from the durable cursor.
    const rollupPass = rollupDue
      ? Promise.all([import("@/lib/telemetry-rollup"), import("@/lib/telemetry")]).then(
          ([{ reconcileTelemetryDurable }, { TELEMETRY_ENV }]) => reconcileTelemetryDurable(TELEMETRY_ENV)
        )
      : Promise.resolve(null);

    const [result, probes, revisionRetention, fileRetention] = await Promise.all([
      lifecyclePass, probesPass, tacticRetentionPass, orphanScanPass,
    ]);
    const rollupReconciliation = await rollupPass.then((r) => r).catch(() => null);

    if (probes) {
      for (const pr of probes) {
        bufferHealth({ ts: new Date(), service: pr.service, ok: pr.ok, durMs: pr.durMs, detail: pr.detail });
      }
      void reportMaintenanceOutcome("health-probes", probes.every((p) => p.ok) ? "ok" : "degraded");
    }
    if (revisionRetention) void reportMaintenanceOutcome("tactic-history-retention-scan", `scanned:${revisionRetention.scanned}`);
    if (fileRetention) void reportMaintenanceOutcome("orphan-file-scan", `scanned:${fileRetention.scanned ?? 0} purged:${fileRetention.purged ?? 0}`);
    if (rollupReconciliation) void reportMaintenanceOutcome("telemetry-rollup-reconcile", rollupReconciliation.outcome);

    await flushTelemetry(); // cron is a reliable drain point even in zero-traffic periods
    // A completed pass can truthfully return 200 even when it transitions
    // nothing, but an engine-level failure must not look successful to an
    // external scheduler or HTTP monitor. Per-event failures and degraded
    // dependency probes remain visible in the JSON/telemetry instead.
    return NextResponse.json(
      {
        ok: !result.error, ...result,
        revisionRetention: revisionRetention ?? { outcome: tacticRetentionDue ? "error" : "not-due" },
        fileRetention: fileRetention ?? { outcome: orphanScanDue ? "error" : "not-due" },
        rollupReconciliation: rollupReconciliation
          ? { minutes: rollupReconciliation.minutes, rows: rollupReconciliation.rows, pendingMinutes: rollupReconciliation.pendingMinutes, outcome: rollupReconciliation.outcome }
          : { outcome: rollupDue ? "error" : "not-due" },
        probes: probes ? probes.map((p) => ({ service: p.service, ok: p.ok })) : { outcome: "not-due" },
        cadence: {
          rollupReconcileIntervalMs: ROLLUP_RECONCILE_INTERVAL_MS,
          probeIntervalMs: PROBE_INTERVAL_MS,
          tacticRetentionScanIntervalMs: TACTIC_RETENTION_SCAN_INTERVAL_MS,
          orphanScanIntervalMs: ORPHAN_SCAN_INTERVAL_MS,
        },
      },
      { status: result.error ? 503 : 200 },
    );
  } catch (err) {
    void logServerError("/api/cron/lifecycle", err);
    return NextResponse.json({ error: "reconciliation failed" }, { status: 500 });
  }
}

export const GET = withTelemetry("/api/cron/lifecycle", GET_handler);
