import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, CameraCheckSubmission } from "@/lib/models";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ slug: string }> };

// GET /api/public/camera-check/[slug]/status?acronym=XX
// Public identity gate for the camera-check flow: confirms the acronym is on
// the roster and reports the state of their latest check-in, so the
// photographer site can short-circuit before opening the form.
async function GET_handler(req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;
  const acronym = (new URL(req.url).searchParams.get("acronym") || "").trim().toUpperCase();
  if (!acronym) return NextResponse.json({ error: "Please enter your acronym" }, { status: 400 });

  await connectDB();
  const event = await Event.findOne({ shareSlug: slug }).select("photographers").lean() as {
    _id: unknown;
    photographers?: { id: string; acronym?: string; acronymAuto?: boolean }[];
  } | null;
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const match = (event.photographers || []).find(
    (p) => (p.acronym || "").toUpperCase() === acronym && !p.acronymAuto
  );
  if (!match) {
    return NextResponse.json(
      { error: `Acronym "${acronym}" is not on the team list — check spelling or ask your team leader` },
      { status: 404 }
    );
  }

  const sub = await CameraCheckSubmission.findOne({
    source: String(event._id),
    photographerId: match.id,
  })
    .sort({ createdAt: -1 })
    .select("review")
    .lean() as { review?: { status?: string } } | null;

  return NextResponse.json({ ok: true, state: sub?.review?.status || "none" });
}

export const GET = withTelemetry("/api/public/camera-check/[slug]/status", GET_handler);
