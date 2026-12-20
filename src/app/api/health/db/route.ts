import { NextResponse } from "next/server";
import mongoose, { type Connection } from "mongoose";
import { withTelemetry } from "@/lib/api-telemetry";
import { requireAdmin } from "@/auth";

// Diagnostic endpoint — answers "can this runtime reach MongoDB at all?"
// Uses a FRESH connection (not the cached app one) with a short timeout so
// failures surface in seconds rather than hanging for 30s+.
// Gated: leaks infrastructure details (host, error strings). Admin session
// or the cron secret (for outage-time curl diagnostics, when login itself
// may be DB-dependent).
async function GET_handler(req: Request) {
  const cronAuth = req.headers.get("authorization") || "";
  const cronOk = !!process.env.CRON_SECRET && cronAuth === `Bearer ${process.env.CRON_SECRET}`;
  if (!cronOk) {
    const admin = await requireAdmin();
    if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const uri = process.env.MONGODB_URI || "";
  if (!uri) {
    return NextResponse.json({ ok: false, stage: "config", error: "MONGODB_URI is not set" }, { status: 503 });
  }
  const started = Date.now();
  let conn: Connection | null = null;
  try {
    conn = await mongoose.createConnection(uri, {
      serverSelectionTimeoutMS: 6000,
      connectTimeoutMS: 6000,
      socketTimeoutMS: 6000,
      bufferCommands: false,
    }).asPromise();
    const admin = conn.db!.admin();
    const ping = await admin.ping();
    return NextResponse.json({
      ok: true,
      ms: Date.now() - started,
      ping: !!ping,
      host: conn.host,
      db: conn.name,
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      stage: "connect",
      ms: Date.now() - started,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    }, { status: 503 });
  } finally {
    if (conn) await conn.close().catch(() => {});
  }
}

export const GET = withTelemetry("/api/health/db", GET_handler);
