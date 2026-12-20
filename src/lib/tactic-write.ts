import crypto from "crypto";
import { connectDB } from "./db";
import { Event, TacticRevision, TacticWriteLock } from "./models";
import {
  canonScopeContent,
  hyroxDayKey,
  inferTacticRevisionReason,
  legacyTacticScopeId,
  stripTacticScopeMeta,
  tacticDayKey,
  type TacticRevisionReason,
  type TacticScopeMeta,
  type TacticScopeType,
} from "./tactic-meta";
import {
  commitTacticRevisionCheckpoints,
  createTacticRevisionCheckpoint,
  pruneTacticRevisions,
  updateCoalescedTacticRevisionCheckpoints,
  TACTIC_REVISION_PENDING_ORPHAN_GRACE_MS,
} from "./tactic-revisions";
import { diffTacticScope, summarizeTacticDiff } from "./tactic-diff";

const LOCK_MS = 10_000;
const LOCK_WAIT_MS = 2500;
const MAX_DAY_SCOPES = 100;
const MAX_SCOPE_JSON_BYTES = 512 * 1024;
const MAX_TACTIC_FIELD_JSON_BYTES = 4 * 1024 * 1024;
// Current client-initiated operations may label only bulk/generate. Publication,
// structure and destruction are inferred from facts; restore remains reserved for
// the future server-side restore operation rather than being forgeable here.
const VALID_EXPLICIT_REASONS = new Set(["bulk", "generate"]);

type UserLike = { id: string; role?: string; acronym?: string };
type AnyDoc = Record<string, unknown> & TacticScopeMeta;

type ScopeWrite = {
  type: Exclude<TacticScopeType, "legacy">;
  sid: string;
  key: string;
  baseKey: string;
  baseVersion: number;
  incoming: AnyDoc | null;
  del: boolean;
};

export class TacticWriteInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "TacticWriteInputError";
    this.status = status;
  }
}

export type TacticWriteResult =
  | { kind: "none"; event: unknown }
  | { kind: "applied"; event: unknown; checkpointedScopes: number }
  | { kind: "duplicate"; event: unknown }
  | {
      kind: "conflict";
      conflicts: { scopeType: TacticScopeType; scopeKey: string; baseVersion: number; currentVersion: number | null; message: string }[];
    }
  | { kind: "locked" };

export function hasProtectedTacticWrite(body: Record<string, unknown>): boolean {
  return (
    Array.isArray(body.tactic) ||
    body.tacticPublished !== undefined ||
    Array.isArray(body.tacticDays) ||
    Array.isArray(body.hyrox)
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let tacticWriteIndexes: Promise<unknown> | null = null;
async function ensureTacticWriteIndexes() {
  // Unique indexes are part of the concurrency protocol, not an optimization.
  // Mongoose builds auto-indexes asynchronously, so explicitly await them once
  // per server process before the first lock/checkpoint can rely on them.
  if (!tacticWriteIndexes) {
    tacticWriteIndexes = Promise.all([TacticWriteLock.init(), TacticRevision.init()]).catch((e) => {
      tacticWriteIndexes = null;
      throw e;
    });
  }
  await tacticWriteIndexes;
}

function authEventFilter(id: string, user: UserLike) {
  const filter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  return filter;
}

async function acquireLock(eventId: string) {
  const token = crypto.randomUUID();
  const started = Date.now();
  for (;;) {
    const now = Date.now();
    try {
      const doc = await TacticWriteLock.findOneAndUpdate(
        { eventId, expiresAt: { $lt: new Date(now) } },
        { $set: { eventId, token, expiresAt: new Date(now + LOCK_MS) } },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
      ).lean();
      if (doc) {
        return {
          token,
          release: async () => {
            await TacticWriteLock.deleteMany({ eventId, token }).catch(() => {});
          },
        };
      }
    } catch (e) {
      // Concurrent first acquisition loses the unique-upsert race; retry while
      // the lock window is still comfortably smaller than an autosave cadence.
      if ((e as { code?: number })?.code !== 11000) throw e;
    }
    if (Date.now() - started > LOCK_WAIT_MS) return null;
    await sleep(75);
  }
}

function cleanId(value: unknown, name: string): string {
  const s = String(value || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/.test(s)) {
    throw new TacticWriteInputError(`${name} is missing or invalid — reload the event before editing tactic data.`);
  }
  return s;
}

function versionOf(value: unknown, what: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) {
    throw new TacticWriteInputError(`${what} is missing its base revision — reload the event before editing tactic data.`, 409);
  }
  return n;
}

function scopeKey(type: ScopeWrite["type"], value: { date?: string; label?: string }) {
  return type === "hyrox-day" ? hyroxDayKey(value) : tacticDayKey(value);
}

function keyMatches(type: ScopeWrite["type"], value: { date?: string; label?: string }, key: string) {
  return scopeKey(type, value) === key;
}

function assertScopeSize(value: unknown) {
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  } catch {
    throw new TacticWriteInputError("Tactic data must be JSON-serializable.");
  }
  if (bytes > MAX_SCOPE_JSON_BYTES) {
    throw new TacticWriteInputError("One tactic day is too large to save safely (512 KB maximum).", 413);
  }
}

