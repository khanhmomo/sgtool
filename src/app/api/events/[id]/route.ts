import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, User } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeEvent } from "@/lib/serialize";
import { deleteEventFiles } from "@/lib/files";
import { logActivity } from "@/lib/activity";
import { reconcileLoadedEvent } from "@/lib/lifecycle-engine";
import { invalidateDashboardCache } from "@/app/api/admin/dashboard/route";
import { withTelemetry } from "@/lib/api-telemetry";
import { normalizeHyroxWorkloadConfig } from "@/lib/hyrox-workload";
import {
  applyProtectedTacticWrite,
  hasProtectedTacticWrite,
  TacticWriteInputError,
} from "@/lib/tactic-write";
import { SnapshotTooLargeError } from "@/lib/tactic-revisions";

// Whitelisted top-level fields that PATCH may update.
const PATCHABLE = new Set([
  "name", "type", "date", "endDate", "location", "country", "organizer", "website",
  "status", "venue", "hotels", "transport", "schedule", "contacts", "photographers",
  "positions", "preSpots", "tactic", "tacticPublished", "tacticDays", "tacticManaged", "course", "documents", "checklist", "notes",
  "teamLeaders",
  "hyrox", "hyroxWorkload", "briefing",
]);

type Ctx = { params: Promise<{ id: string }> };

function ownedEventFilter(id: string, user: { id: string; role?: string }) {
  const filter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") {
    // creator or any added team leader gets full access
    filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  }
  return filter;
}

async function ownedEvent(id: string, user: { id: string; role?: string }, projection?: string) {
  await connectDB();
  const q = Event.findOne(ownedEventFilter(id, user));
  if (projection) q.select(projection);
  return q;
}

async function GET_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  // Live polling first asks for this tiny revision probe. It uses the same
  // authorization filter but avoids transferring/parsing the complete embedded
  // event document when nothing changed.
  if (new URL(req.url).searchParams.get("probe") === "1") {
    await connectDB();
    const revision = await Event.findOne(ownedEventFilter(id, user)).select("_id updatedAt course.updatedAt course.fileName").lean();
    if (!revision) return NextResponse.json({ error: "Event not found" }, { status: 404 });
    const course = (revision as { course?: { updatedAt?: string; fileName?: string } | null }).course || null;
    return NextResponse.json({
      updatedAt: revision.updatedAt ? new Date(revision.updatedAt).toISOString() : "",
      hasCourse: !!course,
      courseUpdatedAt: course?.updatedAt || "",
      courseFileName: course?.fileName || "",
    });
  }

  // When the client skips course geometry (?course=0 — the common workspace
  // sync shape), exclude it in the database projection too instead of
  // transferring hundreds of KB merely to drop them during serialization.
  // course.updatedAt/fileName survive the exclusion, so the lazy-course
  // synchronization contract is unchanged.
  const includeCourse = new URL(req.url).searchParams.get("course") !== "0";
  const event = await ownedEvent(id, user, includeCourse ? undefined : "-course.legs");
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  return NextResponse.json({
    event: serializeEvent(event, { includeCourse }),
  });
}

