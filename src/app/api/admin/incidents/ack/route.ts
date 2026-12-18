import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { connectDB } from "@/lib/db";
import { IncidentAck } from "@/lib/models";
import { TELEMETRY_ENV } from "@/lib/telemetry";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/incidents/ack — acknowledge a derived incident.
 * Acknowledgement means "a human is investigating" — it NEVER marks the
 * underlying measured condition resolved. Incidents resolve themselves when
 * the measurement clears. DELETE removes the acknowledgement.
 */
async function POST_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { key, note } = await req.json().catch(() => ({}));
  if (!key || typeof key !== "string" || key.length > 300) {
    return NextResponse.json({ error: "incident key required" }, { status: 400 });
  }
  await connectDB();
  await IncidentAck.updateOne(
    { key, env: TELEMETRY_ENV },
    { $set: { ackedAt: new Date(), ackedBy: user.acronym || user.email, note: typeof note === "string" ? note.slice(0, 500) : "" } },
    { upsert: true }
  );
  return NextResponse.json({ ok: true });
}

async function DELETE_handler(req: Request) {
  const user = await requireUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (!key) return NextResponse.json({ error: "key required" }, { status: 400 });
  await connectDB();
  await IncidentAck.deleteOne({ key, env: TELEMETRY_ENV });
  return NextResponse.json({ ok: true });
}

export const POST = withTelemetry("/api/admin/incidents/ack", POST_handler);
export const DELETE = withTelemetry("/api/admin/incidents/ack", DELETE_handler);
