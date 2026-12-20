import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Isolated MongoDB regression for high-volume System & Analytics aggregation.
 *
 * Enable with MONITORING_TEST_MONGODB_URI pointing at a throwaway localhost
 * database whose name contains "monitoring"; every run uses a fresh random suffix.
 * It is deliberately opt-in because it seeds tens of thousands of rows; the
 * stress harness supplies exactly this kind of isolated database.
 */
const baseUri = process.env.MONITORING_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-${randomBytes(4).toString("hex")}`;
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
let getMonitoringData;
let telemetryEnv;
const N = Number(process.env.MONITORING_TEST_ROWS || "80000");
let expectedApiDurations = [];
let expectedSpanErrors = 0;

suite("high-volume monitoring aggregation (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    // Fixture setup validates aggregation behavior, not model index creation.
    // Disable autoIndex before compiling the models so the fresh throwaway
    // database does not serialize the entire application index build ahead of
    // the seed writes inside this test worker.
    const mongooseModule = (await import("mongoose")).default;
    mongooseModule.set("autoIndex", false);
    ({ TelemetryRequest } = await import("./models"));
    ({ getMonitoringData } = await import("./monitoring"));
    ({ TELEMETRY_ENV: telemetryEnv } = await import("./telemetry"));
    const { connectDB } = await import("./db");
    mongoose = await connectDB();

    const now = Date.now();
    expectedApiDurations = [];
    expectedSpanErrors = 0;
    const bulk = [];
    for (let i = 0; i < N; i++) {
      const isPublic = i % 3 === 0;
      const durMs = 20 + (i % 500);
      const status = i % 101 === 0 ? 500 : i % 29 === 0 ? 409 : 200;
      const spanError = i % 211 === 0;
      if (spanError) expectedSpanErrors++;
      expectedApiDurations.push(durMs);
      bulk.push({
        ts: new Date(now - 3_600_000 + (i % 3_600_000)),
        route: isPublic ? "/api/public/events/[slug]" : "/api/events/[id]",
        method: "GET",
        status,
        durMs,
        ok: status < 500,
        kind: "api",
        env: telemetryEnv,
        ver: "integration-test",
        reqId: `req-${i}`,
        // Leave some rows uncategorized to exercise the server-side legacy
        // route classification fallback rather than relying only on new fields.
        category: i % 7 === 0 ? "" : isPublic ? "photographer" : "team-leader",
        spans: [
          { kind: "auth", name: "session lookup", startOffsetMs: 1, durMs: 1 },
          { kind: "db", name: "events.find", startOffsetMs: 3, durMs: 2 + (i % 40), error: spanError },
        ],
      });
      if (bulk.length === 5000) {
        await TelemetryRequest.insertMany(bulk.splice(0), { ordered: false });
      }
    }
    if (bulk.length) await TelemetryRequest.insertMany(bulk, { ordered: false });
    await TelemetryRequest.insertMany([
      { ts: new Date(now - 10_000), route: "db:lifecycleruns.find", durMs: 700, ok: true, kind: "db", env: telemetryEnv, ver: "integration-test", reqId: "", category: "cron" },
      { ts: new Date(now - 9_000), route: "db:events.updateOne", durMs: 20, ok: false, kind: "db", env: telemetryEnv, ver: "integration-test", reqId: "", category: "cron" },
      { ts: new Date(now - 8_000), route: "db:events.find", durMs: 30, ok: true, kind: "db", env: telemetryEnv, ver: "integration-test", reqId: "overflow", category: "span-overflow" },
      // Legacy duplicated request-scoped row: correlated and not overflow, so
      // it must not double-count the waterfall span already embedded in req-0.
      { ts: new Date(now - 7_000), route: "db:events.find", durMs: 999, ok: true, kind: "db", env: telemetryEnv, ver: "integration-test", reqId: "req-0", category: "team-leader" },
      { ts: new Date(now - 6_000), route: "upload:event-file", method: "POST", status: 200, durMs: 120, ok: true, kind: "api", env: telemetryEnv, ver: "integration-test", reqId: "u1", category: "team-leader", bytes: 2048 },
      { ts: new Date(now - 5_000), route: "upload:event-file", method: "POST", status: 500, durMs: 900, ok: false, kind: "api", env: telemetryEnv, ver: "integration-test", reqId: "u2", category: "team-leader", bytes: 0 },
    ]);
    // Rows seeded directly bypass the write-time increment path exactly like
    // pre-upgrade production telemetry does. Reconciliation is the backward-
    // compatibility mechanism under test: recompute-replace derives the same
    // rollups the flush path would have written. The shifted `now` includes
    // the two newest minutes, which production reconciliation excludes because
    // live traffic may still be in flight there — this fixture is static.
    const { reconcileTelemetryMinutes } = await import("./telemetry-rollup");
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 70, now: now + 3 * 60000 });
  }, 120_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("keeps percentile results bounded and correct without materializing duration arrays", async () => {
    const started = performance.now();
    const data = await getMonitoringData("24h");
    const elapsedMs = performance.now() - started;

    expect(data.api.total).toBe(N);
    expect(data.api.count).toBe(N);
    expect(data.endpoints).toHaveLength(2);
    expect(data.endpoints.every((e) => !("durations" in e))).toBe(true);

    const sorted = expectedApiDurations.slice().sort((a, b) => a - b);
    const exactP95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
    // Histogram interpolation is intentionally approximate within one bin
    // width; this fixture's uniform distribution interpolates tightly, and the
    // tolerance verifies the percentile is derived from merged exact bin
    // counts — never an average of other percentiles.
    expect(Math.abs(data.api.p95 - exactP95)).toBeLessThanOrEqual(6);
    expect(data.api.max).toBe(519);
    expect(data.api.distribution.s5xx).toBeGreaterThan(0);

    const categories = Object.fromEntries(data.api.composition.map((c) => [c.category, c.count]));
    expect(categories.photographer).toBe(Math.ceil(N / 3));
    expect(categories["team-leader"]).toBe(N - Math.ceil(N / 3));
    expect(data.api.userFacing.count).toBe(N);

    // N request waterfall spans + two independent background rows + one
    // explicit span-overflow row. The correlated legacy duplicate is excluded.
    expect(data.db.count).toBe(N + 3);
    const eventsFind = data.db.ops.find((op) => op.op === "events.find");
    expect(eventsFind.count).toBe(N + 1);
    expect(eventsFind.errors).toBe(expectedSpanErrors);
    expect(data.db.slowCount).toBe(1);
    expect(data.db.ops.some((op) => op.op === "lifecycleruns.find")).toBe(true);

    expect(data.uploads.attempts).toBe(2);
    expect(data.uploads.succeeded).toBe(1);
    expect(data.uploads.failed).toBe(1);
    expect(data.uploads.count).toBe(2);
    expect(data.uploads.bytes).toBe(2048);

    expect(data.percentileMethod).toContain("histogram");
    expect(data.api.latencySeries).toHaveLength(60);
    expect(JSON.stringify(data).length).toBeLessThan(200_000);
    // Local in-memory MongoDB is not a production performance benchmark, but
    // this bound catches accidental raw-array materialization regressions.
    expect(elapsedMs).toBeLessThan(10_000);
  }, 30_000);
  it("merges write-time upsert increments atomically without corrupting histogram shape", async () => {
    // Regression for the upsert-corruption defect: histogram slots must merge
    // atomically across repeated write-time increments, and the aggregation
    // must read them regardless of whether rows came through the flush path
    // (upserts) or reconciliation (recompute-replace).
    const { computeMinuteIncrements, writeMinuteIncrements } = await import("./telemetry-rollup");
    const { TelemetryMinute } = await import("./models");
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 5 * 60000);
    const rows = (n, durMs) => Array.from({ length: n }, (_, i) => ({
      ts: new Date(minute.getTime() + i * 100), route: "/api/writepath-probe", method: "GET",
      status: 200, durMs, ok: true, kind: "api", category: "team-leader",
    }));
    // three overlapping flushes in the same minute — the exact production pattern
    await writeMinuteIncrements(computeMinuteIncrements(rows(5, 30)), telemetryEnv);
    await writeMinuteIncrements(computeMinuteIncrements(rows(7, 40)), telemetryEnv);
    await writeMinuteIncrements(computeMinuteIncrements(rows(3, 700)), telemetryEnv);

    const doc = await TelemetryMinute.findOne({ key: "/api/writepath-probe" }).lean();
    expect(doc).toBeTruthy();
    expect(doc.count).toBe(15);
    // stored shape must be the object-keyed form — arrays would mean the
    // corruption path is still possible
    expect(Array.isArray(doc.hist)).toBe(false);
    const histTotal = Object.values(doc.hist || {}).reduce((a, b) => a + b, 0);
    expect(histTotal).toBe(15);

    const data = await getMonitoringData("24h");
    const ep = (data.endpoints || []).find((e) => e.endpoint.includes("/api/writepath-probe"));
    expect(ep).toBeTruthy();
    expect(ep.count).toBe(15);
    // 12 fast rows (30-40ms) and 3 rows in the 500-1000ms bin: p95 interpolates high
    expect(ep.p95).toBeGreaterThan(400);
    expect(ep.p50).toBeLessThanOrEqual(50);
  });

  it("reconciliation never recomputes minutes whose raw rows were diagnostically capped", async () => {
    // When the diagnostic cap drops routine rows, raw data for that minute is
    // incomplete by design. The write-time increments are the exact authority;
    // recompute-replace must skip the minute instead of corrupting exact
    // counts into sampled counts.
    const { computeMinuteIncrements, writeMinuteIncrements, reconcileTelemetryMinutes } = await import("./telemetry-rollup");
    const { TelemetryMinute, TelemetryRequest } = await import("./models");
    const minute = new Date(Math.floor(Date.now() / 60000) * 60000 - 10 * 60000);
    const rows = (n) => Array.from({ length: n }, (_, i) => ({
      ts: new Date(minute.getTime() + i * 50), route: "/api/capped-probe", method: "GET",
      status: 200, durMs: 30, ok: true, kind: "api", category: "team-leader",
    }));
    // write-time path counted all 100 rows; only 30 survived the diagnostic cap
    const incs = computeMinuteIncrements(rows(100));
    for (const inc of incs) inc.rawIncomplete = true;
    await writeMinuteIncrements(incs, telemetryEnv);
    await TelemetryRequest.insertMany(rows(30).map((r) => ({ ...r, env: telemetryEnv })), { ordered: false });

    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 15, now: Date.now() + 3 * 60000 });

    const doc = await TelemetryMinute.findOne({ key: "/api/capped-probe" }).lean();
    expect(doc.count).toBe(100); // exact write-time count survives — never degraded to the 30 retained rows

    // control: an uncapped minute in the same window IS recomputed from raw
    const minute2 = new Date(minute.getTime() - 60000);
    await TelemetryMinute.insertMany([{ env: telemetryEnv, minute: minute2, kind: "api", key: "/api/control-probe", method: "GET", category: "team-leader", count: 999 }]);
    await TelemetryRequest.insertMany(rows(4).map((r) => ({ ...r, ts: new Date(minute2.getTime() + 1000), route: "/api/control-probe", env: telemetryEnv })), { ordered: false });
    await reconcileTelemetryMinutes(telemetryEnv, { lookbackMinutes: 15, now: Date.now() + 3 * 60000 });
    const control = await TelemetryMinute.findOne({ key: "/api/control-probe", minute: minute2 }).lean();
    expect(control.count).toBe(4);
  });

});
