import { connectDB } from "./db";
import { scheduleWindow, type LifecycleEventShape } from "./lifecycle";
import { loadtestFaults, recordLoadtestRetentionPause } from "./loadtest-mocks";
import { Event, TacticRevision } from "./models";
import { addDaysYmd, localMidnightUtcMs, ymdInTimeZone } from "./tz";

/** Revision history is kept for ten complete event-local calendar days after
    the final event day ends. Example: final day Jun 10 ends at 00:00 local on
    Jun 11; the complete retention days are Jun 11–20 and history first becomes
    eligible at 00:00 local on Jun 21. */
export const TACTIC_HISTORY_COMPLETE_DAYS = 10;
export const TACTIC_HISTORY_SCAN_BATCH = 100;
export const TACTIC_HISTORY_DELETE_BATCH = 500;
export const TACTIC_HISTORY_RECHECK_MS = 6 * 60 * 60 * 1000;
export const TACTIC_HISTORY_WRITE_GRACE_MS = 15 * 60 * 1000;

export interface TacticHistoryRetentionInfo {
  certain: boolean;
  reason: "" | "invalid-schedule" | "uncertain-timezone";
  timezone: string;
  /** Event-local calendar date on which cleanup first becomes eligible. */
  expiresOn: string;
  /** Exact UTC instant of local midnight on expiresOn. */
  expiresAt: Date | null;
  expired: boolean;
}

type RetentionEventShape = LifecycleEventShape & {
  tacticHistoryRetentionCheckedAt?: Date | null;
  tacticHistoryRetentionExpiresAt?: Date | null;
  tacticHistoryPurgedAt?: Date | null;
};

function validCalendarYmd(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(0, mo - 1, d, 12));
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Compute the current event-relative retention boundary from the live event
    schedule and geography. No schedule/timezone uncertainty is ever resolved
    by guessing: callers must treat `certain:false` as a hard no-delete answer. */
export function tacticHistoryRetentionInfo(event: LifecycleEventShape, now = new Date()): TacticHistoryRetentionInfo {
  // Retention is deliberately stricter than lifecycle classification here:
  // lifecycle may treat a missing/end-before-start endDate as a single-day
  // fallback, but deletion requires an unambiguous valid schedule.
  const startRaw = String(event.date || "");
  const endRaw = String(event.endDate || "");
  if (!validCalendarYmd(startRaw) || (endRaw && (!validCalendarYmd(endRaw) || endRaw < startRaw))) {
    return { certain: false, reason: "invalid-schedule", timezone: "", expiresOn: "", expiresAt: null, expired: false };
  }
  const win = scheduleWindow(event);
  if (!win.valid) {
    return { certain: false, reason: "invalid-schedule", timezone: "", expiresOn: "", expiresAt: null, expired: false };
  }
  if (!win.reliable || !win.tz) {
    return { certain: false, reason: "uncertain-timezone", timezone: "", expiresOn: "", expiresAt: null, expired: false };
  }
  const expiresOn = addDaysYmd(win.endDate, TACTIC_HISTORY_COMPLETE_DAYS + 1);
  const expiresAt = new Date(localMidnightUtcMs(expiresOn, win.tz));
  return {
    certain: true,
    reason: "",
    timezone: win.tz,
    expiresOn,
    expiresAt,
    expired: now.getTime() >= expiresAt.getTime(),
  };
}

