import mongoose from "mongoose";
import { gunzipSync, gzipSync } from "zlib";
import { TacticRevision } from "./models";
import type { TacticRevisionReason, TacticScopeType } from "./tactic-meta";
import { diffTacticScope, summarizeTacticDiff, type TacticDiffSummary } from "./tactic-diff";

export const TACTIC_REVISION_SNAPSHOT_SCHEMA = 1;
export const TACTIC_REVISION_EDIT_COALESCE_MS = 15 * 60 * 1000;
export const TACTIC_REVISION_MAX_STORED_BYTES = 128 * 1024;
export const TACTIC_REVISION_MAX_EDIT_PER_SCOPE = 20;
export const TACTIC_REVISION_MAX_MILESTONE_PER_SCOPE = 50;
export const TACTIC_REVISION_MAX_PER_EVENT = 200;
export const TACTIC_REVISION_PENDING_ORPHAN_GRACE_MS = 5 * 60 * 1000;

export class SnapshotTooLargeError extends Error {
  constructor(bytes: number) {
    super(`Tactic scope snapshot is too large to checkpoint safely (${Math.ceil(bytes / 1024)} KB compressed).`);
    this.name = "SnapshotTooLargeError";
  }
}

/** Compress scoped snapshots. Base64 keeps the document representation simple
    and JSON-safe while gzip handles the highly repetitive row/station shape. */
export function encodeTacticSnapshot(value: unknown) {
  const json = JSON.stringify(value === undefined ? null : value);
  const gz = gzipSync(Buffer.from(json, "utf8"), { level: 6 });
  const data = gz.toString("base64");
  if (data.length > TACTIC_REVISION_MAX_STORED_BYTES) throw new SnapshotTooLargeError(data.length);
  return {
    snapshot: { encoding: "gzip-json-base64", data },
    snapshotBytes: Buffer.byteLength(json, "utf8"),
    storedBytes: data.length,
  };
}

export function decodeTacticSnapshot(snapshot: unknown): unknown {
  const s = snapshot as { encoding?: string; data?: string } | null;
  if (!s || s.encoding !== "gzip-json-base64" || typeof s.data !== "string") return null;
  return JSON.parse(gunzipSync(Buffer.from(s.data, "base64")).toString("utf8"));
}

export type CreateTacticRevisionCheckpointResult =
  | { kind: "created"; id: string }
  | { kind: "coalesced"; id: string };

/** Create a pending checkpoint, unless this is a routine edit that belongs to
    the newest open edit checkpoint for the same actor+scope. Coalescing is by
    recency and adjacency: a publish/structure/destructive checkpoint always
    starts a new meaningful boundary even inside the time window. */
export async function createTacticRevisionCheckpoint(input: {
  eventId: string;
  scopeType: TacticScopeType;
  scopeKey: string;
  scopeLabel: string;
  reason: TacticRevisionReason;
  actorId: string;
  actorAcronym: string;
  mutationId: string;
  baseVersion: number;
  resultVersion: number;
  before: unknown;
  changeSummary?: TacticDiffSummary | null;
}): Promise<CreateTacticRevisionCheckpointResult> {
  if (input.reason === "edit") {
    const latest = await TacticRevision.findOne({
      eventId: input.eventId,
      scopeType: input.scopeType,
      scopeKey: input.scopeKey,
      status: "committed",
    })
      .sort({ createdAt: -1 })
      .select("reason actorId createdAt")
      .lean();
    const age = latest?.createdAt ? Date.now() - new Date(latest.createdAt).getTime() : Infinity;
    if (
      latest?.reason === "edit" &&
      String(latest.actorId) === input.actorId &&
      age <= TACTIC_REVISION_EDIT_COALESCE_MS
    ) {
      return { kind: "coalesced", id: String(latest._id) };
    }
  }

  const encoded = encodeTacticSnapshot(input.before);
  const doc = await TacticRevision.create({
    eventId: input.eventId,
    scopeType: input.scopeType,
    scopeKey: input.scopeKey,
    scopeLabel: input.scopeLabel.slice(0, 160),
    schemaVersion: TACTIC_REVISION_SNAPSHOT_SCHEMA,
    reason: input.reason,
    actorId: input.actorId,
    actorAcronym: input.actorAcronym,
    mutationId: input.mutationId,
    baseVersion: input.baseVersion,
    resultVersion: input.resultVersion,
    ...encoded,
    changeSummary: input.changeSummary || null,
    status: "pending",
  });
  return { kind: "created", id: String(doc._id) };
}

/** Routine autosaves that coalesce into an existing checkpoint do not create a
    new before-image: the original checkpoint already protects the start of the
    edit batch. Once the event mutation commits, advance that checkpoint's
    result version and replace its summary with the exact cumulative diff from
    its immutable before-snapshot to the newest committed scope state. This is
    metadata maintenance only — the snapshot, actor, reason and creation time
    are not rewritten — and it also repairs old SG-02 checkpoints precisely when
    a new write legitimately coalesces into them. Older untouched checkpoints
    are never backfilled or guessed. */
