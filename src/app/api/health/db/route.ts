import { NextResponse } from "next/server";
import mongoose, { type Connection } from "mongoose";

// Diagnostic endpoint — answers "can this runtime reach MongoDB at all?"
// Uses a FRESH connection (not the cached app one) with a short timeout so
// failures surface in seconds rather than hanging for 30s+.
export async function GET() {
  const uri = process.env.MONGODB_URI || "";
  if (!uri) {
    return NextResponse.json({ ok: false, stage: "config", error: "MONGODB_URI is not set" });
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
    });
  } finally {
    if (conn) await conn.close().catch(() => {});
  }
}
