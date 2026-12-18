/**
 * Central observability layer — metrics, error tracking, health samples.
 *
 * Design constraints honored here:
 *  - Never blocks or breaks application requests: every write path is
 *    try/catched, buffered, and flushed through Next.js `after()` (the
 *    serverless-safe post-response mechanism — NOT a fire-and-forget promise).
 *  - Never stores secrets: no headers, cookies, bodies, query params, or
 *    database documents. Only normalized route names, operation types,
 *    durations, statuses, and coarse classifications.
 *  - Bounded growth: TTL indexes on every collection, retention configurable
 *    through env vars. Raw request samples are the percentile source — at
 *    this app's traffic volume (tens of req/min) exact percentiles from
 *    samples are both honest and cheap; documented scaling path is
 *    minute-bucket histograms when volume grows.
 *  - No recursion: telemetry ingestion routes and telemetry-owned DB
 *    collections are excluded from instrumentation.
 */

// ---------- environment / version identity ----------

export const TELEMETRY_ENV =
  process.env.VERCEL_ENV || (process.env.NODE_ENV === "production" ? "production" : "development");
export const APP_VERSION =
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) ||
  process.env.npm_package_version ||
  "dev";
export const DEPLOY_REGION = process.env.VERCEL_REGION || "local";

// Sample rate for request telemetry, 0..1. Low-traffic app → default 1 (keep everything).
export const REQUEST_SAMPLE_RATE = Math.min(1, Math.max(0, Number(process.env.TELEMETRY_SAMPLE_RATE ?? "1") || 1));
// RUM is higher volume per pageview — default sample 50%.
export const RUM_SAMPLE_RATE = Math.min(1, Math.max(0, Number(process.env.TELEMETRY_RUM_SAMPLE_RATE ?? "0.5") || 0.5));

// Retention (days) — configurable starting points per spec.
export const RETENTION = {
  requestsDays: Number(process.env.TELEMETRY_REQUESTS_RETENTION_DAYS ?? "7") || 7,
  errorsDays: Number(process.env.TELEMETRY_ERRORS_RETENTION_DAYS ?? "30") || 30,
  rumDays: Number(process.env.TELEMETRY_RUM_RETENTION_DAYS ?? "30") || 30,
  healthDays: Number(process.env.TELEMETRY_HEALTH_RETENTION_DAYS ?? "30") || 30,
};

// ---------- types ----------

export interface RequestSample {
  ts: Date;
  route: string;      // normalized, e.g. /api/events/[id]
  method: string;
  status: number;
  durMs: number;      // high-resolution monotonic measurement
  ok: boolean;
  kind: "api" | "db";
  op?: string;        // db: normalized operation e.g. "events.find"
  env: string;
  ver: string;
  reqId?: string;
  eventId?: string;
  bytes?: number;
  category?: string;
  spans?: { kind: string; name: string; startOffsetMs: number; durMs: number; error?: boolean }[];
}

export interface ErrorRecord {
  fingerprint: string;
  category: string;   // api | client | db | auth | upload | cron | ingest | external
  severity: "info" | "warning" | "error" | "critical";
  message: string;
  stack?: string;     // sanitized — first frames, no query strings
  route?: string;
  eventId?: string;
  env: string;
  ver: string;
  reqId?: string;
  count: number;
  first: Date;
  last: Date;
  resolvedAt?: Date | null;
  ackedAt?: Date | null;
  regressions: number;
}

export interface RumSample {
  ts: Date;
  type: "web-vital" | "navigation" | "js-error" | "resource-error";
  name: string;       // LCP | FCP | INP | CLS | TTFB | route-change | ...
  value: number;
  route: string;      // normalized page route
  device: string;     // mobile | desktop | tablet
  browser: string;    // chrome | safari | firefox | edge | other
  navType?: string;   // cold | client | tab
  env: string;
  ver: string;
}

export interface HealthSample {
  ts: Date;
  service: string;    // database | storage | auth | lifecycle | ingest | ...
  ok: boolean;
  durMs: number;
  detail?: string;    // coarse status, never secrets
  env: string;
}

// ---------- fingerprinting ----------

/** Stable error fingerprint: normalized message + first meaningful stack frame. */
export function fingerprint(message: string, stack?: string, route?: string): string {
  const normMsg = message
    .replace(/[0-9a-f]{16,}/gi, "<hex>")       // object ids, hashes
    .replace(/\d+/g, "<n>")                     // numbers
    .replace(/\s+/g, " ")
    .slice(0, 120);
  const frame = (stack || "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("at ") && !l.includes("node_modules") && !l.includes("node:"));
  const normFrame = (frame || "").replace(/\(.*?\)/g, "").replace(/\d+:\d+/g, "");
  const raw = `${normMsg}|${normFrame}|${route || ""}`;
  // FNV-1a-ish hex digest — stable, dependency-free
  let h1 = 0x811c9dc5, h2 = 0x1000193;
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ raw.charCodeAt(raw.length - 1 - i), 0x01000193) >>> 0;
  }
  return h1.toString(16) + h2.toString(16);
}

