import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/events/[id]/spot-log — lightweight poll of the location logs only.
// Photographer sends are external append-only writes: they don't flow through
// the workspace PATCH machinery, so the course tab polls this small payload
// instead of relying on full-event sync.
async function GET_handler(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const event = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] }
  ).select("locationLogs").lean();
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  return NextResponse.json({ logs: (event as { locationLogs?: unknown[] }).locationLogs || [] });
}

// DELETE /api/events/[id]/spot-log — body: { logId }
// Removes one photographer location log from the event. Owner, co-leader,
// or admin only.
async function DELETE_handler(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { logId } = await req.json().catch(() => ({}));
  if (!logId) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const res = await Event.updateOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] },
    { $pull: { locationLogs: { id: String(logId) } } }
  );
  if (!res.matchedCount) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export const GET = withTelemetry("/api/events/[id]/spot-log", GET_handler);
export const DELETE = withTelemetry("/api/events/[id]/spot-log", DELETE_handler);
