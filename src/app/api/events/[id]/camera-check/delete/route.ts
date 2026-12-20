import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, CameraCheckSubmission } from "@/lib/models";
import { requireUser } from "@/auth";
import { removeStoredObject } from "@/lib/files";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/events/[id]/camera-check/delete — body: { submissionId }
// Removes a submission and its stored photos. Used for test or mistaken
// check-ins; a denied photographer can always resubmit without deletion.
async function POST_handler(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { submissionId } = await req.json().catch(() => ({}));
  if (!submissionId) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const event = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] }
  );
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const sub = await CameraCheckSubmission.findOne({ _id: submissionId, source: id });
  if (!sub) return NextResponse.json({ error: "Submission not found" }, { status: 404 });

  // Remove every stored photo object (R2 or local dev disk), then the document
  const urls = ((sub.cameras || []) as { photos?: { url: string }[] }[]).flatMap((c) =>
    (c.photos || []).map((p) => p.url)
  );
  await Promise.all(urls.map((u) => removeStoredObject(u)));
  await sub.deleteOne();

  return NextResponse.json({ ok: true, deletedPhotos: urls.length });
}

export const POST = withTelemetry("/api/events/[id]/camera-check/delete", POST_handler);
