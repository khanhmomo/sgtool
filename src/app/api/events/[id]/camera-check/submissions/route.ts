import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, CameraCheckSubmission } from "@/lib/models";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/events/[id]/camera-check/submissions — photographer check-ins for
// this event, newest first. Polling fallback for the SSE stream.
async function GET_handler(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const ev = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] }
  ).select("_id");
  if (!ev) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const subs = await CameraCheckSubmission.find({ source: id }).sort({ createdAt: -1 }).limit(200).lean();
  return NextResponse.json({ submissions: JSON.parse(JSON.stringify(subs)) });
}

export const GET = withTelemetry("/api/events/[id]/camera-check/submissions", GET_handler);
