import { describe, expect, it, vi, beforeEach } from "vitest";

// Cadence-gate logic verified against an in-memory MaintenanceState stand-in:
// the durable contract is (1) first claim initializes and fires, (2) claims
// inside the interval are suppressed, (3) a past-due gate fires immediately
// (missed-tick recovery), (4) the in-memory fast path never skips a due run.

const store = new Map<string, { key: string; nextDueAt: Date; lastRunAt: Date | null }>();

vi.mock("./db", () => ({ connectDB: async () => null }));
vi.mock("./models", () => {
  function matchesDue(doc: { nextDueAt: Date }, now: Date) {
    return doc.nextDueAt.getTime() <= now.getTime();
  }
  return {
    MaintenanceState: {
      async findOneAndUpdate(filter: { key: string; nextDueAt: { $lte: Date } }, update: { $set: { nextDueAt: Date; lastRunAt: Date } }) {
        const doc = store.get(filter.key);
        if (!doc || !matchesDue(doc, filter.nextDueAt.$lte)) return null;
        doc.nextDueAt = update.$set.nextDueAt;
        doc.lastRunAt = update.$set.lastRunAt;
        return { ...doc };
      },
      findOne(filter: { key: string }) {
        const doc = store.get(filter.key);
        return {
          select: () => ({
            lean: async () => (doc ? { nextDueAt: doc.nextDueAt } : null),
          }),
        };
      },
      async create(doc: { key: string; nextDueAt: Date; lastRunAt: Date }) {
        if (store.has(doc.key)) {
          const err = new Error("duplicate key") as Error & { code?: number };
          err.code = 11000;
          throw err;
        }
        store.set(doc.key, { ...doc });
        return doc;
      },
      async updateOne() {
        return { matchedCount: 1 };
      },
    },
  };
});

import { claimMaintenanceRun } from "./maintenance-scheduler";

describe("maintenance cadence gates", () => {
  beforeEach(() => {
    store.clear();
    const g = globalThis as unknown as { _maintenanceGateCache?: Record<string, number> };
    g._maintenanceGateCache = {};
  });

  it("first-ever claim initializes and fires", async () => {
    expect(await claimMaintenanceRun("stage-a", 60000, new Date())).toBe(true);
    expect(store.has("stage-a")).toBe(true);
  });

  it("suppresses claims inside the interval, refires after it", async () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    expect(await claimMaintenanceRun("stage-b", 60000, t0)).toBe(true);
    expect(await claimMaintenanceRun("stage-b", 60000, new Date(t0.getTime() + 30000))).toBe(false);
    expect(await claimMaintenanceRun("stage-b", 60000, new Date(t0.getTime() + 59999))).toBe(false);
    expect(await claimMaintenanceRun("stage-b", 60000, new Date(t0.getTime() + 60000))).toBe(true);
  });

  it("fires immediately when nextDueAt is in the past (missed-tick recovery)", async () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    expect(await claimMaintenanceRun("stage-c", 60000, t0)).toBe(true);
    // simulate many missed ticks: 10x the interval later, the very next claim fires
    const muchLater = new Date(t0.getTime() + 10 * 60000);
    // clear the memory cache to simulate a fresh instance after downtime
    (globalThis as unknown as { _maintenanceGateCache?: Record<string, number> })._maintenanceGateCache = {};
    expect(await claimMaintenanceRun("stage-c", 60000, muchLater)).toBe(true);
  });

  it("memory fast path is bypassed once the boundary passes", async () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    expect(await claimMaintenanceRun("stage-d", 60000, t0)).toBe(true);
    // a second instance-like caller (cache intact) must still fire when due
    expect(await claimMaintenanceRun("stage-d", 60000, new Date(t0.getTime() + 61000))).toBe(true);
  });

  it("duplicate creation race reports not-claimed", async () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    store.set("stage-e", { key: "stage-e", nextDueAt: new Date(t0.getTime() + 60000), lastRunAt: t0 });
    (globalThis as unknown as { _maintenanceGateCache?: Record<string, number> })._maintenanceGateCache = {};
    // not due — suppressed even with empty cache
    expect(await claimMaintenanceRun("stage-e", 60000, new Date(t0.getTime() + 1000))).toBe(false);
  });
});
