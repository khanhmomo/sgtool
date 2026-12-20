import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, FileDoc, Template } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeFile, serializeTemplate } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";

// GET /api/search?q= — searches the Team Leader's events, templates and files.
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 120);
  if (!q) return NextResponse.json({ events: [], templates: [], files: [], positions: [] });

  await connectDB();
  const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const isAdmin = user.role === "admin";
  // Authorization and search criteria must compose with $and — spreading a
  // top-level $or permission scope and then adding the search $or would
  // overwrite the permission predicate entirely (IA-01).
  const and = (perm: Record<string, unknown> | null, searchOr: Record<string, unknown>[]) =>
    perm ? { $and: [perm, { $or: searchOr }] } : { $or: searchOr };
  const eventPerm = isAdmin ? null : { $or: [{ ownerId: user.id }, { teamLeaders: user.id }] };
  // Templates are owner-only (there is no co-leader concept on the bookshelf).
  const templatePerm = isAdmin ? null : { ownerId: user.id };

  // File visibility follows the authorized parent: the uploader, any event
  // the user owns or co-leads, or any template they own.
  let filePerm: Record<string, unknown> | null = null;
  if (!isAdmin) {
    const [myEventIds, myTemplateIds] = await Promise.all([
      Event.find({ $or: [{ ownerId: user.id }, { teamLeaders: user.id }] }).select("_id").lean(),
      Template.find({ ownerId: user.id }).select("_id").lean(),
    ]);
    filePerm = {
      $or: [
        { ownerId: user.id },
        { eventId: { $in: myEventIds.map((e) => e._id) } },
        { templateId: { $in: myTemplateIds.map((t) => t._id) } },
      ],
    };
  }

  const [events, templates, files] = await Promise.all([
    Event.find(
      and(eventPerm, [{ name: rx }, { location: rx }, { type: rx }, { notes: rx }, { "documents.title": rx }])
    )
      .select("_id name type date endDate location status")
      .sort({ date: -1 })
      .limit(20)
      .lean(),
    Template.find(and(templatePerm, [{ title: rx }, { body: rx }, { tags: rx }]))
      .limit(20)
      .lean(),
    FileDoc.find(and(filePerm, [{ filename: rx }, { description: rx }]))
      .limit(20)
      .lean(),
  ]);

  // Position-level search (acronym or position id)
  const posEvents = await Event.find(
    and(eventPerm, [{ "positions.id": rx }, { "positions.photographer": rx }])
  )
    .select("_id name positions")
    .limit(10)
    .lean();

  const positions: {
    eventId: string;
    eventName: string;
    id: string;
    photographer: string;
    sport: string;
  }[] = [];
  const qLower = q.toLowerCase();
  for (const ev of posEvents) {
    for (const p of (ev as unknown as { positions: { id: string; photographer: string; sport: string }[] }).positions || []) {
      if (
        p.id?.toLowerCase().includes(qLower) ||
        p.photographer?.toLowerCase().includes(qLower)
      ) {
        positions.push({
          eventId: String(ev._id),
          eventName: ev.name,
          id: p.id,
          photographer: p.photographer,
          sport: p.sport,
        });
      }
    }
  }

  return NextResponse.json({
    // Lean search-hit shape: the UI only needs identity/listing fields — full
    // event geometry, tactics and private payloads are never loaded or sent.
    events: events.map((e) => ({
      id: String(e._id),
      name: e.name || "",
      type: e.type || "",
      date: e.date || "",
      endDate: e.endDate || "",
      location: e.location || "",
      status: e.status || "planning",
    })),
    templates: templates.map(serializeTemplate),
    files: files.map(serializeFile),
    positions,
  });
}

export const GET = withTelemetry("/api/search", GET_handler);
