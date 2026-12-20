import mongoose from "mongoose";
import { connectDB } from "./db";
import { Event, TacticRevision } from "./models";
import { serializeEvent } from "./serialize";
import { decodeTacticSnapshot } from "./tactic-revisions";
import { diffTacticScope, summarizeTacticDiff } from "./tactic-diff";
import {
  canonScopeContent,
  hyroxDayKey,
  stripTacticScopeMeta,
  tacticDayKey,
  withTacticScopeMeta,
  type TacticScopeType,
} from "./tactic-meta";
import { applyProtectedTacticWrite, TacticWriteInputError } from "./tactic-write";
import { lateEditRetentionInfo, tacticHistoryRetentionInfo, TACTIC_HISTORY_COMPLETE_DAYS } from "./tactic-retention";

const REASONS = new Set(["edit", "structure", "bulk", "destructive", "publish", "unpublish", "restore", "generate"]);
const SCOPE_TYPES = new Set(["legacy", "tactic-day", "hyrox-day"]);

type UserLike = { id: string; role?: string; acronym?: string };
type AnyDoc = Record<string, unknown>;

export class TacticHistoryError extends Error {
  status: number;
  payload: Record<string, unknown>;
  constructor(message: string, status = 400, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = "TacticHistoryError";
    this.status = status;
    this.payload = payload;
  }
}

function accessFilter(eventId: string, user: UserLike) {
  const filter: Record<string, unknown> = { _id: eventId };
  if (user.role !== "admin") filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  return filter;
}

async function accessibleEvent(eventId: string, user: UserLike) {
  await connectDB();
  const event = await Event.findOne(accessFilter(eventId, user));
  if (!event) throw new TacticHistoryError("Event not found", 404);
  return event;
}

function normalizeHyroxDays(event: AnyDoc): AnyDoc[] {
  const raw = event.hyrox;
  return Array.isArray(raw) ? raw as AnyDoc[] : raw && typeof raw === "object" ? [{ date: event.date || "", tactic: raw }] : [];
}

function scopeObjects(event: AnyDoc, type: TacticScopeType): AnyDoc[] {
  if (type === "legacy") return [];
  return type === "hyrox-day" ? normalizeHyroxDays(event) : (Array.isArray(event.tacticDays) ? event.tacticDays as AnyDoc[] : []);
}

function currentScope(event: AnyDoc, type: TacticScopeType, sid: string) {
  if (type === "legacy") {
    return {
      exists: true,
      sid: "legacy",
      key: "legacy",
      label: "Legacy flat tactic",
      version: Number(event.tacticVersion || 0),
      published: !!event.tacticPublished,
      value: { rows: Array.isArray(event.tactic) ? event.tactic : [], published: !!event.tacticPublished },
    };
  }
  const eventId = String(event._id);
  const list = scopeObjects(event, type).map((d) =>
    withTacticScopeMeta(eventId, type, type === "hyrox-day" ? hyroxDayKey(d) : tacticDayKey(d), d)
  );
  const found = list.find((d) => d._sid === sid);
  if (!found) return { exists: false, sid, key: "", label: "Deleted tactic scope", version: 0, published: false, value: null };
  return {
    exists: true,
    sid,
    key: type === "hyrox-day" ? hyroxDayKey(found as { date?: string }) : tacticDayKey(found as { date?: string; label?: string }),
    label: String(found.label || found.date || "Unscheduled tactic"),
    version: Number(found._v || 0),
    published: !!found.published,
    value: stripTacticScopeMeta(found),
  };
}