function assertTacticFieldSize(value: unknown, label: string) {
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  } catch {
    throw new TacticWriteInputError("Tactic data must be JSON-serializable.");
  }
  if (bytes > MAX_TACTIC_FIELD_JSON_BYTES) {
    throw new TacticWriteInputError(`${label} is too large to save safely (4 MB total maximum).`, 413);
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((x) => String(x)).filter(Boolean) : [];
}

function parseDayWrites(
  type: ScopeWrite["type"],
  eventId: string,
  incomingRaw: unknown,
  changedRaw: unknown,
  deletedRaw: unknown
): { incoming: AnyDoc[]; writes: ScopeWrite[] } {
  if (!Array.isArray(incomingRaw)) return { incoming: [], writes: [] };
  if (incomingRaw.length > MAX_DAY_SCOPES) {
    throw new TacticWriteInputError(`Too many tactic day scopes (${MAX_DAY_SCOPES} maximum).`, 413);
  }
  const incoming = incomingRaw.filter((d): d is AnyDoc => !!d && typeof d === "object" && !Array.isArray(d));
  const changed = new Set(strings(changedRaw));
  const writes: ScopeWrite[] = [];
  const seen = new Set<string>();

  for (const raw of incoming) {
    assertScopeSize(raw);
    const key = scopeKey(type, raw as { date?: string; label?: string });
    const sid = typeof raw._sid === "string" && raw._sid ? raw._sid : legacyTacticScopeId(eventId, type, key);
    if (!changed.has(sid) && !changed.has(key)) continue;
    if (seen.has(sid)) throw new TacticWriteInputError("Duplicate tactic scope in mutation.", 409);
    seen.add(sid);
    writes.push({
      type,
      sid,
      key,
      baseKey: typeof raw._key === "string" && raw._key ? raw._key : key,
      baseVersion: versionOf(raw._v, `Tactic scope ${key || sid}`),
      incoming: raw,
      del: false,
    });
  }

  if (Array.isArray(deletedRaw)) {
    for (const item of deletedRaw) {
      const d = item as { sid?: unknown; key?: unknown; baseVersion?: unknown };
      const key = String(d?.key || "");
      const sid = String(d?.sid || "");
      if (!sid || !key) throw new TacticWriteInputError("Invalid deleted tactic scope metadata.");
      if (seen.has(sid)) throw new TacticWriteInputError("A tactic scope cannot be changed and deleted in one mutation.", 409);
      seen.add(sid);
      writes.push({
        type,
        sid,
        key,
        baseKey: key,
        baseVersion: versionOf(d?.baseVersion, `Deleted tactic scope ${key}`),
        incoming: null,
        del: true,
      });
    }
  }
  return { incoming, writes };
}

function findScopeIndex(current: AnyDoc[], write: ScopeWrite): number {
  const bySid = current.findIndex((d) => typeof d?._sid === "string" && d._sid === write.sid);
  if (bySid >= 0) return bySid;
  // Legacy pre-SG-02 elements have no stored sid. The client carries both the
  // deterministic compatibility sid and the original persistence key, so a
  // first write can still match even when that first edit is a tab rename.
  return current.findIndex((d) => keyMatches(write.type, d as { date?: string; label?: string }, write.baseKey));
}

function cleanScopeForStore(input: AnyDoc, sid: string, version: number, writer: string, mutationId: string) {
  return {
    ...(stripTacticScopeMeta(input) as Record<string, unknown>),
    _sid: sid,
    _v: version,
    _w: writer,
    _m: mutationId,
  };
}