/** Strip query strings, ids, and absolute paths from a stack trace. */
export function sanitizeStack(stack: string | undefined, maxFrames = 8): string | undefined {
  if (!stack) return undefined;
  return stack
    .split("\n")
    .slice(0, maxFrames)
    .map((l) => l.replace(/\?[^\s)]*/g, "").replace(/[0-9a-f]{24}/g, "<id>"))
    .join("\n")
    .slice(0, 2000);
}

// ---------- in-memory buffer + flush ----------

interface Buffer {
  requests: RequestSample[];
  errors: ErrorRecord[];         // already-fingerprinted upsert candidates
  rum: RumSample[];
  health: HealthSample[];
  dbOps: RequestSample[];        // db operation samples from driver monitoring
}

const g = globalThis as unknown as { _telemetryBuffer?: Buffer };
const buf: Buffer = g._telemetryBuffer || { requests: [], errors: [], rum: [], health: [], dbOps: [] };
g._telemetryBuffer = buf;

const BUFFER_CAP = 500;
function push<T>(arr: T[], item: T) {
  if (arr.length < BUFFER_CAP) arr.push(item);
}

export function bufferRequest(s: Omit<RequestSample, "env" | "ver">) {
  push(buf.requests, { ...s, env: TELEMETRY_ENV, ver: APP_VERSION });
}
export function bufferDbOp(s: Omit<RequestSample, "env" | "ver">) {
  push(buf.dbOps, { ...s, env: TELEMETRY_ENV, ver: APP_VERSION });
}
export function bufferRum(s: Omit<RumSample, "env" | "ver">) {
  push(buf.rum, { ...s, env: TELEMETRY_ENV, ver: APP_VERSION });
}
export function bufferHealth(s: Omit<HealthSample, "env">) {
  push(buf.health, { ...s, env: TELEMETRY_ENV });
}

export interface CaptureErrorInput {
  message: string;
  stack?: string;
  category: ErrorRecord["category"];
  severity?: ErrorRecord["severity"];
  route?: string;
  eventId?: string;
  reqId?: string;
}

export function captureError(e: CaptureErrorInput) {
  const fp = fingerprint(e.message, e.stack, e.route);
  const now = new Date();
  push(buf.errors, {
    fingerprint: fp,
    category: e.category,
    severity: e.severity || "error",
    message: e.message.slice(0, 500),
    stack: sanitizeStack(e.stack),
    route: e.route,
    eventId: e.eventId,
    env: TELEMETRY_ENV,
    ver: APP_VERSION,
    reqId: e.reqId,
    count: 1,
    first: now,
    last: now,
    regressions: 0,
  });
}

/**
 * Flush buffered telemetry to MongoDB. Designed to be awaited inside
 * `after()` — never inside the request critical path. Failures are swallowed
 * by design: monitoring must never break the application.
 */
export async function flushTelemetry(): Promise<{ flushed: number }> {
  const requests = buf.requests.splice(0).concat(buf.dbOps.splice(0));
  const errors = buf.errors.splice(0);
  const rum = buf.rum.splice(0);
  const health = buf.health.splice(0);
  const total = requests.length + errors.length + rum.length + health.length;
  if (!total) return { flushed: 0 };
  try {
    const { connectDB } = await import("./db");
    const { TelemetryRequest, TelemetryError, TelemetryRum, TelemetryHealth } = await import("./models");
    await connectDB();
    const ops: Promise<unknown>[] = [];
    if (requests.length) ops.push(TelemetryRequest.insertMany(requests, { ordered: false }).catch(() => null));
    if (rum.length) ops.push(TelemetryRum.insertMany(rum, { ordered: false }).catch(() => null));
    if (health.length) ops.push(TelemetryHealth.insertMany(health, { ordered: false }).catch(() => null));
    if (errors.length) {
      ops.push(
        ...errors.map((e) =>
          TelemetryError.updateOne(
            { fingerprint: e.fingerprint, env: e.env },
            {
              $inc: { count: 1 },
              $max: { last: e.last },
              $min: { first: e.first },
              $setOnInsert: {
                category: e.category, severity: e.severity,
                route: e.route, eventId: e.eventId, env: e.env,
              },
              // latest occurrence wins for diagnostic content; ver updates as deploys change
              $set: { ver: e.ver, message: e.message, stack: e.stack },
            },
            { upsert: true }
          ).catch(() => null)
        )
      );
      // regression pass — reopen resolved fingerprints that reappeared
      ops.push(
        TelemetryError.updateMany(
          { fingerprint: { $in: errors.map((e) => e.fingerprint) }, resolvedAt: { $ne: null } },
          { $set: { resolvedAt: null }, $inc: { regressions: 1 } }
        ).catch(() => null)
      );
    }
    await Promise.all(ops);
    return { flushed: total };
  } catch {
    return { flushed: 0 };
  }
}

/** Drain stats for tests/diagnostics. */
export function bufferDepth() {
  return {
    requests: buf.requests.length, dbOps: buf.dbOps.length, errors: buf.errors.length,
    rum: buf.rum.length, health: buf.health.length,
  };
}
