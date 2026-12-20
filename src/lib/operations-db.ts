/** Server-side persistence and authorization for event Operations. */
import { connectDB } from "./db";
import { CameraCheckSubmission, Event, OperationalNote, OperationalNoteCounter } from "./models";
import {
  buildOperationsSnapshot,
  operationsEventDays,
  scheduleAppliesToDay,
  type OperationsEventInput,
  type OperationsNote,
  type OperationsSnapshot,
  type OperationsTargetType,
} from "./operations";
import { isIndoorLifecycleEvent } from "./lifecycle";

export interface OperationsUser {
  id: string;
  acronym?: string;
  role?: string;
}

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const EVENT_SELECT = [
  "name", "type", "date", "endDate", "status", "photographers", "positions",
  "locationLogs", "tactic", "tacticPublished", "tacticDays", "schedule",
  "checklist", "cameraCheck", "venue", "course", "ownerId", "teamLeaders",
].join(" ");

function authFilter(id: string, user: OperationsUser) {
  const filter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  return filter;
}

export async function authorizedOperationsEvent(id: string, user: OperationsUser) {
  if (!OBJECT_ID_RE.test(id)) return null;
  await connectDB();
  return Event.findOne(authFilter(id, user)).select(EVENT_SELECT).lean();
}

function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function noteOut(n: Record<string, unknown>): OperationsNote {
  return {
    id: String(n._id || n.id || ""),
    mutationId: n.mutationId ? String(n.mutationId) : "",
    day: String(n.day || ""),
    kind: n.kind === "issue" || n.kind === "confirmation" ? n.kind : "note",
    text: String(n.text || ""),
    targetType: ["schedule", "position", "day"].includes(String(n.targetType)) ? n.targetType as OperationsTargetType : "none",
    targetId: String(n.targetId || ""),
    targetLabel: String(n.targetLabel || ""),
    authorId: String(n.authorId || ""),
    authorAcronym: String(n.authorAcronym || ""),
    createdAt: n.createdAt ? new Date(String(n.createdAt)).toISOString() : "",
    status: n.status === "resolved" ? "resolved" : n.status === "closed" ? "closed" : "open",
    resolvedBy: String(n.resolvedBy || ""),
    resolvedByAcronym: String(n.resolvedByAcronym || ""),
    resolvedAt: n.resolvedAt ? new Date(String(n.resolvedAt)).toISOString() : null,
  };
}

/** Bounded, authorization-filtered operations read. Camera submissions and
    notes are queried separately so this never serializes a second full event. */
export async function loadOperationsSnapshot(
  eventId: string,
  user: OperationsUser,
  requestedDay = ""
): Promise<OperationsSnapshot | null> {
  const event = await authorizedOperationsEvent(eventId, user);
  if (!event) return null;
  const id = String((event as { _id?: unknown })._id || eventId);
  const shape = plain(event) as OperationsEventInput;
  // Operations is outdoor-only. Indoor events retain their existing Tactic and
  // Analysis workflows; this scoped API must not expose a parallel interface.
  if (isIndoorLifecycleEvent(shape.type)) return null;
  // Day selection is deterministic and independent of note content. Resolve it
  // first so the note query is day-scoped; querying a flat newest-first slice
  // could omit an earlier selected day on a long multi-day event.
  // One authoritative read instant is shared by day selection and the final
  // projection. Two separate clock reads could disagree exactly at an
  // event-local midnight and query notes for a different day than the one
  // ultimately displayed.
  const now = new Date();
  const selectionProbe = buildOperationsSnapshot(shape, [], [], requestedDay, now);
  const [subs, notes] = await Promise.all([
    CameraCheckSubmission.find({ source: id }).sort({ createdAt: -1 }).limit(200)
      .select("photographerId acronym createdAt review.status").lean(),
    OperationalNote.find({ eventId: id, day: selectionProbe.selectedDay }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  return buildOperationsSnapshot(
    shape,
    plain(subs),
    plain(notes).map((n) => noteOut(n)),
    requestedDay,
    now
  );
}

async function allocateNoteSlot(eventId: string, day: string): Promise<boolean> {
  // Ensure exactly one counter document exists, then use a non-upsert atomic
  // conditional increment. An upsert in the same filtered update cannot express
  // "create only when absent, but never bypass count < 100": once full it would
  // try to insert a duplicate key instead of cleanly reporting the cap.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await OperationalNoteCounter.updateOne(
        { eventId, day },
        { $setOnInsert: { eventId, day, count: 0 } },
        { upsert: true }
      );
      break;
    } catch (e) {
      if ((e as { code?: number })?.code !== 11000 || attempt === 1) throw e;
    }
  }
  const counter = await OperationalNoteCounter.findOneAndUpdate(
    { eventId, day, count: { $lt: 100 } },
    { $inc: { count: 1 } },
    { returnDocument: "after" }
  ).lean();
  return !!counter;
}

async function releaseNoteSlot(eventId: string, day: string) {
  await OperationalNoteCounter.updateOne(
    { eventId, day, count: { $gt: 0 } },
    { $inc: { count: -1 } }
  );
}

/** Validate a target against authoritative event content and canonicalize the
    stored label. Notes are private, but client-supplied labels must not be able
    to make one row/schedule item masquerade as another on the timeline. */
