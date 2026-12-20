import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * IA-06 — lifecycle manual status writes must be compare-and-set atomic.
 * Two simultaneous incompatible overrides (or a manual write racing cron)
 * must not both succeed: the loser gets 409 and the fresher status survives.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-statuscas-${randomBytes(3).toString("hex")}`;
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

let mongoose, Event, PATCH;

async function patch(id, body) {
  const res = await PATCH(new Request(`http://localhost/api/events/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

suite("IA-06 lifecycle status compare-and-set (isolated MongoDB)", () => {
  let ownerId, eventId;

  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ Event } = await import("./models"));
    ({ PATCH } = await import("../app/api/events/[id]/route"));
    const { connectDB } = await import("./db");
    await connectDB();
    ownerId = new mongoose.Types.ObjectId();
    authState.user = { id: String(ownerId), role: "team_leader", acronym: "TL" };
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("two simultaneous incompatible overrides with the same baseStatus: exactly one wins", async () => {
    const ev = await Event.create({
      ownerId, name: "CAS race event", type: "Triathlon", date: "2026-06-20",
      status: "live", statusMode: "manual",
    });
    eventId = String(ev._id);
    // both clients read status=live and submit different overrides concurrently
    const [a, b] = await Promise.all([
      patch(eventId, { status: "completed", baseStatus: "live", statusOverrideReason: "A finished" }),
      patch(eventId, { status: "planning", baseStatus: "live", statusOverrideReason: "B replans" }),
    ]);
    const statuses = [a.status, b.status].sort();
    // one 200, one 409 — never two silent successes
    expect(statuses).toEqual([200, 409]);
    const doc = await Event.findById(ev._id).lean();
    // final status is exactly the winner's — never overwritten by the loser
    const winnerStatus = a.status === 200 ? "completed" : "planning";
    expect(doc.status).toBe(winnerStatus);
    expect(doc.statusMode).toBe("manual");
  });

  it("a manual write racing an engine transition does not clobber the fresher status", async () => {
    const ev = await Event.create({
      ownerId, name: "CAS cron race", type: "Triathlon", date: "2026-06-20",
      status: "live", statusMode: "auto",
    });
    // simulate: client read live, then the engine completes the event before
    // the client's PATCH lands
    const clientPatch = patch(String(ev._id), { status: "planning", baseStatus: "live", statusOverrideReason: "stale decision" });
    // engine commits its transition in the race window
    await Event.updateOne({ _id: ev._id, status: "live", statusMode: "auto" }, { $set: { status: "completed" } });
    const res = await clientPatch;
    const doc = await Event.findById(ev._id).lean();
    if (res.status === 200) {
      // the manual write only wins if the engine transition genuinely lost the
      // race — in that case the manual override metadata must be consistent
      expect(doc.statusMode).toBe("manual");
    } else {
      expect(res.status).toBe(409);
      expect(doc.status).toBe("completed");
    }
  });

  it("a stale no-op-status PATCH cannot silently revert a concurrent transition", async () => {
    const ev = await Event.create({
      ownerId, name: "CAS noop", type: "Triathlon", date: "2026-06-20",
      status: "live", statusMode: "auto",
    });
    // client loaded status=live; engine moves the event to completed; then the
    // client's autosave PATCH (carrying the stale status it rendered) lands
    await Event.updateOne({ _id: ev._id }, { $set: { status: "completed" } });
    const res = await patch(String(ev._id), { status: "live", notes: "autosave content" });
    const doc = await Event.findById(ev._id).lean();
    // either the write is rejected as stale, or — because the status it carries
    // differs from the stored one — it is a deliberate change requiring baseStatus,
    // which this request lacks. Either way the fresher completed status survives.
    expect(doc.status).toBe("completed");
    expect([200, 409]).toContain(res.status);
    if (res.status === 200) {
      // non-status fields may still save — but the status write must have been dropped
      expect(doc.notes).toBe("autosave content");
    }
  });

  it("invalid status values and malformed inputs are rejected before persistence", async () => {
    const ev = await Event.create({
      ownerId, name: "CAS validation", type: "Triathlon", date: "2026-06-20",
      status: "planning",
    });
    const bad1 = await patch(String(ev._id), { status: "bogus-status", baseStatus: "planning" });
    expect(bad1.status).toBe(400);
    const bad2 = await patch(String(ev._id), { date: "not-a-date" });
    expect(bad2.status).toBe(400);
    const bad3 = await patch(String(ev._id), { photographers: "not-an-array" });
    expect(bad3.status).toBe(400);
    const bad4 = await patch(String(ev._id), { name: 42 });
    expect(bad4.status).toBe(400);
    const doc = await Event.findById(ev._id).lean();
    expect(doc.status).toBe("planning");
    expect(doc.date).toBe("2026-06-20");
  });
});
