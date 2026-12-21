/**
 * Monitoring aggregation — reads the telemetry collections and produces the
 * honest operational picture for the System & Analytics tab.
 *
 * Honesty rules enforced here:
 *  - Percentiles are interpolated from exact per-minute latency histograms
 *    merged by addition — never averaged from other percentiles. Histogram
 *    interpolation is approximate within a bin width and labeled as such.
 *  - Zero samples means "no data / unknown", never green.
 *  - Zero errors means zero recorded errors — displayed with sample counts
 *    so missing coverage is distinguishable from health.
 *  - Availability is calculated only over windows with actual probe coverage.
 */
import { connectDB } from "./db";
import { TelemetryError, TelemetryRum, TelemetryHealth, TelemetryMinute, LifecycleRun, Event } from "./models";
import { histPercentile, HIST_SLOTS, minuteOf } from "./telemetry-rollup";
import { TELEMETRY_ENV, APP_VERSION, DEPLOY_REGION } from "./telemetry";

export type HealthState = "operational" | "degraded" | "critical" | "unknown" | "stale" | "not-monitored";

export const RANGE_MS: Record<string, number> = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "6h": 6 * 3_600_000,
  "24h": 24 * 3_600_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
};

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 100) / 100;
}

function stats(durations: number[]) {
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = durations.reduce((a, b) => a + b, 0);
  return {
    count: durations.length,
    avg: durations.length ? Math.round((sum / durations.length) * 100) / 100 : 0,
    p50: percentile(sorted, 50),
    p75: percentile(sorted, 75),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0,
  };
}


// ── shared lifecycle classification — THE single implementation ──────────
// Used by both the monitoring endpoint and the operational dashboard so the
// Command Center and System & Analytics can never contradict each other.
export interface LifecycleRunLike {
  createdAt: Date | string; finishedAt?: Date | string | null; durationMs: number; evaluated: number;
  transitioned: number; failed: number; error: string; source: string;
}
export const LIFECYCLE_EXPECTED_MS = 60_000;
export function lifecycleGraceMs(): number {
  return Number(process.env.LIFECYCLE_STALE_GRACE_MS ?? "180000") || 180000;
}

