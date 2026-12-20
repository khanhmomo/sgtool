import { describe, expect, it } from "vitest";
import {
  binIndex, histPercentile, computeMinuteIncrements, minuteOf, classifyRoute, HIST_SLOTS, LATENCY_BIN_EDGES,
} from "./telemetry-rollup";

describe("binIndex", () => {
  it("assigns durations to fixed upper-edge bins", () => {
    expect(binIndex(1)).toBe(0);
    expect(binIndex(5)).toBe(0);
    expect(binIndex(6)).toBe(1);
    expect(binIndex(500)).toBe(6);
    expect(binIndex(501)).toBe(7);
    expect(binIndex(30000)).toBe(11);
    expect(binIndex(31000)).toBe(12);
    expect(binIndex(999999)).toBe(12);
  });
});

describe("histPercentile", () => {
  it("returns 0 for empty histograms", () => {
    expect(histPercentile([], 95)).toBe(0);
    expect(histPercentile(new Array(HIST_SLOTS).fill(0), 50)).toBe(0);
  });

  it("interpolates within the hit bin for uniform distributions", () => {
    // 100 samples uniformly in the 100-250ms bin: p50 lands mid-bin
    const hist = new Array(HIST_SLOTS).fill(0);
    hist[5] = 100; // bin 5 = (100, 250]
    const p50 = histPercentile(hist, 50);
    expect(p50).toBeGreaterThan(100);
    expect(p50).toBeLessThanOrEqual(250);
    expect(Math.abs(p50 - 175)).toBeLessThanOrEqual(20);
  });

  it("never averages across bins — extreme separation stays honest", () => {
    const hist = new Array(HIST_SLOTS).fill(0);
    hist[0] = 95; // 95 fast samples in the <=5ms bin
    hist[12] = 5; // 5 huge samples in the overflow bin
    // p50 must come from the fast bin, not a blend of the two clusters
    expect(histPercentile(hist, 50)).toBeLessThanOrEqual(LATENCY_BIN_EDGES[0]);
    // p99 reaches the overflow bin floor — a floor, never a fabricated value
    expect(histPercentile(hist, 99)).toBeGreaterThanOrEqual(LATENCY_BIN_EDGES[10]);
  });

  it("merges by addition so combined histograms interpolate correctly", () => {
    const a = new Array(HIST_SLOTS).fill(0);
    const b = new Array(HIST_SLOTS).fill(0);
    a[2] = 50; // 50 samples in (10,25]
    b[2] = 50; // another 50 from a different minute/route
    const merged = a.map((n, i) => n + b[i]);
    expect(histPercentile(merged, 50)).toBeGreaterThan(10);
    expect(histPercentile(merged, 50)).toBeLessThanOrEqual(25);
  });
});

describe("computeMinuteIncrements", () => {
  const minute = minuteOf(Date.now());

  it("counts api rows exactly with status distribution and histogram", () => {
    const rows = [
      { ts: new Date(minute.getTime() + 1000), route: "/api/events/[id]", method: "GET", status: 200, durMs: 30, ok: true, kind: "api" as const, category: "team-leader" },
      { ts: new Date(minute.getTime() + 2000), route: "/api/events/[id]", method: "GET", status: 500, durMs: 700, ok: false, kind: "api" as const, category: "team-leader" },
      { ts: new Date(minute.getTime() + 3000), route: "/api/events/[id]", method: "GET", status: 409, durMs: 20, ok: true, kind: "api" as const, category: "team-leader" },
    ];
    const incs = computeMinuteIncrements(rows);
    expect(incs).toHaveLength(1);
    const inc = incs[0];
    expect(inc.count).toBe(3);
    expect(inc.s2xx).toBe(1);
    expect(inc.s5xx).toBe(1);
    expect(inc.errorCount).toBe(1);
    expect(inc.clientErrors).toBe(1);
    expect(inc.opFail).toBe(1);
    expect(inc.maxMs).toBe(700);
    expect(inc.sumMs).toBe(750);
    expect(inc.hist.reduce((a, b) => a + b, 0)).toBe(3);
    expect(inc.first5xxTs?.getTime()).toBe(minute.getTime() + 2000);
  });

  it("unfolds waterfall db spans into db operation increments in the request minute", () => {
    const rows = [
      {
        ts: new Date(minute.getTime() + 1000), route: "/api/events/[id]", method: "GET", status: 200, durMs: 100, ok: true, kind: "api" as const,
        spans: [
          { kind: "db", name: "events.find", startOffsetMs: 3, durMs: 20 },
          { kind: "db", name: "events.find", startOffsetMs: 30, durMs: 600, error: true },
          { kind: "auth", name: "session", startOffsetMs: 0, durMs: 2 },
        ],
      },
    ];
    const incs = computeMinuteIncrements(rows);
    const dbInc = incs.find((i) => i.kind === "db" && i.key === "events.find");
    expect(dbInc).toBeTruthy();
    expect(dbInc!.count).toBe(2);
    expect(dbInc!.errorCount).toBe(1);
    expect(dbInc!.slowCount).toBe(1);
    // the auth span never reaches db statistics
    expect(incs.filter((i) => i.kind === "db")).toHaveLength(1);
  });

  it("excludes correlated standalone db rows but keeps uncorrelated and overflow rows", () => {
    const row = {
      ts: new Date(minute.getTime() + 1000), route: "db:events.find", method: "", status: 0, durMs: 50, ok: true, kind: "db" as const,
    };
    const incs = computeMinuteIncrements([
      { ...row, reqId: "req-1", category: "team-leader" }, // correlated duplicate — excluded
      { ...row, reqId: "", category: "cron" },             // uncorrelated background — kept
      { ...row, reqId: "overflow", category: "span-overflow" }, // waterfall overflow — kept
    ]);
    const dbInc = incs.find((i) => i.kind === "db");
    expect(dbInc!.count).toBe(2);
  });

  it("separates minutes and routes into distinct increments", () => {
    const rows = [
      { ts: new Date(minute.getTime() + 1000), route: "/api/a", method: "GET", status: 200, durMs: 10, ok: true, kind: "api" as const },
      { ts: new Date(minute.getTime() + 61000), route: "/api/a", method: "GET", status: 200, durMs: 10, ok: true, kind: "api" as const },
      { ts: new Date(minute.getTime() + 1000), route: "/api/b", method: "GET", status: 200, durMs: 10, ok: true, kind: "api" as const },
    ];
    expect(computeMinuteIncrements(rows)).toHaveLength(3);
  });
});

describe("classifyRoute", () => {
  it("classifies photographer, team-leader, admin, cron and auth traffic separately", () => {
    expect(classifyRoute("/api/public/events/[slug]")).toBe("photographer");
    expect(classifyRoute("/e/some-event")).toBe("photographer");
    expect(classifyRoute("/api/events/[id]")).toBe("team-leader");
    expect(classifyRoute("upload:event-file")).toBe("team-leader");
    expect(classifyRoute("/api/admin/monitoring")).toBe("admin");
    expect(classifyRoute("/api/cron/lifecycle")).toBe("cron");
    expect(classifyRoute("/api/auth/session")).toBe("auth");
  });
});