async function PATCH_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  // Validate mixed generic inputs BEFORE any persistence (IA-06): update
  // validation inside the protected writer only covers tactic scopes, so the
  // plain fields need their own boundary here.
  {
    const STATUSES = new Set(["planning", "ready", "live", "completed", "archived"]);
    const ARRAY_FIELDS = new Set(["hotels", "transport", "schedule", "contacts", "photographers", "positions", "preSpots", "tactic", "tacticDays", "documents", "checklist", "teamLeaders", "hyrox"]);
    const STRING_FIELDS = new Set(["name", "type", "location", "country", "organizer", "website", "notes", "briefing"]);
    let invalid: string | null = null;
    if (body.status !== undefined && (typeof body.status !== "string" || !STATUSES.has(body.status))) invalid = "status must be a valid lifecycle state.";
    if (!invalid) for (const k of ["date", "endDate"]) {
      if (body[k] !== undefined && (typeof body[k] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body[k] as string))) { invalid = `${k} must be YYYY-MM-DD.`; break; }
    }
    if (!invalid) for (const k of ARRAY_FIELDS) {
      if (body[k] !== undefined && !Array.isArray(body[k])) { invalid = `${k} must be an array.`; break; }
    }
    if (!invalid) for (const k of STRING_FIELDS) {
      if (body[k] !== undefined && typeof body[k] !== "string") { invalid = `${k} must be a string.`; break; }
    }
    if (!invalid && typeof body.name === "string" && body.name.length > 200) invalid = "name is too long.";
    if (!invalid && typeof body.notes === "string" && body.notes.length > 100_000) invalid = "notes is too long.";
    if (!invalid && body.hyroxWorkload !== undefined) {
      if (!body.hyroxWorkload || typeof body.hyroxWorkload !== "object" || Array.isArray(body.hyroxWorkload)) {
        invalid = "hyroxWorkload must be an object.";
      } else {
        const nestedObjectTooWide = (value: unknown, depth = 0): boolean => {
          if (depth > 12) return true;
          if (Array.isArray(value)) return value.some((child) => nestedObjectTooWide(child, depth + 1));
          if (!value || typeof value !== "object") return false;
          const entries = Object.entries(value as Record<string, unknown>);
          return entries.length > 60 || entries.some(([, child]) => nestedObjectTooWide(child, depth + 1));
        };
        if (JSON.stringify(body.hyroxWorkload).length > 50_000 || Object.keys(body.hyroxWorkload as Record<string, unknown>).length > 30 || nestedObjectTooWide(body.hyroxWorkload)) {
          invalid = "hyroxWorkload is too large.";
        }
      }
    }
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  }

  // Course geometry is normally omitted from workspace PATCH responses; an
  // actual course mutation remains full so the editing client receives the
  // authoritative object it just wrote.
  const includeCourse = new URL(req.url).searchParams.get("course") !== "0" || body.course !== undefined;

  // Acronym is the person identifier across the whole system (tactic assignments
  // use it as their stored value) — a photographer without one can never be
  // assigned anywhere. Non-Sportograf events often have no real acronyms, so
  // derive initials from the name here at the single write chokepoint.
  if (Array.isArray(body.photographers)) {
    const taken = new Set<string>();
    for (const p of body.photographers as Record<string, unknown>[]) {
      const acr = String(p?.acronym || "").trim();
      if (acr) { taken.add(acr.toUpperCase()); }
    }
    body.photographers = (body.photographers as Record<string, unknown>[]).map((p) => {
      if (String(p?.acronym || "").trim()) return p;
      const words = String(p?.name || "").trim().split(/\s+/).filter(Boolean);
      if (!words.length) return p;
      let base = words.map((w) => [...w][0]).join("").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
      if (!base) base = "P";
      let acr = base;
      for (let n = 2; taken.has(acr); n++) acr = `${base}${n}`;
      taken.add(acr);
      return { ...p, acronym: acr, acronymAuto: true };
    });
  }

  // Resolve async/non-merge inputs ONCE, outside the retry loop
  let bestof: unknown;
  const hasBestof = body.bestofUrl !== undefined;
  if (hasBestof) {
    const { fetchBestof } = await import("@/lib/bestof");
    bestof = body.bestofUrl ? await fetchBestof(String(body.bestofUrl)) : null;
  }
  // Membership writes are validated server-side: every added co-leader must be
  // a real active account. Without this check any editor could inject arbitrary
  // or nonexistent ids into the access list.
  if (Array.isArray(body.teamLeaders)) {
    const ids = (body.teamLeaders as unknown[]).map((x) => String(x));
    const valid = await User.find({ _id: { $in: ids }, active: { $ne: false } }).select("_id").lean();
    const validIds = new Set(valid.map((u) => String(u._id)));
    const filtered = ids.filter((x) => validIds.has(x));
    if (filtered.length !== ids.length) body.teamLeaders = filtered;
  }

  let transferTarget: { _id: unknown; acronym?: string } | null = null;
  if (body.ownerId !== undefined) {
    const tl = await User.findById(String(body.ownerId));
    if (!tl || tl.active === false) {
      return NextResponse.json({ error: "Target Team Leader not found." }, { status: 404 });
    }
    transferTarget = tl;
  }

  // Plain fields use targeted atomic `$set` writes. Tactic scopes are handled
  // by the SG-02 protected writer: per-event serialization, scoped optimistic
  // concurrency, bounded revision checkpoints and idempotent mutation ids.
  const fresh = () => ownedEvent(id, user);

  const hasProtectedWrite = hasProtectedTacticWrite(body);
  const wantsResume = body.statusMode === "auto";
  // Protected tactic-only writes are reread/merged inside their serialized
  // writer. Do not perform a second full-event read here unless lifecycle or
  // ownership logic genuinely needs the pre-write state.
  const needsPreWriteEvent =
    !hasProtectedWrite || wantsResume || body.status !== undefined || !!transferTarget;
  const event = needsPreWriteEvent ? await fresh() : null;
  if (needsPreWriteEvent && !event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  // Keys handled specially below — never copy verbatim in the generic loop.
  // Tactic content/publication is excluded because the protected writer owns it.
  const skipKeys = new Set([
    "bestofUrl", "ownerId", "statusMode", "statusOverrideReason",
    "statusOverrideBy", "statusOverrideByAcronym", "statusOverrideAt",
    "lifecycleFlag", "lifecycleEvaluatedAt",
    "tactic", "tacticPublished", "tacticDays", "hyrox",
  ]);
  const set: Record<string, unknown> = {};
  if (hasBestof) set.bestof = bestof;

  // ── lifecycle: manual override / resume-automatic ──
  const statusChange = body.status !== undefined && body.status !== event?.status;
  // Optimistic concurrency on deliberate status changes: the client sends the
  // status it rendered. A mismatch means the engine (or a teammate) moved the
  // status since — reverting it silently would pin a stale human decision over
  // a fresher one. Reject so the client re-renders the truth.
  if (statusChange && !wantsResume) {
    if (body.baseStatus === undefined || body.baseStatus !== event?.status) {
      return NextResponse.json(
        { error: "This event's status changed since you loaded it — review the current status before overriding.", conflict: true },
        { status: 409 }
      );
    }
  }
  if (statusChange && !wantsResume) {
    // Any deliberate human status change enters Manual Override mode:
    // the engine keeps computing (conflict warnings stay live) but never
    // writes over a human decision. The status itself is written ONLY here —
    // never through the generic copy loop — so a stale autosave carrying the
    // status it rendered cannot silently revert a concurrent transition.
    set.status = body.status;
    set.statusMode = "manual";
    set.statusOverrideBy = user.id;
    set.statusOverrideByAcronym = user.acronym || "";
    set.statusOverrideAt = new Date();
    set.statusOverrideReason = String(body.statusOverrideReason || "").slice(0, 300);
  }
  if (wantsResume) {
    // Resume automatic management — drop the pin; immediate reevaluation
    // below applies the correct status right away.
    set.statusMode = "auto";
    set.statusOverrideBy = "";
    set.statusOverrideByAcronym = "";
    set.statusOverrideAt = null;
    set.statusOverrideReason = "";
    // A resume combined with a status in the same PATCH is contradictory —
    // automatic mode means the engine owns the status; ignore the manual one.
    delete set.status;
  }
  if (transferTarget) {
    // Ownership transfer: owner or admin may reassign the event to another Team Leader
    const isOwner = String(event?.ownerId || "") === String(user.id);
    if (user.role !== "admin" && !isOwner) {
      return NextResponse.json({ error: "Only the owner or an admin can transfer event ownership." }, { status: 403 });
    }
    set.ownerId = transferTarget._id;
    set.ownerAcronym = transferTarget.acronym || "";
  }

  if (body.course && typeof body.course === "object" && !Array.isArray(body.course)) {
    // Server time is the authoritative modification instant used by lazy course
    // synchronization. Client-supplied import times are therefore normalized here.
    body.course = { ...(body.course as Record<string, unknown>), updatedAt: new Date().toISOString() };
  }

  // Workload planning input is small private configuration, not tactic content.
  // Normalize it at the API boundary so unknown variants are explicit and stale
  // preview fingerprints track exactly the values the optimizer will use.
  if (body.hyroxWorkload !== undefined) {
    body.hyroxWorkload = normalizeHyroxWorkloadConfig(body.hyroxWorkload);
  }

  for (const [k, v] of Object.entries(body)) {
    // status is written exclusively by the deliberate-override path above —
    // never verbatim (IA-06)
    if (k === "status") continue;
    if (PATCHABLE.has(k) && !skipKeys.has(k)) set[k] = v;
  }

  await connectDB();
  let done: typeof event | null = event;
  if (hasProtectedWrite) {
    let write;
    try {
      write = await applyProtectedTacticWrite({
        eventId: id, user, body, extraSet: set,
        extraFilter: statusChange && !wantsResume ? { status: body.baseStatus } : undefined,
      });
    } catch (e) {
      if (e instanceof TacticWriteInputError) {
        return NextResponse.json({ error: e.message, conflict: e.status === 409 }, { status: e.status });
      }
      if (e instanceof SnapshotTooLargeError) {
        return NextResponse.json({ error: e.message }, { status: 413 });
      }
      throw e;
    }
    if (write.kind === "locked") {
      return NextResponse.json(
        { error: "Another tactic save is in progress — retrying this save is safe.", conflict: true, retryable: true },
        { status: 409 }
      );
    }
    if (write.kind === "conflict") {
      return NextResponse.json(
        {
          error: "This tactic changed on the server after your edit started. Your unsaved local changes were not overwritten.",
          conflict: true,
          conflicts: write.conflicts,
        },
        { status: 409 }
      );
    }
    done = (write.event as typeof event) || null;
  } else {
    // Atomic targeted write plus post-write read in one database operation.
    // A deliberate status override carries its compare-and-set predicate IN
    // THE WRITE FILTER (IA-06): the precheck alone cannot close the race
    // against another editor or the lifecycle engine — if the stored status
    // moved on, the match fails and the write never happens.
    const filter = ownedEventFilter(id, user) as Record<string, unknown>;
    if (statusChange && !wantsResume) filter.status = body.baseStatus;
    done = Object.keys(set).length
      ? await Event.findOneAndUpdate(filter, { $set: set }, { returnDocument: "after" })
      : event;
    if (!done && statusChange && !wantsResume) {
      return NextResponse.json(
        { error: "This event's status changed since you loaded it — review the current status before overriding.", conflict: true },
        { status: 409 }
      );
    }
  }

  // Meaningful transitions only — autosave PATCHes fire constantly, so generic
  // "updated" logging would be pure noise
  if (done) {
    if (body.status !== undefined && body.status !== event?.status && !wantsResume) {
      const reason = String(body.statusOverrideReason || "").trim();
      void logActivity({
        actor: user.id, actorAcronym: user.acronym, event: id, eventName: done.name,
        action: "status_changed",
        detail: `manual override: ${event?.status || "planning"} → ${body.status}${reason ? ` — ${reason}` : ""}`,
      });
    }
    if (wantsResume) {
      void logActivity({
        actor: user.id, actorAcronym: user.acronym, event: id, eventName: done.name,
        action: "status_changed",
        detail: `automatic management resumed (was pinned to ${event?.status || "unknown"})`,
      });
    }
    if (transferTarget) {
      void logActivity({
        actor: user.id, actorAcronym: user.acronym, event: id, eventName: done.name,
        action: "ownership_transferred", detail: `to ${transferTarget.acronym || "?"}`,
      });
    }
  }
  invalidateDashboardCache();
  const LIFECYCLE_INPUTS = [
    "date", "endDate", "type", "positions", "venue", "course", "photographers",
    "tactic", "tacticDays", "hyrox", "tacticPublished", "teamLeaders", "ownerId",
  ];
  const affectsLifecycle = wantsResume || LIFECYCLE_INPUTS.some((k) => body[k] !== undefined);
  if (affectsLifecycle && done) {
    // Evaluate the just-committed document directly instead of rereading the
    // same large embedded event merely to feed the lifecycle engine. Automatic
    // transitions remain conditional database writes; only a detected lost race
    // requires a fresh response document.
    try {
      const reconciled = await reconcileLoadedEvent(done, { source: "trigger" });
      if (reconciled.race) {
        const afterReconcile = await fresh();
        return NextResponse.json({ event: serializeEvent(afterReconcile || done, { includeCourse }) });
      }
    } catch {
      // Immediate reconciliation is best-effort; the scheduled pass is the fallback.
    }
    return NextResponse.json({ event: serializeEvent(done, { includeCourse }) });
  }

  return NextResponse.json({ event: serializeEvent(done, { includeCourse }) });
}

async function DELETE_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const delFilter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") delFilter.ownerId = user.id;
  await connectDB();
  const res = await Event.deleteOne(delFilter);
  if (!res.deletedCount) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  invalidateDashboardCache();
  // Remove all attached files (maps, scouting photos, …) from storage too
  await deleteEventFiles(id);
  return NextResponse.json({ ok: true });
}

export const GET = withTelemetry("/api/events/[id]", GET_handler);
export const PATCH = withTelemetry("/api/events/[id]", PATCH_handler);
export const DELETE = withTelemetry("/api/events/[id]", DELETE_handler);