function timeOf(v: Date | string | null | undefined): number | null {
  if (!v) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Classify cron execution health. A run document is created when execution
 * starts and completed later; a serverless timeout therefore leaves behind a
 * run with no finishedAt. Treating that start timestamp as a successful run
 * would report a dead scheduler green, so only finished runs count as completed
 * evidence. A newly started unfinished run is neutral evidence; once it is
 * older than the normal cadence plus grace it is a failed execution.
 */
export function classifyLifecycle(runs: LifecycleRunLike[], nowMs = Date.now()): {
  state: HealthState;
  lastRun: Date | null;
  ageMs: number | null;
  schedulingDelay: number | null;
  consecutiveFailures: number;
  avgDurationMs: number | null;
  unfinishedRuns: number;
} {
  const cronRuns = runs.filter((r) => r.source === "cron");
  const completed = cronRuns.filter((r) => timeOf(r.finishedAt) !== null);
  const lastCompleted = completed[0] || null;
  const lastCompletedStart = timeOf(lastCompleted?.createdAt);
  const staleAfterMs = LIFECYCLE_EXPECTED_MS + lifecycleGraceMs();

  // Only unfinished runs newer than the latest completion represent current
  // scheduler health. Older interrupted runs are history, not a permanent failure.
  const currentUnfinished = cronRuns.filter((r) => {
    const started = timeOf(r.createdAt);
    return timeOf(r.finishedAt) === null && started !== null &&
      (lastCompletedStart === null || started > lastCompletedStart);
  });
  const expiredUnfinished = currentUnfinished.some((r) => {
    const started = timeOf(r.createdAt);
    return started !== null && nowMs - started > staleAfterMs;
  });

  let consecFail = 0;
  for (const r of completed) {
    if (r.error) consecFail++; else break;
  }

  // Freshness is based only on completed evidence. An unfinished start must
  // not reset the staleness clock and make a scheduler that never finishes look green.
  const age = lastCompletedStart !== null ? nowMs - lastCompletedStart : null;

  let state: HealthState;
  if (!cronRuns.length) state = "unknown";
  else if (expiredUnfinished) state = "critical";
  else if (!lastCompleted) state = "unknown"; // first run may legitimately be in progress
  else if (lastCompleted.error) state = "critical";
  else if (age !== null && age > staleAfterMs) state = "stale";
  else if (lastCompleted.failed > 0 || completed.slice(0, 5).some((r) => r.error)) state = "degraded";
  else state = "operational";

  return {
    state,
    lastRun: lastCompletedStart !== null ? new Date(lastCompletedStart) : null,
    ageMs: age,
    schedulingDelay: age !== null ? Math.max(0, age - LIFECYCLE_EXPECTED_MS) : null,
    consecutiveFailures: consecFail,
    avgDurationMs: completed.length
      ? Math.round(completed.reduce((a, r) => a + r.durationMs, 0) / completed.length)
      : null,
    unfinishedRuns: currentUnfinished.length,
  };
}



// user-facing traffic = photographer + team-leader + auth — the experience
// actual users have. Admin and internal monitoring traffic is excluded so the
// dashboard's own polling never masquerades as user experience.
const USER_FACING = new Set(["photographer", "team-leader", "auth"]);
const CATEGORIES = ["photographer", "team-leader", "admin", "internal", "cron", "auth", "other"] as const;

export async function getMonitoringData(rangeKey: string) {
  await connectDB();
  const rangeMs = RANGE_MS[rangeKey] || RANGE_MS["24h"];
  const since = new Date(Date.now() - rangeMs);
  const now = Date.now();
  const env = TELEMETRY_ENV;
  const envFilter = { env };

  // fixed-resolution bucket series — explicit nulls for empty buckets so the
  // charts render honest gaps instead of implying continuity
  const sinceMs = since.getTime();
  const span = now - sinceMs;
  const bucketMs = Math.max(60_000, Math.ceil(span / 60 / 60_000) * 60_000);
  const nBuckets = Math.ceil(span / bucketMs);

  interface LatencyAgg {
    count: number;
    sumMs?: number | null;
    maxMs?: number | null;
    hist?: number[];
  }
  interface EndpointAgg extends LatencyAgg {
    _id: { method: string; route: string };
    category?: string;
    errors: number;
    clientErrors: number;
    s2xx: number;
    s3xx: number;
    s4xx: number;
    s5xx: number;
    first5xxTs: Date | null;
    lastRequest: Date;
  }
  interface EndpointHalfAgg extends LatencyAgg { _id: { method: string; route: string; half: number } }
  interface CategoryAgg extends LatencyAgg { _id: string; errors: number }
  interface OverallAgg extends LatencyAgg { _id: string | null; errors?: number }
  interface BucketAgg extends LatencyAgg { _id: number; errors: number }
  interface UploadAgg extends LatencyAgg { _id: null; bytes: number; opFail: number }
  interface DbOpAgg extends LatencyAgg { _id: string; errors: number }
  interface DbOverallAgg extends LatencyAgg { _id: null; errors: number; slowCount: number }
  interface DbBucketAgg extends LatencyAgg { _id: number }
  interface ApiFacet {
    endpoints: EndpointAgg[];
    endpointHalves: EndpointHalfAgg[];
    overall: OverallAgg[];
    categories: CategoryAgg[];
    userFacing: OverallAgg[];
    buckets: BucketAgg[];
    uploads: UploadAgg[];
  }
  interface DbFacet { ops: DbOpAgg[]; overall: DbOverallAgg[]; buckets: DbBucketAgg[] }

  const roundMs = (value: number | null | undefined) => Math.round((value || 0) * 100) / 100;
  // Percentiles are interpolated from merged exact histogram bin counts.
  // Means use exact sums/counts; maxima are exact. Interpolation error is
  // bounded by the width of the hit bin and labeled in percentileMethod.
  const aggStats = (row?: Partial<LatencyAgg>) => {
    const hist = row?.hist || [];
    const count = row?.count || 0;
    return {
      count,
      avg: count ? roundMs((row?.sumMs || 0) / count) : 0,
      p50: histPercentile(hist, 50),
      p75: histPercentile(hist, 75),
      p95: histPercentile(hist, 95),
      p99: histPercentile(hist, 99),
      max: roundMs(row?.maxMs),
    };
  };

  // Minute-rollups are pre-aggregated at write time, so every counter here is
  // a plain sum of exact values. Histogram slots merge by addition — the one
  // correct way to combine distribution data — and percentile interpolation
  // happens once, in-process, on the final merged histogram of each group.
  const histSum: Record<string, unknown> = {};
  for (let i = 0; i < HIST_SLOTS; i++) histSum[`hist${i}`] = { $sum: `$hist.h${i}` };
  const latencyGroup = {
    count: { $sum: "$count" },
    sumMs: { $sum: "$sumMs" },
    maxMs: { $max: "$maxMs" },
    ...histSum,
  };
  const errorCount = { errors: { $sum: "$errorCount" } };

  // Upload stage rows ride along in this pipeline: every endpoint/total facet
  // filters keys by ^/ so only the uploads facet ever sees upload: keys (IA-10).
  const matchWindow = { ...envFilter, kind: { $in: ["api", "stage"] }, minute: { $gte: minuteOf(since) } };
  const midpoint = new Date(sinceMs + span / 2);
  const apiAggregatePromise = TelemetryMinute.aggregate([
    { $match: matchWindow },
    {
      $addFields: {
        timeBucket: { $floor: { $divide: [{ $subtract: ["$minute", since] }, bucketMs] } },
        windowHalf: { $cond: [{ $lt: ["$minute", midpoint] }, 0, 1] },
      },
    },
    {
      $facet: {
        endpoints: [
          { $match: { key: { $regex: "^/" } } },
          {
            $group: {
              _id: { method: "$method", route: "$key" },
              category: { $last: "$category" },
              ...latencyGroup,
              ...errorCount,
              clientErrors: { $sum: "$clientErrors" },
              s2xx: { $sum: "$s2xx" },
              s3xx: { $sum: "$s3xx" },
              s4xx: { $sum: "$s4xx" },
              s5xx: { $sum: "$s5xx" },
              first5xxTs: { $min: "$first5xxTs" },
              lastRequest: { $max: "$lastTs" },
            },
          },
        ],
        endpointHalves: [
          { $match: { key: { $regex: "^/" } } },
          {
            $group: {
              _id: { method: "$method", route: "$key", half: "$windowHalf" },
              ...latencyGroup,
            },
          },
        ],
        overall: [
          { $match: { key: { $regex: "^/" } } },
          { $group: { _id: null, ...latencyGroup, ...errorCount } },
        ],
        categories: [
          { $match: { key: { $regex: "^/" } } },
          { $group: { _id: "$category", ...latencyGroup, ...errorCount } },
        ],
        userFacing: [
          { $match: { key: { $regex: "^/" }, category: { $in: [...USER_FACING] } } },
          { $group: { _id: null, ...latencyGroup, ...errorCount } },
        ],
        buckets: [
          { $match: { key: { $regex: "^/" } } },
          { $group: { _id: "$timeBucket", ...latencyGroup, ...errorCount } },
        ],
        uploads: [
          { $match: { key: { $regex: "^upload:" } } },
          {
            $group: {
              _id: null,
              ...latencyGroup,
              bytes: { $sum: "$bytes" },
              opFail: { $sum: "$opFail" },
            },
          },
        ],
      },
    },
  ]).allowDiskUse(true).exec() as unknown as Promise<ApiFacet[]>;

  // Database operation statistics roll up from the same minute documents —
  // write-time increments already unfolded request waterfall spans into db
  // operation buckets, so no raw-row unwind happens here at all.
  const dbAggregatePromise = TelemetryMinute.aggregate([
    { $match: { ...envFilter, kind: "db", minute: { $gte: minuteOf(since) } } },
    {
      $addFields: {
        timeBucket: { $floor: { $divide: [{ $subtract: ["$minute", since] }, bucketMs] } },
      },
    },
    {
      $facet: {
        ops: [
          {
            $group: {
              _id: "$key",
              ...latencyGroup,
              errors: { $sum: "$errorCount" },
            },
          },
        ],
        overall: [
          {
            $group: {
              _id: null,
              ...latencyGroup,
              errors: { $sum: "$errorCount" },
              slowCount: { $sum: "$slowCount" },
            },
          },
        ],
        buckets: [{ $group: { _id: "$timeBucket", ...latencyGroup } }],
      },
    },
  ]).allowDiskUse(true).exec() as unknown as Promise<DbFacet[]>;

  const [apiAggRows, dbAggRows, rumSamples, healthSamples, errorGroups, lifecycleRuns] = await Promise.all([
    apiAggregatePromise,
    dbAggregatePromise,
    TelemetryRum.find({ ...envFilter, ts: { $gte: since } }).sort({ ts: 1 }).lean(),
    TelemetryHealth.find({ ...envFilter, ts: { $gte: since } }).sort({ ts: 1 }).lean(),
    TelemetryError.find(envFilter).sort({ last: -1 }).limit(200).lean(),
    LifecycleRun.find({}).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  // reshape per-slot sums (hist0..histN) into one merged histogram array per row
  const reshape = <T,>(rows: T[]): T[] => {
    for (const row of rows || []) {
      const r = row as Record<string, unknown>;
      const hist: number[] = [];
      for (let i = 0; i < HIST_SLOTS; i++) {
        hist.push(Number(r[`hist${i}`]) || 0);
        delete r[`hist${i}`];
      }
      r.hist = hist;
    }
    return rows || [];
  };
  const apiRaw = apiAggRows[0] || {
    endpoints: [], endpointHalves: [], overall: [], categories: [], userFacing: [], buckets: [], uploads: [],
  };
  const dbRaw = dbAggRows[0] || { ops: [], overall: [], buckets: [] };
  const apiAgg: ApiFacet = {
    endpoints: reshape(apiRaw.endpoints),
    endpointHalves: reshape(apiRaw.endpointHalves),
    overall: reshape(apiRaw.overall),
    categories: reshape(apiRaw.categories),
    userFacing: reshape(apiRaw.userFacing),
    buckets: reshape(apiRaw.buckets),
    uploads: reshape(apiRaw.uploads),
  };
  const dbAgg: DbFacet = {
    ops: reshape(dbRaw.ops),
    overall: reshape(dbRaw.overall),
    buckets: reshape(dbRaw.buckets),
  };

  // ── API endpoint performance table ──
  const halfByEndpoint = new Map<string, Map<number, EndpointHalfAgg>>();
  for (const row of apiAgg.endpointHalves) {
    const key = `${row._id.method} ${row._id.route}`;
    if (!halfByEndpoint.has(key)) halfByEndpoint.set(key, new Map());
    halfByEndpoint.get(key)!.set(row._id.half, row);
  }
  const endpoints = apiAgg.endpoints.map((row) => {
    const key = `${row._id.method} ${row._id.route}`;
    const st = aggStats(row);
    // trend: compare server-computed p50 in the first and second half of the
    // window. Each half is measured from its own raw samples; no percentile is
    // synthesized from the whole-window percentile.
    const halves = halfByEndpoint.get(key);
    const first = halves?.get(0);
    const second = halves?.get(1);
    let trend: "up" | "down" | "flat" = "flat";
    if ((first?.count || 0) >= 4 && (second?.count || 0) >= 4) {
      const firstP50 = aggStats(first).p50;
      const secondP50 = aggStats(second).p50;
      if (secondP50 > firstP50 * 1.3 && secondP50 - firstP50 > 50) trend = "up";
      else if (firstP50 > secondP50 * 1.3 && firstP50 - secondP50 > 50) trend = "down";
    }
    return {
      endpoint: key, ...st,
      errorRate: row.count ? Math.round((row.errors / row.count) * 1000) / 10 : 0,
      clientErrorRate: row.count ? Math.round((row.clientErrors / row.count) * 1000) / 10 : 0,
      lastRequest: row.lastRequest, trend,
    };
  }).sort((a, b) => b.p95 - a.p95);

  // ── API totals + status distribution + time series ──
  const dist = apiAgg.endpoints.reduce(
    (a, row) => ({
      s2xx: a.s2xx + row.s2xx,
      s3xx: a.s3xx + row.s3xx,
      s4xx: a.s4xx + row.s4xx,
      s5xx: a.s5xx + row.s5xx,
    }),
    { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 }
  );
  const apiStats = aggStats(apiAgg.overall[0]);
  const totalReq = apiStats.count;
  const first5xxTs = apiAgg.endpoints.reduce<Date | null>((best, row) => {
    if (!row.first5xxTs) return best;
    if (!best || new Date(row.first5xxTs).getTime() < new Date(best).getTime()) return row.first5xxTs;
    return best;
  }, null);
  const windowMin = Math.max(1, rangeMs / 60000);
  const rpm = Math.round((totalReq / windowMin) * 100) / 100;

  // ── traffic composition by request category ──
  const categoryRows = new Map(apiAgg.categories.map((row) => [row._id, row]));
  const byCategory = CATEGORIES.map((cat) => {
    const row = categoryRows.get(cat);
    const st = aggStats(row);
    const errors = row?.errors || 0;
    return {
      category: cat, ...st,
      errors,
      errorRate: st.count ? Math.round((errors / st.count) * 1000) / 10 : 0,
    };
  }).filter((c) => c.count > 0);
  const userFacingRow = apiAgg.userFacing[0];
  const userStats = aggStats(userFacingRow);
  const user5xx = userFacingRow?.errors || 0;

  const latBuckets: ({ t: number; avg: number; p50: number; p95: number; count: number } | null)[] = [];
  const thrBuckets: ({ t: number; total: number; errors: number } | null)[] = [];
  const bucketByIndex = new Map(apiAgg.buckets.map((row) => [row._id, row]));
  for (let i = 0; i < nBuckets; i++) {
    const t = sinceMs + i * bucketMs;
    const row = bucketByIndex.get(i);
    const st = aggStats(row);
    latBuckets.push(row ? { t, avg: st.avg, p50: st.p50, p95: st.p95, count: st.count } : null);
    thrBuckets.push(row ? { t, total: st.count, errors: row.errors } : null);
  }
  const series = thrBuckets;
  const latSeries = latBuckets;

  // ── database metrics ──
  const dbOverall = dbAgg.overall[0];
  const dbStats = aggStats(dbOverall);
  const dbErrors = dbOverall?.errors || 0;
  const dbSampleCount = dbStats.count;
  const slowCount = dbOverall?.slowCount || 0;
  const dbOps = dbAgg.ops.map((row) => ({
    op: row._id, ...aggStats(row), errors: row.errors,
  })).sort((a, b) => b.p95 - a.p95).slice(0, 15);
  const dbBucketByIndex = new Map(dbAgg.buckets.map((row) => [row._id, row]));
  const dbLatSeries: ({ t: number; avg: number; p50: number; p95: number; count: number } | null)[] = [];
  for (let i = 0; i < nBuckets; i++) {
    const row = dbBucketByIndex.get(i);
    const st = aggStats(row);
    dbLatSeries.push(row ? { t: sinceMs + i * bucketMs, avg: st.avg, p50: st.p50, p95: st.p95, count: st.count } : null);
  }

  // ── uploads ──
  // Rollups carry exact attempt and failure counters per minute; success
  // bytes equal total bytes because failed uploads store nothing.
  const uploadRow = apiAgg.uploads[0];
  const uploadAttempts = uploadRow?.count || 0;
  const uploadFailed = uploadRow?.opFail || 0;
  const uploadSucceeded = Math.max(0, uploadAttempts - uploadFailed);
  const uploadStats = {
    attempts: uploadAttempts,
    succeeded: uploadSucceeded,
    failed: uploadFailed,
    successRate: uploadAttempts ? Math.round((uploadSucceeded / uploadAttempts) * 1000) / 10 : null,
    bytes: uploadRow?.bytes || 0,
    ...aggStats(uploadRow),
  };

  // ── RUM ──
  interface RumDoc { type: string; name: string; value: number; route: string; device: string; browser: string; navType: string; ts: Date }
  const rum = rumSamples as unknown as RumDoc[];
  const vitals = ["LCP", "FCP", "INP", "CLS", "TTFB"].map((name) => {
    const rows = rum.filter((r) => r.type === "web-vital" && r.name === name);
    return { name, samples: rows.length, ...stats(rows.map((r) => r.value)) };
  });
  const navs = rum.filter((r) => r.type === "navigation");
  const navStats = stats(navs.map((n) => n.value));
  const navByRoute = new Map<string, number[]>();
  for (const n of navs) {
    if (!navByRoute.has(n.route)) navByRoute.set(n.route, []);
    navByRoute.get(n.route)!.push(n.value);
  }
  const navRoutes = [...navByRoute.entries()].map(([route, vals]) => ({
    route, ...stats(vals),
  })).sort((a, b) => b.count - a.count).slice(0, 12);
  const jsErrors = rum.filter((r) => r.type === "js-error").length;
  // device/browser splits for LCP
  const lcpRows = rum.filter((r) => r.type === "web-vital" && r.name === "LCP");
  const byDevice = ["mobile", "desktop", "tablet"].map((d) => {
    const rows = lcpRows.filter((r) => r.device === d);
    return { device: d, samples: rows.length, ...stats(rows.map((r) => r.value)) };
  }).filter((d) => d.samples > 0);

  // ── service health classification ──
  interface HealthDoc { ts: Date; service: string; ok: boolean; durMs: number; detail: string }
  const health = healthSamples as unknown as HealthDoc[];
  const services = ["database", "storage", "auth"];
  // Probes are cadence-gated (default every 5 minutes — see the cron route).
  // The freshness threshold must follow the actual configured cadence:
  // tightening it would mark healthy services permanently stale, loosening it
  // would hide a dead probe pipeline. Neither is acceptable.
  const EXPECTED_INTERVAL_MS = Math.max(60000, Number(process.env.HEALTH_PROBE_INTERVAL_MS ?? "300000") || 300000);
  const GRACE = 3; // consecutive-missing-tick tolerance before "stale"
  const serviceMatrix = services.map((svc) => {
    const rows = health.filter((h) => h.service === svc);
    if (!rows.length) {
      return {
        service: svc, state: "unknown" as HealthState, samples: 0,
        availability: null as number | null, lastSuccess: null as Date | null,
        lastSample: null as Date | null, failureRate: null as number | null,
        detail: "no probe data in window — cron probes may not be configured",
      };
    }
    const okRows = rows.filter((r) => r.ok);
    const last = rows[rows.length - 1];
    const lastOk = okRows.length ? okRows[okRows.length - 1] : null;
    const availability = Math.round((okRows.length / rows.length) * 1000) / 10;
    const failureRate = Math.round(((rows.length - okRows.length) / rows.length) * 1000) / 10;
    const sinceLastSample = now - last.ts.getTime();
    const staleMs = EXPECTED_INTERVAL_MS * (GRACE + 1);
    // consecutive failures at the tail
    let consecFail = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (!rows[i].ok) consecFail++; else break;
    }
    let state: HealthState;
    if (sinceLastSample > staleMs) state = "stale";
    else if (consecFail >= 3 || failureRate > 50) state = "critical";
    else if (consecFail > 0 || failureRate > 5) state = "degraded";
    else state = "operational";
    return {
      service: svc, state, samples: rows.length, availability, lastSuccess: lastOk?.ts || null,
      lastSample: last.ts, failureRate, detail: last.detail || "",
      p95: stats(rows.filter((r) => r.ok).map((r) => r.durMs)).p95,
    };
  });

  // availability over fixed windows — only where coverage exists
  const availabilityWindows = ["1h", "24h", "7d", "30d"].map((w) => {
    const wSince = new Date(now - (RANGE_MS[w] || 0));
    const out: Record<string, number | null> = {};
    for (const svc of services) {
      // probes are per-minute; a window may extend past the range filter —
      // query within the loaded samples only, honesty through null
      const rows = health.filter((h) => h.service === svc && h.ts >= wSince);
      out[svc] = rows.length ? Math.round((rows.filter((r) => r.ok).length / rows.length) * 1000) / 10 : null;
    }
    return { window: w, ...out };
  });

  // ── lifecycle engine health ──
  const runs = lifecycleRuns as unknown as LifecycleRunLike[];
  const cls = classifyLifecycle(runs, now);
  const cronRuns = runs.filter((r) => r.source === "cron");
  const lastCron = cronRuns[0] || null;
  const lifecycleAge = cls.ageMs;
  const lifecycle = {
    state: cls.state,
    lastRun: cls.lastRun,
    ageMs: cls.ageMs,
    expectedIntervalMs: LIFECYCLE_EXPECTED_MS,
    schedulingDelay: cls.schedulingDelay,
    consecutiveFailures: cls.consecutiveFailures,
    recentRuns: runs.slice(0, 30).map((r) => ({
      at: r.createdAt, finishedAt: r.finishedAt || null, durationMs: r.durationMs, evaluated: r.evaluated,
      transitioned: r.transitioned, failed: r.failed, error: r.error || null, source: r.source,
    })),
    avgDurationMs: cls.avgDurationMs,
    unfinishedRuns: cls.unfinishedRuns,
  };

  // ── incident detection — minimum samples, consecutive requirements, recovery ──
  const incidents: {
    severity: "critical" | "warning"; service: string; title: string;
    detail: string; since: Date | null; active: boolean;
  }[] = [];
  const MIN_SAMPLES = 5;
  const isProd = env === "production";
  const fivexx = dist.s5xx;
  if (totalReq >= MIN_SAMPLES * 4 && fivexx / totalReq > 0.05) {
    incidents.push({
      severity: fivexx / totalReq > 0.2 ? "critical" : "warning",
      service: "api", active: true,
      title: "Elevated API error rate",
      detail: `${Math.round((fivexx / totalReq) * 1000) / 10}% of ${totalReq} requests returned 5xx in window`,
      since: first5xxTs,
    });
  }
  if (apiStats.count >= MIN_SAMPLES * 4 && apiStats.p95 > 3000) {
    incidents.push({
      severity: apiStats.p95 > 8000 ? "critical" : "warning",
      service: "api", active: true, title: "API latency degradation",
      detail: `p95 ${apiStats.p95}ms across ${apiStats.count} requests`, since: null,
    });
  }
  const staleServices = serviceMatrix.filter((svc) => svc.state === "stale");
  for (const svc of serviceMatrix) {
    if (svc.state === "critical") {
      incidents.push({
        severity: "critical", service: svc.service, active: true,
        title: `${svc.service} connectivity failing`,
        detail: svc.detail || `failure rate ${svc.failureRate}% over ${svc.samples} probes`,
        since: svc.lastSuccess,
      });
    }
  }
  // grouping: simultaneous probe staleness across services is ONE incident —
  // the shared detection mechanism (the scheduler) is evidence of relatedness,
  // but we do not claim the scheduler is the confirmed root cause
  if (!isProd) {
    // stale probe reporting in dev/preview reflects absent cron scheduling —
    // the services themselves are measured by the probes that DID run
    staleServices.length = 0;
  }
  if (staleServices.length === 1) {
    incidents.push({
      severity: "warning", service: staleServices[0].service, active: true,
      title: `${staleServices[0].service} monitoring stale`,
      detail: "health probes have not run recently — the cron scheduler may be down",
      since: staleServices[0].lastSample,
    });
  } else if (staleServices.length > 1) {
    incidents.push({
      severity: "warning", service: staleServices.map((s) => s.service).join(", "), active: true,
      title: `Monitoring freshness — ${staleServices.length} services stale`,
      detail: `probes for ${staleServices.map((s) => s.service).join(", ")} stopped reporting in the same window — consistent with a scheduler outage, root cause unconfirmed`,
      since: staleServices[0].lastSample,
    });
  }
  if ((lifecycle.state === "stale" || lifecycle.state === "critical") && (isProd || lifecycle.state === "critical")) {
    // outside production, stale-but-never-failing lifecycle means cron simply
    // isn't scheduled here — expected environment topology, not an outage
    incidents.push({
      severity: lifecycle.state === "critical" ? "critical" : "warning",
      service: "lifecycle", active: true,
      title: lifecycle.state === "critical" ? "Lifecycle reconciliation failing" : "Lifecycle reconciliation overdue",
      detail: lifecycle.state === "critical"
        ? (lastCron?.error || "execution errors")
        : `last run ${Math.round((lifecycleAge || 0) / 60000)}min ago, expected every 1min`,
      since: lastCron ? new Date(lastCron.createdAt) : null,
    });
  }
  if (uploadStats.attempts >= 3 && uploadStats.successRate !== null && uploadStats.successRate < 70) {
    incidents.push({
      severity: "warning", service: "storage", active: true,
      title: "Repeated upload failures",
      detail: `${uploadStats.failed} of ${uploadStats.attempts} uploads failed in window`,
      since: null,
    });
  }
  // prioritize incidents affecting live events
  const liveEvents = await Event.find({ status: "live" }).select("_id name").lean();
  const liveIds = new Set(liveEvents.map((e) => String(e._id)));
  const liveAffected = (errorGroups as unknown as { eventId?: string; count: number }[])
    .filter((e) => e.eventId && liveIds.has(e.eventId) && !(e as { resolvedAt?: Date | null }).resolvedAt);
  if (liveAffected.length) {
    incidents.unshift({
      severity: "critical", service: "events", active: true,
      title: "Errors affecting live events",
      detail: `${liveAffected.length} distinct error group(s) touching currently live events`,
      since: null,
    });
  }

  // ── incident acknowledgement state — persistent across recomputation ──
  // incidents are derived from current telemetry, so identity is a stable key
  // of title+service; acknowledgements live in their own small collection
  const { IncidentAck } = await import("./models");
  const ackRows = await IncidentAck.find({ env }).lean() as unknown as { key: string; ackedAt: Date; ackedBy: string; note?: string }[];
  const ackMap = new Map(ackRows.map((a) => [a.key, a]));
  const incidentsFinal = incidents.map((inc) => {
    const key = `${inc.service}|${inc.title}`;
    const ack = ackMap.get(key);
    return { ...inc, key, ackedAt: ack?.ackedAt || null, ackedBy: ack?.ackedBy || null, ackNote: ack?.note || null };
  });

  // ── observation persistence — resolution history survives the condition
  // clearing. Upsert active incidents, resolve anything no longer detected.
  // Bounded: one small document per distinct incident key, keyed unique.
  const { IncidentRecord } = await import("./models");
  const nowD = new Date();
  try {
    const activeKeys = new Set(incidentsFinal.map((i) => i.key));
    await Promise.all(incidentsFinal.map((inc) =>
      IncidentRecord.updateOne(
        { key: inc.key, env },
        {
          $set: { title: inc.title, service: inc.service, severity: inc.severity, detail: inc.detail, lastSeen: nowD, active: true, resolvedAt: null },
          $setOnInsert: { firstSeen: nowD },
        },
        { upsert: true }
      )
    ));
    await IncidentRecord.updateMany(
      { env, active: true, key: { $nin: [...activeKeys] } },
      { $set: { active: false, resolvedAt: nowD } }
    );
  } catch { /* observation persistence must never break the monitoring read */ }
  const records = await IncidentRecord.find({ env }).lean() as unknown as { key: string; firstSeen: Date; lastSeen: Date; active: boolean; resolvedAt: Date | null }[];
  const recMap = new Map(records.map((r) => [r.key, r]));
  const incidentsEnriched = incidentsFinal.map((inc) => {
    const rec = recMap.get(inc.key);
    return { ...inc, firstSeen: rec?.firstSeen || null, lastSeen: rec?.lastSeen || null };
  });
  const resolvedIncidents = records
    .filter((r) => !r.active)
    .sort((a, b) => new Date(b.resolvedAt || 0).getTime() - new Date(a.resolvedAt || 0).getTime())
    .slice(0, 20)
    .map((r) => ({ ...r, durationMs: new Date(r.resolvedAt || r.lastSeen).getTime() - new Date(r.firstSeen).getTime() }));

  // ── error groups with investigation metadata ──
  const errors = (errorGroups as unknown as {
    fingerprint: string; category: string; severity: string; message: string; stack?: string;
    route?: string; eventId?: string; count: number; first: Date; last: Date;
    resolvedAt?: Date | null; ackedAt?: Date | null; regressions: number; ver: string;
  }[]).map((e) => ({
    ...e, affectsLiveEvent: !!(e.eventId && liveIds.has(e.eventId)),
    status: e.resolvedAt ? "resolved" : e.ackedAt ? "acknowledged" : "open",
  }));

  // ── coverage matrix — honest accounting of what is measured vs blocked ──
  const coverage = [
    { metric: "API request latency/volume/status", state: "partial", note: "API routes plus the high-traffic dynamic public-event and workspace pages are wrapped; percentiles interpolate exact merged per-minute histograms, never cross-endpoint averages" },
    { metric: "Database query latency/volume/errors", state: "instrumented", note: "mongoose middleware; request-correlated waterfall spans plus standalone background-operation samples" },
    { metric: "Database connectivity health", state: "instrumented", note: "per-minute cron probe" },
    { metric: "Storage reachability", state: "instrumented", note: "per-minute HEAD probe plus configuration presence; does not prove write credentials" },
    { metric: "Upload success/duration/bytes", state: "instrumented", note: "storage-write timing in upload handlers" },
    { metric: "Lifecycle engine executions", state: "instrumented", note: "completed runs recorded incl. no-op runs; total DB outage appears missing/stale rather than green" },
    { metric: "Core Web Vitals (real users)", state: "instrumented", note: "web-vitals beacon, 50% default sampling" },
    { metric: "Client navigation duration", state: "instrumented", note: "click-to-paint measurement" },
    { metric: "JavaScript runtime errors", state: "instrumented", note: "window error + unhandledrejection" },
    { metric: "Error grouping/investigation", state: "instrumented", note: "fingerprinted groups, ack/resolve/regression" },
    { metric: "Connection pool statistics", state: "partial", note: "driver pool events not yet exported — mongoose abstraction hides pool metrics" },
    { metric: "Function cold starts/memory/CPU", state: "blocked", note: "requires Vercel observability APIs or runtime drains — serverless instances cannot self-measure cold starts" },
    { metric: "External probe-independent uptime", state: "blocked", note: "complete hosting outages are invisible to in-app probes — needs an external monitor (e.g. cron-job.org pingback)" },
    { metric: "Map tile provider health", state: "partial", note: "visible only through client resource errors, no active probing" },
    { metric: "Analytics ingestion pipeline", state: "partial", note: "pageview write failures surface as API errors; no synthetic ingestion check yet" },
    { metric: "Gmail SMTP delivery", state: "not-monitored", note: "integrated for account/denial email; delivery and quota require the operator synthetic check or provider console" },
    { metric: "Gemini camera-check API", state: "not-monitored", note: "generation failures surface as request errors; no automatic probe because validating generation would consume approved quota" },
  ];

  return {
    generatedAt: new Date(),
    env, version: APP_VERSION, region: DEPLOY_REGION,
    range: rangeKey,
    percentileMethod: "per-minute exact latency histograms merged by addition with linear within-bin percentile interpolation; counts, rates, means and maxima are exact — percentiles are approximate within one histogram-bin width, never averaged across endpoints or buckets",
    api: {
      total: totalReq, rpm, distribution: dist, ...apiStats,
      errorRate: totalReq ? Math.round((fivexx / totalReq) * 1000) / 10 : 0,
      throughputSeries: series, latencySeries: latSeries, bucketMs,
      composition: byCategory,
      userFacing: {
        ...userStats,
        errorRate: userStats.count ? Math.round((user5xx / userStats.count) * 1000) / 10 : 0,
      },
    },
    endpoints,
    db: {
      ...dbStats, errors: dbErrors, slowCount,
      errorRate: dbSampleCount ? Math.round((dbErrors / dbSampleCount) * 1000) / 10 : 0,
      ops: dbOps, latencySeries: dbLatSeries,
      qpm: Math.round((dbSampleCount / windowMin) * 100) / 100,
    },
    uploads: uploadStats,
    rum: {
      vitals, navigation: { samples: navs.length, ...navStats, byRoute: navRoutes },
      jsErrors, byDevice,
    },
    services: serviceMatrix,
    availabilityWindows,
    lifecycle,
    incidents: incidentsEnriched,
    resolvedIncidents,
    errors: errors.slice(0, 100),
    coverage,
  };
}