function revisionReason(before: unknown, after: unknown, explicitRaw: unknown): TacticRevisionReason {
  const inferred = inferTacticRevisionReason(before, after);
  // Factual milestones win over batch-level labels. A coalesced batch can
  // contain both a generation and a publish toggle; publication/destruction
  // must never be mislabeled just because another operation supplied a reason.
  if (inferred === "publish" || inferred === "unpublish" || inferred === "destructive" || inferred === "structure") {
    return inferred;
  }
  const explicit = typeof explicitRaw === "string" ? explicitRaw : "";
  return VALID_EXPLICIT_REASONS.has(explicit) ? (explicit as TacticRevisionReason) : inferred;
}

function scopeLabel(type: TacticScopeType, value: unknown): string {
  if (type === "legacy") return "Legacy flat tactic";
  const d = value as { label?: string; date?: string } | null;
  return d?.label || d?.date || "Unscheduled tactic";
}

function eventContainsMutationProof(event: AnyDoc, mutationId: string): boolean {
  // Scope mutation metadata is written in the same single-document commit as
  // the tactic content. It is positive proof even if the bounded ack ring has
  // since pruned older unrelated ids. Absence is not negative proof: the scope
  // may have been overwritten or deleted later.
  if (String(event.tacticMutationId || "") === mutationId) return true;
  if (String(event.lastTacticMutationId || "") === mutationId) return true;
  for (const field of ["tacticDays", "hyrox"] as const) {
    const value = event[field];
    if (Array.isArray(value) && value.some((d) => String((d as AnyDoc)?._m || "") === mutationId)) return true;
  }
  return false;
}

async function recoverPendingRevisions(event: AnyDoc, ackedMutationIds: unknown[]): Promise<string[]> {
  const eventId = String(event._id);
  const orphanBefore = new Date(Date.now() - TACTIC_REVISION_PENDING_ORPHAN_GRACE_MS);
  const pending = await TacticRevision.find({ eventId, status: "pending" })
    .sort({ createdAt: 1 })
    .limit(100)
    .select("_id mutationId createdAt")
    .lean();
  if (!pending.length) return [];
  const committed: unknown[] = [];
  const orphaned: unknown[] = [];
  for (const rev of pending) {
    // Positive commit proof is actuated immediately, even for a young pending
    // checkpoint. In particular, the first write after a crash can commit the
    // checkpoint while its ack is still near the front of the bounded ring;
    // pending-aware ring pruning below then preserves that proof until recovery.
    if (ackedMutationIds.includes(rev.mutationId) || eventContainsMutationProof(event, String(rev.mutationId))) {
      committed.push(rev._id);
    } else if (rev.createdAt && new Date(rev.createdAt).getTime() < orphanBefore.getTime()) {
      orphaned.push(rev._id);
    }
    // Young unproven checkpoints may still belong to an in-flight writer whose
    // lock expired. Leave them pending; either their writer/ack proves the
    // commit or the grace-period cleanup eventually classifies them as orphans.
  }
  if (committed.length) await TacticRevision.updateMany({ _id: { $in: committed } }, { $set: { status: "committed" } });
  // Keep the status predicate in the delete filter: a writer whose lock
  // expired can commit and repair its checkpoint while this reconciliation is
  // in flight. A document that has become committed must never be deleted.
  if (orphaned.length) await TacticRevision.deleteMany({ _id: { $in: orphaned }, status: "pending" });
  // The caller also needs this set for acknowledgement-ring retention. Reusing
  // the recovery result avoids a second revision round trip on every autosave.
  return pending.map((rev) => String(rev.mutationId));
}

/** Apply protected tactic writes under a short Mongo-backed per-event lock.
    The lock serializes the read/merge/write across serverless instances; the
    actual event mutation is then one single-document atomic update. Revision
    checkpoints are written as pending first and reconciled by mutation id, so
    a crash leaves either a committable checkpoint or a deletable orphan —
    never a partial day array or a duplicate mutation on retry. */
