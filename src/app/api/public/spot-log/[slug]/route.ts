import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import crypto from "crypto";
import { logActivity } from "@/lib/activity";
import { logServerError } from "@/lib/errors";
import { withTelemetry } from "@/lib/api-telemetry";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import {
  buildGpxAssignments,
  eligibleAssignments,
  matchGpxAssignment,
  publicAssignmentShape,
  publicCandidateShape,
  SUPPORTED_LS_SLOTS,
  type GpxAssignment,
  type GpxMatchResult,
  type ScoredGpxAssignment,
} from "@/lib/gpx-matching";
import type { Position, TacticRow } from "@/types";
import { fmtDate } from "@/lib/utils";
import { haversineM } from "@/lib/geo";

type Ctx = { params: Promise<{ slug: string }> };

interface EventLite {
  _id: unknown;
  name?: string;
  type?: string;
  date?: string;
  endDate?: string;
  venue?: { mapLink?: string; lat?: number | null; lng?: number | null } | null;
  course?: { legs?: { points?: { lat?: number; lng?: number }[]; coords?: { lat?: number; lng?: number }[] }[] } | null;
  positions?: Position[];
  photographers?: { id: string; acronym?: string; acronymAuto?: boolean; name?: string }[];
  tacticDays?: {
    date?: string;
    endDate?: string;
    label?: string;
    rows?: TacticRow[];
    mainName?: string;
    categories?: { id?: string; name?: string; rows?: TacticRow[] }[];
    published?: boolean;
  }[];
  tactic?: TacticRow[];
  tacticPublished?: boolean;
  tacticWriteFence?: number;
  locationLogs?: {
    id?: string;
    acronym: string;
    spot: string;
    type: string;
    lsIndex: number | null;
    lat?: number;
    lng?: number;
    seq: number;
    label?: string;
    positionId?: string;
    positionName?: string;
    positionSeq?: number;
    matchMethod?: string;
    matchDistanceM?: number | null;
    clientMutationId?: string;
    day?: string;
    tacticRowId?: string;
  }[];
}

async function loadEvent(slug: string): Promise<EventLite | null> {
  await connectDB();
  return (await Event.findOne({ shareSlug: slug })
    .select("name type date endDate venue course positions photographers tacticDays tactic tacticPublished locationLogs tacticWriteFence")
    .lean()) as EventLite | null;
}

function findPhotographer(event: EventLite, acronym: string) {
  return (event.photographers || []).find(
    (p) => (p.acronym || "").toUpperCase() === acronym && !p.acronymAuto
  );
}

function outdoorEvent(event: EventLite): boolean {
  return !/hyrox|indoor/i.test(event.type || "");
}

function matchFailurePayload(result: Exclude<GpxMatchResult, { status: "matched" }>) {
  const base = {
    ok: false,
    code: result.status,
    error: result.reason,
    canManualFallback: result.status !== "no-assignments",
  };
  if (result.status === "ambiguous") {
    return { ...base, candidates: result.candidates.map(publicCandidateShape) };
  }
  if (result.status === "no-match") {
    return {
      ...base,
      radiusM: Math.round(result.radiusM),
      nearest: result.nearest ? publicCandidateShape(result.nearest) : null,
    };
  }
  if (result.status === "missing-coordinates") {
    return { ...base, unresolved: result.unresolved.map(publicAssignmentShape) };
  }
  return base;
}

function validateStableTarget(assignment: GpxAssignment): string {
  if (!assignment.rowId) return "This assignment row has no stable identifier — ask your team leader to review the tactic";
  if (!assignment.positionId) return "This assigned spot is not linked to a planned position — ask your team leader to review the tactic";
  return "";
}

type StoredLocationLog = NonNullable<EventLite["locationLogs"]>[number];