function scopeOptions(event: AnyDoc, revisionScopes: { scopeType: TacticScopeType; scopeKey: string; scopeLabel: string; count: number; latestAt: Date }[]) {
  const eventId = String(event._id);
  const byId = new Map<string, { scopeType: TacticScopeType; scopeKey: string; label: string; currentVersion: number; exists: boolean; published: boolean; revisionCount: number; latestAt?: string }>();
  const put = (type: TacticScopeType, sid: string, label: string, version: number, exists: boolean, published: boolean) => {
    byId.set(`${type}:${sid}`, { scopeType: type, scopeKey: sid, label, currentVersion: version, exists, published, revisionCount: 0 });
  };
  put("legacy", "legacy", "Legacy flat tactic", Number(event.tacticVersion || 0), true, !!event.tacticPublished);
  for (const d of Array.isArray(event.tacticDays) ? event.tacticDays as AnyDoc[] : []) {
    const key = tacticDayKey(d);
    const meta = withTacticScopeMeta(eventId, "tactic-day", key, d);
    put("tactic-day", meta._sid, String(meta.label || meta.date || "Unscheduled tactic"), Number(meta._v || 0), true, !!meta.published);
  }
  for (const d of normalizeHyroxDays(event)) {
    const key = hyroxDayKey(d);
    const meta = withTacticScopeMeta(eventId, "hyrox-day", key, d);
    put("hyrox-day", meta._sid, String(meta.label || meta.date || "Unscheduled HYROX day"), Number(meta._v || 0), true, !!meta.published);
  }
  for (const s of revisionScopes) {
    const id = `${s.scopeType}:${s.scopeKey}`;
    const cur = currentScope(event, s.scopeType, s.scopeKey);
    const prev = byId.get(id);
    byId.set(id, {
      scopeType: s.scopeType,
      scopeKey: s.scopeKey,
      label: String(s.scopeLabel || cur.label || prev?.label || "Tactic scope"),
      currentVersion: cur.version,
      exists: cur.exists,
      published: cur.published,
      revisionCount: s.count,
      latestAt: s.latestAt ? new Date(s.latestAt).toISOString() : undefined,
    });
  }
  return [...byId.values()].sort((a, b) => Number(b.exists) - Number(a.exists) || a.label.localeCompare(b.label));
}

function revisionDTO(d: AnyDoc) {
  return {
    id: String(d._id),
    scopeType: d.scopeType,
    scopeKey: d.scopeKey,
    scopeLabel: d.scopeLabel || "",
    reason: d.reason,
    actorAcronym: d.actorAcronym || "",
    createdAt: d.createdAt ? new Date(d.createdAt as string | number | Date).toISOString() : "",
    baseVersion: Number(d.baseVersion || 0),
    resultVersion: Number(d.resultVersion || 0),
    snapshotBytes: Number(d.snapshotBytes || 0),
    changeSummary: d.changeSummary || null,
  };
}

function cursorOf(d: AnyDoc) {
  return `${new Date(d.createdAt as string | number | Date).toISOString()}_${String(d._id)}`;
}

function parseCursor(raw: unknown) {
  const s = typeof raw === "string" ? raw : "";
  const idx = s.lastIndexOf("_");
  if (idx <= 0) return null;
  const createdAt = new Date(s.slice(0, idx));
  const id = s.slice(idx + 1);
  if (!Number.isFinite(createdAt.getTime()) || !mongoose.Types.ObjectId.isValid(id)) return null;
  return { createdAt, _id: new mongoose.Types.ObjectId(id) };
}

