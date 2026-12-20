import { describe, expect, it } from "vitest";
import { classifyLifecycle, LIFECYCLE_EXPECTED_MS, type LifecycleRunLike } from "./monitoring";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const GRACE_MS = 180_000;
const EXPIRED_MS = LIFECYCLE_EXPECTED_MS + GRACE_MS + 1;

function run(over: Partial<LifecycleRunLike> = {}): LifecycleRunLike {
  const started = new Date(NOW - 30_000);
  return {
    createdAt: started,
    finishedAt: new Date(started.getTime() + 1000),
    durationMs: 1000,
    evaluated: 3,
    transitioned: 0,
    failed: 0,
    error: "",
    source: "cron",
    ...over,
  };
}

describe("classifyLifecycle — honest cron health", () => {
  it("recent finished cron runs are operational", () => {
    expect(classifyLifecycle([run()], NOW).state).toBe("operational");
  });

  it("a fresh unfinished first run is unknown, not green", () => {
    const r = run({ finishedAt: null, durationMs: 0 });
    const cls = classifyLifecycle([r], NOW);
    expect(cls.state).toBe("unknown");
    expect(cls.lastRun).toBeNull();
    expect(cls.unfinishedRuns).toBe(1);
  });

  it("an expired unfinished run is critical instead of looking freshly executed", () => {
    const started = new Date(NOW - EXPIRED_MS);
    const r = run({ createdAt: started, finishedAt: null, durationMs: 0 });
    const cls = classifyLifecycle([r], NOW);
    expect(cls.state).toBe("critical");
    expect(cls.unfinishedRuns).toBe(1);
  });

  it("a fresh unfinished run does not reset the completed-run staleness clock", () => {
    const oldStart = new Date(NOW - EXPIRED_MS);
    const old = run({ createdAt: oldStart, finishedAt: new Date(oldStart.getTime() + 1000) });
    const freshUnfinished = run({ createdAt: new Date(NOW - 10_000), finishedAt: null, durationMs: 0 });
    // newest first: the unfinished run must not make the expired completion look fresh
    expect(classifyLifecycle([freshUnfinished, old], NOW).state).toBe("stale");
  });

  it("an older interrupted run does not poison a newer successful run", () => {
    const oldStart = new Date(NOW - 10 * 60_000);
    const old = run({ createdAt: oldStart, finishedAt: null, durationMs: 0 });
    const recent = run();
    // newest first, as loaded from Mongo
    expect(classifyLifecycle([recent, old], NOW).state).toBe("operational");
  });

  it("engine-level errors on the latest completed run are critical", () => {
    expect(classifyLifecycle([run({ error: "scan failed" })], NOW).state).toBe("critical");
  });

  it("partial per-event failures are degraded rather than hidden", () => {
    expect(classifyLifecycle([run({ failed: 2 })], NOW).state).toBe("degraded");
  });

  it("absent fresh executions become stale", () => {
    const started = new Date(NOW - EXPIRED_MS);
    const r = run({ createdAt: started, finishedAt: new Date(started.getTime() + 1000) });
    expect(classifyLifecycle([r], NOW).state).toBe("stale");
  });
});
