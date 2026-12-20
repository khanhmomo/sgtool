import { describe, expect, it } from "vitest";
import type { Position, TacticRow } from "@/types";
import {
  buildGpxAssignments,
  eligibleAssignments,
  matchGpxAssignment,
  resolveGpxDay,
} from "./gpx-matching";

const row = (id: string, spot: string, photographer = "", extra: Partial<TacticRow> = {}): TacticRow => ({
  id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra,
});
const pos = (id: string, name: string, lat: number, lng: number): Position => ({
  id, photographer: name, sport: "bike", section: "", distances: [], lat, lng,
  mapLink: "", notes: "", status: "confirmed",
});
const event = (over: Record<string, unknown> = {}) => ({
  date: "2026-06-20",
  endDate: "2026-06-21",
  positions: [
    pos("p-lang", "Đỉnh Lang Biang", 25.0000, 121.0000),
    pos("p-thien", "Đồi Thiên Phúc Đức", 25.0100, 121.0100),
    pos("p-finish", "Finish Line", 25.0200, 121.0200),
  ],
  tacticDays: [
    {
      date: "2026-06-20", published: true,
      rows: [
        row("r-lang", "Đỉnh Lang Biang", "AKT"),
        row("r-thien", "Đồi Thiên Phúc Đức", "AKT"),
        row("r-finish", "Finish Line", "AKT,BB"),
      ],
    },
    {
      date: "2026-06-21", published: true,
      rows: [row("r-day2", "Finish Line", "AKT")],
    },
  ],
  tacticPublished: false,
  tactic: [],
  ...over,
});
// 09:00 in Taipei on day 1.
const NOW = "2026-06-20T01:00:00Z";
const MATCH_CTX = { nowMs: Date.parse(NOW), timezone: "Asia/Taipei", currentEventDay: true };

describe("GPX assignment sequencing and day resolution", () => {
  it("derives per-photographer sequence from ordered arbitrary daily assignment names", () => {
    const ctx = buildGpxAssignments(event(), "AKT", NOW);
    expect(ctx.day.ok).toBe(true);
    expect(ctx.day.day).toBe("2026-06-20");
    expect(ctx.assignments.map((a) => [a.sequence, a.spot])).toEqual([
      [1, "Đỉnh Lang Biang"],
      [2, "Đồi Thiên Phúc Đức"],
      [3, "Finish Line"],
    ]);
  });

  it("gives another photographer an independent sequence at the same physical position", () => {
    const akt = buildGpxAssignments(event(), "AKT", NOW).assignments.find((a) => a.spot === "Finish Line");
    const bb = buildGpxAssignments(event(), "BB", NOW).assignments.find((a) => a.spot === "Finish Line");
    expect(akt?.sequence).toBe(3);
    expect(bb?.sequence).toBe(1);
  });

  it("resets the individual sequence on each event day and excludes unpublished days", () => {
    const nowDay2 = "2026-06-21T01:00:00Z";
    const day2 = buildGpxAssignments(event(), "AKT", nowDay2);
    expect(day2.day.day).toBe("2026-06-21");
    expect(day2.assignments.map((a) => [a.sequence, a.spot])).toEqual([[1, "Finish Line"]]);

    const unpublished = event({
      tacticDays: [
        { date: "2026-06-20", published: false, rows: [row("r-draft", "Finish Line", "AKT")] },
        { date: "2026-06-21", published: true, rows: [row("r-pub", "Đỉnh Lang Biang", "AKT")] },
      ],
    });
    // Before the event, the nearest published boundary day is used; during day
    // one an unpublished current day is not silently replaced.
    expect(buildGpxAssignments(unpublished, "AKT", "2026-06-19T01:00:00Z").day.day).toBe("2026-06-21");
    expect(buildGpxAssignments(unpublished, "AKT", NOW).assignments).toEqual([]);
  });

  it("uses main-table row order followed by category order as the existing canonical display order", () => {
    const categorized = event({
      endDate: "2026-06-20",
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [row("r-main", "Finish Line", "AKT")],
        categories: [{ id: "c1", name: "Kids", rows: [row("r-cat", "Đỉnh Lang Biang", "AKT")] }],
      }],
    });
    const got = buildGpxAssignments(categorized, "AKT", NOW).assignments;
    expect(got.map((a) => [a.sequence, a.category, a.spot])).toEqual([
      [1, "Race", "Finish Line"],
      [2, "Kids", "Đỉnh Lang Biang"],
    ]);
  });

  it("requires a reliable event-zone day for multi-day events", () => {
    const noCoords = event({ positions: [], venue: {}, course: null });
    expect(resolveGpxDay(noCoords, NOW).ok).toBe(false);
    expect(resolveGpxDay(noCoords, NOW).reason).toBe("timezone-unreliable");
  });
});