function submissionSuccessPayload(log: StoredLocationLog, event: EventLite, replayed = false) {
  const position = (event.positions || []).find((p) => p.id === log.positionId);
  const matchMethod = log.matchMethod === "confirmed" || log.matchMethod === "manual" ? log.matchMethod : "auto";
  return {
    ok: true,
    label: log.label || "",
    spot: log.spot,
    positionName: log.positionName || position?.photographer || log.spot,
    day: log.day || "",
    sequence: Number(log.positionSeq) || 0,
    type: log.type === "ls" ? "ls" : "camera",
    lsIndex: typeof log.lsIndex === "number" ? log.lsIndex : null,
    matchMethod,
    distanceM: typeof log.matchDistanceM === "number" ? log.matchDistanceM : null,
    ...(replayed ? { idempotentReplay: true } : {}),
  };
}

// GET /api/public/spot-log/[slug]?acronym=XX — identity gate + day-scoped assignments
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
  if (!outdoorEvent(event)) return NextResponse.json({ error: "GPX submission is not used for this event type" }, { status: 400 });

  const match = findPhotographer(event, acronym);
  if (!match) {
    return NextResponse.json(
      { error: `Acronym "${acronym}" is not on the team list — check spelling or ask your team leader` },
      { status: 404 }
    );
  }

  const context = buildGpxAssignments(event, acronym);
  const assignments = context.assignments.map(publicAssignmentShape);
  return NextResponse.json({
    ok: true,
    // Backwards-compatible identity-gate field for photographer pages already
    // open before this workflow changed. New clients use day-scoped assignments.
    spots: context.legacySpots,
    name: match.name || acronym,
    day: context.day.day,
    dayLabel: context.day.day ? fmtDate(context.day.day) : "",
    dayError: context.day.ok ? "" : context.day.reason,
    timezoneReliable: !!context.day.timezone,
    assignments,
    cameraAssignments: eligibleAssignments(context.assignments, "camera").length,
    lsAssignments: eligibleAssignments(context.assignments, "ls").length,
    supportedLsSlots: [...SUPPORTED_LS_SLOTS],
  });
}

