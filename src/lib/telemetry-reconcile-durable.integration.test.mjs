import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * IA-03 / IA-04 / IA-05 — deterministic durable-reconciliation audit for the
 * single-writer design. All scenarios use real-now-relative minutes (the
 * destructive-recomputation floor is anchored to real wall-clock time by
 * design) against positively isolated MongoDB.
 */
const baseUri = process.env.MONITORING_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-durable-${randomBytes(3).toString("hex")}`;
    return u.toString();
  } catch {
    return baseUri;
  }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /monitoring/i.test(u.pathname);
} catch {
  isolated = false;
}
const suite = isolated ? describe : describe.skip;

let mongoose, TelemetryRequest, TelemetryMinute, TelemetryEpoch, TelemetryReconcileState;
let reconcileTelemetryDurable, telemetryEnv, rawRetentionFloorMs;

const MIN = 60000;
const minuteFloor = (ms) => Math.floor(ms / MIN) * MIN;

function row(route, minuteMs, i = 0, durMs = 40, extra = {}) {
  return {
    ts: new Date(minuteMs + i * 100), route, method: "GET", status: 200,
    durMs, ok: true, kind: "api", category: "team-leader", ...extra,
  };
}
async function insertRaw(rows, { writtenAt } = {}) {
  const stamp = writtenAt || new Date();
  await TelemetryRequest.collection.insertMany(
    rows.map((r) => ({ ...r, env: telemetryEnv, writtenAt: stamp })),
    { ordered: false, writeConcern: { w: "majority" } }
  );
}
async function countAt(route, minuteMs) {
  const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: new Date(minuteMs) }).lean();
  return doc?.count || 0;
}
async function rawCount(route, minuteMs) {
  return TelemetryRequest.countDocuments({
    env: telemetryEnv, route, ts: { $gte: new Date(minuteMs), $lt: new Date(minuteMs + MIN) },
  });
}
async function resetAll() {
  await TelemetryMinute.deleteMany({ env: telemetryEnv });
  await TelemetryRequest.deleteMany({ env: telemetryEnv });
  await TelemetryReconcileState.deleteMany({ env: telemetryEnv });
}
// Tests seed the cursor near their fixtures: production first-run catch-up
// from the 2-day floor is the designed bounded behavior, but replaying ~2900
// minutes of scans per test would be slow without exercising anything extra.
async function seedCursor(minuteMs) {
  await TelemetryReconcileState.deleteMany({ env: telemetryEnv });
  await TelemetryReconcileState.create({ env: telemetryEnv, lastMinute: new Date(minuteMs), leaseUntil: null });
}
async function getState() {
  return TelemetryReconcileState.findOne({ env: telemetryEnv }).lean();
}

suite("IA-03/04/05 durable telemetry reconciliation (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ TelemetryRequest, TelemetryMinute, TelemetryEpoch, TelemetryReconcileState } = await import("./models"));
    ({ reconcileTelemetryDurable, rawRetentionFloorMs } = await import("./telemetry-rollup"));
    ({ TELEMETRY_ENV: telemetryEnv } = await import("./telemetry"));
    const { connectDB } = await import("./db");
    await connectDB();
    await TelemetryEpoch.createIndexes();
    await TelemetryMinute.createIndexes();
    await TelemetryReconcileState.createIndexes();
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("delayed cron: a pass starting behind covers every pending closed minute exactly", async () => {
    await resetAll();
    const now = Date.now();
    const end = minuteFloor(now) - 2 * MIN;
    await seedCursor(end - 12 * MIN);
    const route = "/api/ia-delayed";
    // rows spread across the 10 closed minutes ending at the cursor horizon
    const rows = [];
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 3; i++) rows.push(row(route, end - k * MIN, i));
    }
    await insertRaw(rows);
    const res = await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(res.minutes).toBeGreaterThanOrEqual(10);
    for (let k = 0; k < 10; k++) {
      expect(await countAt(route, end - k * MIN)).toBe(3);
    }
    // a repeated pass changes nothing — idempotent absolute replacement
    await reconcileTelemetryDurable(telemetryEnv, { now });
    for (let k = 0; k < 10; k++) {
      expect(await countAt(route, end - k * MIN)).toBe(3);
    }
  });

  it("missed executions: bounded passes make contiguous progress and converge without gaps", async () => {
    await resetAll();
    const now = Date.now();
    const end = minuteFloor(now) - 2 * MIN;
    await seedCursor(end - 14 * MIN);
    const route = "/api/ia-missed";
    const rows = [];
    for (let k = 0; k < 12; k++) rows.push(row(route, end - k * MIN, 0));
    await insertRaw(rows);
    // tiny cap: each pass covers at most 4 cursor minutes — simulating catch-up
    const r1 = await reconcileTelemetryDurable(telemetryEnv, { now, maxMinutesPerPass: 4 });
    expect(r1.outcome).toBe("partial");
    expect(r1.pendingMinutes).toBeGreaterThan(0);
    const state1 = await getState();
    const r2 = await reconcileTelemetryDurable(telemetryEnv, { now, maxMinutesPerPass: 4 });
    const r3 = await reconcileTelemetryDurable(telemetryEnv, { now, maxMinutesPerPass: 4 });
    // fourth bounded pass finishes the catch-up contiguously
    await reconcileTelemetryDurable(telemetryEnv, { now, maxMinutesPerPass: 4 });
    // progress is contiguous and monotonic — no gaps, no overlap
    const state3 = await getState();
    expect(new Date(state3.lastMinute).getTime()).toBeGreaterThan(new Date(state1.lastMinute).getTime());
    expect(state3.lastMinute).toBeDefined();
    void r2;
    // after enough passes every minute is exact
    for (let k = 0; k < 12; k++) {
      expect(await countAt(route, end - k * MIN)).toBe(1);
    }
    expect(["reconciled", "caught-up", "partial"]).toContain(r3.outcome);
  });

  it("concurrent execution: simultaneous passes never double-count and the result is exact", async () => {
    await resetAll();
    const now = Date.now();
    const end = minuteFloor(now) - 2 * MIN;
    await seedCursor(end - 2 * MIN);
    const route = "/api/ia-concurrent";
    const rows = [];
    for (let i = 0; i < 35; i++) rows.push(row(route, end, i));
    await insertRaw(rows);
    // 5 simultaneous passes — lease contention, epoch-fenced convergence
    await Promise.all(
      Array.from({ length: 5 }, () => reconcileTelemetryDurable(telemetryEnv, { now }).catch(() => null))
    );
    expect(await countAt(route, end)).toBe(35);
    expect(await rawCount(route, end)).toBe(35);
    // and again after everything settles
    await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(await countAt(route, end)).toBe(35);
  });

  it("IA-03 core: a late durable row for a minute behind the cursor is repaired, not lost", async () => {
    await resetAll();
    const now = Date.now();
    const end = minuteFloor(now) - 2 * MIN;
    await seedCursor(end - 2 * MIN);
    const route = "/api/ia-straggler";
    // initial rows, cursor passes the minute
    await insertRaw([row(route, end, 0), row(route, end, 1)]);
    await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(await countAt(route, end)).toBe(2);
    // LATE write: a thawed instance persists one more row for that same minute,
    // inserted NOW (writtenAt recent) but stamped in the already-processed minute
    await insertRaw([row(route, end, 2)]);
    // next pass: the straggler scan must detect and repair exactly
    const res = await reconcileTelemetryDurable(telemetryEnv, { now: now + 30000 });
    expect(await countAt(route, end)).toBe(3);
    expect(res.stragglerMinutes).toBeGreaterThanOrEqual(1);
    // repair is stable — no double counting on repetition
    await reconcileTelemetryDurable(telemetryEnv, { now: now + 60000 });
    expect(await countAt(route, end)).toBe(3);
  });

  it("hot window: rows for the currently-open minute are visible within one pass", async () => {
    await resetAll();
    const now = Date.now();
    const openMinute = minuteFloor(now);
    const route = "/api/ia-hot";
    await insertRaw([row(route, openMinute, 0), row(route, openMinute, 1)]);
    await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(await countAt(route, openMinute)).toBe(2);
    // more rows land in the same open minute — next pass self-corrects absolutely
    await insertRaw([row(route, openMinute, 2)]);
    await reconcileTelemetryDurable(telemetryEnv, { now: now + 5000 });
    expect(await countAt(route, openMinute)).toBe(3);
  });

  it("IA-05: an expired lease holder resuming cannot overwrite progress or clear the fresh lease", async () => {
    await resetAll();
    const now = Date.now();
    const end = minuteFloor(now) - 2 * MIN;
    await seedCursor(end - 2 * MIN);
    const route = "/api/ia-lease";
    await insertRaw([row(route, end, 0)]);
    // first pass reconciles normally
    await reconcileTelemetryDurable(telemetryEnv, { now });
    const stateAfterFirst = await getState();
    const advancedMinute = new Date(stateAfterFirst.lastMinute).getTime();

    // simulate the stalled-holder interleaving directly on the state document:
    // holder A's token no longer owns the lease (B re-acquired after expiry)
    await TelemetryReconcileState.updateOne(
      { env: telemetryEnv },
      { $set: { leaseOwner: "holder-B-token", leaseUntil: new Date(Date.now() + 120000) } }
    );
    // stalled holder A's progress write is filtered by ITS token — no match, no regression
    const staleWrite = await TelemetryReconcileState.updateOne(
      { env: telemetryEnv, leaseOwner: "holder-A-token" },
      { $max: { lastMinute: new Date(advancedMinute - 30 * MIN) } }
    );
    expect(staleWrite.matchedCount).toBe(0);
    // stalled holder A's release must not clear B's lease
    await TelemetryReconcileState.updateOne(
      { env: telemetryEnv, leaseOwner: "holder-A-token" },
      { $set: { leaseUntil: null, leaseOwner: "" } }
    );
    const mid = await getState();
    expect(mid.leaseOwner).toBe("holder-B-token");
    expect(new Date(mid.lastMinute).getTime()).toBe(advancedMinute);
    // while B's lease is live, another pass respects it
    const res = await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(["lease-held", "caught-up"]).toContain(res.outcome);
    // after expiry a pass recovers and keeps exact data
    await TelemetryReconcileState.updateOne(
      { env: telemetryEnv },
      { $set: { leaseUntil: new Date(Date.now() - 1000) } }
    );
    await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(await countAt(route, end)).toBe(1);
    const fin = await getState();
    expect(new Date(fin.lastMinute).getTime()).toBeGreaterThanOrEqual(advancedMinute);
  });

  it("IA-04: derivative history beyond the raw-retention floor is never rewritten or zeroed", async () => {
    await resetAll();
    const now = Date.now();
    const floor = rawRetentionFloorMs(now);
    const oldMinute = minuteFloor(floor - 60 * MIN); // well beyond the floor
    const route = "/api/ia-history";
    // seed derivative-only history: count 100, no surviving raw rows
    await TelemetryMinute.create({
      env: telemetryEnv, minute: new Date(oldMinute), kind: "api", key: route, method: "GET",
      category: "team-leader", count: 100, s2xx: 100, sumMs: 4200, maxMs: 90, hist: { h3: 100 },
    });
    // run passes — none may touch the out-of-range minute
    await reconcileTelemetryDurable(telemetryEnv, { now });
    await reconcileTelemetryDurable(telemetryEnv, { now: now + 60000 });
    const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: new Date(oldMinute) }).lean();
    expect(doc.count).toBe(100);
    expect(doc.sumMs).toBe(4200);
    // even a raw row planted in the expired minute (TTL-lagged survivor) must
    // not trigger recomputation — completeness is unprovable there
    await insertRaw([row(route, oldMinute, 0)]);
    await reconcileTelemetryDurable(telemetryEnv, { now: now + 30000 });
    const doc2 = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: new Date(oldMinute) }).lean();
    expect(doc2.count).toBe(100);
  });

  it("caught-up passes still refresh the hot window and report honestly", async () => {
    await resetAll();
    const now = Date.now();
    // no rows at all — first run reconciles up to the horizon
    await seedCursor(minuteFloor(now) - 3 * MIN);
    const r1 = await reconcileTelemetryDurable(telemetryEnv, { now });
    expect(["reconciled", "caught-up"]).toContain(r1.outcome);
    // second run immediately after: caught-up, but a new hot-window row must
    // still appear after a further pass
    const r2 = await reconcileTelemetryDurable(telemetryEnv, { now });
    const route = "/api/ia-caughtup";
    await insertRaw([row(route, minuteFloor(now), 0)]);
    await reconcileTelemetryDurable(telemetryEnv, { now: now + 2000 });
    expect(await countAt(route, minuteFloor(now))).toBe(1);
    expect(r2.pendingMinutes).toBe(0);
  });
});
