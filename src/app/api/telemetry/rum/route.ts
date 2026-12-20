/**
 * RUM ingestion endpoint — deliberately NOT wrapped in withTelemetry
 * (monitoring must not observe itself). Validates and buffers client
 * telemetry, flushes via after(). Rejects malformed/oversized payloads.
 * No authentication: the data is non-sensitive coarse telemetry, and
 * photographer/TL public pages must be able to send it. Write-only — there
 * is no read path here, so abuse can cost storage but never leak data;
 * retention TTLs bound that cost.
 */
import { after, NextResponse } from "next/server";
import { bufferRum, captureError, flushTelemetry } from "@/lib/telemetry";
import { clientIp, rateLimit } from "@/lib/rate-limit";

const VALID_TYPES = new Set(["web-vital", "navigation", "js-error", "resource-error"]);
const MAX_VALUE = 120000; // anything above 2 minutes is a broken measurement

export async function POST(req: Request) {
  // Write-only endpoint: limiting cannot leak data and a rejected beacon only
  // reduces monitoring volume. It bounds abuse of the Mongo-backed ingestion path.
  if (!rateLimit(`rum:${clientIp(req)}`, 120, 60_000)) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const type = String(body.type || "");
  const name = String(body.name || "").slice(0, 200);
  const value = Number(body.value);
  if (!VALID_TYPES.has(type) || !name || !isFinite(value) || value < 0 || value > MAX_VALUE) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const sample = {
    ts: new Date(),
    type: type as "web-vital" | "navigation" | "js-error" | "resource-error",
    name,
    value,
    route: String(body.route || "").slice(0, 120),
    device: String(body.device || "").slice(0, 20),
    browser: String(body.browser || "").slice(0, 20),
    navType: String(body.navType || "").slice(0, 20),
  };
  bufferRum(sample);
  // client-side errors also feed the centralized error tracker
  if (type === "js-error") {
    captureError({
      message: name,
      category: "client",
      severity: "error",
      route: sample.route,
    });
  }
  try {
    after(() => flushTelemetry());
  } catch {
    // outside request context — next flush drains
  }
  return NextResponse.json({ ok: true });
}
