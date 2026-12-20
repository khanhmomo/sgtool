import { describe, it, expect, vi, afterEach } from "vitest";
import { resolveAuthRecord, invalidateAuthCache, authCacheSize } from "./auth-cache";

const activeDoc = { active: true, role: "admin", acronym: "AAA", mustChangePassword: false };

describe("auth-cache — JWT revocation layer", () => {
  afterEach(() => vi.useRealTimers());

  it("caches within TTL — at most one load per user per window", async () => {
    let loads = 0;
    const load = async () => { loads++; return { ...activeDoc }; };
    const id = "u" + Math.random();
    await resolveAuthRecord(id, load);
    await resolveAuthRecord(id, load);
    await resolveAuthRecord(id, load);
    expect(loads).toBe(1);
  });

  it("revocation: a record refreshed after deactivation is inactive", async () => {
    let active = true;
    const load = async () => ({ ...activeDoc, active });
    const id = "u" + Math.random();
    const first = await resolveAuthRecord(id, load);
    expect(first.active).toBe(true);
    // simulate deactivation + cache invalidation by the admin mutation route
    active = false;
    invalidateAuthCache(id);
    const second = await resolveAuthRecord(id, load);
    expect(second.active).toBe(false);
  });

  it("role changes are read from the database record, not the token", async () => {
    let role = "team_leader";
    const load = async () => ({ ...activeDoc, role });
    const id = "u" + Math.random();
    expect((await resolveAuthRecord(id, load)).role).toBe("team_leader");
    role = "admin";
    invalidateAuthCache(id);
    expect((await resolveAuthRecord(id, load)).role).toBe("admin");
  });

  it("deleted users are negatively cached — no repeated queries for stale tokens", async () => {
    let loads = 0;
    const load = async () => { loads++; return null; };
    const id = "u" + Math.random();
    const rec = await resolveAuthRecord(id, load);
    expect(rec.active).toBe(false);
    await resolveAuthRecord(id, load);
    await resolveAuthRecord(id, load);
    expect(loads).toBe(1);
  });

  it("concurrent resolutions share one in-flight load", async () => {
    let loads = 0;
    const load = async () => {
      loads++;
      await new Promise((r) => setTimeout(r, 20));
      return { ...activeDoc };
    };
    const id = "u" + Math.random();
    const results = await Promise.all([
      resolveAuthRecord(id, load),
      resolveAuthRecord(id, load),
      resolveAuthRecord(id, load),
      resolveAuthRecord(id, load),
      resolveAuthRecord(id, load),
    ]);
    expect(loads).toBe(1);
    expect(results.every((r) => r.active)).toBe(true);
  });

  it("DB failure serves an expired stale cache entry when one exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
    let fail = false;
    const load = async () => {
      if (fail) throw new Error("db down");
      return { ...activeDoc };
    };
    const id = "u" + Math.random();
    await resolveAuthRecord(id, load);
    vi.setSystemTime(new Date("2026-12-18T12:01:01Z"));
    fail = true;
    await expect(resolveAuthRecord(id, load)).resolves.toMatchObject({ active: true, role: "admin" });
  });

  it("DB failure with no cached entry propagates instead of failing open", async () => {
    const load = async () => { throw new Error("db down"); };
    await expect(resolveAuthRecord("u" + Math.random(), load)).rejects.toThrow("db down");
  });

  it("invalidateAuthCache() without id clears everything", async () => {
    const before = authCacheSize();
    expect(before).toBeGreaterThan(0);
    invalidateAuthCache();
    expect(authCacheSize()).toBe(0);
  });
});
