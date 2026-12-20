import { NextResponse } from "next/server";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeEvent } from "@/lib/serialize";
import { logActivity } from "@/lib/activity";
import { reconcileEventById } from "@/lib/lifecycle-engine";
import { invalidateDashboardCache } from "@/app/api/admin/dashboard/route";
import { withTelemetry } from "@/lib/api-telemetry";
import { validYmd } from "@/lib/duplicate-event";
import { duplicateEventInDb, loadOwnedSource } from "@/lib/duplicate-event-db";

type Ctx = { params: Promise<{ id: string }> };

const sectionsSchema = z.object({
  info: z.boolean().default(false),
  briefing: z.boolean().default(false),
  roster: z.boolean().default(false),
  equipment: z.boolean().default(false),
  tactic: z.boolean().default(false),
  schedule: z.boolean().default(false),
  course: z.boolean().default(false),
  checklist: z.boolean().default(false),
});

const duplicateSchema = z.object({
  name: z.string().trim().min(2).max(200),
  date: z.string().trim(),
  endDate: z.string().trim().max(10).optional().default(""),
  sections: sectionsSchema,
  mutationId: z.string().trim().min(8).max(80),
});

// GET /api/events/[id]/duplicate — light duplication-preview facts: which
// sections have content, day counts and durations. Never exposes row detail.
async function GET_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  await connectDB();
  const src = await loadOwnedSource(id, user);
  if (!src) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const typeStr = String(src.type || "");
  const indoor = /hyrox|fitness\s*indoor/i.test(typeStr);
  const hyrox = Array.isArray(src.hyrox) ? src.hyrox : [];
  return NextResponse.json({
    preview: {
      name: src.name, type: typeStr, date: src.date || "", endDate: src.endDate || "",
      indoor,
      counts: {
        venue: src.venue && typeof src.venue === "object" && Object.values(src.venue as object).some((v) => String(v || "").trim()) ? 1 : 0,
        hotels: Array.isArray(src.hotels) ? src.hotels.length : 0,
        contacts: Array.isArray(src.contacts) ? src.contacts.length : 0,
        briefing: typeof src.briefing === "string" && src.briefing.trim() ? 1 : 0,
        photographers: Array.isArray(src.photographers) ? src.photographers.length : 0,
        equipment: Array.isArray(src.photographers)
          ? src.photographers.filter((p: { cameras?: string; lenses?: string; flashes?: string; remoteCamera?: string }) =>
              [p?.cameras, p?.lenses, p?.flashes, p?.remoteCamera].some((v) => typeof v === "string" && v.trim())).length
          : 0,
        tacticDays: Array.isArray(src.tacticDays) ? src.tacticDays.length : (Array.isArray(src.tactic) && src.tactic.length ? 1 : 0),
        hyroxDays: hyrox.length,
        schedule: Array.isArray(src.schedule) ? src.schedule.length : 0,
        positions: Array.isArray(src.positions) ? src.positions.length : 0,
        courseLegs: src.course && Array.isArray((src.course as { legs?: unknown[] }).legs) ? (src.course as { legs: unknown[] }).legs.length : 0,
        checklist: Array.isArray(src.checklist)
          ? src.checklist.reduce((n: number, g: { items?: unknown[] }) => n + (g.items?.length || 0), 0)
          : 0,
      },
    },
  });
}

async function POST_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  const parsed = duplicateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid input" }, { status: 400 });
  }
  const input = parsed.data;

  if (!validYmd(input.date)) {
    return NextResponse.json({ error: "Start date must be a valid date (YYYY-MM-DD)." }, { status: 400 });
  }
  if (input.endDate && (!validYmd(input.endDate) || input.endDate < input.date)) {
    return NextResponse.json({ error: "End date must be a valid date on or after the start date." }, { status: 400 });
  }
  // Section dependency: equipment has no meaning without the roster it lives on.
  if (input.sections.equipment && !input.sections.roster) {
    return NextResponse.json({ error: "Equipment can only be copied together with the team roster." }, { status: 400 });
  }

  await connectDB();
  const outcome = await duplicateEventInDb(id, user, input);
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  const created = await Event.findById(outcome.eventId);
  if (!created) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  if (!outcome.retried) {
    void logActivity({
      actor: user.id,
      actorAcronym: user.acronym,
      event: created._id,
      eventName: created.name,
      action: "created",
      detail: `Duplicated from ${outcome.sourceName} · ${created.date}${created.endDate && created.endDate !== created.date ? ` – ${created.endDate}` : ""}`,
    });
    // The new event is auto-managed from birth, exactly like a manually created one.
    invalidateDashboardCache();
    await reconcileEventById(String(created._id), "trigger");
  }
  const fresh = await Event.findById(created._id);
  return NextResponse.json(
    { event: serializeEvent(fresh || created), summary: outcome.summary, retried: outcome.retried },
    { status: outcome.retried ? 200 : 201 },
  );
}

export const GET = withTelemetry("/api/events/[id]/duplicate", GET_handler);
export const POST = withTelemetry("/api/events/[id]/duplicate", POST_handler);
