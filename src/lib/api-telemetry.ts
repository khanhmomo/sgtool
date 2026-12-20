/**
 * API route instrumentation. `withTelemetry` wraps a route handler:
 * high-resolution monotonic timing, status capture, error capture, and a
 * serverless-safe flush via `after()` — telemetry writes NEVER touch the
 * response critical path.
 *
 * Overhead per request: one `performance.now()` pair plus object allocation
 * (~microseconds). The DB write happens after the response is sent.
 */
import { after } from "next/server";
import { NextResponse } from "next/server";
import { bufferRequest, captureError, flushTelemetry } from "./telemetry";
import { runWithRequestContext, getRequestContext, classifyRequest, type Span } from "./request-context";

let reqCounter = 0;
export function newRequestId(): string {
  // compact, collision-safe enough for correlation within an instance + timestamp
  return `${Date.now().toString(36)}${(reqCounter++ % 1296).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: Request, ctx?: any) => Promise<Response> | Response;

/**
 * Wrap a route handler. `route` must be the NORMALIZED route pattern
 * (e.g. "/api/events/[id]") — never the concrete URL, so event ids do not
 * explode the metric cardinality.
 */
export function withTelemetry(route: string, handler: Handler): Handler {
  return async (req: Request, ctx?: unknown) => {
    const start = performance.now();
    const reqId = newRequestId();
    const reqCtx = { reqId, route, startTime: start, spans: [] as Span[] };
    let status = 500;
    let res: Response;
    // Exactly one logical request row is recorded per invocation, whether the
    // handler returns or throws (IA-10) — a thrown 500 must appear in request
    // and error-rate counters exactly like a returned one.
    try {
      res = await runWithRequestContext(reqCtx, () => handler(req, ctx));
      status = res.status;
    } catch (err) {
      status = 500;
      captureError({
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
        category: "api",
        severity: "error",
        route,
        reqId,
      });
      const url = new URL(req.url);
      bufferRequest({
        ts: new Date(),
        route,
        method: req.method,
        status,
        durMs: performance.now() - start,
        ok: false,
        kind: "api",
        reqId,
        eventId: extractEventId(url),
        category: classifyRequest(route),
        spans: reqCtx.spans.length ? reqCtx.spans.slice(0, 40) : undefined,
      } as Parameters<typeof bufferRequest>[0]);
      scheduleFlush();
      throw err; // preserve original behavior — telemetry never swallows app errors
    }
    const durMs = performance.now() - start;
    // server errors also get captured from non-throwing handlers (status-based)
    if (status >= 500) {
      captureError({
        message: `HTTP ${status} from ${route}`,
        category: "api",
        severity: status >= 500 ? "error" : "warning",
        route,
        reqId,
      });
    }
    {
      const url = new URL(req.url);
      const spans = getRequestContext()?.spans || reqCtx.spans;
      bufferRequest({
        ts: new Date(),
        route,
        method: req.method,
        status,
        durMs,
        ok: status < 500,
        kind: "api",
        reqId,
        eventId: extractEventId(url),
        category: classifyRequest(route),
        // real waterfall data: measured stage timings — never estimated
        spans: spans.length ? spans.slice(0, 40) : undefined,
      } as Parameters<typeof bufferRequest>[0]);
    }
    scheduleFlush();
    return res;
  };
}


function controlFlowStatus(err: unknown): number | null {
  const digest = (err as { digest?: unknown })?.digest;
  if (typeof digest !== "string") return null;
  if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")) {
    const status = Number(digest.split(";").pop());
    return Number.isInteger(status) ? status : 404;
  }
  if (digest.startsWith("NEXT_REDIRECT")) {
    // Redirect digests end with a trailing semicolon after the status.
    const parts = digest.split(";").filter(Boolean);
    const status = Number(parts[parts.length - 1]);
    return Number.isInteger(status) && status >= 300 ? status : 307;
  }
  return null;
}

/**
 * Measure a dynamic server-rendered page's auth/data-loading phase as one
 * logical request and correlate its database middleware spans. API routes use
 * withTelemetry above; pages do not have a Response object, so Next
 * control-flow throws (notFound/redirect) are translated to their real HTTP
 * statuses and rethrown unchanged. Streaming serialization time outside the
 * server component body is not claimed by this measurement.
 */
export async function withPageTelemetry<T>(route: string, handler: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const reqId = newRequestId();
  const reqCtx = { reqId, route, startTime: start, spans: [] as Span[] };
  let status = 200;
  try {
    return await runWithRequestContext(reqCtx, handler);
  } catch (err) {
    status = controlFlowStatus(err) ?? 500;
    if (status >= 500) {
      captureError({
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
        category: "api",
        severity: "error",
        route,
        reqId,
      });
    }
    throw err;
  } finally {
    const durMs = performance.now() - start;
    {
      bufferRequest({
        ts: new Date(),
        route,
        method: "GET",
        status,
        durMs,
        ok: status < 500,
        kind: "api",
        reqId,
        category: classifyRequest(route),
        spans: reqCtx.spans.length ? reqCtx.spans.slice(0, 40) : undefined,
      } as Parameters<typeof bufferRequest>[0]);
    }
    scheduleFlush();
  }
}

function extractEventId(url: URL): string {
  // correlation only — the 24-hex id itself is not sensitive (already in the URL the user sees)
  const m = url.pathname.match(/\/api\/events\/([0-9a-f]{24})/);
  return m ? m[1] : "";
}

function scheduleFlush() {
  try {
    after(async () => {
      await flushTelemetry();
    });
  } catch {
    // after() outside a request context — drop silently, next request flushes
  }
}

/** Convenience JSON error response that keeps the original pattern in routes. */
export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}
