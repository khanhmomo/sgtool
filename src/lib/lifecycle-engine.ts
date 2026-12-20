/**
 * Database side of the lifecycle engine: candidate selection, atomic
 * conditional transitions, audit logging, run bookkeeping.
 *
 * Concurrency doctrine: every automatic transition is a conditional update
 * whose filter includes the status and management mode observed at
 * evaluation time. A simultaneous manual edit flips statusMode or the
 * status itself, the filter then matches nothing, and the automatic write
 * silently no-ops — manual intent always wins the race.
 */

import { connectDB } from "@/lib/db";
import { Event, LifecycleRun } from "@/lib/models";
import { logActivity } from "@/lib/activity";
import { evaluateLifecycle, type LifecycleStatus } from "./lifecycle";

const SYSTEM_ACTOR = "lifecycle-engine";

export interface TransitionRecord {
  eventId: string;
  eventName: string;
  from: string;
  to: string;
  reason: string;
}

export interface ReconcileResult {
  evaluated: number;
  transitioned: number;
  skippedManual: number;
  flagged: number;
  failed: number;
  transitions: TransitionRecord[];
  error: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function shape(doc: any) {
  return {
    date: doc.date, endDate: doc.endDate, type: doc.type, status: doc.status,
    ownerAcronym: doc.ownerAcronym, positions: doc.positions, venue: doc.venue,
    course: doc.course, photographers: doc.photographers, tacticPublished: doc.tacticPublished,
    tactic: doc.tactic, tacticDays: doc.tacticDays, hyrox: doc.hyrox,
  };
}

/**
 * Reconcile one already-loaded event document. Returns what happened.
 * `source` distinguishes audit trails (cron vs immediate trigger).
 * Never throws on a single bad event — failures are reported, not fatal.
 */
export interface ReconcileEventResult {
  action: "transitioned" | "unchanged" | "manual" | "flagged" | "protected";
  transition?: TransitionRecord;
  /** The conditional transition lost a race; callers needing a response-level
      truthful document should reread instead of using their pre-write copy. */
  race?: boolean;
}

export async function reconcileLoadedEvent(
  event: any,
  opts: { source?: string; now?: Date } = {}
): Promise<ReconcileEventResult> {
  const now = opts.now || new Date();
  const status = (event.status || "planning") as LifecycleStatus;
  const mode = event.statusMode || "manual"; // absent on legacy docs = manual

  // protected special statuses are never auto-transitioned
  if (status === "archived") {
    if (event.lifecycleFlag) {
      await Event.updateOne({ _id: event._id }, { $set: { lifecycleFlag: "", lifecycleEvaluatedAt: now } });
      event.lifecycleFlag = "";
      event.lifecycleEvaluatedAt = now;
    }
    return { action: "protected" };
  }

  const evaluation = evaluateLifecycle(shape(event), now);

  // persist the evaluation metadata (flag state) — cheap, idempotent
  const flag = evaluation.flag;
  const metaDirty = (event.lifecycleFlag || "") !== flag;

  if (mode !== "auto") {
    if (metaDirty) {
      await Event.updateOne({ _id: event._id }, { $set: { lifecycleFlag: flag, lifecycleEvaluatedAt: now } });
      event.lifecycleFlag = flag;
      event.lifecycleEvaluatedAt = now;
    } else if (!event.lifecycleEvaluatedAt) {
      await Event.updateOne({ _id: event._id }, { $set: { lifecycleEvaluatedAt: now } });
      event.lifecycleEvaluatedAt = now;
    }
    return { action: evaluation.flag ? "flagged" : "manual" };
  }

  if (!evaluation.targetStatus) {
    // unsafe to evaluate — preserve status, record the flag
    if (metaDirty || !event.lifecycleEvaluatedAt) {
      await Event.updateOne({ _id: event._id }, { $set: { lifecycleFlag: flag, lifecycleEvaluatedAt: now } });
      event.lifecycleFlag = flag;
      event.lifecycleEvaluatedAt = now;
    }
    return { action: "flagged" };
  }

  if (evaluation.targetStatus === status) {
    if (metaDirty || !event.lifecycleEvaluatedAt) {
      await Event.updateOne({ _id: event._id }, { $set: { lifecycleFlag: flag, lifecycleEvaluatedAt: now } });
      event.lifecycleFlag = flag;
      event.lifecycleEvaluatedAt = now;
    }
    return { action: "unchanged" };
  }

  // ── the transition: atomic, conditional on nothing having changed ──
  const res = await Event.updateOne(
    {
      _id: event._id,
      status,                 // must still be what we evaluated
      statusMode: "auto",     // a concurrent manual override cancels the write
    },
    {
      $set: {
        status: evaluation.targetStatus,
        lifecycleFlag: flag,
        lifecycleEvaluatedAt: now,
      },
    }
  );

  if (res.modifiedCount === 1) {
    // Keep the already-loaded document truthful for immediate API responses;
    // the database write above remains the authoritative conditional update.
    event.status = evaluation.targetStatus;
    event.lifecycleFlag = flag;
    event.lifecycleEvaluatedAt = now;
    const t: TransitionRecord = {
      eventId: String(event._id),
      eventName: event.name || "",
      from: status,
      to: evaluation.targetStatus,
      reason: evaluation.reason,
    };
    void logActivity({
      actor: SYSTEM_ACTOR,
      actorAcronym: "SYS",
      event: event._id,
      eventName: event.name,
      action: "status_changed",
      detail: `auto (${opts.source || "cron"}): ${status} → ${evaluation.targetStatus} — ${evaluation.explanation}`,
    });
    return { action: "transitioned", transition: t };
  }
  // lost the race to a concurrent write — correct by design, next pass reconciles
  return { action: "unchanged", race: true };
}

/** Reconcile one event by id — used by immediate triggers after mutations. */
export async function reconcileEventById(id: string, source = "trigger"): Promise<void> {
  try {
    await connectDB();
    const event = await Event.findById(id);
    if (!event) return;
    await reconcileLoadedEvent(event, { source });
  } catch {
    // immediate reevaluation is best-effort — the scheduled pass is the fallback
  }
}

/**
 * Scheduled reconciliation pass — the reliable fallback that catches every
 * time-based boundary even when nobody touches the system.
 *
 * Candidate selection deliberately excludes:
 *   - manual-override events (their status is human-owned)
 *   - legacy unmigrated documents (statusMode absent — pre-migration safety)
 *   - archived events (protected)
 *   - completed events whose schedule is long past (terminal — nothing can change)
 * so the scan covers only events that can still transition.
 */
export async function reconcileAll(opts: { source?: string; now?: Date } = {}): Promise<ReconcileResult> {
  const started = Date.now();
  const now = opts.now || new Date();
  const result: ReconcileResult = {
    evaluated: 0, transitioned: 0, skippedManual: 0, flagged: 0, failed: 0, transitions: [], error: "",
  };

  let runId: unknown = null;
  try {
    await connectDB();
    const run = await LifecycleRun.create({ source: opts.source || "cron" });
    runId = run._id;

    // horizon: anything ending before this date in UTC terms can no longer
    // transition out of completed — end boundary is at most ~2 days after
    // the end date even in the most extreme timezone math
    const horizon = new Date(now.getTime() - 3 * 86400000).toISOString().slice(0, 10);

    const candidates = await Event.find({
      // auto events get transitions; manual events are scanned too — only to
      // keep their lifecycle flag/conflict metadata current, their status is
      // never written. Legacy documents WITHOUT statusMode are excluded
      // entirely until the migration opt-in.
      statusMode: { $in: ["auto", "manual"] },
      status: { $nin: ["archived"] },
      $or: [
        { status: { $in: ["planning", "ready", "live"] } },
        // completed but recently ended — still evaluated so reschedules
        // backwards in time are corrected (auto) or flagged (manual)
        { status: "completed", endDate: { $gte: horizon } },
        { status: "completed", endDate: "", date: { $gte: horizon } },
      ],
    }).select(
      "name status statusMode date endDate type ownerAcronym positions venue course photographers tacticPublished tactic tacticDays hyrox lifecycleFlag lifecycleEvaluatedAt"
    );

    for (const event of candidates) {
      result.evaluated++;
      try {
        const r = await reconcileLoadedEvent(event, { source: opts.source || "cron", now });
        if (r.action === "transitioned" && r.transition) {
          result.transitioned++;
          result.transitions.push(r.transition);
        } else if (r.action === "manual") result.skippedManual++;
        else if (r.action === "flagged") result.flagged++;
      } catch {
        result.failed++;
      }
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  // run bookkeeping — the telemetry the System tab reads
  try {
    if (runId) {
      await LifecycleRun.updateOne(
        { _id: runId },
        {
          $set: {
            finishedAt: new Date(),
            durationMs: Date.now() - started,
            evaluated: result.evaluated,
            transitioned: result.transitioned,
            skippedManual: result.skippedManual,
            flagged: result.flagged,
            failed: result.failed,
            error: result.error,
          },
        }
      );
    }
  } catch {
    // bookkeeping must never fail the pass
  }
  return result;
}