export async function applyProtectedTacticWrite(input: {
  eventId: string;
  user: UserLike;
  body: Record<string, unknown>;
  extraSet?: Record<string, unknown>;
  // Additional compare-and-set predicates merged into the atomic commit
  // filter — e.g. the lifecycle status CAS. A missed match surfaces as a
  // retryable lock conflict, and the retried write is revalidated from
  // scratch, so no stale predicate can ever overwrite fresher state.
  extraFilter?: Record<string, unknown>;
  /** Server-only operation label used by restore; never read from the client body. */
  trustedRevisionReason?: TacticRevisionReason;
  /** Deliberate one-off operations such as restore use strict CAS, without same-writer continuation. */
  strictBase?: boolean;
}): Promise<TacticWriteResult> {
  const { eventId, user, body } = input;
  const extraSet = input.extraSet || {};
  if (!hasProtectedTacticWrite(body)) throw new Error("applyProtectedTacticWrite called without tactic input");

  const clientId = cleanId(body.writeClientId, "writeClientId");
  const mutationId = cleanId(body.writeMutationId, "writeMutationId");

  await connectDB();
  await ensureTacticWriteIndexes();
  const lock = await acquireLock(eventId);
  if (!lock) return { kind: "locked" };

  let lockReleased = false;
  try {
    const event = await Event.findOne(authEventFilter(eventId, user));
    if (!event) throw new TacticWriteInputError("Event not found", 404);

    // Idempotent retry: the batch acknowledgement is part of the atomic event
    // update. A repeated mutation id is an acknowledgment lookup, not a write.
    const priorAckList = Array.isArray(event.tacticMutationAcks) ? event.tacticMutationAcks : [];
    const pendingMutationIds = new Set(await recoverPendingRevisions(event as unknown as AnyDoc, priorAckList));
    if (priorAckList.includes(mutationId)) {
      return { kind: "duplicate", event };
    }

    const scopes: {
      type: TacticScopeType;
      scopeKey: string;
      scopeLabel: string;
      baseVersion: number;
      resultVersion: number;
      before: unknown;
      after: unknown;
      reason: TacticRevisionReason;
    }[] = [];
    const conflicts: Extract<TacticWriteResult, { kind: "conflict" }>["conflicts"] = [];
    const set: Record<string, unknown> = { ...extraSet };

    // ── legacy flat tactic (rows + its publication flag are one scope) ──
    const hasLegacyRows = Array.isArray(body.tactic);
    const hasLegacyPublish = body.tacticPublished !== undefined;
    if (hasLegacyRows || hasLegacyPublish) {
      if (hasLegacyPublish && typeof body.tacticPublished !== "boolean") {
        throw new TacticWriteInputError("tacticPublished must be boolean.");
      }
      const baseVersion = versionOf(body.tacticBaseVersion, "Legacy tactic");
      const curVersion = Number(event.tacticVersion || 0);
      const currentRows = Array.isArray(event.tactic) ? event.tactic : [];
      const currentPublished = !!event.tacticPublished;
      const nextRows = hasLegacyRows ? (body.tactic as unknown[]) : currentRows;
      const nextPublished = hasLegacyPublish ? body.tacticPublished === true : currentPublished;
      const before = { rows: currentRows, published: currentPublished };
      const after = { rows: nextRows, published: nextPublished };
      const sameWriterContinuation =
        !input.strictBase && baseVersion < curVersion && String(event.tacticWriter || "") === clientId;
      if (curVersion !== baseVersion && !sameWriterContinuation) {
        conflicts.push({
          scopeType: "legacy",
          scopeKey: "legacy",
          baseVersion,
          currentVersion: curVersion,
          message: "The legacy tactic changed on the server after this edit was started.",
        });
      } else if (canonScopeContent(before) !== canonScopeContent(after)) {
        assertScopeSize(after);
        assertTacticFieldSize(after, "Legacy tactic data");
        const reason = revisionReason(before, after, body.tacticRevisionReason);
        scopes.push({
          type: "legacy",
          scopeKey: "legacy",
          scopeLabel: scopeLabel("legacy", null),
          baseVersion: curVersion,
          resultVersion: curVersion + 1,
          before,
          after,
          reason,
        });
        set.tactic = nextRows;
        set.tacticPublished = nextPublished;
        set.tacticVersion = curVersion + 1;
        set.tacticWriter = clientId;
        set.tacticMutationId = mutationId;
      }
    }

    // ── scoped day arrays ──
    for (const type of ["tactic-day", "hyrox-day"] as const) {
      const field = type === "hyrox-day" ? "hyrox" : "tacticDays";
      const deletedField = type === "hyrox-day" ? "hyroxDeletedScopes" : "tacticDayDeletedScopes";
      const changedField = type === "hyrox-day" ? "hyroxChanged" : "tacticDayChanged";
      if (!Array.isArray(body[field])) continue;
      const rawCurrent = event[field];
      const current = (Array.isArray(rawCurrent)
        ? rawCurrent
        : type === "hyrox-day" && rawCurrent && typeof rawCurrent === "object"
          ? [{ date: event.date || "", tactic: rawCurrent }]
          : []) as AnyDoc[];
      const parsed = parseDayWrites(type, eventId, body[field], body[changedField], body[deletedField]);
      if (Array.isArray(body[changedField]) && parsed.writes.length === 0 && (body[changedField] as unknown[]).length) {
        throw new TacticWriteInputError("Tactic change metadata does not match the submitted tactic data.");
      }

      const next = current.map((d) => ({ ...(d as AnyDoc) }));
      const removeIndexes = new Set<number>();
      const replacements = new Map<number, AnyDoc>();
      const additions: AnyDoc[] = [];

      for (const write of parsed.writes) {
        const idx = findScopeIndex(current, write);
        const cur = idx >= 0 ? (current[idx] as AnyDoc) : null;
        const curVersion = cur ? Number(cur._v || 0) : null;
        if (!cur) {
          if (write.del || write.baseVersion !== 0) {
            conflicts.push({
              scopeType: type,
              scopeKey: write.sid,
              baseVersion: write.baseVersion,
              currentVersion: null,
              message: "This tactic day no longer exists on the server.",
            });
            continue;
          }
        } else if (curVersion !== write.baseVersion) {
          // A workspace serializes its own saves, but autosave metadata is
          // necessarily captured before the preceding response returns. When
          // the current server write is also this client's, an older base is
          // therefore a linear continuation of that same local state — not a
          // conflict. Any interleaving remote write changes `_w` and still 409s.
          const sameWriterContinuation =
            !input.strictBase && write.baseVersion < (curVersion || 0) && String(cur?._w || "") === clientId;
          if (!sameWriterContinuation) {
            conflicts.push({
              scopeType: type,
              scopeKey: write.sid,
              baseVersion: write.baseVersion,
              currentVersion: curVersion,
              message: "This tactic day changed on the server after this edit was started.",
            });
            continue;
          }
        }

        if (write.del) {
          if (cur) {
            removeIndexes.add(idx);
            scopes.push({
              type,
              scopeKey: write.sid,
              scopeLabel: scopeLabel(type, cur),
              baseVersion: curVersion || 0,
              resultVersion: (curVersion || 0) + 1,
              before: stripTacticScopeMeta(cur),
              after: null,
              reason: "destructive",
            });
          }
          continue;
        }

        const incoming = write.incoming!;
        const after = stripTacticScopeMeta(incoming);
        if (cur && canonScopeContent(cur) === canonScopeContent(incoming)) continue; // no-op echo
        const resultVersion = (curVersion || 0) + 1;
        const stored = cleanScopeForStore(incoming, write.sid, resultVersion, clientId, mutationId);
        if (cur) replacements.set(idx, stored);
        else additions.push(stored);
        const before = cur ? stripTacticScopeMeta(cur) : null;
        scopes.push({
          type,
          scopeKey: write.sid,
          scopeLabel: scopeLabel(type, incoming),
          baseVersion: curVersion || 0,
          resultVersion,
          before,
          after,
          reason: revisionReason(before, after, body.tacticRevisionReason),
        });
      }

      if (conflicts.length) continue;
      if (replacements.size || removeIndexes.size || additions.length) {
        const merged: AnyDoc[] = [];
        for (let i = 0; i < next.length; i++) {
          if (removeIndexes.has(i)) continue;
          merged.push((replacements.get(i) || next[i]) as AnyDoc);
        }
        merged.push(...additions);
        assertTacticFieldSize(merged, type === "hyrox-day" ? "HYROX tactic data" : "Tactic day data");
        set[field] = merged;
      }
    }

    if (conflicts.length) return { kind: "conflict", conflicts };
    if (input.trustedRevisionReason) {
      for (const scope of scopes) scope.reason = input.trustedRevisionReason;
    }

    // Create pending checkpoints before the event commit. Routine edit
    // checkpoints may be coalesced away; milestones and destructive changes
    // always create a new scoped snapshot.
    const pendingCheckpoints: Parameters<typeof commitTacticRevisionCheckpoints>[0]["checkpoints"] = [];
    const coalescedUpdates: {
      revisionId: string;
      scopeType: TacticScopeType;
      resultVersion: number;
      after: unknown;
    }[] = [];
    for (const scope of scopes) {
      const mutationSummary = summarizeTacticDiff(diffTacticScope(scope.type, scope.before, scope.after));
      const checkpoint = await createTacticRevisionCheckpoint({
        eventId,
        scopeType: scope.type,
        scopeKey: scope.scopeKey,
        scopeLabel: scope.scopeLabel,
        reason: scope.reason,
        actorId: user.id,
        actorAcronym: user.acronym || "",
        mutationId,
        baseVersion: scope.baseVersion,
        resultVersion: scope.resultVersion,
        before: scope.before,
        changeSummary: mutationSummary,
      });
      if (checkpoint.kind === "created") {
        pendingCheckpoints.push({
          scopeType: scope.type,
          scopeKey: scope.scopeKey,
          scopeLabel: scope.scopeLabel,
          reason: scope.reason,
          actorId: user.id,
          actorAcronym: user.acronym || "",
          baseVersion: scope.baseVersion,
          resultVersion: scope.resultVersion,
          before: scope.before,
          changeSummary: mutationSummary,
        });
      } else {
        coalescedUpdates.push({
          revisionId: checkpoint.id,
          scopeType: scope.type,
          resultVersion: scope.resultVersion,
          after: scope.after,
        });
      }
    }

    const hadTacticMutation = scopes.length > 0;
    if (hadTacticMutation) {
      set.lastTacticMutationId = mutationId;
      const priorAcks = Array.isArray(event.tacticMutationAcks) ? event.tacticMutationAcks.map(String) : [];
      // Keep the newest ten acknowledgements for ordinary retries, but never
      // prune an ack while a pending revision still depends on it as commit
      // proof. The required set is bounded by the event revision cap, so this
      // cannot reintroduce unbounded growth in the Event document.
      // Reuse the pending-revision scan performed before the merge. A second
      // distinct() here would be another database round trip on every autosave.
      const ordered = [...priorAcks.filter((x: string) => x !== mutationId), mutationId];
      const recent = ordered.slice(-10);
      const required = ordered.filter((x) => pendingMutationIds.has(x) && !recent.includes(x));
      set.tacticMutationAcks = [...required, ...recent];
    }
    let done: typeof event | null = event;
    if (Object.keys(set).length) {
      const commitFilter = authEventFilter(eventId, user) as Record<string, unknown>;
      if (input.extraFilter) Object.assign(commitFilter, input.extraFilter);
      const fence = Number(event.tacticWriteFence || 0);
      // Legacy documents do not have the field at all. In Mongo, null inside
      // $in matches both explicit null and absence; after the first fenced
      // commit only the exact new counter matches, preserving mutual exclusion.
      commitFilter.tacticWriteFence = { $in: fence === 0 ? [0, null] : [fence] };
      // The atomic fenced write and post-write reread were previously two full
      // round trips. findOneAndUpdate preserves the same compare-and-write
      // semantics while returning the committed document in one operation.
      done = await Event.findOneAndUpdate(
        commitFilter,
        { $set: { ...set, tacticWriteFence: fence + 1 } },
        { returnDocument: "after" }
      );
      if (!done) {
        // The event was present when read, so a missed match is almost always a
        // fence mismatch: this writer outlived its lock and another protected
        // write won. The pending checkpoints are not acknowledged by this
        // mutation and will be reconciled as orphans; returning a retryable
        // lock conflict is safe because the retry is validated from scratch.
        return { kind: "locked" };
      }
    }

    if (pendingCheckpoints.length) {
      await commitTacticRevisionCheckpoints({ eventId, mutationId, checkpoints: pendingCheckpoints });
    }
    if (coalescedUpdates.length) {
      await updateCoalescedTacticRevisionCheckpoints({ eventId, updates: coalescedUpdates });
    }

    const result: TacticWriteResult = {
      kind: hadTacticMutation || Object.keys(set).length ? "applied" : "none",
      event: done || event,
      checkpointedScopes: pendingCheckpoints.length,
    };

    if (pendingCheckpoints.length) {
      // Retention cleanup is deterministic but not part of the read/merge/write
      // critical section. Releasing first keeps collaborator autosaves fast;
      // cleanup still finishes before this serverless response completes.
      await lock.release();
      lockReleased = true;
      try {
        await pruneTacticRevisions(eventId);
      } catch (e) {
        console.error("tactic revision retention", e instanceof Error ? e.message : e);
      }
    }
    return result;
  } finally {
    if (!lockReleased) await lock.release();
  }
}