function dateMs(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const ms = value instanceof Date ? value.getTime() : new Date(String(value || "")).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Late-edit retention facts for one revision, or null when it belongs to the
    original event generation. The input is the checkpoint's effective write
    time (creation or a later committed/coalesced update). Writes crossing the
    event boundary therefore receive the same recovery protection as writes
    started after it. They receive ten complete event-local calendar days from
    that effective write day, preventing both immediate loss and indefinite
    growth. */
export function lateEditRetentionInfo(writeAt: unknown, eventExpiresAt: Date, timezone: string) {
  const writeMs = dateMs(writeAt);
  if (!writeMs || writeMs < eventExpiresAt.getTime()) return null;
  const createdLocalYmd = ymdInTimeZone(writeMs, timezone);
  const expiresOn = addDaysYmd(createdLocalYmd, TACTIC_HISTORY_COMPLETE_DAYS + 1);
  return {
    createdLocalYmd,
    expiresOn,
    expiresAt: new Date(localMidnightUtcMs(expiresOn, timezone)),
  };
}

function revisionExpiryMs(writeAt: unknown, eventExpiresAt: Date, timezone: string): number {
  return lateEditRetentionInfo(writeAt, eventExpiresAt, timezone)?.expiresAt.getTime() || eventExpiresAt.getTime();
}

type CertainRetentionInfo = TacticHistoryRetentionInfo & { expiresAt: Date; timezone: string };

async function selectEligibleRevisions(
  eventId: string,
  info: CertainRetentionInfo,
  now: Date,
  limit: number
) {
  const graceBeforeMs = now.getTime() - TACTIC_HISTORY_WRITE_GRACE_MS;
  const rows = await TacticRevision.find({
    eventId,
    status: { $in: ["pending", "committed"] },
  })
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit)
    .select("_id createdAt updatedAt status")
    .lean();
  const eligible: typeof rows = [];
  for (const row of rows) {
    const updatedMs = dateMs(row.updatedAt);
    // A recently written checkpoint may belong to a write whose response,
    // pending-commit acknowledgement or coalesced metadata update is still
    // finishing. Leave it for the next pass. Stale pending documents are not
    // required write-recovery artifacts: the write lock itself expires after
    // seconds, so they are ordinary expired history by the time this grace ends.
    if (updatedMs >= graceBeforeMs) continue;
    // Pending documents are not yet proof of a committed late edit. Protect
    // them only for the write grace; after that they expire with the generation
    // in which they were created. Committed checkpoints use the latest committed
    // write/coalescing time so a write crossing the boundary is not lost just
    // after it finishes.
    const createdMs = dateMs(row.createdAt);
    const effectiveWriteMs = row.status === "pending" ? createdMs : Math.max(createdMs, updatedMs);
    if (now.getTime() >= revisionExpiryMs(effectiveWriteMs, info.expiresAt, info.timezone)) eligible.push(row);
  }
  return { rowsScanned: rows.length, eligible };
}

async function markRetentionChecked(eventId: string, info: TacticHistoryRetentionInfo, now: Date, purged: boolean) {
  const set: Record<string, unknown> = {
    tacticHistoryRetentionCheckedAt: now,
    tacticHistoryRetentionExpiresAt: info.expiresAt,
  };
  if (purged) set.tacticHistoryPurgedAt = now;
  await Event.updateOne({ _id: eventId }, { $set: set });
}

export interface TacticHistoryCleanupResult {
  eventId: string;
  action: "expired" | "deferred" | "uncertain" | "missing" | "no-revisions";
  deletedRevisions: number;
  remainingEligible: number;
  expiresAt: string | null;
  error?: string;
}

/** Clean one event after re-reading and revalidating its current schedule.
    The delete selection is bounded and repeatable. Recent pending checkpoints
    are excluded because they may still be required by the SG-02 write-recovery
    protocol; once the short write grace passes, stale pending artifacts are
    ordinary expired history and can be removed safely. */
export async function cleanupTacticHistoryForEvent(eventId: string, now = new Date()): Promise<TacticHistoryCleanupResult> {
  await connectDB();
  const select = "date endDate type positions venue course tacticHistoryPurgedAt";
  const event = await Event.findById(eventId).select(select).lean() as RetentionEventShape | null;
  if (!event) return { eventId, action: "missing", deletedRevisions: 0, remainingEligible: 0, expiresAt: null };
  const info = tacticHistoryRetentionInfo(event, now);
  if (!info.certain || !info.expiresAt) {
    await markRetentionChecked(eventId, info, now, false);
    return { eventId, action: "uncertain", deletedRevisions: 0, remainingEligible: 0, expiresAt: null };
  }
  if (!info.expired) {
    await markRetentionChecked(eventId, info, now, false);
    return { eventId, action: "deferred", deletedRevisions: 0, remainingEligible: 0, expiresAt: info.expiresAt.toISOString() };
  }

  const selection = await selectEligibleRevisions(eventId, info as CertainRetentionInfo, now, TACTIC_HISTORY_DELETE_BATCH);

  if (!selection.eligible.length) {
    await markRetentionChecked(eventId, info, now, false);
    return {
      eventId,
      action: selection.rowsScanned ? "deferred" : "no-revisions",
      deletedRevisions: 0,
      remainingEligible: 0,
      expiresAt: info.expiresAt.toISOString(),
    };
  }

  const retentionPauseMs = Number(loadtestFaults().retentionPauseBeforeRevalidateMs || 0);
  if (retentionPauseMs > 0) {
    recordLoadtestRetentionPause(eventId);
    await new Promise((r) => setTimeout(r, Math.min(retentionPauseMs, 10000)));
  }
  // Re-read and revalidate immediately before deleting. If a concurrent
  // reschedule/timezone correction changed the expiration decision, abort this
  // pass; the next scheduled scan computes from the newer schedule instead.
  const fresh = await Event.findById(eventId).select(select).lean() as RetentionEventShape | null;
  const freshInfo = fresh ? tacticHistoryRetentionInfo(fresh, now) : null;
  if (!fresh || !freshInfo?.certain || !freshInfo.expired || !freshInfo.expiresAt || freshInfo.expiresAt.getTime() !== info.expiresAt.getTime()) {
    await markRetentionChecked(eventId, freshInfo || { ...info, expired: false }, now, false);
    return { eventId, action: "deferred", deletedRevisions: 0, remainingEligible: 0, expiresAt: freshInfo?.expiresAt?.toISOString() || null };
  }

  const graceBefore = new Date(now.getTime() - TACTIC_HISTORY_WRITE_GRACE_MS);
  // Keep the selected status in each deletion predicate. In particular, a
  // pending checkpoint that becomes committed while cleanup is in flight must
  // survive this pass and be reclassified from its committed write time next
  // time rather than being deleted under the pending-generation decision.
  const deleteParts = await Promise.all((["pending", "committed"] as const).map((status) => {
    const ids = selection.eligible.filter((d) => d.status === status).map((d) => d._id);
    if (!ids.length) return Promise.resolve({ deletedCount: 0 });
    return TacticRevision.deleteMany({
      _id: { $in: ids },
      eventId,
      status,
      // If a coalesced write or commit acknowledgement touched the checkpoint
      // after selection, leave it for the next pass rather than racing recovery.
      $or: [{ updatedAt: { $lt: graceBefore } }, { updatedAt: null }],
    });
  }));
  const deletedCount = deleteParts.reduce((n, r) => n + (r.deletedCount || 0), 0);
  const remainingSelection = await selectEligibleRevisions(eventId, freshInfo as CertainRetentionInfo, now, TACTIC_HISTORY_DELETE_BATCH);
  const remainingEligible = remainingSelection.eligible.length;
  const purged = deletedCount > 0 && remainingEligible === 0;
  await markRetentionChecked(eventId, freshInfo, now, purged);
  return {
    eventId,
    action: "expired",
    deletedRevisions: deletedCount,
    remainingEligible,
    expiresAt: freshInfo.expiresAt.toISOString(),
  };
}

