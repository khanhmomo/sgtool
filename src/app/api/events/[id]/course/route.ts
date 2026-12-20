import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/events/[id]/course — lazy-loads the large embedded course geometry
// only when the outdoor Course tab needs it. Authorization matches the event API.
async function GET_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  await connectDB();
  const filter: Record<string, unknown> = { _id: id };
  if ((user as { role?: string }).role !== "admin") {
    filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  }
  const event = await Event.findOne(filter).select("course").lean();
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  const course = (event as { course?: { updatedAt?: string; fileName?: string } | null }).course || null;
  return NextResponse.json({
    course,
    courseUpdatedAt: course?.updatedAt || "",
    courseFileName: course?.fileName || "",
  });
}

export const GET = withTelemetry("/api/events/[id]/course", GET_handler);
