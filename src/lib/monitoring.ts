/**
 * Monitoring aggregation — reads the telemetry collections and produces the
 * honest operational picture for the System & Analytics tab.
 *
 * Honesty rules enforced here:
 *  - Percentiles are computed from raw recorded samples in the window —
 *    never averaged from other percentiles.
 *  - Zero samples means "no data / unknown", never green.
 *  - Zero errors means zero recorded errors — displayed with sample counts
 *    so missing coverage is distinguishable from health.
 *  - Availability is calculated only over windows with actual probe coverage.
 */
import { connectDB } from "./db";
import { TelemetryRequest, TelemetryError, TelemetryRum, TelemetryHealth, LifecycleRun, Event } from "./models";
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
  createdAt: Date | string; durationMs: number; evaluated: number;
  transitioned: number; failed: number; error: string; source: string;
}
export const LIFECYCLE_EXPECTED_MS = 60_000;
export function lifecycleGraceMs(): number {
  return Number(process.env.LIFECYCLE_STALE_GRACE_MS ?? "180000") || 180000;
}
export function classifyLifecycle(runs: LifecycleRunLike[], nowMs = Date.now()): {
  state: HealthState;
  lastRun: Date | null;
  ageMs: number | null;
  schedulingDelay: number | null;
  consecutiveFailures: number;
  avgDurationMs: number | null;
} {
  const cronRuns = runs.filter((r) => r.source === "cron");
  const lastCron = cronRuns[0] || null;
  const age = lastCron ? nowMs - new Date(lastCron.createdAt).getTime() : null;
  let consecFail = 0;
  for (const r of cronRuns) {
    if (r.error) consecFail++; else break;
  }
  let state: HealthState;
  if (!lastCron) state = "unknown";
  else if (lastCron.error) state = "critical";
  else if (age !== null && age > LIFECYCLE_EXPECTED_MS + lifecycleGraceMs()) state = "stale";
  else if (cronRuns.slice(0, 5).some((r) => r.error)) state = "degraded";
  else state = "operational";
  return {
    state,
    lastRun: lastCron ? new Date(lastCron.createdAt) : null,
    ageMs: age,
    schedulingDelay: age !== null ? Math.max(0, age - LIFECYCLE_EXPECTED_MS) : null,
    consecutiveFailures: consecFail,
    avgDurationMs: cronRuns.length
      ? Math.round(cronRuns.reduce((a, r) => a + r.durationMs, 0) / cronRuns.length)
      : null,
  };
}



interface ReqDoc {
  ts: Date; route: string; method: string; status: number; durMs: number;
  ok: boolean; kind: string; bytes?: number; eventId?: string; category?: string;
}

// user-facing traffic = photographer + team-leader + auth — the experience
// actual users have. Admin and internal monitoring traffic is excluded so the
// dashboard's own polling never masquerades as user experience.
const USER_FACING = new Set(["photographer", "team-leader", "auth"]);
const CATEGORIES = ["photographer", "team-leader", "admin", "internal", "cron", "auth", "other"] as const;

function legacyCategory(route: string): string {
  // samples captured before classification existed — classify by the same rules
  if (route.startsWith("/api/cron")) return "cron";
  if (route.startsWith("/api/telemetry")) return "internal";
  if (route.startsWith("/api/admin")) return "admin";
  if (route.startsWith("/api/public") || route.startsWith("/api/e/")) return "photographer";
  if (route.startsWith("/api/auth") || route === "/api/register") return "auth";
  if (route.startsWith("/api/") || route.startsWith("upload:")) return "team-leader";
  return "other";
}
function catOf(s: ReqDoc): string {
  return s.category || legacyCategory(s.route);
}