export interface TacticHistoryScanResult {
  /** False means the operator approval env var is absent and no scan/deletion ran. */
  enabled: boolean;
  scanned: number;
  expiredEvents: number;
  uncertainEvents: number;
  deferredEvents: number;
  deletedRevisions: number;
  failed: number;
}

/** Bounded scheduled scan. Events become candidates from a conservative UTC
    date horizon, but the exact event-local expiration decision is recomputed
    for every event immediately before deletion. Recently checked events rotate
    out so one uncertain or revisionless event cannot block the maintenance queue. */
export async function scanTacticHistoryRetention(opts: { now?: Date; batch?: number } = {}): Promise<TacticHistoryScanResult> {
  await connectDB();
  const now = opts.now || new Date();
  const batch = Math.max(1, Math.min(200, Math.floor(opts.batch || TACTIC_HISTORY_SCAN_BATCH)));
  const result: TacticHistoryScanResult = { enabled: false, scanned: 0, expiredEvents: 0, uncertainEvents: 0, deferredEvents: 0, deletedRevisions: 0, failed: 0 };
  // Destructive history expiration is never activated merely by deploying this
  // code. An operator must deliberately set the approval variable after the
  // staging/isolated verification and obsolete-TTL-index review documented in
  // docs/operations.md. Without that explicit deployment decision the cron
  // remains preservation-only and truthfully reports enabled:false.
  if (process.env.TACTIC_HISTORY_CLEANUP_APPROVED !== "1") return result;
  result.enabled = true;
  const utcYmd = now.toISOString().slice(0, 10);
  // Broad candidate horizon only. Exact eligibility is never inferred from UTC:
  // cleanupTacticHistoryForEvent recomputes the event-local civil boundary.
  const horizon = addDaysYmd(utcYmd, -TACTIC_HISTORY_COMPLETE_DAYS);
  const recheckBefore = new Date(now.getTime() - TACTIC_HISTORY_RECHECK_MS);
  const candidates = await Event.find({
    date: { $lte: horizon },
    $or: [
      { tacticHistoryRetentionCheckedAt: { $exists: false } },
      { tacticHistoryRetentionCheckedAt: null },
      { tacticHistoryRetentionCheckedAt: { $lt: recheckBefore } },
    ],
  })
    .sort({ date: 1, _id: 1 })
    .limit(batch)
    .select("_id")
    .lean();

  for (const candidate of candidates) {
    result.scanned++;
    try {
      const r = await cleanupTacticHistoryForEvent(String(candidate._id), now);
      if (r.action === "expired") {
        result.expiredEvents++;
        result.deletedRevisions += r.deletedRevisions;
      } else if (r.action === "uncertain") result.uncertainEvents++;
      else if (r.action === "deferred" || r.action === "no-revisions") result.deferredEvents++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
