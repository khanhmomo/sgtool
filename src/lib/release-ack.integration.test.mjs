import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * What's New acknowledgement persistence — per account, per release version.
 * Acknowledging one version must not imply any other; accounts are independent;
 * malformed versions are rejected.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-relack-${randomBytes(3).toString("hex")}`;
    return u.toString();
  } catch { return baseUri; }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch { isolated = false; }
const suite = isolated ? describe : describe.skip;

let mongoose, User, PATCH;
const session = { user: null };
vi.mock("@/auth", () => ({
  requireUser: async () => session.user,
  auth: async () => null,
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (x) => x }));

suite("release acknowledgement persistence (isolated MongoDB)", () => {
  let userId;
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ User } = await import("@/lib/models"));
    ({ PATCH } = await import("@/app/api/me/route"));
    const { connectDB } = await import("@/lib/db");
    await connectDB();
    const u = await User.create({
      name: "Ack TL", acronym: "AK", email: "ak@x.io",
      passwordHash: "$2a$10$abcdefghijklmnopqrstuv0000000000000000000000000000000",
    });
    userId = String(u._id);
    session.user = { id: userId, role: "team_leader" };
  }, 30000);
  afterAll(async () => {
    if (mongoose?.connection) await mongoose.connection.dropDatabase().catch(() => {}).then(() => mongoose.disconnect());
  });

  const patch = (body) => PATCH(new Request("http://localhost/api/me", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));

  it("persists one release version without implying others", async () => {
    const res = await patch({ releaseAck: "v2.2027.01" });
    expect(res.status).toBe(200);
    const doc = await User.findById(userId).lean();
    expect(doc.releaseAcks).toContain("v2.2027.01");
    expect(doc.releaseAcks).not.toContain("v2.2027.02");
  });

  it("is idempotent — repeating the same version does not duplicate", async () => {
    await patch({ releaseAck: "v2.2027.01" });
    await patch({ releaseAck: "v2.2027.01" });
    const doc = await User.findById(userId).lean();
    expect(doc.releaseAcks.filter((v) => v === "v2.2027.01").length).toBe(1);
  });

  it("a future version can be acknowledged independently", async () => {
    await patch({ releaseAck: "v2.2027.02" });
    const doc = await User.findById(userId).lean();
    expect(doc.releaseAcks).toEqual(expect.arrayContaining(["v2.2027.01", "v2.2027.02"]));
  });

  it("rejects malformed versions", async () => {
    const res = await patch({ releaseAck: "anything-goes" });
    expect(res.status).toBe(400);
    const res2 = await patch({ releaseAck: "v2.2027.01; DROP TABLE users" });
    expect(res2.status).toBe(400);
  });

  it("does not disturb profile fields when only acknowledging", async () => {
    const before = await User.findById(userId).lean();
    await patch({ releaseAck: "v2.2027.03" });
    const after = await User.findById(userId).lean();
    expect(after.name).toBe(before.name);
    expect(after.acronym).toBe(before.acronym);
  });
});
