import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * IA-03/IA-04 telemetry persistence/reconciliation audit (isolated MongoDB).
 *
 * Exercises the real ingestion flush and the real serialized reconciliation —
 * not only hand-seeded rollup documents. The write path persists ONLY raw
 * rows; every rollup value comes from reconciliation.
 */
const baseUri = process.env.MONITORING_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-persistence-${randomBytes(3).toString("hex")}`;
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
let mongoose;
let TelemetryRequest;
let TelemetryMinute;
let TelemetryEpoch;
let bufferRequest;
let flushTelemetry;
let telemetryEnv;
let reconcileTelemetryMinutes;
let reconcileTelemetryDurable;
let rawRetentionFloorMs;
let connectDB;

const MIN = 60000;
const minuteFloor = (ms) => Math.floor(ms / MIN) * MIN;

function rowsFor(route, minute, n, offsetMs = 0, overrides = {}) {
  return Array.from({ length: n }, (_, i) => ({
    ts: new Date(minute.getTime() + offsetMs + i * 20),
    route,
    method: "GET",
    status: 200,
    durMs: 30 + (i % 5),
    ok: true,
    kind: "api",
    category: route.includes("/public/") ? "photographer" : "team-leader",
    ...overrides,
  }));
}

async function insertRaw(rows, writtenAt = new Date()) {
  await TelemetryRequest.collection.insertMany(rows.map((r) => ({ ...r, env: telemetryEnv, writtenAt })), {
    ordered: false,
    writeConcern: { w: "majority" },
  });
}

async function rollupCount(route, minute) {
  const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
  return doc?.count || 0;
}

suite("IA-03/04 telemetry persistence and reconciliation (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    const mongooseModule = (await import("mongoose")).default;
    mongooseModule.set("autoIndex", false);
    mongoose = mongooseModule;
    ({ TelemetryRequest, TelemetryMinute, TelemetryEpoch } = await import("./models"));
    ({ bufferRequest, flushTelemetry, TELEMETRY_ENV: telemetryEnv } = await import("./telemetry"));
    ({ reconcileTelemetryMinutes, reconcileTelemetryDurable, rawRetentionFloorMs } = await import("./telemetry-rollup"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await TelemetryEpoch.createIndexes();
    await TelemetryMinute.createIndexes();
  }, 30_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("actual ingestion persists every one of 37 rows in a route-minute; reconciliation derives exact counters", async () => {
    const minute = new Date(minuteFloor(Date.now()) - 12 * MIN);
    const route = "/api/ia03-cap-probe";
    for (const row of rowsFor(route, minute, 37)) bufferRequest(row);

    const first = await flushTelemetry();
    expect(first.flushed).toBeGreaterThanOrEqual(37);
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(37);
    // the write path persists ONLY raw rows — no rollup exists before reconciliation
    expect(await rollupCount(route, minute)).toBe(0);

    // duplicate flush attempts coalesce rather than persisting the batch twice
    await Promise.all([flushTelemetry(), flushTelemetry()]);
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(37);

    const result = await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * MIN });
    expect(result.rows).toBeGreaterThanOrEqual(37);
    const after = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    expect(after.count).toBe(37);
    expect(after.s2xx).toBe(37);
    expect(Object.values(after.hist || {}).reduce((a, b) => a + b, 0)).toBe(37);
    expect(after.rawIncomplete).not.toBe(true);
    // repeated reconciliation is exactly idempotent
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * MIN });
    expect(await rollupCount(route, minute)).toBe(37);
  }, 30_000);

  it("rows durable before a crash are counted by the next pass without any write-time increment", async () => {
    const minute = new Date(minuteFloor(Date.now()) - 14 * MIN);
    const route = "/api/ia03-crash-window";
    // simulate exactly the crash window: raw rows durable, process dies before
    // anything else could happen — there is nothing else in this design
    await insertRaw(rowsFor(route, minute, 5));

    const r = await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * MIN });
    expect(r.rows).toBeGreaterThanOrEqual(5);
    expect(await rollupCount(route, minute)).toBe(5);
  }, 30_000);

  it("interrupted and concurrent reconciliation passes converge precisely", async () => {
    const minute = new Date(minuteFloor(Date.now()) - 16 * MIN);
    const route = "/api/ia03-converge";
    await insertRaw(rowsFor(route, minute, 23));
    // simultaneous passes + repetitions — exact convergence, never double
    await Promise.all([
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN }),
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN }),
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN }),
    ]);
    expect(await rollupCount(route, minute)).toBe(23);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN });
    expect(await rollupCount(route, minute)).toBe(23);
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(23);
  }, 30_000);

  it("error and slow-request storms persist every diagnostic row and classify statuses exactly", async () => {
    const minute = new Date(minuteFloor(Date.now()) - 18 * MIN);
    const route = "/api/ia03-storm";
    const rows = [
      ...rowsFor(route, minute, 20, 0, { status: 500, ok: false, durMs: 900 }),
      ...rowsFor(route, minute, 15, 400, { status: 422, durMs: 45 }),
      ...rowsFor(route, minute, 10, 900, { status: 200, durMs: 6000 }),
    ];
    await insertRaw(rows);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN });
    const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    expect(doc.count).toBe(45);
    expect(doc.s5xx).toBe(20);
    expect(doc.errorCount).toBe(20);
    expect(doc.s4xx).toBe(15);
    expect(doc.clientErrors).toBe(15);
    expect(doc.s2xx).toBe(10);
    expect(doc.maxMs).toBe(6000);
    expect(Object.values(doc.hist || {}).reduce((a, b) => a + b, 0)).toBe(45);
  }, 30_000);

  it("backfill overlapping live ingestion converges exactly for the shared minutes", async () => {
    const now = Date.now();
    const minute = new Date(minuteFloor(now) - 10 * MIN);
    const route = "/api/ia03-backfill-overlap";
    await insertRaw(rowsFor(route, minute, 8));
    // interleave: backfill-style pass and live-style durable pass concurrently
    await Promise.all([
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 15, now: now + 3 * MIN }),
      reconcileTelemetryDurable(telemetryEnv, { now }),
    ]);
    expect(await rollupCount(route, minute)).toBe(8);
    // more live rows arrive for a hot minute while another backfill chunk runs
    const hotMinute = new Date(minuteFloor(now));
    await insertRaw(rowsFor(route, hotMinute, 4));
    await Promise.all([
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 15, now: now + 3 * MIN }),
      reconcileTelemetryDurable(telemetryEnv, { now: now + 1000 }),
    ]);
    expect(await rollupCount(route, hotMinute)).toBe(4);
    expect(await rollupCount(route, minute)).toBe(8);
  }, 30_000);

  it("IA-04: fixed-window reconciliation refuses minutes beyond the real-time retention floor", async () => {
    const now = Date.now();
    const floor = rawRetentionFloorMs(now);
    const oldMinute = new Date(minuteFloor(floor - 90 * MIN));
    const route = "/api/ia04-backfill-floor";
    // derivative-only history with no surviving raw rows
    await TelemetryMinute.create({
      env: telemetryEnv, minute: oldMinute, kind: "api", key: route, method: "GET",
      category: "team-leader", count: 100, s2xx: 100, sumMs: 4200, maxMs: 90, hist: { h3: 100 },
    });
    // a backfill invocation spanning the expired minute with a shifted historical now —
    // exactly what the old chunk loop did — must not rewrite or zero it
    const res = await reconcileTelemetryMinutes(telemetryEnv, {
      lookbackMinutes: 120,
      now: oldMinute.getTime() + 62 * MIN, // shifted historical window covering oldMinute
    });
    expect(res.skippedOutOfRange).toBeGreaterThan(0);
    const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: oldMinute }).lean();
    expect(doc.count).toBe(100);
    expect(doc.sumMs).toBe(4200);
    // oversized lookback at the real current time must also clamp at the floor
    const res2 = await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 10000, now: now + 3 * MIN });
    expect(res2.skippedOutOfRange).toBeGreaterThan(0);
    const doc2 = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute: oldMinute }).lean();
    expect(doc2.count).toBe(100);
  }, 30_000);

  it("photographer and team-leader traffic classify into separate rollup identities", async () => {
    const minute = new Date(minuteFloor(Date.now()) - 20 * MIN);
    const pubRoute = "/api/public/spot-log/[slug]";
    const tlRoute = "/api/events/[id]";
    await insertRaw([
      ...rowsFor(pubRoute, minute, 7),
      ...rowsFor(tlRoute, minute, 5),
    ]);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 25, now: Date.now() + 3 * MIN });
    const pub = await TelemetryMinute.findOne({ env: telemetryEnv, key: pubRoute, minute }).lean();
    const tl = await TelemetryMinute.findOne({ env: telemetryEnv, key: tlRoute, minute }).lean();
    expect(pub.count).toBe(7);
    expect(pub.category).toBe("photographer");
    expect(tl.count).toBe(5);
    expect(tl.category).toBe("team-leader");
  }, 30_000);

  it("keeps the required reconciliation index and rollup retention beyond raw retention", async () => {
    const indexes = await TelemetryMinute.collection.indexes();
    const identity = indexes.find((ix) =>
      ix.unique && ix.key && ix.key.env === 1 && ix.key.minute === 1 && ix.key.key === 1
    );
    expect(identity).toBeTruthy();
    const ttl = indexes.find((ix) => ix.expireAfterSeconds !== undefined && ix.key.minute === 1);
    expect(ttl).toBeTruthy();
    // minute retention (default 30d) must far exceed raw retention (default 2d)
    expect(ttl.expireAfterSeconds).toBeGreaterThan(2 * 86400);
  }, 30_000);
});
