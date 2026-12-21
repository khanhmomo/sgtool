import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * SG-18 account theme persistence — isolated database integration coverage.
 * The server record is authoritative: absent legacy values mean light, one
 * account cannot affect another, invalid values are rejected, and omitted
 * theme fields preserve the existing preference.
 */
const baseUri = process.env.SG18_TEST_MONGODB_URI || process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-theme-${randomBytes(3).toString("hex")}`;
    return u.toString();
  } catch { return baseUri; }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg(18|02)/i.test(u.pathname);
} catch { isolated = false; }
const suite = isolated ? describe : describe.skip;

let mongoose, User, PATCH;
const session = { user: null };
vi.mock("@/auth", () => ({
  requireUser: async () => session.user,
  auth: async () => null,
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (x) => x }));

suite("authenticated theme persistence (isolated MongoDB)", () => {
  let firstId, secondId;
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ User } = await import("@/lib/models"));
    ({ PATCH } = await import("@/app/api/me/route"));
    const { connectDB } = await import("@/lib/db");
    await connectDB();
    const passwordHash = "$2a$10$abcdefghijklmnopqrstuv0000000000000000000000000000000";
    const first = await User.create({ name: "Theme One", acronym: "T1", email: "theme-one@x.io", passwordHash });
    const second = await User.create({ name: "Theme Two", acronym: "T2", email: "theme-two@x.io", passwordHash });
    firstId = String(first._id);
    secondId = String(second._id);
    session.user = { id: firstId, role: "team_leader" };
  }, 30000);
  afterAll(async () => {
    if (mongoose?.connection) await mongoose.connection.dropDatabase().catch(() => {}).then(() => mongoose.disconnect());
  });

  const patch = (body) => PATCH(new Request("http://localhost/api/me", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));

  it("legacy accounts have no stored theme and serialize as light", async () => {
    const doc = await User.findById(firstId).lean();
    expect(doc.theme).toBeUndefined();
    const res = await patch({});
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.user.theme).toBe("light");
  });

  it("persists dark per account without changing another account", async () => {
    const res = await patch({ theme: "dark" });
    expect(res.status).toBe(200);
    const first = await User.findById(firstId).lean();
    const second = await User.findById(secondId).lean();
    expect(first.theme).toBe("dark");
    expect(second.theme).toBeUndefined();
  });

  it("a later write returns the account to light", async () => {
    const res = await patch({ theme: "light" });
    expect(res.status).toBe(200);
    const doc = await User.findById(firstId).lean();
    expect(doc.theme).toBe("light");
  });

  it("omitting theme preserves the stored preference", async () => {
    await patch({ theme: "dark" });
    const res = await patch({ name: "Theme One Renamed" });
    expect(res.status).toBe(200);
    const doc = await User.findById(firstId).lean();
    expect(doc.name).toBe("Theme One Renamed");
    expect(doc.theme).toBe("dark");
  });

  it("rejects unsupported or injection-shaped theme values without mutation", async () => {
    for (const bad of ["system", "DARK", "dark; DROP", null, 1]) {
      const res = await patch({ theme: bad });
      expect(res.status).toBe(400);
    }
    const doc = await User.findById(firstId).lean();
    expect(doc.theme).toBe("dark");
  });

  it("the second account can independently choose light", async () => {
    session.user = { id: secondId, role: "team_leader" };
    const res = await patch({ theme: "light" });
    expect(res.status).toBe(200);
    const first = await User.findById(firstId).lean();
    const second = await User.findById(secondId).lean();
    expect(first.theme).toBe("dark");
    expect(second.theme).toBe("light");
  });
});