describe("GPX automatic position matching", () => {
  it("selects the nearest eligible assigned position rather than a closer unassigned position", () => {
    const withDecoy = event({
      positions: [
        ...event().positions as Position[],
        pos("p-decoy", "Unassigned Nearby", 25.00001, 121.00001),
      ],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(withDecoy, "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25.00002, lng: 121.00002, accuracy: 4 }, MATCH_CTX);
    expect(result.status).toBe("matched");
    if (result.status === "matched") {
      expect(result.assignment.spot).toBe("Đỉnh Lang Biang");
      expect(result.assignment.sequence).toBe(1);
    }
  });

  it("never claims an automatic match when any eligible assignment lacks authoritative coordinates", () => {
    const missing = event({
      positions: [
        pos("p-lang", "Đỉnh Lang Biang", 25, 121),
        pos("p-thien", "Đồi Thiên Phúc Đức", null as unknown as number, null as unknown as number),
        pos("p-finish", "Finish Line", 25.02, 121.02),
      ],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(missing, "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121, accuracy: 4 }, MATCH_CTX);
    expect(result.status).toBe("missing-coordinates");
  });

  it("rejects insufficient reported GPS accuracy instead of guessing", () => {
    const assignments = eligibleAssignments(buildGpxAssignments(event(), "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121, accuracy: 51 }, MATCH_CTX);
    expect(result.status).toBe("insufficient-accuracy");
  });

  it("returns ambiguity when nearby assigned positions cannot be reliably separated", () => {
    const close = event({
      endDate: "2026-06-20",
      positions: [
        pos("p-a", "Near A", 25.000000, 121.000000),
        pos("p-b", "Near B", 25.000001, 121.000080), // about 8m away
      ],
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [row("r-a", "Near A", "AKT"), row("r-b", "Near B", "AKT")],
      }],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(close, "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121.00004, accuracy: 5 }, MATCH_CTX);
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") expect(result.candidates).toHaveLength(2);
  });

  it("does not claim a clear match when reported accuracy exceeds useful candidate separation", () => {
    const close = event({
      endDate: "2026-06-20",
      positions: [pos("p-a", "Near Waterfall", 25, 121), pos("p-b", "Near Bridge", 25, 121.0002)],
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [row("r-near-a", "Near Waterfall", "AKT"), row("r-near-b", "Near Bridge", "AKT")],
      }],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(close, "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121, accuracy: 20 }, MATCH_CTX);
    expect(result.status).toBe("ambiguous");
  });

  it("uses schedule windows to distinguish repeat visits to the same physical position", () => {
    const repeat = event({
      endDate: "2026-06-20",
      positions: [pos("p-repeat", "Repeated Bridge", 25, 121)],
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [
          row("r-morning", "Repeated Bridge", "AKT", { arrival: "08:00", finish: "10:00" }),
          row("r-other", "Repeated Bridge", "AKT", { arrival: "14:00", finish: "16:00" }),
        ],
      }],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(repeat, "AKT", NOW).assignments, "camera");
    expect(assignments.map((a) => a.sequence)).toEqual([1, 2]);
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121, accuracy: 4 }, MATCH_CTX);
    expect(result.status).toBe("matched");
    if (result.status === "matched") {
      expect(result.assignment.rowId).toBe("r-morning");
      expect(result.scheduleDisambiguated).toBe(true);
    }
  });

  it("keeps repeat visits ambiguous when schedule context is absent or overlapping", () => {
    const repeat = event({
      endDate: "2026-06-20",
      positions: [pos("p-repeat", "Repeated Bridge", 25, 121)],
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [
          row("r-one", "Repeated Bridge", "AKT"),
          row("r-two", "Repeated Bridge", "AKT"),
        ],
      }],
    });
    const assignments = eligibleAssignments(buildGpxAssignments(repeat, "AKT", NOW).assignments, "camera");
    const result = matchGpxAssignment(assignments, { lat: 25, lng: 121, accuracy: 4 }, MATCH_CTX);
    expect(result.status).toBe("ambiguous");
  });

  it("keeps hand-camera reports primary-only while explicit LS crew remain LS-eligible", () => {
    const lsOnly = event({
      endDate: "2026-06-20",
      tacticDays: [{
        date: "2026-06-20", published: true,
        rows: [row("r-ls", "Finish Line", "BB", { ls: "AKT" })],
      }],
    });
    const all = buildGpxAssignments(lsOnly, "AKT", NOW).assignments;
    expect(all).toHaveLength(1);
    expect(eligibleAssignments(all, "camera")).toEqual([]);
    expect(eligibleAssignments(all, "ls")).toHaveLength(1);
  });
});