export async function updateCoalescedTacticRevisionCheckpoints(input: {
  eventId: string;
  updates: {
    revisionId: string;
    scopeType: TacticScopeType;
    resultVersion: number;
    after: unknown;
  }[];
}) {
  if (!input.updates.length) return;
  const ids = input.updates
    .map((u) => u.revisionId)
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (!ids.length) return;
  const docs = await TacticRevision.find({
    _id: { $in: ids },
    eventId: input.eventId,
    status: "committed",
    reason: "edit",
  })
    .select("_id snapshot")
    .lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const now = new Date();
  const ops = [];
  for (const update of input.updates) {
    const doc = byId.get(update.revisionId);
    if (!doc) continue;
    let before: unknown;
    try {
      before = decodeTacticSnapshot(doc.snapshot);
    } catch {
      // A malformed legacy checkpoint must not make an otherwise valid tactic
      // save fail. Leave its summary unavailable rather than inventing one.
      continue;
    }
    const changeSummary = summarizeTacticDiff(diffTacticScope(update.scopeType, before, update.after));
    ops.push({
      updateOne: {
        filter: { _id: doc._id, status: "committed", reason: "edit" },
        update: {
          $set: {
            resultVersion: update.resultVersion,
            changeSummary,
            updatedAt: now,
          },
        },
      },
    });
  }
  if (ops.length) await TacticRevision.bulkWrite(ops, { ordered: false });
}

/** Mark checkpoints committed after the event write. The upsert also repairs
    the narrow expired-lock race in which a newer writer reconciled a pending
    checkpoint as an orphan just before the original mutation committed: the
    mutation id + scope unique key lets the original writer recreate the exact
    checkpoint directly in committed state instead of losing the before-image. */
export async function commitTacticRevisionCheckpoints(input: {
  eventId: string;
  mutationId: string;
  checkpoints: {
    scopeType: TacticScopeType;
    scopeKey: string;
    scopeLabel: string;
    reason: TacticRevisionReason;
    actorId: string;
    actorAcronym: string;
    baseVersion: number;
    resultVersion: number;
    before: unknown;
    changeSummary?: TacticDiffSummary | null;
  }[];
}) {
  if (!input.checkpoints.length) return;
  const now = new Date();
  const eventObjectId = new mongoose.Types.ObjectId(input.eventId);
  await TacticRevision.bulkWrite(
    input.checkpoints.map((c) => ({
      updateOne: {
        filter: {
          eventId: eventObjectId,
          mutationId: input.mutationId,
          scopeType: c.scopeType,
          scopeKey: c.scopeKey,
        },
        update: {
          $set: { status: "committed", updatedAt: now },
          $setOnInsert: {
            eventId: eventObjectId,
            scopeType: c.scopeType,
            scopeKey: c.scopeKey,
            scopeLabel: c.scopeLabel.slice(0, 160),
            schemaVersion: TACTIC_REVISION_SNAPSHOT_SCHEMA,
            reason: c.reason,
            actorId: c.actorId,
            actorAcronym: c.actorAcronym,
            mutationId: input.mutationId,
            baseVersion: c.baseVersion,
            resultVersion: c.resultVersion,
            ...encodeTacticSnapshot(c.before),
            changeSummary: c.changeSummary || null,
            createdAt: now,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false }
  );
}

/** Bounded count retention without unbounded arrays on Event:
    - newest 20 routine edit checkpoints per scope are retained;
    - newest 50 non-edit milestones per scope are retained;
    - newest 200 total checkpoints per event are an absolute backstop.
    Calendar expiration is handled separately by the event-relative scheduled
    retention cleaner; this helper only enforces the deterministic count caps
    for the event being written. */
export async function pruneTacticRevisions(eventId: string) {
  const scopePairs = await TacticRevision.aggregate<{ _id: { scopeType: string; scopeKey: string } }>([
    { $match: { eventId: new mongoose.Types.ObjectId(eventId) } },
    { $group: { _id: { scopeType: "$scopeType", scopeKey: "$scopeKey" } } },
  ]);
  const deleteIds: unknown[] = [];
  for (const pair of scopePairs) {
    const { scopeType, scopeKey } = pair._id;
    for (const [reasonFilter, cap] of [
      [{ reason: "edit" }, TACTIC_REVISION_MAX_EDIT_PER_SCOPE],
      [{ reason: { $ne: "edit" } }, TACTIC_REVISION_MAX_MILESTONE_PER_SCOPE],
    ] as const) {
      const old = await TacticRevision.find({ eventId, scopeType, scopeKey, ...reasonFilter })
        .sort({ createdAt: -1 })
        .skip(cap)
        .limit(500)
        .select("_id")
        .lean();
      deleteIds.push(...old.map((d) => d._id));
    }
  }

  const overflow = await TacticRevision.find({ eventId })
    .sort({ createdAt: -1 })
    .skip(TACTIC_REVISION_MAX_PER_EVENT)
    .limit(1000)
    .select("_id")
    .lean();
  deleteIds.push(...overflow.map((d) => d._id));
  if (deleteIds.length) await TacticRevision.deleteMany({ _id: { $in: deleteIds } });
}
