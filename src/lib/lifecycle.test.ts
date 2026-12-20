import { describe, it, expect } from "vitest";
import {
  evaluateLifecycle, scheduleWindow, readinessChecklist, zonedMidnightUtcMs,
  coordsFromMapLink, resolveEventTimezone,
} from "./lifecycle";

// ── fixtures ──
const TPE = { positions: [{ lat: 25.033, lng: 121.565 }] }; // Asia/Taipei
const CHI = { positions: [{ lat: 41.878, lng: -87.629 }] };  // America/Chicago

function ev(over: Record<string, unknown> = {}) {
  return {
    type: "Triathlon",
    date: "2026-06-20",
    endDate: "2026-06-20",
    ownerAcronym: "ABC",
    photographers: [{ acronym: "XY" }],
    tacticPublished: true,
    tacticDays: [{ date: "2026-06-20", rows: [{ photographer: "XY" }], published: true }],
    positions: [{ lat: 25.033, lng: 121.565 }],
    course: { legs: [{ points: [{ lat: 25, lng: 121 }] }] },
    status: "planning",
    ...over,
  } as Parameters<typeof evaluateLifecycle>[0];
}

const at = (iso: string) => new Date(iso);

describe("scheduleWindow boundaries", () => {
  it("start boundary is local midnight of the first day, not UTC midnight", () => {
    // Taipei is UTC+8 — local midnight of 06-20 is 06-19T16:00Z
    const w = scheduleWindow(ev());
    expect(w.tz).toBe("Asia/Taipei");
    expect(w.startUtcMs).toBe(Date.parse("2026-06-19T16:00:00Z"));
  });

  it("end boundary is local midnight AFTER the final day", () => {
    const w = scheduleWindow(ev({ endDate: "2026-06-22" }));
    // final day 06-22 → end boundary = 06-23T00:00 Taipei = 06-22T16:00Z
    expect(w.endUtcMs).toBe(Date.parse("2026-06-22T16:00:00Z"));
  });

  it("multi-day event remains 'during' overnight between days", () => {
    const e = ev({ endDate: "2026-06-22" });
    // 06-21 02:00 Taipei = 06-20T18:00Z — deep in the night between days
    const r = evaluateLifecycle(e, at("2026-06-20T18:00:00Z"));
    expect(r.targetStatus).toBe("live");
  });

  it("handles negative-offset timezones (Chicago) correctly", () => {
    const w = scheduleWindow(ev({ positions: CHI.positions }));
    expect(w.tz).toBe("America/Chicago");
    // Chicago June = UTC-5 → local midnight 06-20 = 06-20T05:00Z
    expect(w.startUtcMs).toBe(Date.parse("2026-06-20T05:00:00Z"));
  });

  it("handles DST correctly — Berlin winter vs summer midnight differs", () => {
    const summer = zonedMidnightUtcMs("2026-06-20", "Europe/Berlin"); // CEST = UTC+2
    const winter = zonedMidnightUtcMs("2026-01-20", "Europe/Berlin"); // CET  = UTC+1
    expect(summer).toBe(Date.parse("2026-06-19T22:00:00Z"));
    expect(winter).toBe(Date.parse("2026-01-19T23:00:00Z"));
  });

  it("DST spring-forward day still resolves a valid midnight", () => {
    // US DST starts 2026-03-08 — midnight exists, 02:00 doesn't; we only need midnight
    const ms = zonedMidnightUtcMs("2026-03-08", "America/Chicago");
    expect(ms).toBe(Date.parse("2026-03-08T06:00:00Z")); // CST still active at midnight
  });

  it("invalid schedule → no valid window", () => {
    expect(scheduleWindow(ev({ date: "" })).valid).toBe(false);
    expect(scheduleWindow(ev({ date: "not-a-date" })).valid).toBe(false);
  });
});