// POST /api/public/spot-log/[slug] — validate and record a one-shot location fix
async function POST_handler(req: Request, ctx: Ctx) {
  if (!rateLimit(`sl:${clientIp(req)}`, 120, 60 * 1000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const { slug } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const acronym = String(body.acronym || "").trim().toUpperCase();
  const type = body.type === "ls" ? "ls" : body.type === "camera" ? "camera" : null;
  const lsNumber = Number(body.lsIndex);
  const lsIndex = type === "ls" && Number.isInteger(lsNumber) && (SUPPORTED_LS_SLOTS as readonly number[]).includes(lsNumber) ? lsNumber : null;
  // Strict numeric typing (IA-07): Number(null) is 0 — a valid-looking
  // coordinate in the Gulf of Guinea — and string payloads must not coerce.
  const lat = typeof body.lat === "number" ? body.lat : NaN;
  const lng = typeof body.lng === "number" ? body.lng : NaN;
  const accuracy = typeof body.accuracy === "number" ? body.accuracy : NaN;
  const confirmRowId = String(body.confirmRowId || "").trim();
  const manualRowId = String(body.manualRowId || "").trim();
  const legacySpot = String(body.spot || "").trim();
  const clientMutationId = String(body.clientMutationId || "").trim();
  const manualConfirmed = body.manualConfirm === true;
  if (!acronym) return NextResponse.json({ error: "Missing acronym" }, { status: 400 });
  if (!type) return NextResponse.json({ error: "Choose hand camera or a supported LS slot" }, { status: 400 });
  if (type === "ls" && lsIndex === null) return NextResponse.json({ error: "Unsupported LS slot" }, { status: 400 });
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180) || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return NextResponse.json({ error: "Invalid coordinates" }, { status: 400 });
  }
  if (!(accuracy > 0) || accuracy > 10000 || !Number.isFinite(accuracy)) {
    return NextResponse.json({ error: "Invalid accuracy" }, { status: 400 });
  }
  if ([confirmRowId, manualRowId, legacySpot].filter(Boolean).length > 1) {
    return NextResponse.json({ error: "Conflicting position selection data" }, { status: 400 });
  }
  if (manualRowId && !manualConfirmed) {
    return NextResponse.json({ error: "Manual fallback requires explicit confirmation" }, { status: 400 });
  }
  if (clientMutationId && !/^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/.test(clientMutationId)) {
    return NextResponse.json({ error: "Invalid client mutation identifier" }, { status: 400 });
  }

  let event: EventLite | null;
  try {
    event = await loadEvent(slug);
  } catch (err) {
    logServerError("POST /api/public/spot-log/[slug]", err);
    return NextResponse.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  if (!outdoorEvent(event)) return NextResponse.json({ error: "GPX submission is not used for this event type" }, { status: 400 });

  const match = findPhotographer(event, acronym);
  if (!match) {
    return NextResponse.json({ error: "Acronym is not on the team list" }, { status: 404 });
  }

  const priorSubmission = clientMutationId
    ? (event.locationLogs || []).find((l) => l.clientMutationId === clientMutationId)
    : null;
  if (priorSubmission) {
    // A replay is only valid when it IS the same request (IA-07): mutation ids
    // dedupe retries of one payload — a conflicting payload reusing the id is a
    // client bug or abuse and must be rejected, never confirmed.
    const sameRequest =
      priorSubmission.acronym === acronym &&
      priorSubmission.type === type &&
      (priorSubmission.lsIndex ?? null) === (type === "ls" ? lsIndex : null) &&
      Number(priorSubmission.lat) === lat &&
      Number(priorSubmission.lng) === lng;
    if (!sameRequest) {
      return NextResponse.json(
        { ok: false, code: "mutation-conflict", error: "This submission identifier was already used with different content — submit with a new identifier", canManualFallback: false },
        { status: 409 }
      );
    }
    return NextResponse.json(submissionSuccessPayload(priorSubmission, event, true));
  }

  const now = new Date();
  const context = buildGpxAssignments(event, acronym, now);
  if (!context.day.ok) {
    return NextResponse.json({
      ok: false,
      code: "day-unresolved",
      error: context.day.reason === "timezone-unreliable"
        ? "The event timezone cannot be determined reliably, so the correct event day cannot be selected — ask your team leader to review the event location data"
        : "The event has no valid dates",
      canManualFallback: false,
    }, { status: 409 });
  }
  const eligible = eligibleAssignments(context.assignments, type);
  if (!eligible.length) {
    return NextResponse.json({
      ok: false,
      code: "no-assignments",
      error: type === "camera"
        ? "You have no published hand-camera assignment on the relevant event day"
        : "You have no published assignment eligible for this LS slot on the relevant event day",
      day: context.day.day,
      canManualFallback: false,
    }, { status: 400 });
  }

  const fix = { lat, lng, accuracy };
  const matchContext = { nowMs: now.getTime(), timezone: context.day.timezone, currentEventDay: context.day.currentEventDay };
  let chosen: GpxAssignment | ScoredGpxAssignment | null = null;
  let matchMethod: "auto" | "confirmed" | "manual" = "auto";
  let scheduleDisambiguated = false;

  if (manualRowId || legacySpot) {
    const candidates = manualRowId
      ? eligible.filter((a) => a.rowId === manualRowId)
      : eligible.filter((a) => a.spot === legacySpot);
    if (!candidates.length) {
      return NextResponse.json({ error: "That position is not assigned to you on the relevant event day" }, { status: 400 });
    }
    if (candidates.length > 1) {
      return NextResponse.json({
        ok: false,
        code: "assignment-ambiguous",
        error: "This spot name appears multiple times in your daily assignment sequence — use the confirmation flow",
        candidates: candidates.map(publicAssignmentShape),
      }, { status: 409 });
    }
    chosen = candidates[0];
    matchMethod = "manual";
  } else if (confirmRowId) {
    const result = matchGpxAssignment(eligible, fix, matchContext);
    if (result.status === "matched" && result.assignment.rowId === confirmRowId) {
      chosen = result.assignment;
      matchMethod = "confirmed";
      scheduleDisambiguated = result.scheduleDisambiguated;
    } else if (result.status === "ambiguous" && result.candidates.some((a) => a.rowId === confirmRowId)) {
      chosen = result.candidates.find((a) => a.rowId === confirmRowId) || null;
      matchMethod = "confirmed";
    } else {
      const failure = result.status === "matched"
        ? { ok: false, code: "confirmation-stale", error: "The assignment match changed — retry GPS matching" }
        : { ...matchFailurePayload(result), code: result.status === "ambiguous" ? "confirmation-stale" : result.status };
      return NextResponse.json(failure, { status: 409 });
    }
  } else {
    const result = matchGpxAssignment(eligible, fix, matchContext);
    if (result.status !== "matched") {
      const status = result.status === "ambiguous" ? 409 : result.status === "no-assignments" ? 400 : 422;
      return NextResponse.json({ ...matchFailurePayload(result), day: context.day.day }, { status });
    }
    chosen = result.assignment;
    scheduleDisambiguated = result.scheduleDisambiguated;
  }

  if (!chosen) return NextResponse.json({ error: "No eligible assigned position could be selected" }, { status: 400 });
  const stableError = validateStableTarget(chosen);
  if (stableError) {
    return NextResponse.json({ ok: false, code: "assignment-unresolved", error: stableError, canManualFallback: false }, { status: 409 });
  }

  // Manual rows are not pre-scored; compute their honest distance for audit
  // without allowing that distance to become proof of reliability.
  const storedDistanceM = chosen.lat !== null && chosen.lng !== null
    ? Math.round(haversineM(chosen.lat, chosen.lng, lat, lng))
    : null;

  const finalLsIndex = type === "ls" ? lsIndex : null;
  const tag = type === "ls" ? `${acronym}${chosen.sequence}LS${finalLsIndex}` : `${acronym}${chosen.sequence}`;

  const entryId = crypto.randomUUID();
  const entryConstants = {
    id: entryId,
    spot: chosen.spot,
    acronym,
    photographerName: match.name || acronym,
    type,
    lsIndex: finalLsIndex,
    lat,
    lng,
    accuracy: Math.round(accuracy),
    sentAt: new Date(),
    positionId: chosen.positionId,
    positionName: chosen.positionName,
    tacticRowId: chosen.rowId,
    day: chosen.day,
    positionSeq: chosen.sequence,
    matchMethod,
    matchDistanceM: storedDistanceM,
    ...(clientMutationId ? { clientMutationId } : {}),
    ...(scheduleDisambiguated ? { scheduleDisambiguated: true } : {}),
  };
  const existingLogs = { $ifNull: ["$locationLogs", []] };
  const acronymLogCount = {
    $size: {
      $filter: {
        input: existingLogs,
        as: "log",
        cond: { $eq: ["$$log.acronym", acronym] },
      },
    },
  };
  const targetLogCount = {
    $size: {
      $filter: {
        input: existingLogs,
        as: "log",
        cond: {
          $and: [
            { $eq: ["$$log.acronym", acronym] },
            { $eq: ["$$log.type", type] },
            { $eq: [{ $ifNull: ["$$log.lsIndex", null] }, finalLsIndex] },
            { $eq: ["$$log.day", { $literal: chosen.day }] },
            { $eq: ["$$log.tacticRowId", { $literal: chosen.rowId }] },
          ],
        },
      },
    },
  };
  const atomicEntryPush = {
    $let: {
      vars: { atomicSeq: { $add: [targetLogCount, 1] } },
      in: {
        $concatArrays: [
          existingLogs,
          [{
            // Every string here is expression-position data inside the
            // pipeline: user-controlled values must be $literal or a leading
            // "$" would evaluate as a field path (IA-07).
            ...Object.fromEntries(Object.entries(entryConstants).map(([k, v]) => [k, typeof v === "string" ? { $literal: v } : v])),
            seq: "$$atomicSeq",
            label: { $concat: [{ $literal: tag }, " - ", { $literal: chosen.spot }, " (#", { $toString: "$$atomicSeq" }, ")"] },
          }],
        ],
      },
    },
  };

  const priorCount = (event.locationLogs || []).filter((l) => l.acronym === acronym).length;
  if (priorCount >= 40) {
    return NextResponse.json({ error: "Location log limit reached for this event" }, { status: 429 });
  }

  let committedEntry: StoredLocationLog | null = null;
  let concurrentReplay: StoredLocationLog | null = null;
  try {
    await connectDB();
    // Atomic write binding (IA-07): the commit is valid only while the exact
    // validated conditions still hold. `shareSlug` defeats link revocation;
    // the tactic fence defeats publication flips, reassignment and row removal
    // because every protected tactic write bumps it. A missed match surfaces
    // below as a recoverable error — the photographer simply retries against
    // fresh state.
    const writeFilter: Record<string, unknown> = { _id: event._id, shareSlug: slug };
    const fence = Number(event.tacticWriteFence || 0);
    writeFilter.tacticWriteFence = { $in: fence === 0 ? [0, null] : [fence] };
    if (clientMutationId) writeFilter["locationLogs.clientMutationId"] = { $ne: clientMutationId };
    const updated = await Event.findOneAndUpdate(
      writeFilter,
      [{
        $set: {
          locationLogs: {
            $cond: [
              { $lt: [acronymLogCount, 40] },
              atomicEntryPush,
              existingLogs,
            ],
          },
        },
      }],
      { returnDocument: "after", projection: { locationLogs: 1 }, updatePipeline: true },
    ).lean();
    committedEntry = ((updated?.locationLogs as StoredLocationLog[] | undefined) || [])
      .find((l) => l.id === entryId) || null;
    if (!committedEntry && clientMutationId) {
      const raced = await Event.findById(event._id).select("positions locationLogs").lean() as EventLite | null;
      concurrentReplay = (raced?.locationLogs || []).find((l) => l.clientMutationId === clientMutationId) || null;
      if (concurrentReplay && raced) {
        return NextResponse.json(submissionSuccessPayload(concurrentReplay, raced, true));
      }
    }
  } catch (err) {
    logServerError("POST /api/public/spot-log/[slug] write", err, { eventId: String(event._id), eventName: event.name || "" });
    return NextResponse.json({ error: "Could not save your location — please try again" }, { status: 503 });
  }
  if (!committedEntry) {
    // The write filter embeds the validated slug/tactic fence, so a missed
    // commit with capacity remaining means the event state changed during
    // validation — report the recoverable conflict honestly rather than a
    // capacity or server error.
    if (priorCount < 40) {
      return NextResponse.json(
        { ok: false, code: "event-changed", error: "The event or assignment changed while submitting — retry to use the current assignments", canManualFallback: false },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Location log limit reached for this event" }, { status: 429 });
  }
  void logActivity({
    actor: "public", actorAcronym: acronym, event: event._id,
    action: "gpx_submitted", eventName: event.name || "", detail: committedEntry.label || tag,
  });
  return NextResponse.json({
    ok: true,
    label: committedEntry.label || tag,
    spot: chosen.spot,
    positionName: chosen.positionName,
    day: chosen.day,
    sequence: chosen.sequence,
    type,
    lsIndex: finalLsIndex,
    matchMethod,
    distanceM: storedDistanceM,
  });
}

export const GET = withTelemetry("/api/public/spot-log/[slug]", GET_handler);
export const POST = withTelemetry("/api/public/spot-log/[slug]", POST_handler);
