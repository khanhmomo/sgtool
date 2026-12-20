import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * SG-17 final correction — deterministic durable-reconciliation audit.
 * All scenarios use fixed `now` values and positively isolated MongoDB;
 * no test depends on wall-clock timing or arbitrary sleeps.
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
let reconcileTelemetryDurable, telemetryEnv;

const MIN = 60000;
const NOW = new Date("2026-06-15T12:00:00.000Z").getTime();
const END = Math.floor(NOW / MIN) * MIN - 2 * MIN; // 11:58 closed-minute boundary
const at = (hh, mm) => new Date(`2026-06-15T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`).getTime();

function row(route, minuteMs, i = 0, durMs = 40) {
  return {
    ts: new Date(minuteMs + i * 100), route, method: "GET", status: 200,
    durMs, ok: true, kind: "api", category: "team-leader",
  };
}
async function insertRaw(rows) {
  await TelemetryRequest.collection.insertMany(rows.map((r) => ({ ...r, env: telemetryEnv })), {
    ordered: false, writeConcern: { w: "majority" },
  });
}
async function countAt(route, minuteMs) {
  const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: new Date(minuteMs) }).lean();
  return doc?.count || 0;
}
async function setState(fields) {
  await TelemetryReconcileState.updateOne({ env: telemetryEnv }, { $set: fields }, { upsert: true });
}
async function resetMinuteRange() {
  await TelemetryMinute.deleteMany({ env: telemetryEnv });
  await TelemetryRequest.deleteMany({ env: telemetryEnv });
  await TelemetryReconcileState.deleteMany({ env: telemetryEnv });
}