export async function listTacticRevisions(input: {
  eventId: string;
  user: UserLike;
  query: Record<string, unknown>;
}) {
  const event = await accessibleEvent(input.eventId, input.user);
  const eventObjectId = new mongoose.Types.ObjectId(input.eventId);
  const q = input.query;
  const limitRaw = Number(q.limit || 25);
  const limit = Math.max(1, Math.min(50, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 25));
  const filter: Record<string, unknown> = { eventId: eventObjectId, status: "committed" };
  const scopeType = typeof q.scopeType === "string" && SCOPE_TYPES.has(q.scopeType) ? q.scopeType : "";
  const scopeKey = typeof q.scopeKey === "string" ? q.scopeKey.slice(0, 120) : "";
  if (scopeType) filter.scopeType = scopeType;
  if (scopeKey) filter.scopeKey = scopeKey;
  if (typeof q.reason === "string" && REASONS.has(q.reason)) filter.reason = q.reason;
  const cursor = parseCursor(q.cursor);
  if (q.cursor && !cursor) throw new TacticHistoryError("Invalid history cursor.", 400);
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
    ];
  }

  const rows = await TacticRevision.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .select("scopeType scopeKey scopeLabel reason actorAcronym createdAt updatedAt baseVersion resultVersion snapshotBytes changeSummary")
    .lean();
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);

  const grouped = await TacticRevision.aggregate<{
    _id: { scopeType: TacticScopeType; scopeKey: string };
    scopeLabel: string;
    count: number;
    latestAt: Date;
  }>([
    { $match: { eventId: eventObjectId, status: "committed" } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: { scopeType: "$scopeType", scopeKey: "$scopeKey" },
        scopeLabel: { $first: "$scopeLabel" },
        count: { $sum: 1 },
        latestAt: { $first: "$createdAt" },
      },
    },
    { $sort: { latestAt: -1 } },
    { $limit: 100 },
  ]);

  const retentionInfo = tacticHistoryRetentionInfo(event as unknown as AnyDoc);
  const purgedAt = (event as unknown as AnyDoc).tacticHistoryPurgedAt;
  return {
    scopes: scopeOptions(event as unknown as AnyDoc, grouped.map((g) => ({
      scopeType: g._id.scopeType,
      scopeKey: g._id.scopeKey,
      scopeLabel: g.scopeLabel,
      count: g.count,
      latestAt: g.latestAt,
    }))),
    revisions: page.map((d) => {
      const dto = revisionDTO(d as AnyDoc);
      const createdMs = new Date((d as AnyDoc).createdAt as string | number | Date).getTime();
      const updatedMs = new Date((d as AnyDoc).updatedAt as string | number | Date).getTime();
      const effectiveWriteMs = Math.max(Number.isFinite(createdMs) ? createdMs : 0, Number.isFinite(updatedMs) ? updatedMs : 0);
      const late = retentionInfo.certain && retentionInfo.expiresAt
        ? lateEditRetentionInfo(effectiveWriteMs, retentionInfo.expiresAt, retentionInfo.timezone)
        : null;
      return {
        ...dto,
        lateEdit: !!late,
        retentionExpiresOn: late?.expiresOn || (retentionInfo.certain ? retentionInfo.expiresOn : null),
        retentionExpiresAt: late?.expiresAt.toISOString() || retentionInfo.expiresAt?.toISOString() || null,
      };
    }),
    hasMore,
    nextCursor: hasMore && page.length ? cursorOf(page[page.length - 1] as AnyDoc) : null,
    retention: (() => {
      const info = retentionInfo;
      return {
        policy: "event-relative",
        completeDaysAfterEvent: TACTIC_HISTORY_COMPLETE_DAYS,
        lateEditRecoveryDays: TACTIC_HISTORY_COMPLETE_DAYS,
        certain: info.certain,
        reason: info.reason,
        timezone: info.timezone,
        expiresOn: info.expiresOn,
        expiresAt: info.expiresAt ? info.expiresAt.toISOString() : null,
        expired: info.expired,
        purgedAt: purgedAt ? new Date(purgedAt as string | number | Date).toISOString() : null,
        editCheckpointsPerScope: 20,
        milestoneCheckpointsPerScope: 50,
        checkpointsPerEvent: 200,
      };
    })(),
  };
}

function statsFor(scopeType: TacticScopeType, value: unknown) {
  const v = value as {
    rows?: unknown[];
    categories?: { rows?: unknown[] }[];
    tactic?: { shifts?: unknown[][]; switchGroups?: unknown[] };
  } | null;
  if (!v) return { exists: false, rows: 0, categories: 0, shifts: 0, switchGroups: 0 };
  if (scopeType === "hyrox-day") {
    return {
      exists: true,
      rows: 0,
      categories: 0,
      shifts: v.tactic?.shifts?.length || 0,
      switchGroups: v.tactic?.switchGroups?.length || 0,
    };
  }
  return {
    exists: true,
    rows: (v.rows?.length || 0) + (v.categories || []).reduce((n, c) => n + (c.rows?.length || 0), 0),
    categories: v.categories?.length || 0,
    shifts: 0,
    switchGroups: 0,
  };
}

