import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * IA-01 — cross-event data disclosure in global search.
 * Exercises the REAL /api/search GET handler against positively isolated
 * MongoDB with owner / co-leader / unrelated TL / admin / anonymous fixtures.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-search-${randomBytes(3).toString("hex")}`;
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

// The route authorizes through requireUser(); the mutable holder lets each
// test pose as a specific fixture account without a real session.
const authState = { user: null };
vi.mock("@/auth", () => ({
  requireUser: async () => authState.user,
}));

let mongoose, Event, Template, FileDoc, GET;

async function search(q) {
  const res = await GET(new Request(`http://localhost/api/search?q=${encodeURIComponent(q)}`));
  return { status: res.status, json: await res.json() };
}

suite("IA-01 search authorization (isolated MongoDB)", () => {
  let ownerA, ownerB, coleaderC, adminU;
  let eventA, eventB, templateA, templateB, fileEventA, fileEventB, fileTemplateA, fileTemplateB;
  const TERM = "sharedterm";

  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ Event, Template, FileDoc } = await import("./models"));
    ({ GET } = await import("../app/api/search/route"));
    const { connectDB } = await import("./db");
    await connectDB();

    ownerA = new mongoose.Types.ObjectId();
    ownerB = new mongoose.Types.ObjectId();
    coleaderC = new mongoose.Types.ObjectId();
    adminU = new mongoose.Types.ObjectId();

    eventA = await Event.create({
      ownerId: ownerA, teamLeaders: [coleaderC], name: `Alpha ${TERM} race`,
      type: "Triathlon", date: "2026-06-20", location: "AlphaCity",
      positions: [{ id: `AAP01-${TERM}`, photographer: "AA", sport: "bike", lat: 1, lng: 1 }],
    });
    eventB = await Event.create({
      ownerId: ownerB, teamLeaders: [], name: `Beta ${TERM} race`,
      type: "Triathlon", date: "2026-06-21", location: "BetaCity",
      notes: `confidential-${TERM}-notes`,
      positions: [{ id: `BBP01-${TERM}`, photographer: "BB", sport: "run", lat: 2, lng: 2 }],
    });
    templateA = await Template.create({ ownerId: ownerA, title: `Alpha ${TERM} checklist`, body: "alpha body" });
    templateB = await Template.create({ ownerId: ownerB, title: `Beta ${TERM} checklist`, body: "beta body" });
    fileEventA = await FileDoc.create({
      eventId: eventA._id, ownerId: ownerA, url: "https://x/fa.pdf", filename: `alpha-${TERM}-map.pdf`,
    });
    fileEventB = await FileDoc.create({
      eventId: eventB._id, ownerId: ownerB, url: "https://x/fb.pdf", filename: `beta-${TERM}-map.pdf`,
    });
    fileTemplateA = await FileDoc.create({
      templateId: templateA._id, ownerId: ownerA, url: "https://x/ta.pdf", filename: `alpha-${TERM}-attach.pdf`,
    });
    fileTemplateB = await FileDoc.create({
      templateId: templateB._id, ownerId: ownerB, url: "https://x/tb.pdf", filename: `beta-${TERM}-attach.pdf`,
    });
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("owner A sees only their own matching events, templates, files and positions", async () => {
    authState.user = { id: String(ownerA), role: "team_leader", acronym: "AA" };
    const { status, json } = await search(TERM);
    expect(status).toBe(200);
    const eventIds = json.events.map((e) => e.id);
    expect(eventIds).toContain(String(eventA._id));
    expect(eventIds).not.toContain(String(eventB._id));
    const templateIds = json.templates.map((t) => t.id);
    expect(templateIds).toContain(String(templateA._id));
    expect(templateIds).not.toContain(String(templateB._id));
    const fileIds = json.files.map((f) => f.id);
    expect(fileIds).toContain(String(fileEventA._id));
    expect(fileIds).toContain(String(fileTemplateA._id));
    expect(fileIds).not.toContain(String(fileEventB._id));
    expect(fileIds).not.toContain(String(fileTemplateB._id));
    const posIds = json.positions.map((p) => p.id);
    expect(posIds.some((p) => p.startsWith("AAP01"))).toBe(true);
    expect(posIds.some((p) => p.startsWith("BBP01"))).toBe(false);
    // serialized search results must not leak another event's private payload
    expect(JSON.stringify(json)).not.toContain(`confidential-${TERM}-notes`);
  });

  it("co-leader C sees event A and its files but nothing of unrelated owner B", async () => {
    authState.user = { id: String(coleaderC), role: "team_leader", acronym: "CC" };
    const { json } = await search(TERM);
    expect(json.events.map((e) => e.id)).toContain(String(eventA._id));
    expect(json.events.map((e) => e.id)).not.toContain(String(eventB._id));
    // co-leader is not the template owner — template A stays invisible
    expect(json.templates.map((t) => t.id)).not.toContain(String(templateA._id));
    // files attached to the co-led event are visible; B's files are not
    expect(json.files.map((f) => f.id)).toContain(String(fileEventA._id));
    expect(json.files.map((f) => f.id)).not.toContain(String(fileEventB._id));
    expect(json.files.map((f) => f.id)).not.toContain(String(fileTemplateA._id));
  });

  it("revoked co-leader loses access immediately", async () => {
    await Event.updateOne({ _id: eventA._id }, { $pull: { teamLeaders: coleaderC } });
    authState.user = { id: String(coleaderC), role: "team_leader", acronym: "CC" };
    const { json } = await search(TERM);
    expect(json.events.map((e) => e.id)).not.toContain(String(eventA._id));
    expect(json.files.map((f) => f.id)).not.toContain(String(fileEventA._id));
    await Event.updateOne({ _id: eventA._id }, { $addToSet: { teamLeaders: coleaderC } });
  });

  it("unrelated TL B cannot see owner A's data even when ids are known", async () => {
    authState.user = { id: String(ownerB), role: "team_leader", acronym: "BB" };
    const { json } = await search(TERM);
    expect(json.events.map((e) => e.id)).not.toContain(String(eventA._id));
    expect(json.templates.map((t) => t.id)).not.toContain(String(templateA._id));
    expect(json.files.map((f) => f.id)).not.toContain(String(fileEventA._id));
    expect(json.files.map((f) => f.id)).not.toContain(String(fileTemplateA._id));
  });

  it("admin retains global scope across owners", async () => {
    authState.user = { id: String(adminU), role: "admin", acronym: "AD" };
    const { json } = await search(TERM);
    expect(json.events.map((e) => e.id)).toEqual(
      expect.arrayContaining([String(eventA._id), String(eventB._id)])
    );
    expect(json.files.map((f) => f.id)).toEqual(
      expect.arrayContaining([String(fileEventA._id), String(fileEventB._id)])
    );
  });

  it("anonymous requests are rejected", async () => {
    authState.user = null;
    const { status } = await search(TERM);
    expect(status).toBe(401);
  });

  it("oversized queries are rejected or truncated without error", async () => {
    authState.user = { id: String(ownerA), role: "team_leader", acronym: "AA" };
    const { status } = await search("x".repeat(5000));
    expect([200, 400, 414]).toContain(status);
  });
});