suite("SG-17 durable telemetry reconciliation (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ TelemetryRequest, TelemetryMinute, TelemetryEpoch, TelemetryReconcileState } = await import("./models"));
    ({ reconcileTelemetryDurable } = await import("./telemetry-rollup"));
    ({ TELEMETRY_ENV: telemetryEnv } = await import("./telemetry"));
    const { connectDB } = await import("./db");
    await connectDB();
    await TelemetryEpoch.createIndexes();
    await TelemetryMinute.createIndexes();
    await TelemetryReconcileState.createIndexes();
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("delayed cron: a pass starting behind covers every pending closed minute exactly", async () => {
    await resetMinuteRange();
    const route = "/api/sg17-delayed";
    // rows spread across minutes 11:41..11:57 — inside the pending window
    const rows = [];
    for (let mm = 41; mm <= 57; mm++) rows.push(row(route, at(11, mm), 0), row(route, at(11, mm), 1));
    await insertRaw(rows);
    await setState({ lastMinute: new Date(at(11, 40)), leaseUntil: null });

    const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    expect(res.outcome).toBe("reconciled");
    expect(res.minutes).toBe(18); // 11:41..11:58 inclusive
    for (let mm = 41; mm <= 57; mm++) expect(await countAt(route, at(11, mm))).toBe(2);
    expect(await countAt(route, at(11, 58))).toBe(0); // closed but empty minute — zeroed/absent, never fabricated
    const st = await TelemetryReconcileState.findOne({ env: telemetryEnv }).lean();
    expect(new Date(st.lastMinute).getTime()).toBe(END);
    expect(st.leaseUntil).toBeNull();
  }, 30_000);

  it("missed executions: bounded passes make contiguous progress and converge without gaps", async () => {
    await resetMinuteRange();
    const route = "/api/sg17-missed";
    const rows = [];
    for (let mm = 1; mm <= 57; mm++) rows.push(row(route, at(11, mm), mm % 3));
    await insertRaw(rows);
    await setState({ lastMinute: new Date(at(11, 0)), leaseUntil: null });

    // cap of 5 minutes per pass simulates recovery after a long outage
    const outcomes = [];
    for (let i = 0; i < 30; i++) {
      const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW, maxMinutesPerPass: 5 });
      outcomes.push(res);
      if (res.outcome === "reconciled") break;
    }
    const final = outcomes[outcomes.length - 1];
    expect(final.outcome).toBe("reconciled");
    // passes other than the last must report partial progress contiguously
    for (const res of outcomes.slice(0, -1)) expect(res.outcome).toBe("partial");
    expect(outcomes.length).toBeGreaterThan(5); // proves chunking was exercised
    for (let mm = 1; mm <= 57; mm++) expect(await countAt(route, at(11, mm))).toBe(1);
    const st = await TelemetryReconcileState.findOne({ env: telemetryEnv }).lean();
    expect(new Date(st.lastMinute).getTime()).toBe(END);
  }, 60_000);

  it("concurrent execution: simultaneous passes never double-count and the result is exact", async () => {
    await resetMinuteRange();
    const route = "/api/sg17-concurrent";
    const rows = [];
    for (let mm = 50; mm <= 56; mm++) rows.push(row(route, at(11, mm), 0), row(route, at(11, mm), 1), row(route, at(11, mm), 2));
    await insertRaw(rows);
    await setState({ lastMinute: new Date(at(11, 49)), leaseUntil: null });

    const [a, b] = await Promise.all([
      reconcileTelemetryDurable(telemetryEnv, { now: NOW }),
      reconcileTelemetryDurable(telemetryEnv, { now: NOW }),
    ]);
    // exactly one of lease-held / reconciled-caught-up behavior is fine; exactness is the contract
    expect(["reconciled", "lease-held", "caught-up"]).toContain(a.outcome);
    expect(["reconciled", "lease-held", "caught-up"]).toContain(b.outcome);
    // a follow-up pass covers anything the loser skipped
    await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    for (let mm = 50; mm <= 56; mm++) expect(await countAt(route, at(11, mm))).toBe(3);
    // repeated additional passes remain idempotent
    await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    for (let mm = 50; mm <= 56; mm++) expect(await countAt(route, at(11, mm))).toBe(3);
  }, 30_000);

  it("interruption recovery: an expired lease from a crashed holder is resumed; a held lease is respected", async () => {
    await resetMinuteRange();
    const route = "/api/sg17-recovery";
    await insertRaw([row(route, at(11, 55), 0), row(route, at(11, 56), 0)]);
    // crashed holder: lease expired in the past, partial progress at 11:54
    await setState({ lastMinute: new Date(at(11, 54)), leaseUntil: new Date(NOW - 60000), leaseOwner: "dead-instance" });
    const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    expect(res.outcome).toBe("reconciled");
    expect(await countAt(route, at(11, 55))).toBe(1);
    expect(await countAt(route, at(11, 56))).toBe(1);

    // live holder: lease in the future must be respected — no writes, honest outcome
    await resetMinuteRange();
    await insertRaw([row(route, at(11, 55), 0)]);
    await setState({ lastMinute: new Date(at(11, 54)), leaseUntil: new Date(NOW + 60000), leaseOwner: "live-instance" });
    const held = await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    expect(held.outcome).toBe("lease-held");
    expect(held.minutes).toBe(0);
    expect(await countAt(route, at(11, 55))).toBe(0); // untouched while another instance works
  }, 30_000);

  it("retention boundary: rollup history older than raw retention is never rewritten", async () => {
    await resetMinuteRange();
    // a minute far outside the 2-day raw retention window
    const ancientMs = at(11, 55) - 5 * 24 * 60 * MIN;
    await TelemetryMinute.collection.insertOne({
      env: telemetryEnv, minute: new Date(ancientMs), kind: "api", key: "/api/sg17-ancient",
      method: "GET", category: "team-leader", count: 999, sumMs: 9990, hist: { h3: 999 },
      writerEpoch: 1, reconciledEpoch: 1,
    });
    await insertRaw([row("/api/sg17-recent", at(11, 55), 0)]);
    await setState({ lastMinute: new Date(at(11, 54)), leaseUntil: null });
    const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    expect(res.outcome).toBe("reconciled");
    const ancient = await TelemetryMinute.findOne({ env: telemetryEnv, key: "/api/sg17-ancient" }).lean();
    expect(ancient.count).toBe(999); // preserved — never zeroed, never recomputed from expired raw rows
    expect(ancient.reconciledEpoch).toBe(1);
    expect(await countAt("/api/sg17-recent", at(11, 55))).toBe(1);
  }, 30_000);

  it("fast path: a caught-up state performs no scan work and reports honestly", async () => {
    await resetMinuteRange();
    await setState({ lastMinute: new Date(END), leaseUntil: null });
    const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW });
    expect(res.outcome).toBe("caught-up");
    expect(res.minutes).toBe(0);
    expect(res.rows).toBe(0);
  }, 30_000);

  it("first-ever run starts at the retention floor and makes bounded forward progress", async () => {
    await resetMinuteRange();
    // no state document at all — initial deployment shape
    const res = await reconcileTelemetryDurable(telemetryEnv, { now: NOW, maxMinutesPerPass: 10 });
    expect(res.minutes).toBe(10);
    expect(res.outcome).toBe("partial");
    const st = await TelemetryReconcileState.findOne({ env: telemetryEnv }).lean();
    // progress began at the retention floor, not at a fixed wall-clock window
    const expectedFloor = Math.floor((END - (2 * 24 * 60 - 2) * MIN) / MIN) * MIN;
    expect(new Date(st.lastMinute).getTime()).toBe(expectedFloor + 9 * MIN);
  }, 30_000);
});
