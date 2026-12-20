import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * SG-17 telemetry persistence/reconciliation audit (isolated MongoDB).
 *
 * These tests exercise the real ingestion flush and the real recompute path —
 * not only hand-seeded rollup documents. Enable with MONITORING_TEST_MONGODB_URI
 * pointed at a throwaway localhost database whose name contains "monitoring".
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
let computeMinuteIncrements;
let writeMinuteIncrements;
let reconcileTelemetryMinutes;
let nextTelemetryEpoch;
let connectDB;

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

async function insertRaw(rows) {
  await TelemetryRequest.collection.insertMany(rows.map((r) => ({ ...r, env: telemetryEnv })), {
    ordered: false,
    writeConcern: { w: "majority" },
  });
}

async function rollupCount(route, minute) {
  const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
  return doc?.count || 0;
}

suite("SG-17 telemetry persistence and reconciliation (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    const mongooseModule = (await import("mongoose")).default;
    mongooseModule.set("autoIndex", false);
    mongoose = mongooseModule;
    ({ TelemetryRequest, TelemetryMinute, TelemetryEpoch } = await import("./models"));
    ({ bufferRequest, flushTelemetry, TELEMETRY_ENV: telemetryEnv } = await import("./telemetry"));
    ({ computeMinuteIncrements, writeMinuteIncrements, reconcileTelemetryMinutes, nextTelemetryEpoch } = await import("./telemetry-rollup"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await TelemetryEpoch.createIndexes();
    await TelemetryMinute.createIndexes();
  }, 30_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("actual ingestion keeps more than 30 routine rows in one route-minute and reconciliation preserves exact counts", async () => {
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 12 * 60000);
    const route = "/api/sg17-cap-probe";
    for (const row of rowsFor(route, minute, 37)) bufferRequest(row);

    const first = await flushTelemetry();
    expect(first.flushed).toBeGreaterThanOrEqual(37);
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(37);
    expect(await rollupCount(route, minute)).toBe(37);

    // Duplicate flush attempts must coalesce rather than persist the batch twice.
    await Promise.all([flushTelemetry(), flushTelemetry()]);
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(37);
    expect(await rollupCount(route, minute)).toBe(37);

    const before = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    const result = await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * 60000 });
    expect(result.rows).toBeGreaterThanOrEqual(37);
    const after = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    expect(after.count).toBe(37);
    expect(after.sumMs).toBe(before.sumMs);
    expect(Object.values(after.hist || {}).reduce((a, b) => a + b, 0)).toBe(37);
    expect(after.rawIncomplete).not.toBe(true);
  }, 30_000);

  it("repairs a crash after raw persistence but before epoch/increment persistence", async () => {
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 14 * 60000);
    const route = "/api/sg17-crash-window-probe";
    const rows = rowsFor(route, minute, 11);
    await insertRaw(rows);
    // Simulated crash point: no epoch allocated and no rollup increment written.
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * 60000 });
    expect(await rollupCount(route, minute)).toBe(11);

    // Second crash window for an independent batch: epoch existed but the
    // increment never executed. The next pass still converges to raw truth.
    const rows2 = rowsFor(route, minute, 7, 2000);
    await insertRaw(rows2);
    await nextTelemetryEpoch(telemetryEnv);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 20, now: Date.now() + 3 * 60000 });
    expect(await rollupCount(route, minute)).toBe(18);
  }, 30_000);

  it("fences stale in-flight increments deterministically during reconciliation and backfill overlap", async () => {
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 16 * 60000);
    const route = "/api/sg17-fencing-probe";
    const rows = rowsFor(route, minute, 20);
    await insertRaw(rows);
    // The live writer allocated its epoch after durable raw persistence but its
    // increment is delayed until after reconciliation — the crash/network stall
    // window that previously double-counted or erased counts.
    const staleEpoch = await nextTelemetryEpoch(telemetryEnv);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 22, now: Date.now() + 3 * 60000 });
    expect(await rollupCount(route, minute)).toBe(20);
    await writeMinuteIncrements(computeMinuteIncrements(rows), telemetryEnv, { epoch: staleEpoch });
    expect(await rollupCount(route, minute)).toBe(20);

    // A newer delayed batch is legitimate new telemetry: it must merge once,
    // and a repeated reconciliation must preserve rather than erase it.
    const delayed = rowsFor(route, minute, 6, 3000);
    await insertRaw(delayed);
    const newerEpoch = await nextTelemetryEpoch(telemetryEnv);
    await writeMinuteIncrements(computeMinuteIncrements(delayed), telemetryEnv, { epoch: newerEpoch });
    expect(await rollupCount(route, minute)).toBe(26);
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 22, now: Date.now() + 3 * 60000 });
    expect(await rollupCount(route, minute)).toBe(26);
  }, 30_000);

  it("concurrent independent writers, repeated reconciliation and retry of reconciliation converge without double-counting", async () => {
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 18 * 60000);
    const route = "/api/sg17-independent-writer-probe";
    const a = rowsFor(route, minute, 10);
    const b = rowsFor(route, minute, 15, 2000);
    await insertRaw([...a, ...b]);
    const [ea, eb] = await Promise.all([nextTelemetryEpoch(telemetryEnv), nextTelemetryEpoch(telemetryEnv)]);
    expect(ea).not.toBe(eb);
    await Promise.all([
      writeMinuteIncrements(computeMinuteIncrements(a), telemetryEnv, { epoch: ea }),
      writeMinuteIncrements(computeMinuteIncrements(b), telemetryEnv, { epoch: eb }),
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 24, now: Date.now() + 3 * 60000 }),
    ]);
    // Depending on epoch ordering the first pass may defer to newer writer
    // evidence; a following pass is the required recovery point and must be exact.
    await Promise.all([
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 24, now: Date.now() + 3 * 60000 }),
      reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 24, now: Date.now() + 3 * 60000 }),
    ]);
    expect(await rollupCount(route, minute)).toBe(25);
    const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    expect(Object.values(doc.hist || {}).reduce((x, y) => x + y, 0)).toBe(25);
  }, 30_000);

  it("keeps every row during error and slow-request storms instead of dropping diagnostic truth", async () => {
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 20 * 60000);
    const route = "/api/sg17-error-storm-probe";
    const storm = rowsFor(route, minute, 80, 0, { status: 500, ok: false, durMs: 1800 });
    for (const row of storm) bufferRequest(row);
    await flushTelemetry();
    expect(await TelemetryRequest.countDocuments({ env: telemetryEnv, route })).toBe(80);
    const doc = await TelemetryMinute.findOne({ env: telemetryEnv, key: route, minute }).lean();
    expect(doc.count).toBe(80);
    expect(doc.s5xx).toBe(80);
    expect(doc.errorCount).toBe(80);
  }, 30_000);

  it("has the required reconciliation index and keeps rollup retention beyond raw retention", async () => {
    const requestIndexes = TelemetryRequest.schema.indexes().map(([fields, options]) => ({ fields, options }));
    expect(requestIndexes.some((x) => x.fields.env === 1 && x.fields.ts === 1 && !x.options.expireAfterSeconds)).toBe(true);
    const requestTtl = requestIndexes.find((x) => x.fields.ts === 1 && x.options.expireAfterSeconds)?.options.expireAfterSeconds;
    const minuteIndexes = TelemetryMinute.schema.indexes().map(([fields, options]) => ({ fields, options }));
    const minuteTtl = minuteIndexes.find((x) => x.fields.minute === 1 && x.options.expireAfterSeconds)?.options.expireAfterSeconds;
    expect(requestTtl).toBeTruthy();
    expect(minuteTtl).toBeTruthy();
    expect(minuteTtl).toBeGreaterThan(requestTtl);
  });
});
