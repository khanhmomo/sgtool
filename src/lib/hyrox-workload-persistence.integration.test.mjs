import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** SG-19 isolated API-boundary regression for the private workload planning object. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-hyrox-workload-persistence`;
    return u.toString();
  } catch {
    return baseUri;
  }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch {
  isolated = false;
}
const suite = isolated ? describe : describe.skip;

const authState = { user: null };
vi.mock("@/auth", () => ({
  requireUser: async () => authState.user,
  requireAdmin: async () => (authState.user?.role === "admin" ? authState.user : null),
}));

let mongoose;
let Event;
let User;
let PATCH;
let serializePublicEvent;

async function patch(id, body) {
  const res = await PATCH(new Request(`http://localhost/api/events/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

suite("SG-19 HYROX workload persistence (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, User } = await import("./models"));
    ({ PATCH } = await import("../app/api/events/[id]/route"));
    ({ serializePublicEvent } = await import("./serialize"));
    const { connectDB } = await import("./db");
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("validates, normalizes, persists and keeps workload planning configuration TL-private", async () => {
    const ownerDoc = await User.create({ name: "Workload Owner", acronym: "WLO", email: "wlo@example.com", passwordHash: "x" });
    const outsiderDoc = await User.create({ name: "Workload Outsider", acronym: "WLX", email: "wlx@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "WLO", role: "team_leader" };
    authState.user = owner;
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "WLO",
      name: "SG19 workload persistence",
      type: "HYROX",
      date: "2026-08-01",
      endDate: "2026-08-01",
      photographers: [],
      hyrox: [],
    });
    const id = String(ev._id);

    const denied = await patch(id, { hyroxWorkload: [] });
    expect(denied.status).toBe(400);

    const hugeCoverage = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, { start: "08:00", end: "09:00" }]));
    const huge = await patch(id, { hyroxWorkload: { timing: { stationCoverage: hugeCoverage } } });
    expect(huge.status).toBe(400);

    let deep = {};
    for (let i = 0; i < 16; i++) deep = { nested: deep };
    const tooDeep = await patch(id, { hyroxWorkload: deep });
    expect(tooDeep.status).toBe(400);

    const saved = await patch(id, {
      hyroxWorkload: {
        version: 1,
        timing: {
          firstWaveStart: "09:00",
          lastWaveStart: "19:30",
          expectedFinish: "22:15",
          handoverTime: "15:00",
          stationCoverage: {
            sledPush: { start: "08:30", end: "20:00" },
            notAStation: { start: "01:00", end: "02:00" },
          },
          stationProfiles: { sledPush: { startRatio: 0.1, endRatio: 0.2 } },
        },
        dayOverrides: { "2026-08-01": { firstWaveStart: "10:00" }, "not-a-date": { firstWaveStart: "11:00" } },
        difficultyOverrides: { sledPush: 4, wallBall: null, notAStation: 5 },
        difficultyMultipliers: { 4: 1.8, 9: 3 },
        preliminaryBreakMinutesPerShift: 30,
      },
    });
    expect(saved.status).toBe(200);
    const workload = saved.json.event.hyroxWorkload;
    expect(workload.timing.firstWaveStart).toBe("09:00");
    expect(workload.timing.stationCoverage.sledPush).toEqual({ start: "08:30", end: "20:00" });
    expect(workload.timing.stationCoverage.notAStation).toBeUndefined();
    expect(workload.timing.stationProfiles.sledPush.startRatio).toBe(0.1);
    expect(workload.dayOverrides["2026-08-01"].firstWaveStart).toBe("10:00");
    expect(workload.dayOverrides["not-a-date"]).toBeUndefined();
    expect(workload.difficultyOverrides).toEqual({ sledPush: 4, wallBall: null });
    expect(workload.difficultyMultipliers[4]).toBe(1.8);
    expect(workload.difficultyMultipliers[9]).toBeUndefined();
    expect(workload.preliminaryBreakMinutesPerShift).toBe(30);

    const stored = serializePublicEvent(await Event.findById(id));
    expect(Object.prototype.hasOwnProperty.call(stored, "hyroxWorkload")).toBe(false);

    authState.user = { id: String(outsiderDoc._id), acronym: "WLX", role: "team_leader" };
    const outsider = await patch(id, { hyroxWorkload: { difficultyOverrides: { sledPush: 1 } } });
    expect(outsider.status).toBe(404);
    const unchanged = await Event.findById(id).lean();
    expect(unchanged.hyroxWorkload.difficultyOverrides.sledPush).toBe(4);
  }, 20000);
});
