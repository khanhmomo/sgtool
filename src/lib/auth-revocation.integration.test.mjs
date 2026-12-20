import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * IA-02 — revoked/rotated sessions must lose access even while the JWT is
 * still cryptographically valid. Exercises the REAL requireUser() against
 * positively isolated MongoDB; only the transport-level session lookup is
 * substituted (the JWT contents a browser would present).
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-authz-${randomBytes(3).toString("hex")}`;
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

// Controllable session — this is what the still-valid JWT would decode to.
const sessionHolder = { session: null };
vi.mock("next-auth", () => ({
  default: () => ({
    auth: async () => sessionHolder.session,
    handlers: {},
    signIn: async () => {},
    signOut: async () => {},
  }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (x) => x }));

let mongoose, User, requireUser, invalidateAuthCache;

function jwtLikeSession(userId, { pwv = 0, role = "team_leader" } = {}) {
  // mimics the session object derived from an unexpired pre-revocation token
  return { user: { id: String(userId), name: "T", email: "t@x.io", acronym: "TT", role, pwv } };
}

suite("IA-02 authoritative session revocation (isolated MongoDB)", () => {
  let tl, admin;

  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ User } = await import("./models"));
    ({ requireUser } = await import("../auth"));
    ({ invalidateAuthCache } = await import("./auth-cache"));
    const { connectDB } = await import("./db");
    await connectDB();
    const hash = "$2a$10$abcdefghijklmnopqrstuv0000000000000000000000000000000";
    tl = await User.create({
      name: "Rev TL", acronym: "RT", email: "rt@x.io", passwordHash: hash, role: "team_leader",
    });
    admin = await User.create({
      name: "Rev Admin", acronym: "RA", email: "ra@x.io", passwordHash: hash, role: "admin",
    });
  }, 30_000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("a valid session for an active user authorizes", async () => {
    sessionHolder.session = jwtLikeSession(tl._id, { pwv: 0 });
    const u = await requireUser();
    expect(u?.id).toBe(String(tl._id));
    expect(u?.role).toBe("team_leader");
  });

  it("deactivation revokes an unexpired token after cache invalidation", async () => {
    sessionHolder.session = jwtLikeSession(tl._id, { pwv: 0 });
    expect(await requireUser()).not.toBeNull(); // warm cache with valid record
    await User.updateOne({ _id: tl._id }, { $set: { active: false } });
    invalidateAuthCache(String(tl._id)); // same-instance eager revocation path
    expect(await requireUser()).toBeNull();
    await User.updateOne({ _id: tl._id }, { $set: { active: true } });
    invalidateAuthCache(String(tl._id));
  });

  it("admin demotion is reflected in the authoritative role, not the token role", async () => {
    sessionHolder.session = jwtLikeSession(admin._id, { pwv: 0, role: "admin" });
    invalidateAuthCache(String(admin._id));
    expect((await requireUser())?.role).toBe("admin");
    await User.updateOne({ _id: admin._id }, { $set: { role: "team_leader" } });
    invalidateAuthCache(String(admin._id));
    const u = await requireUser();
    // the token still CLAIMS admin — the database record must win
    expect(u?.role).toBe("team_leader");
    await User.updateOne({ _id: admin._id }, { $set: { role: "admin" } });
    invalidateAuthCache(String(admin._id));
  });

  it("deletion revokes an unexpired token", async () => {
    const hash = "x";
    const tmp = await User.create({
      name: "Temp TL", acronym: "TP", email: "tp@x.io", passwordHash: hash, role: "team_leader",
    });
    sessionHolder.session = jwtLikeSession(tmp._id, { pwv: 0 });
    invalidateAuthCache(String(tmp._id));
    expect(await requireUser()).not.toBeNull();
    await User.deleteOne({ _id: tmp._id });
    invalidateAuthCache(String(tmp._id));
    expect(await requireUser()).toBeNull();
  });

  it("password rotation invalidates tokens issued at the old password version", async () => {
    sessionHolder.session = jwtLikeSession(tl._id, { pwv: 0 });
    invalidateAuthCache(String(tl._id));
    expect(await requireUser()).not.toBeNull();
    // password reset/change bumps the version — the same token must now fail
    await User.updateOne({ _id: tl._id }, { $inc: { passwordVersion: 1 } });
    invalidateAuthCache(String(tl._id));
    expect(await requireUser()).toBeNull();
    // a fresh login token carries the new version and works again
    sessionHolder.session = jwtLikeSession(tl._id, { pwv: 1 });
    invalidateAuthCache(String(tl._id));
    expect(await requireUser()).not.toBeNull();
    // cleanup: restore baseline for other tests
    await User.updateOne({ _id: tl._id }, { $set: { passwordVersion: 0 } });
    invalidateAuthCache(String(tl._id));
  });

  it("mustChangePassword is read from the authoritative record, not the token", async () => {
    sessionHolder.session = jwtLikeSession(tl._id, { pwv: 0 });
    invalidateAuthCache(String(tl._id));
    expect((await requireUser())?.mustChangePassword).toBe(false);
    await User.updateOne({ _id: tl._id }, { $set: { mustChangePassword: true } });
    invalidateAuthCache(String(tl._id));
    // token claims nothing — DB says remediation is required
    expect((await requireUser())?.mustChangePassword).toBe(true);
    await User.updateOne({ _id: tl._id }, { $set: { mustChangePassword: false } });
    invalidateAuthCache(String(tl._id));
  });
});
