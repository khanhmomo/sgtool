/**
 * Durable cadence gates for scheduled maintenance.
 *
 * Why this exists: the lifecycle cron fires every minute because automatic
 * event transitions are genuinely minute-sensitive. Most co-hosted maintenance
 * is not — retention enforcement has day granularity, orphan cleanup a 24h
 * age floor, telemetry reconciliation only needs to keep dashboards minutes
 * fresh, and health probes only need a regular cadence. At production network
 * latency (~250ms per round trip) running every stage on every tick made each
 * tick cost 10-25s of mostly-idle waiting and kept the shared database cluster
 * continuously busy, degrading user-facing traffic.
 *
 * Gate semantics:
 *  - `claimMaintenanceRun` atomically moves `nextDueAt` forward, so exactly
 *    one instance owns a due run even when schedulers overlap (the lease IS
 *    the claim — a crashed runner delays the stage at most one interval).
 *  - Missed invocations self-heal: once `nextDueAt` is in the past the very
 *    next tick runs the stage, regardless of how many ticks were skipped.
 *  - The claim is taken BEFORE the work, so a stage that fails or is killed
 *    does not hot-loop every minute — it retries at the next due time.
 *
 * Round-trip cost: a not-due gate is answered from per-instance memory when
 * this instance itself recently claimed or observed it. This cannot cause a
 * missed run — the durable store remains the arbiter, the cache only ever
 * short-circuits gates whose durable nextDueAt is in the future, and any
 * instance restart or cache expiry falls back to the durable claim. At most
 * it permits one extra overlapping run when instance clocks race a due
 * boundary, which every gated stage tolerates by design (all are idempotent).
 */
import { connectDB } from "./db";
import { MaintenanceState } from "./models";

const memoryGates: Record<string, number> = (() => {
  const g = globalThis as unknown as { _maintenanceGateCache?: Record<string, number> };
  if (!g._maintenanceGateCache) g._maintenanceGateCache = {};
  return g._maintenanceGateCache;
})();

export async function claimMaintenanceRun(key: string, intervalMs: number, now = new Date()): Promise<boolean> {
  const nowMs = now.getTime();
  // Fast path: this instance already knows the gate is not due. Never trust
  // the cache past the durable boundary it recorded.
  if ((memoryGates[key] || 0) > nowMs) return false;
  await connectDB();
  const next = new Date(nowMs + intervalMs);
  // Claim attempt WITHOUT upsert: a matching document means this instance now
  // owns the interval. No match means either not-due (document exists) or
  // never-initialized — disambiguated below. (An upsert here would attempt an
  // insert on every not-due tick and hot-loop on duplicate-key errors.)
  const claimed = await MaintenanceState.findOneAndUpdate(
    { key, nextDueAt: { $lte: now } },
    { $set: { nextDueAt: next, lastRunAt: now } },
    { returnDocument: "after" }
  );
  if (claimed) {
    memoryGates[key] = next.getTime();
    return true;
  }
  const observed = await MaintenanceState.findOne({ key }).select("nextDueAt").lean();
  if (observed) {
    // Not due: another instance owns the current interval. Cache the durable
    // boundary just observed so the next ticks skip the lookup entirely.
    const due = (observed as { nextDueAt?: Date }).nextDueAt;
    if (due) memoryGates[key] = new Date(due).getTime();
    return false;
  }
  // Never initialized — the first claim is the creation itself. A concurrent
  // creator loses the unique-key race and correctly reports not-claimed.
  try {
    await MaintenanceState.create({ key, nextDueAt: next, lastRunAt: now });
    memoryGates[key] = next.getTime();
    return true;
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return false;
    throw err;
  }
}

/** Record the outcome of a claimed run — observability only, never gates future runs. */
export async function reportMaintenanceOutcome(key: string, outcome: string): Promise<void> {
  try {
    await MaintenanceState.updateOne({ key }, { $set: { lastOutcome: outcome.slice(0, 200) } });
  } catch {
    // best-effort bookkeeping — must never break the tick
  }
}
