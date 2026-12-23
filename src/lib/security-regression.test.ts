import { describe, it, expect } from "vitest";
import { isShortMapLink } from "./coords";
import { localMidnightUtcMs, tzOffsetMs, addDaysYmd } from "./tz";
import { zonedMidnightUtcMs } from "./lifecycle";
import { rateLimit } from "./rate-limit";
import { serializePublicEvent } from "./serialize";

describe("isShortMapLink — exact-host matching (SSRF regression)", () => {
  it("accepts genuine Google short links", () => {
    expect(isShortMapLink("https://maps.app.goo.gl/abc123")).toBe(true);
    expect(isShortMapLink("https://goo.gl/maps/abc123")).toBe(true);
    expect(isShortMapLink("https://share.google/xyz")).toBe(true);
  });
  it("rejects attacker-controlled lookalike hosts", () => {
    expect(isShortMapLink("https://goo.gl.evil.com/maps/x")).toBe(false);
    expect(isShortMapLink("https://evil.com/goo.gl/maps/x")).toBe(false);
    expect(isShortMapLink("https://maps.app.goo.gl.evil.com/abc")).toBe(false);
    expect(isShortMapLink("https://evil.com/?q=maps.app.goo.gl")).toBe(false);
  });
  it("rejects non-http(s) and invalid input", () => {
    expect(isShortMapLink("javascript:alert(1)")).toBe(false);
    expect(isShortMapLink("not a url")).toBe(false);
    expect(isShortMapLink("")).toBe(false);
  });
});

describe("tz consolidation — lifecycle and shared tz agree", () => {
  it("zonedMidnightUtcMs delegates to the same convergent math", () => {
    // Berlin DST boundary: midnight on 2026-03-29 (spring forward day)
    const a = zonedMidnightUtcMs("2026-03-29", "Europe/Berlin");
    const b = localMidnightUtcMs("2026-03-29", "Europe/Berlin");
    expect(a).toBe(b);
  });
  it("convergent iteration lands on true civil midnight across DST", () => {
    // Taipei has no DST — midnight local = 16:00 UTC previous day
    expect(new Date(localMidnightUtcMs("2026-06-20", "Asia/Taipei")).toISOString()).toBe("2026-06-19T16:00:00.000Z");
    // Berlin in summer (UTC+2): midnight local = 22:00 UTC previous day
    expect(new Date(localMidnightUtcMs("2026-06-20", "Europe/Berlin")).toISOString()).toBe("2026-06-19T22:00:00.000Z");
    // Berlin in winter (UTC+1)
    expect(new Date(localMidnightUtcMs("2026-01-20", "Europe/Berlin")).toISOString()).toBe("2026-01-19T23:00:00.000Z");
  });
  it("tzOffsetMs matches reality at known instants", () => {
    const ms = Date.parse("2026-06-20T12:00:00Z");
    expect(tzOffsetMs("Asia/Taipei", ms)).toBe(8 * 3600000);
    expect(tzOffsetMs("Europe/Berlin", ms)).toBe(2 * 3600000);
    expect(tzOffsetMs("America/Chicago", ms)).toBe(-5 * 3600000);
  });
  it("addDaysYmd crosses month boundaries", () => {
    expect(addDaysYmd("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDaysYmd("2026-02-28", 1)).toBe("2026-03-01"); // 2026 not a leap year
  });
});

describe("rateLimit — fixed window behavior", () => {
  it("allows up to the limit then rejects", () => {
    const key = "test:" + Math.random();
    for (let i = 0; i < 3; i++) expect(rateLimit(key, 3, 60000)).toBe(true);
    expect(rateLimit(key, 3, 60000)).toBe(false);
    expect(rateLimit(key, 3, 60000)).toBe(false);
  });
  it("different keys are independent", () => {
    const k1 = "t1:" + Math.random();
    const k2 = "t2:" + Math.random();
    expect(rateLimit(k1, 1, 60000)).toBe(true);
    expect(rateLimit(k2, 1, 60000)).toBe(true);
    expect(rateLimit(k1, 1, 60000)).toBe(false);
  });
  it("expired windows reset", () => {
    const key = "t3:" + Math.random();
    expect(rateLimit(key, 1, -1)).toBe(true); // negative window = already expired
    expect(rateLimit(key, 1, -1)).toBe(true); // window expired → resets
  });
});


describe("serializePublicEvent — publication is enforced server-side", () => {
  it("omits unpublished outdoor/HYROX tactic content and TL-only pre-spots", () => {
    const dto = serializePublicEvent({
      _id: "64b64c000000000000000001",
      ownerId: "64b64c000000000000000002",
      ownerAcronym: "OWN",
      name: "Publication boundary fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-21",
      tacticPublished: false,
      tactic: [{ id: "legacy-unpublished-row", spot: "SP99", photographer: "ZZ" }],
      tacticDays: [
        { date: "2026-06-20", published: false, rows: [{ id: "outdoor-unpublished-row", spot: "SP01", photographer: "AA" }] },
        { date: "2026-06-21", published: true, rows: [{ id: "outdoor-published-row", spot: "SP02", photographer: "BB" }] },
      ],
      hyrox: [
        { date: "2026-06-20", published: false, jumpers: ["AA"], tactic: { shifts: [] } },
        {
          date: "2026-06-21",
          published: true,
          jumpers: ["AA"],
          tactic: {
            shifts: [],
            switchGroups: [{
              id: "swg-public-fixture",
              name: "Group 1 — Jumper AA",
              photographers: ["AA"],
              startJumper: "AA",
              releaseJumper: "AA",
              startStage: 0,
              endStage: 2,
              startAfterGroupIds: ["swg-internal-prerequisite"],
              jumperReleasedByGroupId: "swg-public-fixture",
              jumperReleasedAtStage: 2,
            }],
          },
        },
        { date: "2026-06-22", published: true, jumpers: ["AA"], tactic: { shifts: [] } },
      ],
      preSpots: [{ id: "internal-pre-spot", name: "Unpromoted KMZ candidate" }],
      photographers: [],
      positions: [],
    });
    expect(dto.tactic).toEqual([]);
    expect(dto.tacticDays.map((d) => d.date)).toEqual(["2026-06-21"]);
    expect(dto.hyrox.map((d) => d.date)).toEqual(["2026-06-21"]);
    expect(dto.preSpots).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(dto.hyrox[0], "jumpers")).toBe(false);
    const json = JSON.stringify(dto);
    expect(json).not.toContain("outdoor-unpublished-row");
    expect(json).not.toContain("legacy-unpublished-row");
    expect(json).not.toContain("internal-pre-spot");
    expect(json).not.toContain("startAfterGroupIds");
    expect(json).not.toContain("startStage");
    expect(json).not.toContain("endStage");
    expect(json).not.toContain("jumperReleasedByGroupId");
    expect(json).not.toContain("jumperReleasedAtStage");
    expect(json).not.toContain("swg-internal-prerequisite");
    expect(json).toContain("outdoor-published-row");
  });

  it("retains an explicitly published legacy flat tactic", () => {
    const dto = serializePublicEvent({
      _id: "64b64c000000000000000003",
      ownerId: "64b64c000000000000000002",
      date: "2026-06-20",
      tacticPublished: true,
      tactic: [{ id: "legacy-published-row", spot: "SP01", photographer: "AA" }],
      tacticDays: [],
      photographers: [],
      positions: [],
    });
    expect(JSON.stringify(dto.tactic)).toContain("legacy-published-row");
  });
});
