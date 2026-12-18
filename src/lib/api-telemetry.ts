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
import { bufferRequest, captureError, flushTelemetry, REQUEST_SAMPLE_RATE } from "./telemetry";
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
    if (Math.random() < REQUEST_SAMPLE_RATE) {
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
