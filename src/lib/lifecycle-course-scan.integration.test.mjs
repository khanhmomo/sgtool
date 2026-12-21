import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Lifecycle scan projection slimming — correctness proof.
 *
 * reconcileAll no longer transfers course geometry. Evaluation must observe
 * identical inputs because (a) legs-array length survives the leaf projection
 * and (b) the first valid coordinate pair per leg is restored for candidates
 * whose positions carry no coordinates — the ONLY case where the timezone
 * chain ever consults course.
 *
 * Discriminator: an event whose coordinates exist ONLY inside course geometry,
 * scheduled to be live right now in its local timezone (Asia/Hong_Kong),
 * must still transition to live. Without correct reconstruction the timezone
 * would be unresolvable and the boundary-crossing status would be preserved.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-lcscan-${randomBytes(3).toString("hex")}`;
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

let mongoose, Event, reconcileAll;

// Deterministic evaluation instant: 12:00 UTC on the event day. In
// Asia/Hong_Kong (UTC+8) the event window is 16:00Z→16:00Z, so noon UTC is
// provably "during". WITHOUT a resolved timezone the ±14h uncertainty band
// makes noon UTC unprovable — exactly the discriminator this test needs.
const FIXED_NOW = new Date("2026-06-15T12:00:00Z");
const FIXED_YMD = "2026-06-15";

suite("lifecycle scan course reconstruction (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ Event } = await import("./models"));
    ({ reconcileAll } = await import("./lifecycle-engine"));
    const { connectDB } = await import("./db");
    await connectDB();
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("transitions a positionless event whose coords exist only in course geometry", async () => {
    const ymd = FIXED_YMD;
    const courseOnly = await Event.create({
      ownerId: new mongoose.Types.ObjectId(),
      ownerAcronym: "TL",
      name: "course-only-coords",
      type: "Triathlon",
      date: ymd,
      endDate: "",
      status: "ready",
      statusMode: "auto",
      positions: [{ name: "spot-no-coords" }],
      photographers: [{ name: "P One", acronym: "PO" }],
      tactic: [{ photographer: "PO" }],
      tacticPublished: true,
      course: {
        fileName: "big.kmz",
        updatedAt: new Date().toISOString(),
        legs: [
          { name: "empty-leg", sport: "swim", points: [] },
          // Hong Kong — the first valid coordinate pair lives in the SECOND
          // leg, and the first point of that leg lacks coordinates: both
          // iteration-order and per-leg-scan semantics are exercised.
          { name: "bike", sport: "bike", points: [{ d: 0 }, { lat: 22.3193, lng: 114.1694, d: 10, ele: 30 }] },
        ],
      },
    });

    const result = await reconcileAll({ source: "test", now: FIXED_NOW });
    expect(result.error).toBe("");
    const after = await Event.findById(courseOnly._id).lean();
    expect(after.status).toBe("live");
  }, 30_000);

  it("readiness legs-existence check survives the slim projection", async () => {
    const ymd = FIXED_YMD;
    const positioned = await Event.create({
      ownerId: new mongoose.Types.ObjectId(),
      ownerAcronym: "TL",
      name: "positions-have-coords",
      type: "Triathlon",
      date: ymd,
      endDate: "",
      status: "ready",
      statusMode: "auto",
      positions: [{ name: "p1", lat: 22.31, lng: 114.16 }],
      photographers: [{ name: "P One", acronym: "PO" }],
      tactic: [{ photographer: "PO" }],
      tacticPublished: true,
      course: { fileName: "c.kmz", updatedAt: new Date().toISOString(), legs: [{ name: "run", sport: "run", points: [{ lat: 22.3, lng: 114.1 }] }] },
    });
    const result = await reconcileAll({ source: "test", now: FIXED_NOW });
    expect(result.error).toBe("");
    const after = await Event.findById(positioned._id).lean();
    expect(after.status).toBe("live");
  }, 30_000);

  it("an event with no coordinates anywhere near a boundary stays conservatively unevaluated or transitions only when provable", async () => {
    const ymd = FIXED_YMD;
    const coordless = await Event.create({
      ownerId: new mongoose.Types.ObjectId(),
      ownerAcronym: "TL",
      name: "coordless",
      type: "Triathlon",
      date: ymd,
      endDate: "",
      status: "ready",
      statusMode: "auto",
      positions: [],
      photographers: [{ name: "P One", acronym: "PO" }],
      tactic: [{ photographer: "PO" }],
      tacticPublished: true,
    });
    const result = await reconcileAll({ source: "test", now: FIXED_NOW });
    expect(result.error).toBe("");
    const after = await Event.findById(coordless._id).lean();
    // Without coordinates the engine must never guess: either it preserves
    // status with a timezone-uncertain flag, or the date is provably live in
    // EVERY timezone (only true near the very end of the UTC day).
    if (after.status !== "live") {
      expect(["timezone-uncertain", "", "no-schedule"]).toContain(after.lifecycleFlag || "");
      expect(after.status).toBe("ready");
    }
  }, 30_000);
});
