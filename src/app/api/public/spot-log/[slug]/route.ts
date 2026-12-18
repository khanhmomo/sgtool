import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import crypto from "crypto";
import { logActivity } from "@/lib/activity";
import { logServerError } from "@/lib/errors";
import { withTelemetry } from "@/lib/api-telemetry";
import { rateLimit, clientIp } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ slug: string }> };

interface TacticRowLite {
  spot?: string;
  photographer?: string;
}

interface EventLite {
  _id: unknown;
  name?: string;
  photographers?: { id: string; acronym?: string; acronymAuto?: boolean; name?: string }[];
  tacticDays?: { published?: boolean; rows?: TacticRowLite[] }[];
  tactic?: TacticRowLite[];
  tacticPublished?: boolean;
  locationLogs?: {
    acronym: string;
    spot: string;
    type: string;
    lsIndex: number | null;
    seq: number;
  }[];
}

function acronymOf(r: string | undefined): string[] {
  return (r || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
}

/** Spots assigned to an acronym across every published tactic day, in order
    of first appearance — the index is what feeds the log naming scheme. */
function assignedSpots(event: EventLite, acronym: string): string[] {
  const rows: TacticRowLite[] =
    (event.tacticDays || []).length > 0
      ? (event.tacticDays || []).filter((d) => d.published).flatMap((d) => d.rows || [])
      : event.tacticPublished
        ? event.tactic || []
        : [];
  const spots: string[] = [];
  for (const r of rows) {
    const spot = (r.spot || "").trim();
    if (!spot || !acronymOf(r.photographer).includes(acronym)) continue;
    if (!spots.includes(spot)) spots.push(spot);
  }
  return spots;
}

async function loadEvent(slug: string): Promise<EventLite | null> {
  await connectDB();
  return (await Event.findOne({ shareSlug: slug })
    .select("name photographers tacticDays tactic tacticPublished locationLogs")
    .lean()) as EventLite | null;
}

function findPhotographer(event: EventLite, acronym: string) {
  return (event.photographers || []).find(
    (p) => (p.acronym || "").toUpperCase() === acronym && !p.acronymAuto
  );
}

// GET /api/public/spot-log/[slug]?acronym=XX — identity gate + assigned spots
async function GET_handler(req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;
  const acronym = (new URL(req.url).searchParams.get("acronym") || "").trim().toUpperCase();
  if (!acronym) return NextResponse.json({ error: "Please enter your acronym" }, { status: 400 });

  let event: EventLite | null;
  try {
    event = await loadEvent(slug);
  } catch (err) {
    logServerError("GET /api/public/spot-log/[slug]", err);
    return NextResponse.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const match = findPhotographer(event, acronym);
  if (!match) {
    return NextResponse.json(
      { error: `Acronym "${acronym}" is not on the team list — check spelling or ask your team leader` },
      { status: 404 }
    );
  }

  const spots = assignedSpots(event, acronym);
  return NextResponse.json({ ok: true, spots, name: match.name || acronym });
}

// POST /api/public/spot-log/[slug] — record a one-shot location fix
async function POST_handler(req: Request, ctx: Ctx) {
  if (!rateLimit(`sl:${clientIp(req)}`, 120, 60 * 1000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const { slug } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const acronym = String(body.acronym || "").trim().toUpperCase();
  const spot = String(body.spot || "").trim();
  const type = body.type === "ls" ? "ls" : "camera";
  const lsIndex = type === "ls" ? Math.max(1, Math.min(2, Number(body.lsIndex) || 1)) : null;
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const accuracy = Number(body.accuracy);
  if (!acronym || !spot) return NextResponse.json({ error: "Missing acronym or spot" }, { status: 400 });
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) {
    return NextResponse.json({ error: "Invalid coordinates" }, { status: 400 });
  }
  if (!(accuracy > 0) || accuracy > 10000) {
    return NextResponse.json({ error: "Invalid accuracy" }, { status: 400 });
  }

  let event: EventLite | null;
  try {
    event = await loadEvent(slug);
  } catch (err) {
    logServerError("POST /api/public/spot-log/[slug]", err);
    return NextResponse.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const match = findPhotographer(event, acronym);
  if (!match) {
    return NextResponse.json({ error: "Acronym is not on the team list" }, { status: 404 });
  }

  // Spot must be one actually assigned to this photographer — never trust
  // the client for the naming scheme.
  const spots = assignedSpots(event, acronym);
  const spotIndex = spots.indexOf(spot);
  if (spotIndex < 0) {
    return NextResponse.json({ error: "That spot is not assigned to you in the tactic" }, { status: 400 });
  }

  // Sequence counts every previous send of the same logical target
  // (spot + type + LS number), so a re-send reads (#2), (#3)…
  const seq =
    (event.locationLogs || []).filter(
      (l) => l.acronym === acronym && l.spot === spot && l.type === type && (l.lsIndex || null) === lsIndex
    ).length + 1;

  const n = spotIndex + 1;
  const tag = type === "ls" ? `${acronym}${n}LS${lsIndex}` : `${acronym}${n}`;
  const label = `${tag} - ${spot} (#${seq})`;

  const entry = {
    id: crypto.randomUUID(),
    spot,
    acronym,
    photographerName: match.name || acronym,
    type,
    lsIndex,
    seq,
    label,
    lat,
    lng,
    accuracy: Math.round(accuracy),
    sentAt: new Date(),
  };

  const priorCount = (event.locationLogs || []).filter((l) => l.acronym === acronym).length;
  if (priorCount >= 40) {
    return NextResponse.json({ error: "Location log limit reached for this event" }, { status: 429 });
  }

  try {
    await connectDB();
    await Event.updateOne({ _id: event._id }, { $push: { locationLogs: entry } });
  } catch (err) {
    logServerError("POST /api/public/spot-log/[slug] write", err, { eventId: String(event._id), eventName: event.name || "" });
    return NextResponse.json({ error: "Could not save your location — please try again" }, { status: 503 });
  }
  void logActivity({
    actor: "public", actorAcronym: acronym, event: event._id,
    action: "gpx_submitted", eventName: event.name || "", detail: label,
  });
  return NextResponse.json({ ok: true, label });
}

export const GET = withTelemetry("/api/public/spot-log/[slug]", GET_handler);
export const POST = withTelemetry("/api/public/spot-log/[slug]", POST_handler);