function canonicalTarget(
  event: OperationsEventInput,
  input: { day: string; targetType: string; targetId: string },
  days: string[]
): { targetId: string; targetLabel: string } | null {
  if (input.targetType === "none") return { targetId: "", targetLabel: "" };
  if (input.targetType === "day") return { targetId: input.day, targetLabel: input.day };
  if (input.targetType === "schedule") {
    const item = (event.schedule || []).find((entry) =>
      entry.id === input.targetId && scheduleAppliesToDay(entry.day, input.day, days)
    );
    return item ? { targetId: input.targetId, targetLabel: item.title || "Scheduled activity" } : null;
  }
  if (input.targetType === "position") {
    const snapshot = buildOperationsSnapshot(event, [], [], input.day, new Date());
    const row = snapshot.positions.find((p) => p.rowId === input.targetId);
    return row ? { targetId: input.targetId, targetLabel: row.spot } : null;
  }
  return null;
}

export async function createOperationalNote(
  eventId: string,
  user: OperationsUser,
  input: { day: string; kind: "note" | "issue" | "confirmation"; text: string; targetType: OperationsTargetType; targetId: string; targetLabel: string; mutationId: string }
): Promise<{ ok: true; note: OperationsNote; duplicate?: boolean } | { ok: false; status: number; error: string }> {
  const event = await authorizedOperationsEvent(eventId, user);
  if (!event) return { ok: false, status: 404, error: "Event not found" };
  const shape = plain(event) as OperationsEventInput;
  if (isIndoorLifecycleEvent(shape.type)) return { ok: false, status: 404, error: "Event not found" };
  const days = operationsEventDays(shape);
  if (!days.includes(input.day)) return { ok: false, status: 400, error: "Notes must belong to a valid event day" };
  const canonical = canonicalTarget(shape, input, days);
  if (!canonical) return { ok: false, status: 400, error: "Confirmation target does not belong to this event day" };
  const noteInput = { ...input, targetId: canonical.targetId, targetLabel: canonical.targetLabel };

  const id = String((event as { _id?: unknown })._id || eventId);
  // Exact retries are acknowledged before consuming another bounded note slot.
  // The unique index closes the race; the loser returns the winner's committed
  // note and releases only its own unused allocation.
  const existingRetry = await OperationalNote.findOne({ eventId: id, mutationId: noteInput.mutationId }).lean();
  if (existingRetry) {
    const samePayload = String(existingRetry.day || "") === noteInput.day
      && String(existingRetry.kind || "") === noteInput.kind
      && String(existingRetry.text || "") === noteInput.text
      && String(existingRetry.targetType || "none") === noteInput.targetType
      && String(existingRetry.targetId || "") === noteInput.targetId
      && String(existingRetry.targetLabel || "") === noteInput.targetLabel;
    if (!samePayload) return { ok: false, status: 409, error: "This mutation id was already used for a different operational note" };
    return { ok: true, note: noteOut(plain(existingRetry)), duplicate: true };
  }
  const allocated = await allocateNoteSlot(id, noteInput.day);
  if (!allocated) return { ok: false, status: 429, error: "This event day already has the maximum of 100 operational notes" };
  try {
    const created = await OperationalNote.create({
      eventId: id,
      day: noteInput.day,
      kind: noteInput.kind,
      text: noteInput.text,
      targetType: noteInput.targetType,
      targetId: noteInput.targetId,
      targetLabel: noteInput.targetLabel,
      mutationId: noteInput.mutationId,
      authorId: user.id,
      authorAcronym: user.acronym || "",
      status: "open",
    });
    return { ok: true, note: noteOut(plain(created.toObject())) };
  } catch (e) {
    await releaseNoteSlot(id, noteInput.day).catch(() => {});
    if ((e as { code?: number })?.code === 11000) {
      const winner = await OperationalNote.findOne({ eventId: id, mutationId: noteInput.mutationId }).lean();
      if (winner) {
        const samePayload = String(winner.day || "") === noteInput.day
          && String(winner.kind || "") === noteInput.kind
          && String(winner.text || "") === noteInput.text
          && String(winner.targetType || "none") === noteInput.targetType
          && String(winner.targetId || "") === noteInput.targetId
          && String(winner.targetLabel || "") === noteInput.targetLabel;
        if (samePayload) return { ok: true, note: noteOut(plain(winner)), duplicate: true };
        return { ok: false, status: 409, error: "This mutation id was already used for a different operational note" };
      }
    }
    throw e;
  }
}

/** Resolve a manual issue through a single atomic open→resolved transition.
    Concurrent resolves do not overwrite each other; the loser receives a
    conflict and refreshes the server truth. */
export async function resolveOperationalIssue(
  eventId: string,
  noteId: string,
  user: OperationsUser
): Promise<{ ok: true; note: OperationsNote } | { ok: false; status: number; error: string; conflict?: boolean }> {
  const event = await authorizedOperationsEvent(eventId, user);
  if (!event) return { ok: false, status: 404, error: "Event not found" };
  if (isIndoorLifecycleEvent((event as { type?: string }).type)) return { ok: false, status: 404, error: "Event not found" };
  if (!OBJECT_ID_RE.test(noteId)) return { ok: false, status: 400, error: "Invalid operational note id" };
  await connectDB();
  const now = new Date();
  const updated = await OperationalNote.findOneAndUpdate(
    { _id: noteId, eventId, kind: "issue", status: "open" },
    { $set: { status: "resolved", resolvedBy: user.id, resolvedByAcronym: user.acronym || "", resolvedAt: now } },
    { returnDocument: "after" }
  ).lean();
  if (updated) return { ok: true, note: noteOut(plain(updated)) };
  const existing = await OperationalNote.findOne({ _id: noteId, eventId }).select("_id kind status").lean();
  if (!existing) return { ok: false, status: 404, error: "Operational note not found" };
  return { ok: false, status: 409, error: "This issue was already resolved by another editor", conflict: true };
}