describe("lifecycle evaluation — the priority rules", () => {
  it("newly created future event with incomplete readiness → planning", () => {
    const r = evaluateLifecycle(ev({ photographers: [], tacticDays: [], tacticPublished: false }), at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("planning");
    expect(r.reason).toBe("readiness-incomplete");
  });

  it("future event with ALL blocking requirements met → ready", () => {
    const r = evaluateLifecycle(ev(), at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("ready");
    expect(r.reason).toBe("readiness-complete");
  });

  it("ready regresses to planning when a blocking requirement is lost", () => {
    const complete = evaluateLifecycle(ev(), at("2026-06-01T00:00:00Z"));
    expect(complete.targetStatus).toBe("ready");
    // team leader removed
    const noTl = evaluateLifecycle(ev({ ownerAcronym: "" }), at("2026-06-01T00:00:00Z"));
    expect(noTl.targetStatus).toBe("planning");
    // a position becomes unstaffed
    const unstaffed = evaluateLifecycle(ev({ tacticDays: [{ date: "2026-06-20", rows: [{ photographer: "" }], published: true }] }), at("2026-06-01T00:00:00Z"));
    expect(unstaffed.targetStatus).toBe("planning");
    // tactic unpublished
    const unpub = evaluateLifecycle(ev({ tacticPublished: false, tacticDays: [{ date: "2026-06-20", rows: [{ photographer: "XY" }], published: false }] }), at("2026-06-01T00:00:00Z"));
    expect(unpub.targetStatus).toBe("planning");
  });

  it("planning event becomes live at its start boundary regardless of readiness", () => {
    const incomplete = ev({ photographers: [], tacticDays: [], tacticPublished: false });
    const before = evaluateLifecycle(incomplete, at("2026-06-19T15:59:59Z")); // Taipei 06-19 23:59
    expect(before.targetStatus).toBe("planning");
    const after = evaluateLifecycle(incomplete, at("2026-06-19T16:00:01Z")); // Taipei 06-20 00:00
    expect(after.targetStatus).toBe("live");
    expect(after.reason).toBe("scheduled-start-reached");
    expect(after.explanation).toMatch(/incomplete readiness/);
  });

  it("ready event becomes live at its start boundary", () => {
    const r = evaluateLifecycle(ev(), at("2026-06-19T16:00:01Z"));
    expect(r.targetStatus).toBe("live");
  });

  it("live event does NOT regress when readiness breaks during the event", () => {
    // someone unpublishes the tactic mid-event — still live
    const r = evaluateLifecycle(ev({ tacticPublished: false, tacticDays: [] }), at("2026-06-20T05:00:00Z"));
    expect(r.targetStatus).toBe("live");
  });

  it("event becomes completed only after the FINAL day, not the first", () => {
    const multi = ev({ endDate: "2026-06-22" });
    // end of day 1 in Taipei: 06-20T16:00Z = 06-21 00:00 Taipei — still live
    expect(evaluateLifecycle(multi, at("2026-06-20T16:00:01Z")).targetStatus).toBe("live");
    // after final day: 06-22T16:00Z = 06-23 00:00 Taipei → completed
    const done = evaluateLifecycle(multi, at("2026-06-22T16:00:01Z"));
    expect(done.targetStatus).toBe("completed");
    expect(done.reason).toBe("scheduled-end-reached");
  });

  it("single-day event completes at end of its day", () => {
    expect(evaluateLifecycle(ev(), at("2026-06-20T16:00:01Z")).targetStatus).toBe("completed");
  });

  it("event spanning a month boundary evaluates correctly", () => {
    const cross = ev({ date: "2026-06-30", endDate: "2026-07-02" });
    expect(evaluateLifecycle(cross, at("2026-07-01T00:00:00Z")).targetStatus).toBe("live");
    expect(evaluateLifecycle(cross, at("2026-07-02T16:00:01Z")).targetStatus).toBe("completed");
  });
});

describe("timezone uncertainty — never guess", () => {
  const noCoords = { positions: [], course: null, venue: {} };

  it("event without coordinates is flagged near boundaries, not guessed", () => {
    const e = ev({ ...noCoords });
    const r = evaluateLifecycle(e, at("2026-06-19T20:00:00Z")); // within ±14h of UTC-midnight start
    expect(r.targetStatus).toBeNull();
    expect(r.flag).toBe("timezone-uncertain");
  });

  it("timezone-independent certainty still allows transitions without coords", () => {
    const e = ev({ ...noCoords });
    // 3 days before start — before in EVERY timezone
    expect(evaluateLifecycle(e, at("2026-06-15T00:00:00Z")).targetStatus).not.toBeNull();
    // 3 days after end — after in EVERY timezone
    const done = evaluateLifecycle(e, at("2026-06-24T00:00:00Z"));
    expect(done.targetStatus).toBe("completed");
    expect(done.flag).toBe("");
    // mid-event, far from boundaries — during in EVERY timezone
    expect(evaluateLifecycle(ev({ ...noCoords, endDate: "2026-06-25" }), at("2026-06-22T12:00:00Z")).targetStatus).toBe("live");
  });

  it("coords in a Google Maps link are a legitimate timezone source", () => {
    expect(coordsFromMapLink("https://www.google.com/maps/@25.033,121.565,17z")).toEqual({ lat: 25.033, lng: 121.565 });
    expect(coordsFromMapLink("https://maps.google.com/?q=25.033,121.565")).toEqual({ lat: 25.033, lng: 121.565 });
    // short links carry no coordinates — nothing is fabricated
    expect(coordsFromMapLink("https://maps.app.goo.gl/TDLXeYxTaLzy2uzd8")).toBeNull();
  });

  it("resolution cascade prefers positions over mapLink", () => {
    const r = resolveEventTimezone(ev({ venue: { mapLink: "https://maps.google.com/?q=1.0,2.0" } }));
    expect(r.source).toBe("positions");
    expect(r.tz).toBe("Asia/Taipei");
  });

  it("missing schedule → invalid, status preserved", () => {
    const r = evaluateLifecycle(ev({ date: "" }), at("2026-06-20T00:00:00Z"));
    expect(r.targetStatus).toBeNull();
    expect(r.flag).toBe("no-schedule");
  });
});

describe("readiness — applicability and honesty", () => {
  it("course/gpx are not applicable to HYROX indoor events and never block", () => {
    const hyrox = ev({
      type: "HYROX", course: null, positions: TPE.positions, tacticDays: [],
      hyrox: [{ date: "2026-06-20", published: true, tactic: { shifts: [[{ photographers: ["XY"] }]] } }],
    });
    const reqs = readinessChecklist(hyrox);
    expect(reqs.find((r) => r.key === "course")!.applicable).toBe(false);
    expect(reqs.find((r) => r.key === "gpx_positions")!.applicable).toBe(false);
    expect(evaluateLifecycle(hyrox, at("2026-06-01T00:00:00Z")).targetStatus).toBe("ready");
  });

  it("course/gpx are advisory for outdoor events — they never block ready", () => {
    const outdoor = ev({ course: null }); // no course file
    const r = evaluateLifecycle(outdoor, at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("ready");
    expect(r.readiness.advisoryUnmet.map((x) => x.key)).toContain("course");
  });

  it("missing team leader blocks readiness", () => {
    const r = evaluateLifecycle(ev({ ownerAcronym: "" }), at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("planning");
    expect(r.readiness.blockingUnmet.map((x) => x.key)).toContain("team_leader");
  });

  it("auto-generated acronym placeholders don't count as rostered photographers", () => {
    const r = readinessChecklist(ev({ photographers: [{ acronym: "AB", acronymAuto: true }] }));
    expect(r.find((x) => x.key === "roster")!.met).toBe(false);
  });

  it("hyrox phantom empty days don't count as staffing rows", () => {
    // one real day + one auto-generated empty shell
    const hyrox = ev({
      type: "HYROX", endDate: "2026-06-21", tacticDays: [],
      hyrox: [
        { date: "2026-06-20", published: true, tactic: { shifts: [[{ photographers: ["XY"] }]] } },
        { date: "2026-06-21", published: false, tactic: { shifts: [] } }, // phantom shell — ignored
      ],
    });
    const r = evaluateLifecycle(hyrox, at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("ready");
  });

  it("hyrox unpublished operational day blocks readiness", () => {
    const hyrox = ev({
      type: "HYROX", endDate: "2026-06-21", tacticDays: [],
      hyrox: [
        { date: "2026-06-20", published: true, tactic: { shifts: [[{ photographers: ["XY"] }]] } },
        { date: "2026-06-21", published: false, tactic: { shifts: [[{ photographers: ["AB"] }]] } }, // real, unpublished
      ],
    });
    const r = evaluateLifecycle(hyrox, at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("planning");
    expect(r.readiness.blockingUnmet.map((x) => x.key)).toContain("tactic_published");
  });

  it("fitness indoor uses its row/day tactic while remaining exempt from outdoor advisories", () => {
    const indoor = ev({
      type: "Fitness Indoor", course: null, positions: [], tacticPublished: false,
      tacticDays: [{ date: "2026-06-20", rows: [{ photographer: "XY" }], published: true }],
    });
    const reqs = readinessChecklist(indoor);
    expect(reqs.find((r) => r.key === "positions")!.met).toBe(true);
    expect(reqs.find((r) => r.key === "tactic_published")!.met).toBe(true);
    expect(reqs.find((r) => r.key === "course")!.applicable).toBe(false);
    expect(reqs.find((r) => r.key === "gpx_positions")!.applicable).toBe(false);
  });

  it("outdoor category rows count toward the same staffing requirement", () => {
    const r = readinessChecklist(ev({
      tacticDays: [{
        date: "2026-06-20",
        rows: [{ photographer: "XY" }],
        categories: [{ rows: [{ photographer: "" }] }],
        published: true,
      }],
    }));
    const positions = r.find((x) => x.key === "positions")!;
    expect(positions.met).toBe(false);
    expect(positions.detail).toBe("1 of 2 positions unstaffed");
  });

  it("legacy flat outdoor tactics count as real staffing rows without double-counting seeded days", () => {
    const legacy = readinessChecklist(ev({
      tacticDays: [],
      tactic: [{ photographer: "XY" }, { photographer: "" }],
    }));
    expect(legacy.find((x) => x.key === "positions")!.detail).toBe("1 of 2 positions unstaffed");

    const seeded = readinessChecklist(ev({
      tacticDays: [{ date: "2026-06-20", rows: [{ photographer: "XY" }], published: true }],
      tactic: [{ photographer: "" }, { photographer: "" }],
    }));
    expect(seeded.find((x) => x.key === "positions")!.detail).toBe("All 1 positions staffed");
  });

  it("a fully staffed legacy flat tactic can satisfy readiness when published", () => {
    const r = evaluateLifecycle(ev({
      tacticDays: [],
      tacticPublished: true,
      tactic: [{ photographer: "XY" }],
    }), at("2026-06-01T00:00:00Z"));
    expect(r.targetStatus).toBe("ready");
  });
});
