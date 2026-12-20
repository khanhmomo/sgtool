import { NextResponse } from "next/server";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { Event, CameraCheckSubmission } from "@/lib/models";
import { requireUser } from "@/auth";
import { sendCameraCheckDeniedEmail } from "@/lib/mail";
import { appBaseUrl } from "@/lib/app-url";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/events/[id]/camera-check/review
// Body: { submissionId, action: "accept" | "deny", reason? }
// Marks the submission reviewed and emails the photographer their outcome.
async function POST_handler(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { submissionId, action, reason } = await req.json().catch(() => ({}));
  if (!submissionId || !["accept", "deny", "revoke"].includes(action)) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (action === "deny" && !(reason || "").trim()) {
    return NextResponse.json({ error: "A reason is required when denying" }, { status: 400 });
  }

  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const event = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] }
  );
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const sub = await CameraCheckSubmission.findOne({ _id: submissionId, source: id });
  if (!sub) return NextResponse.json({ error: "Submission not found" }, { status: 404 });

  // sticky across the whole lifecycle: once accepted (any path), the
  // photographer believes they're checked in until told otherwise
  const wasAccepted = sub.review?.status === "accepted" || !!sub.review?.wasAccepted;
  const by = (user as { acronym?: string }).acronym || (user as { name?: string }).name || "TL";
  sub.review =
    action === "revoke"
      ? { status: "pending", reason: "", by, at: Date.now(), wasAccepted }
      : {
          status: action === "accept" ? "accepted" : "denied",
          reason: action === "deny" ? String(reason).trim() : "",
          by,
          at: Date.now(),
          wasAccepted: wasAccepted || action === "accept",
        };
  await sub.save();

  // The ONLY emailed outcome: a denial of a submission that had been accepted.
  // That photographer believes they're checked in and may already be out
  // shooting — everyone else saw their outcome on screen during validation.
  let emailSent = false;
  let emailError = "";
  const roster = (event.photographers || []) as { id: string; name?: string; email?: string }[];
  const photog = roster.find((p) => p.id === sub.photographerId);
  const shouldEmail = action === "deny" && wasAccepted;
  if (shouldEmail) {
    const recipient = z.string().email().max(254).safeParse(photog?.email || "");
    if (recipient.success) {
      try {
        await sendCameraCheckDeniedEmail({
          email: recipient.data,
          photographerName: photog?.name || sub.acronym,
          eventName: event.name,
          reason: sub.review.reason,
          eventUrl: event.shareSlug ? `${appBaseUrl(req)}/e/${event.shareSlug}` : undefined,
        });
        emailSent = true;
      } catch (e) {
        emailError = e instanceof Error ? e.message : "email failed";
      }
    } else {
      emailError = photog?.email ? "Roster email address is invalid" : "No email on roster for this photographer";
    }
  }

  return NextResponse.json({ ok: true, review: sub.review, emailSent, emailError });
}

export const POST = withTelemetry("/api/events/[id]/camera-check/review", POST_handler);
