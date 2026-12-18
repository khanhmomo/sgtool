/**
 * Server error capture — thin compatibility shim over the centralized
 * telemetry layer. Previously this wrote to AppError with a raw
 * fire-and-forget promise (unsafe in serverless: the instance can freeze
 * before the write completes). Now it buffers into the telemetry pipeline,
 * which is flushed through Next.js `after()` after the response completes.
 * Never throws, never blocks. Secrets are never logged: only route,
 * normalized message, status, stack (sanitized).
 */
import { captureError } from "@/lib/telemetry";

export function logServerError(
  route: string,
  err: unknown,
  extra?: { status?: number; eventId?: string; eventName?: string }
): void {
  try {
    captureError({
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      category: "api",
      severity: (extra?.status ?? 500) >= 500 ? "error" : "warning",
      route,
      eventId: extra?.eventId,
    });
  } catch {
    // intentionally swallowed — logging must never break the request
  }
}
