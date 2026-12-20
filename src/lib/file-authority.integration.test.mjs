import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * P2 file authority — management follows current event/template membership,
 * not the original uploader; upload parents are mutually exclusive; orphan
 * maintenance is age-floored scheduled work, not a destructive read.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-fileauth-${randomBytes(3).toString("hex")}`;
    return u.toString();
  } catch { return baseUri; }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch { isolated = false; }
const suite = isolated ? describe : describe.skip;

let mongoose, Event, FileDoc, PATCH, POST_FILES, scanOrphanFileRetention;
const sessionUser = { id: "", role: "team_leader" };
vi.mock("@/auth", () => ({
  requireUser: async () => (sessionUser.id ? { ...sessionUser } : null),
  auth: async () => null,
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (x) => x }));

suite("P2 file authority (isolated MongoDB)", () => {
  let owner, coLeader, outsider, ev, fileDoc;

  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ Event, FileDoc } = await import("@/lib/models"));
    ({ scanOrphanFileRetention } = await import("@/lib/files"));
    ({ PATCH } = await import("@/app/api/files/[id]/route"));
    ({ POST: POST_FILES } = await import("@/app/api/files/route"));
    const { connectDB } = await import("@/lib/db");
    await connectDB();

    owner = new mongoose.Types.ObjectId();
    coLeader = new mongoose.Types.ObjectId();
    outsider = new mongoose.Types.ObjectId();
    ev = await Event.create({
      ownerId: owner, ownerAcronym: "OW", name: "file fixture", type: "Triathlon",
      date: "2026-01-01", endDate: "2026-01-01", status: "live", shareSlug: `fa-${randomBytes(3).toString("hex")}`,
      teamLeaders: [coLeader], photographers: [], positions: [], tacticPublished: false,
    });
    // uploaded BY the co-leader — management must still follow event membership
    fileDoc = await FileDoc.create({
      eventId: ev._id, ownerId: coLeader, url: "https://r2.test/x-y.pdf",
      filename: "x.pdf", mime: "application/pdf", size: 100, category: "other",
    });
  }, 30000);
  afterAll(async () => {
    if (mongoose?.connection) await mongoose.connection.dropDatabase().catch(() => {}).then(() => mongoose.disconnect());
  });

  function as(userId) { sessionUser.id = String(userId); }
  const patchReq = (id, body) => new Request(`http://localhost/api/files/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });

  it("event owner can manage a file uploaded by a co-leader", async () => {
    as(owner);
    const res = await PATCH(patchReq(fileDoc._id, { description: "owner edit" }), { params: Promise.resolve({ id: String(fileDoc._id) }) });
    expect(res.status).toBe(200);
  });

  it("a co-leader on the roster can manage it too", async () => {
    as(coLeader);
    const res = await PATCH(patchReq(fileDoc._id, { description: "co edit" }), { params: Promise.resolve({ id: String(fileDoc._id) }) });
    expect(res.status).toBe(200);
  });

  it("the uploader loses authority after removal from the event team", async () => {
    await Event.updateOne({ _id: ev._id }, { $set: { teamLeaders: [] } });
    as(coLeader);
    const res = await PATCH(patchReq(fileDoc._id, { description: "removed edit" }), { params: Promise.resolve({ id: String(fileDoc._id) }) });
    expect(res.status).toBe(404);
    await Event.updateOne({ _id: ev._id }, { $set: { teamLeaders: [coLeader] } });
  });

  it("an outsider uploader-id cannot manage the file", async () => {
    as(outsider);
    const res = await PATCH(patchReq(fileDoc._id, { description: "x" }), { params: Promise.resolve({ id: String(fileDoc._id) }) });
    expect(res.status).toBe(404);
  });

  it("uploads with both parents are rejected as mutually exclusive", async () => {
    as(owner);
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "a.pdf", { type: "application/pdf" }));
    fd.append("eventId", String(ev._id));
    fd.append("templateId", String(new mongoose.Types.ObjectId()));
    const res = await POST_FILES(new Request("http://localhost/api/files", { method: "POST", body: fd }));
    expect(res.status).toBe(400);
  });

  it("orphan scan never touches fresh unattached uploads, purges only old confirmed orphans", async () => {
    const fresh = await FileDoc.create({
      ownerId: owner, url: "/uploads/nonexistent-fresh.pdf", filename: "f.pdf", mime: "application/pdf", size: 1, category: "other",
    });
    const old2 = await FileDoc.create({
      ownerId: owner, url: "/uploads/nonexistent-old.pdf", filename: "o.pdf", mime: "application/pdf", size: 1, category: "other",
    });
    // raw driver write — mongoose timestamp plugins guard createdAt on updates
    await FileDoc.collection.updateOne({ _id: old2._id }, { $set: { createdAt: new Date(Date.now() - 48 * 3600 * 1000) } });
    const res = await scanOrphanFileRetention();
    expect(res.purged).toBe(1);
    expect(await FileDoc.findById(fresh._id)).toBeTruthy();
    expect(await FileDoc.findById(old2._id)).toBeNull();
  });

  it("orphan scan spares files whose event still exists", async () => {
    const attached = await FileDoc.create({
      eventId: ev._id, ownerId: owner, url: "/uploads/nonexistent-attached.pdf", filename: "a.pdf", mime: "application/pdf", size: 1, category: "other",
    });
    await FileDoc.collection.updateOne({ _id: attached._id }, { $set: { createdAt: new Date(Date.now() - 48 * 3600 * 1000) } });
    await scanOrphanFileRetention();
    expect(await FileDoc.findById(attached._id)).toBeTruthy();
  });
});
