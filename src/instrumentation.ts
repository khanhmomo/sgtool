/**
 * Next.js instrumentation hook — central server error capture for errors
 * that escape route handlers (RSC rendering failures, server actions,
 * anything the framework itself catches). Route-level errors are already
 * captured by withTelemetry; this is the safety net underneath everything.
 */
import type { Instrumentation } from "next";

export function register() {
  // No vendor SDK to initialize — our observability layer is self-hosted
  // MongoDB-backed and initializes lazily on first use.
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  try {
    const { captureError, flushTelemetry } = await import("@/lib/telemetry");
    captureError({
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      category: "api",
      severity: "error",
      route: context.routePath || request.path,
    });
    await flushTelemetry(); // awaited per Next.js docs — instance may freeze after
  } catch {
    // error reporting must never cascade
  }
};