export async function getTacticRevisionDetail(input: { eventId: string; user: UserLike; revisionId: string }) {
  const event = await accessibleEvent(input.eventId, input.user);
  if (!mongoose.Types.ObjectId.isValid(input.revisionId)) throw new TacticHistoryError("Revision not found", 404);
  const rev = await TacticRevision.findOne({
    _id: input.revisionId,
    eventId: input.eventId,
    status: "committed",
  }).lean();
  if (!rev) throw new TacticHistoryError("Revision not found", 404);
  const snapshot = decodeTacticSnapshot(rev.snapshot);
  const current = currentScope(event as unknown as AnyDoc, rev.scopeType, rev.scopeKey);
  const diff = diffTacticScope(rev.scopeType, snapshot, current.value);
  return {
    revision: revisionDTO(rev as unknown as AnyDoc),
    // Snapshots are before-states. The API exposes their structural diff and
    // stats, not raw JSON, so clients cannot accidentally present them as the
    // result of the mutation that created the checkpoint.
    snapshotKind: snapshot == null ? "absent-scope" : "before-state",
    snapshotStats: statsFor(rev.scopeType, snapshot),
    current: {
      exists: current.exists,
      version: current.version,
      label: current.label,
      published: current.published,
      stats: statsFor(rev.scopeType, current.value),
    },
    diff,
    diffSummary: summarizeTacticDiff(diff),
  };
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function validateRestoreShape(scopeType: TacticScopeType, snapshot: unknown) {
  if (snapshot === null) return;
  const v = snapshot as AnyDoc;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new TacticHistoryError("This revision snapshot is invalid and cannot be restored.", 400);
  if (scopeType === "legacy" && !Array.isArray(v.rows)) throw new TacticHistoryError("This legacy tactic snapshot is invalid and cannot be restored.", 400);
  if (scopeType === "hyrox-day" && (!v.tactic || typeof v.tactic !== "object")) throw new TacticHistoryError("This HYROX snapshot is invalid and cannot be restored.", 400);
  if (scopeType === "tactic-day" && v.rows !== undefined && !Array.isArray(v.rows)) throw new TacticHistoryError("This tactic-day snapshot is invalid and cannot be restored.", 400);
}

function dateInEventRange(event: AnyDoc, date: string) {
  if (!date) return true;
  const start = textDate(event.date);
  const end = textDate(event.endDate);
  return (!start || date >= start) && (!end || date <= end);
}
const textDate = (v: unknown) => String(v || "").slice(0, 10);

function safeToReadd(event: AnyDoc, scopeType: TacticScopeType, snapshot: AnyDoc): boolean {
  if (scopeType === "legacy") return true;
  // Named outdoor tabs are event-scope categories and may intentionally span
  // dates; plain date tabs and HYROX days must still belong to the current
  // event date range so restore cannot resurrect a stale schedule shell.
  if (scopeType === "tactic-day" && snapshot.label) return true;
  return dateInEventRange(event, String(snapshot.date || ""));
}

export async function restoreTacticRevision(input: {
  eventId: string;
  user: UserLike;
  revisionId: string;
  baseVersion: number;
  writeClientId: string;
  writeMutationId: string;
}) {
  const event = await accessibleEvent(input.eventId, input.user);
  if (!mongoose.Types.ObjectId.isValid(input.revisionId)) throw new TacticHistoryError("Revision not found", 404);
  const rev = await TacticRevision.findOne({
    _id: input.revisionId,
    eventId: input.eventId,
    status: "committed",
  }).lean();
  if (!rev) throw new TacticHistoryError("Revision not found", 404);
  const snapshot = decodeTacticSnapshot(rev.snapshot);
  validateRestoreShape(rev.scopeType, snapshot);
  const current = currentScope(event as unknown as AnyDoc, rev.scopeType, rev.scopeKey);
  const baseVersion = Number(input.baseVersion);
  if (!Number.isInteger(baseVersion) || baseVersion < 0) {
    throw new TacticHistoryError("Reload the tactic before restoring — the current version is missing.", 409, { conflict: true });
  }
  // Exact retries must reach the writer's acknowledgement check even though
  // the first attempt legitimately advanced the version. Strict CAS applies to
  // every new mutation, but not to an already-acknowledged duplicate.
  const alreadyAcked = Array.isArray(event.tacticMutationAcks) && event.tacticMutationAcks.includes(input.writeMutationId);
  if (!alreadyAcked && current.exists && current.version !== baseVersion) {
    throw new TacticHistoryError("This tactic changed on the server after you opened the checkpoint. Review the newer version before restoring.", 409, {
      conflict: true,
      currentVersion: current.version,
    });
  }
  if (!alreadyAcked && !current.exists && baseVersion !== 0) {
    throw new TacticHistoryError("This tactic scope no longer exists in the form you reviewed. Reload history before restoring.", 409, { conflict: true, currentVersion: null });
  }

  const common = {
    writeClientId: input.writeClientId,
    writeMutationId: input.writeMutationId,
  };
  let body: Record<string, unknown>;
  if (rev.scopeType === "legacy") {
    const snap = cloneJson(snapshot as { rows?: unknown[] });
    body = {
      tactic: Array.isArray(snap.rows) ? snap.rows : [],
      tacticBaseVersion: baseVersion,
      ...common,
    };
  } else {
    const field = rev.scopeType === "hyrox-day" ? "hyrox" : "tacticDays";
    const changedField = rev.scopeType === "hyrox-day" ? "hyroxChanged" : "tacticDayChanged";
    const deletedField = rev.scopeType === "hyrox-day" ? "hyroxDeletedScopes" : "tacticDayDeletedScopes";
    const sid = rev.scopeKey;
    if (snapshot === null) {
      if (!current.exists && !alreadyAcked) {
        return { event: serializeEvent(event), restored: false, alreadyRestored: true, duplicate: false };
      }
      body = {
        [field]: [],
        [deletedField]: [{ sid, key: current.key || rev.scopeLabel, baseVersion }],
        ...common,
      };
    } else {
      const desired = cloneJson(snapshot) as AnyDoc;
      if (!current.exists && !safeToReadd(event as unknown as AnyDoc, rev.scopeType, desired)) {
        throw new TacticHistoryError("This deleted tactic day is outside the current event dates and cannot be re-added safely. Change the event dates or copy its content manually.", 400);
      }
      // Publication is never taken from history. An existing scope keeps its
      // current visibility exactly; a re-added deleted scope always returns hidden.
      if (current.exists) desired.published = current.published;
      else desired.published = false;
      const key = current.exists
        ? current.key
        : rev.scopeType === "hyrox-day"
          ? hyroxDayKey(desired)
          : tacticDayKey(desired);
      desired._sid = sid;
      desired._key = key;
      desired._v = baseVersion;
      desired._w = "";
      desired._m = "";
      body = {
        [field]: [desired],
        [changedField]: [sid],
        ...common,
      };
    }
  }

  // Fast no-op path: a second deliberate restore with a new mutation id does
  // not need to create another revision when the scope already matches exactly.
  if (!alreadyAcked && rev.scopeType !== "legacy" && snapshot !== null && current.exists) {
    const desired = cloneJson(snapshot) as AnyDoc;
    desired.published = current.published;
    if (canonScopeContent(desired) === canonScopeContent(current.value)) {
      return { event: serializeEvent(event), restored: false, alreadyRestored: true, duplicate: false };
    }
  }

  let write;
  try {
    write = await applyProtectedTacticWrite({
      eventId: input.eventId,
      user: input.user,
      body,
      trustedRevisionReason: "restore",
      strictBase: true,
    });
  } catch (e) {
    if (e instanceof TacticWriteInputError) {
      throw new TacticHistoryError(e.message, e.status, { conflict: e.status === 409 });
    }
    throw e;
  }
  if (write.kind === "locked") {
    throw new TacticHistoryError("Another tactic save is in progress — retrying this restore is safe.", 409, { conflict: true, retryable: true });
  }
  if (write.kind === "conflict") {
    throw new TacticHistoryError("This tactic changed on the server after you opened the checkpoint. Review the newer version before restoring.", 409, {
      conflict: true,
      conflicts: write.conflicts,
    });
  }
  return {
    event: serializeEvent(write.event),
    restored: write.kind !== "none",
    alreadyRestored: write.kind === "none",
    duplicate: write.kind === "duplicate",
  };
}
