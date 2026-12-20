import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, FileDoc } from "@/lib/models";
import { serializeFile } from "@/lib/serialize";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

/** Owner of the file, a co-leader of its event, or an admin. */
async function canManage(user: { id: string; role?: string }, doc: { ownerId: unknown; eventId?: unknown }) {
  if (user.role === "admin") return true;
  if (String(doc.ownerId) === String(user.id)) return true;
  if (!doc.eventId) return false;
  const ev = await Event.findById(doc.eventId).select("teamLeaders").lean();
  return !!ev && (ev.teamLeaders || []).some((t: unknown) => String(t) === String(user.id));
}

async function PATCH_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));

  await connectDB();
  const doc = await FileDoc.findById(id);
  if (!doc || !(await canManage(user, doc))) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  if (typeof body.hidden === "boolean") doc.hidden = body.hidden;
  if (typeof body.description === "string") doc.description = body.description;
  await doc.save();

  return NextResponse.json({ ok: true, file: serializeFile(doc) });
}

async function DELETE_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  await connectDB();
  const doc = await FileDoc.findById(id);
  if (!doc || !(await canManage(user, doc))) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  // Best-effort removal of the stored object (R2 / local dev disk)
  try {
    const { removeStoredObject } = await import("@/lib/files");
    await removeStoredObject(doc.url);
  } catch (e) {
    console.error("file delete storage", e); // still remove metadata
  }

  await FileDoc.deleteOne({ _id: id });
  return NextResponse.json({ ok: true });
}

export const PATCH = withTelemetry("/api/files/[id]", PATCH_handler);
export const DELETE = withTelemetry("/api/files/[id]", DELETE_handler);