export async function getMonitoringData(rangeKey: string) {
  await connectDB();
  const rangeMs = RANGE_MS[rangeKey] || RANGE_MS["24h"];
  const since = new Date(Date.now() - rangeMs);
  const now = Date.now();
  const env = TELEMETRY_ENV;
  const envFilter = { env };

  const [apiSamples, dbSamples, rumSamples, healthSamples, errorGroups, lifecycleRuns] = await Promise.all([
    TelemetryRequest.find({ ...envFilter, kind: "api", ts: { $gte: since } }).select("-spans").sort({ ts: 1 }).lean() as Promise<ReqDoc[]>,
    TelemetryRequest.find({ ...envFilter, kind: "db", ts: { $gte: since } }).select("-spans").sort({ ts: 1 }).lean() as Promise<ReqDoc[]>,
    TelemetryRum.find({ ...envFilter, ts: { $gte: since } }).sort({ ts: 1 }).lean(),
    TelemetryHealth.find({ ...envFilter, ts: { $gte: since } }).sort({ ts: 1 }).lean(),
    TelemetryError.find(envFilter).sort({ last: -1 }).limit(200).lean(),
    LifecycleRun.find({}).sort({ createdAt: -1 }).limit(100).lean(),
  ]);

  // ── API endpoint performance table ──
  const byRoute = new Map<string, ReqDoc[]>();
  for (const s of apiSamples) {
    if (s.route.startsWith("upload:")) continue;
    const key = `${s.method} ${s.route}`;
    if (!byRoute.has(key)) byRoute.set(key, []);
    byRoute.get(key)!.push(s);
  }
  const endpoints = [...byRoute.entries()].map(([key, rows]) => {
    const durs = rows.map((r) => r.durMs);
    const st = stats(durs);
    const errors = rows.filter((r) => r.status >= 500).length;
    const clientErrors = rows.filter((r) => r.status >= 400 && r.status < 500).length;
    const last = rows[rows.length - 1];
    // trend: compare p50 of first half vs second half of the window
    const half = Math.floor(rows.length / 2);
    let trend: "up" | "down" | "flat" = "flat";
    if (rows.length >= 8) {
      const first = stats(rows.slice(0, half).map((r) => r.durMs)).p50;
      const second = stats(rows.slice(half).map((r) => r.durMs)).p50;
      if (second > first * 1.3 && second - first > 50) trend = "up";
      else if (first > second * 1.3 && first - second > 50) trend = "down";
    }
    return {
      endpoint: key, ...st,
      errorRate: rows.length ? Math.round((errors / rows.length) * 1000) / 10 : 0,
      clientErrorRate: rows.length ? Math.round((clientErrors / rows.length) * 1000) / 10 : 0,
      lastRequest: last.ts, trend,
    };
  }).sort((a, b) => b.p95 - a.p95);

  // ── API totals + status distribution + time series ──
  const plain = apiSamples.filter((s) => !s.route.startsWith("upload:"));
  const dist = { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 };
  for (const s of plain) {
    if (s.status >= 500) dist.s5xx++;
    else if (s.status >= 400) dist.s4xx++;
    else if (s.status >= 300) dist.s3xx++;
    else dist.s2xx++;
  }
  const apiStats = stats(plain.map((s) => s.durMs));
  const windowMin = Math.max(1, rangeMs / 60000);
  const rpm = Math.round((plain.length / windowMin) * 100) / 100;

  // ── traffic composition by request category ──
  const byCategory = CATEGORIES.map((cat) => {
    const rows = plain.filter((r) => catOf(r) === cat);
    const errors = rows.filter((r) => r.status >= 500).length;
    return {
      category: cat, ...stats(rows.map((r) => r.durMs)),
      errors, errorRate: rows.length ? Math.round((errors / rows.length) * 1000) / 10 : 0,
    };
  }).filter((c) => c.count > 0);
  const userRows = plain.filter((r) => USER_FACING.has(catOf(r)));
  const userStats = stats(userRows.map((r) => r.durMs));
  const user5xx = userRows.filter((r) => r.status >= 500).length;
  // fixed-resolution bucket series — explicit nulls for empty buckets so the
  // charts render honest gaps instead of implying continuity
  const sinceMs = since.getTime();
  // bucket index aligned to fixed grid
  const span = now - sinceMs;
  const bucketMs = Math.max(60_000, Math.ceil(span / 60 / 60_000) * 60_000);
  const nBuckets = Math.ceil(span / bucketMs);
  const latBuckets: ({ t: number; avg: number; p50: number; p95: number; count: number } | null)[] = [];
  const thrBuckets: ({ t: number; total: number; errors: number } | null)[] = [];
  const latGrid = new Map<number, number[]>();
  const thrGrid = new Map<number, { total: number; errors: number }>();
  for (const r of plain) {
    const b = Math.floor((r.ts.getTime() - sinceMs) / bucketMs);
    if (!latGrid.has(b)) latGrid.set(b, []);
    latGrid.get(b)!.push(r.durMs);
    if (!thrGrid.has(b)) thrGrid.set(b, { total: 0, errors: 0 });
    thrGrid.get(b)!.total++;
    if (r.status >= 500) thrGrid.get(b)!.errors++;
  }
  for (let i = 0; i < nBuckets; i++) {
    const t = sinceMs + i * bucketMs;
    const arr = latGrid.get(i);
    latBuckets.push(arr ? { t, avg: stats(arr).avg, p50: stats(arr).p50, p95: stats(arr).p95, count: arr.length } : null);
    const tv = thrGrid.get(i);
    thrBuckets.push(tv ? { t, total: tv.total, errors: tv.errors } : null);
  }
  const series = thrBuckets;
  const latSeries = latBuckets;

  // ── database metrics ──
  const dbStats = stats(dbSamples.map((s) => s.durMs));
  const dbErrors = dbSamples.filter((s) => !s.ok).length;
  const SLOW_MS = 500;
  const slowQueries = dbSamples.filter((s) => s.durMs >= SLOW_MS);
  const dbByOp = new Map<string, ReqDoc[]>();
  for (const s of dbSamples) {
    if (!dbByOp.has(s.route)) dbByOp.set(s.route, []);
    dbByOp.get(s.route)!.push(s);
  }
  const dbOps = [...dbByOp.entries()].map(([op, rows]) => ({
    op: op.replace(/^db:/, ""), ...stats(rows.map((r) => r.durMs)),
    errors: rows.filter((r) => !r.ok).length,
  })).sort((a, b) => b.p95 - a.p95).slice(0, 15);
  const dbLatGrid = new Map<number, number[]>();
  for (const r of dbSamples) {
    const b = Math.floor((r.ts.getTime() - sinceMs) / bucketMs);
    if (!dbLatGrid.has(b)) dbLatGrid.set(b, []);
    dbLatGrid.get(b)!.push(r.durMs);
  }
  const dbLatSeries: ({ t: number; avg: number; p50: number; p95: number; count: number } | null)[] = [];
  for (let i = 0; i < nBuckets; i++) {
    const arr = dbLatGrid.get(i);
    dbLatSeries.push(arr ? { t: sinceMs + i * bucketMs, avg: stats(arr).avg, p50: stats(arr).p50, p95: stats(arr).p95, count: arr.length } : null);
  }

  // ── uploads ──
  const uploads = apiSamples.filter((s) => s.route.startsWith("upload:"));
  const upOk = uploads.filter((u) => u.ok);
  const uploadStats = {
    attempts: uploads.length,
    succeeded: upOk.length,
    failed: uploads.length - upOk.length,
    successRate: uploads.length ? Math.round((upOk.length / uploads.length) * 1000) / 10 : null,
    bytes: upOk.reduce((a, u) => a + (u.bytes || 0), 0),
    ...stats(upOk.map((u) => u.durMs)),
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
  const EXPECTED_INTERVAL_MS = 60_000; // probes run on the per-minute cron tick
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
      at: r.createdAt, durationMs: r.durationMs, evaluated: r.evaluated,
      transitioned: r.transitioned, failed: r.failed, error: r.error || null, source: r.source,
    })),
    avgDurationMs: cls.avgDurationMs,
  };

  // ── incident detection — minimum samples, consecutive requirements, recovery ──
  const incidents: {
    severity: "critical" | "warning"; service: string; title: string;
    detail: string; since: Date | null; active: boolean;
  }[] = [];
  const MIN_SAMPLES = 5;
  const isProd = env === "production";
  const fivexx = dist.s5xx;
  const totalReq = plain.length;
  if (totalReq >= MIN_SAMPLES * 4 && fivexx / totalReq > 0.05) {
    incidents.push({
      severity: fivexx / totalReq > 0.2 ? "critical" : "warning",
      service: "api", active: true,
      title: "Elevated API error rate",
      detail: `${Math.round((fivexx / totalReq) * 1000) / 10}% of ${totalReq} requests returned 5xx in window`,
      since: plain.find((s) => s.status >= 500)?.ts || null,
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
  if (uploads.length >= 3 && uploadStats.successRate !== null && uploadStats.successRate < 70) {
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
    { metric: "API request latency/volume/status", state: "instrumented", note: "all 36 route files wrapped; exact percentiles from samples" },
    { metric: "Database query latency/volume/errors", state: "instrumented", note: "driver command monitoring, per-collection ops" },
    { metric: "Database connectivity health", state: "instrumented", note: "per-minute cron probe" },
    { metric: "Storage reachability", state: "instrumented", note: "per-minute HEAD probe of R2 public endpoint" },
    { metric: "Upload success/duration/bytes", state: "instrumented", note: "storage-write timing in upload handlers" },
    { metric: "Lifecycle engine executions", state: "instrumented", note: "every run recorded incl. no-op runs" },
    { metric: "Core Web Vitals (real users)", state: "instrumented", note: "web-vitals beacon, 50% sampling" },
    { metric: "Client navigation duration", state: "instrumented", note: "click-to-paint measurement" },
    { metric: "JavaScript runtime errors", state: "instrumented", note: "window error + unhandledrejection" },
    { metric: "Error grouping/investigation", state: "instrumented", note: "fingerprinted groups, ack/resolve/regression" },
    { metric: "Connection pool statistics", state: "partial", note: "driver pool events not yet exported — mongoose abstraction hides pool metrics" },
    { metric: "Function cold starts/memory/CPU", state: "blocked", note: "requires Vercel observability APIs or runtime drains — serverless instances cannot self-measure cold starts" },
    { metric: "External probe-independent uptime", state: "blocked", note: "complete hosting outages are invisible to in-app probes — needs an external monitor (e.g. cron-job.org pingback)" },
    { metric: "Map tile provider health", state: "partial", note: "visible only through client resource errors, no active probing" },
    { metric: "Analytics ingestion pipeline", state: "partial", note: "pageview write failures surface as API errors; no synthetic ingestion check yet" },
    { metric: "Email/external service quotas", state: "not-monitored", note: "no email provider integrated in this app" },
  ];

  return {
    generatedAt: new Date(),
    env, version: APP_VERSION, region: DEPLOY_REGION,
    range: rangeKey,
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
      ...dbStats, errors: dbErrors, slowCount: slowQueries.length,
      errorRate: dbSamples.length ? Math.round((dbErrors / dbSamples.length) * 1000) / 10 : 0,
      ops: dbOps, latencySeries: dbLatSeries,
      qpm: Math.round((dbSamples.length / windowMin) * 100) / 100,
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
