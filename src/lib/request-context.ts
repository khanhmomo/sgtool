/**
 * Request-scoped tracing context — AsyncLocalStorage propagation from the
 * instrumented route wrapper down through everything the handler awaits.
 * Database middleware, auth, and other instrumented stages record spans into
 * the CURRENT request's context, producing real waterfall traces instead of
 * fictional latency breakdowns.
 *
 * Span data is bounded: only timing + operation names, never parameters.
 */
import { AsyncLocalStorage } from "async_hooks";

export interface Span {
  kind: "db" | "auth" | "external" | "stage";
  name: string;          // e.g. "events.find", "session lookup"
  startOffsetMs: number; // relative to request start
  durMs: number;
  error?: boolean;
}

export interface RequestContext {
  reqId: string;
  route: string;
  startTime: number;
  spans: Span[];
}

// Next.js dev/prod bundles instantiate modules once per layer (route-handler
// graph vs. shared-lib graph) — a module-local ALS instance would NOT be shared
// between the instrumentation wrapper and the mongoose middleware. Pinning the
// instance on globalThis guarantees exactly one context store per process.
const g = globalThis as unknown as { __sgtoolReqALS?: AsyncLocalStorage<RequestContext> };
if (!g.__sgtoolReqALS) g.__sgtoolReqALS = new AsyncLocalStorage<RequestContext>();
const als = g.__sgtoolReqALS;

const MAX_SPANS = 40; // bounded — a pathological loop can't explode the sample document

export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return als.run(ctx, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return als.getStore();
}

/** Record a span into the current request context. Returns false when the
 * bounded waterfall is already full so callers can choose a lossless fallback. */
export function recordSpan(kind: Span["kind"], name: string, startOffsetMs: number, durMs: number, error?: boolean): boolean {
  const ctx = als.getStore();
  if (!ctx || ctx.spans.length >= MAX_SPANS) return false;
  ctx.spans.push({ kind, name, startOffsetMs, durMs: Math.round(durMs * 100) / 100, error });
  return true;
}

/**
 * Time an async stage inside the current request. Usage:
 *   const result = await traceStage("auth", "session lookup", () => requireUser());
 * No-op outside a request context — zero cost to uninstrumented callers.
 */
export async function traceStage<T>(kind: Span["kind"], name: string, fn: () => Promise<T>): Promise<T> {
  const ctx = als.getStore();
  if (!ctx) return fn();
  const start = performance.now();
  let err = false;
  try {
    return await fn();
  } catch (e) {
    err = true;
    throw e;
  } finally {
    recordSpan(kind, name, start - ctx.startTime, performance.now() - start, err);
  }
}

// ---------- request classification ----------
// Route-based approximation — documented limitation: admins using the
// operational API surface (e.g. /api/events) classify as team-leader-facing
// because the ROUTE serves both. Classification never reassigns traffic
// retroactively; it is a capture-time property of the request path.

export type RequestCategory =
  | "photographer"      // public photographer-facing endpoints
  | "team-leader"       // authenticated workspace endpoints
  | "admin"             // admin-only operational/monitoring reads
  | "internal"          // telemetry ingestion and monitoring self-traffic
  | "cron"              // scheduled jobs
  | "auth"              // authentication infrastructure
  | "other";

export function classifyRequest(route: string): RequestCategory {
  if (route.startsWith("/api/cron")) return "cron";
  if (route.startsWith("/api/telemetry")) return "internal";
  if (route.startsWith("/api/admin")) return "admin";
  if (route.startsWith("/api/public") || route.startsWith("/api/e/") || route.startsWith("/e/")) return "photographer";
  if (route.startsWith("/api/auth") || route === "/api/register") return "auth";
  if (route.startsWith("/events/") || route.startsWith("/dashboard")) return "team-leader";
  if (route.startsWith("upload:")) return "team-leader";
  if (route.startsWith("/api/")) return "team-leader";
  return "other";
}
