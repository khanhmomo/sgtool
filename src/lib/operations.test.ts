import { describe, expect, it } from "vitest";
import {
  buildOperationsSnapshot,
  clockMinutes,
  operationsAddDays,
  operationsEventDays,
  scheduleAppliesToDay,
  validateOperationsNoteInput,
  type OperationsEventInput,
  type OperationsNote,
} from "./operations";
import type { Photographer, Position, TacticRow } from "@/types";

const NOW = "2026-06-20T02:30:00Z"; // 10:30 in Asia/Taipei

function photographer(acronym: string, id = acronym.toLowerCase(), extra: Partial<Photographer> = {}): Photographer {
  return { id, acronym, name: `Name ${acronym}`, phone: "", email: "", role: "Photographer", vehicle: "", notes: "", ...extra };
}

function row(id: string, spot: string, photographer = "", extra: Partial<TacticRow> = {}): TacticRow {
  return { id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra };
}

function position(id: string, name: string): Position {
  return {
    id,
    photographer: name,
    sport: "other",
    section: "",
    distances: [],
    lat: 25.033,
    lng: 121.565,
    mapLink: "",
    notes: "",
    status: "confirmed",
  };
}

function log(id: string, spot: string, acronym: string, sentAt: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    spot,
    acronym,
    photographerName: `Name ${acronym}`,
    type: "camera" as const,
    lsIndex: null,
    seq: 1,
    label: `${acronym}1 - ${spot} (#1)`,
    lat: 25.033,
    lng: 121.565,
    accuracy: 12,
    sentAt,
    ...extra,
  };
}

function outdoor(over: Partial<OperationsEventInput> = {}): OperationsEventInput {
  return {
    type: "Triathlon",
    date: "2026-06-20",
    endDate: "2026-06-21",
    status: "live",
    photographers: [photographer("AA", "p-aa"), photographer("BB", "p-bb")],
    positions: [position("pos-swim", "Swim"), position("pos-bike", "Bike")],
    tacticDays: [
      {
        date: "2026-06-20",
        rows: [
          row("r-swim", "Swim", "AA", { arrival: "08:00", finish: "11:00" }),
          row("r-bike", "Bike", ""),
        ],
        categories: [{ id: "cat-kids", name: "Kids", rows: [row("r-kids", "Kids Finish", "ZZ")] }],
      },
      { date: "2026-06-21", rows: [row("r-run", "Run", "BB", { arrival: "07:00", finish: "10:00" })] },
    ],
    schedule: [
      { id: "s-brief", day: "day 1", time: "08:45", title: "Crew briefing", detail: "Venue entrance" },
      { id: "s-next", day: "day 1", time: "11:15", title: "Move to bike course", detail: "" },
      { id: "s-untimed", day: "day 1", time: "not a time", title: "Untimed task", detail: "" },
      { id: "s-day2", day: "day 2", time: "08:00", title: "Day-two briefing", detail: "" },
      { id: "s-ambiguous", day: "Race day", time: "09:00", title: "Ambiguous label", detail: "" },
    ],
    venue: { mapLink: "" },
    course: { legs: [{ points: [{ lat: 25.033, lng: 121.565 }] }] },
    ...over,
  };
}

function note(over: Partial<OperationsNote>): OperationsNote {
  return {
    id: over.id || "n1",
    day: over.day || "2026-06-20",
    kind: over.kind || "note",
    text: over.text || "note",
    targetType: over.targetType || "none",
    targetId: over.targetId || "",
    targetLabel: over.targetLabel || "",
    authorId: over.authorId || "u1",
    authorAcronym: over.authorAcronym || "TL",
    createdAt: over.createdAt || "2026-06-20T02:00:00Z",
    status: over.status || "open",
    resolvedBy: over.resolvedBy || "",
    resolvedByAcronym: over.resolvedByAcronym || "",
    resolvedAt: over.resolvedAt ?? null,
  };
}

describe("schedule day allocation and literal clocks", () => {
  const days = ["2026-10-18", "2026-10-19"];

  it("allocates only explicit supported day labels", () => {
    expect(scheduleAppliesToDay("2026-10-18", "2026-10-18", days)).toBe(true);
    expect(scheduleAppliesToDay("day 1", "2026-10-18", days)).toBe(true);
    expect(scheduleAppliesToDay("Day 2", "2026-10-19", days)).toBe(true);
    expect(scheduleAppliesToDay("Oct 18", "2026-10-18", days)).toBe(true);
    expect(scheduleAppliesToDay("18 October 2026", "2026-10-18", days)).toBe(true);
  });

  it("never guesses ambiguous or unsupported labels", () => {
    expect(scheduleAppliesToDay("Race day", "2026-10-18", days)).toBe(false);
    expect(scheduleAppliesToDay("setup", "2026-10-18", days)).toBe(false);
    expect(scheduleAppliesToDay("morning", "2026-10-18", days)).toBe(false);
    expect(scheduleAppliesToDay("Oct 18 2025", "2026-10-18", days)).toBe(false);
  });

  it("allows race day only for a single-day event", () => {
    expect(scheduleAppliesToDay("Race day", "2026-10-18", ["2026-10-18"])).toBe(true);
  });

  it("parses 24-hour and AM/PM clocks without date conversion", () => {
    expect(clockMinutes("7:05")).toBe(425);
    expect(clockMinutes("7:05 AM")).toBe(425);
    expect(clockMinutes("7:05 PM")).toBe(1145);
    expect(clockMinutes("12:00 AM")).toBe(0);
    expect(clockMinutes("24:00")).toBeNull();
    expect(clockMinutes("")).toBeNull();
  });
});

describe("multi-day live outdoor operations snapshot", () => {
  it("derives event-local context, coverage, evidence and truthful actions conservatively", () => {
    const event = outdoor({
      locationLogs: [
        log("g1", "Swim", "AA", "2026-06-20T01:15:00Z"),
        log("g2", "Swim", "AA", "2026-06-20T01:20:00Z", { type: "ls", lsIndex: 1, label: "AA1LS1 - Swim (#1)" }),
      ],
    });
    const snap = buildOperationsSnapshot(event, [
      { photographerId: "p-aa", acronym: "AA", createdAt: "2026-06-20T00:30:00Z", review: { status: "accepted" } },
      { photographerId: "p-bb", acronym: "BB", createdAt: "2026-06-20T00:40:00Z", review: { status: "pending" } },
    ], [
      note({ id: "n-conf", kind: "confirmation", text: "Briefing completed", targetType: "schedule", targetId: "s-brief", targetLabel: "Crew briefing" }),
      note({ id: "n-issue", kind: "issue", text: "Radio battery low", targetType: "position", targetId: "r-swim", targetLabel: "Swim" }),
    ], "2026-06-20", NOW);

    expect(snap.selectedDay).toBe("2026-06-20");
    expect(snap.actualDay).toBe("2026-06-20");
    expect(snap.selectedDayIndex).toBe(0);
    expect(snap.totalDays).toBe(2);
    expect(snap.selectedRelation).toBe("today");
    expect(snap.timezone.tz).toBe("Asia/Taipei");
    expect(snap.timezone.localDate).toBe("2026-06-20");
    expect(snap.timezone.localTime).toBe("10:30");
    expect(snap.timezone.offsetLabel).toBe("UTC+8");
    expect(snap.timezone.reliable).toBe(true);

    expect(snap.coverage).toMatchObject({ plannedRows: 3, assignedRows: 2, unassignedRows: 1, unknownRosterAssignments: 1 });
    expect(snap.camera).toMatchObject({ eligibleRoster: 2, accepted: 1, pending: 1, denied: 0, notSubmitted: 0 });
    expect(snap.gpx).toMatchObject({ expectedHandReports: 1, observedExpectedHandReports: 1, lsReports: 1, unattributedByTimezone: 0 });

    const swim = snap.positions.find((p) => p.rowId === "r-swim")!;
    expect(swim.handReports).toHaveLength(1);
    expect(swim.handReports[0]).toMatchObject({ acronym: "AA", accuracy: 12, lat: 25.033, lng: 121.565, distanceToPlannedM: 0, sentAtEventTime: "09:15", sentAtEventLabel: "09:15 event local", freshness: "recent", matchesAssignment: true });
    expect(swim.lsReports).toHaveLength(1);
    expect(swim.positionId).toBe("pos-swim");
    expect(swim.hasCoordinates).toBe(true);

    const briefing = snap.schedule.entries.find((s) => s.id === "s-brief")!;
    expect(briefing.temporal).toBe("earlier");
    expect(briefing.manuallyConfirmed).toBe(true);
    expect(briefing.confirmationText).toBe("Briefing completed");
    expect(snap.schedule.entries.find((s) => s.id === "s-next")!.temporal).toBe("next");
    expect(snap.schedule.entries.find((s) => s.id === "s-untimed")!.temporal).toBe("unknown");
    expect(snap.schedule.entries.some((s) => s.id === "s-day2")).toBe(false);
    expect(snap.schedule.unallocatedCount).toBe(1); // only the ambiguous race-day label is never guessed
    expect(snap.schedule.hasIncompleteTiming).toBe(true);

    const kinds = snap.actions.map((a) => `${a.kind}:${a.id}`);
    expect(kinds).toContain("assignment:unassigned:r-bike");
    expect(kinds).toContain("assignment:unknown-roster:r-kids:ZZ");
    expect(kinds).toContain("camera:camera-pending:p-bb");
    expect(snap.actions.find((a) => a.id === "camera-pending:p-bb")!.detail).toContain("Submitted 08:40 event local");
    expect(kinds).toContain("manual-issue:manual-issue:n-issue");
    expect(kinds.some((x) => x.includes("gpx-missing:r-swim:AA"))).toBe(false);
    expect(snap.actions[0].severity).toBe("critical");
    expect(snap.actions.find((a) => a.id === "unassigned:r-bike")).toMatchObject({ tab: "tactic", focus: "r-bike", severity: "critical" });
  });


  it("uses the authoritative assignment day, not the pre-day submission timestamp", () => {
    const runPos = position("pos-run", "Run");
    const stored = outdoor({
      positions: [position("pos-swim", "Swim"), position("pos-bike", "Bike"), runPos],
      locationLogs: [
        log("g-pre-stored", "Run", "BB", "2026-06-20T10:00:00Z", {
          day: "2026-06-21",
          tacticRowId: "r-run",
          positionId: "pos-run",
          positionSeq: 1,
          label: "BB1 - Run (#1)",
        }),
      ],
    });
    const day2 = buildOperationsSnapshot(stored, [], [], "2026-06-21", NOW);
    const run = day2.positions.find((p) => p.rowId === "r-run")!;
    expect(run.handReports).toHaveLength(1);
    expect(run.handReports[0]).toMatchObject({ id: "g-pre-stored", assignmentDay: "2026-06-21", assignmentDaySource: "stored" });
    expect(day2.gpx.observedExpectedHandReports).toBe(1);

    const legacy = outdoor({
      positions: [position("pos-swim", "Swim"), position("pos-bike", "Bike"), runPos],
      locationLogs: [log("g-pre-legacy", "Run", "BB", "2026-06-20T10:05:00Z")],
    });
    const legacyDay2 = buildOperationsSnapshot(legacy, [], [], "2026-06-21", NOW);
    const legacyRun = legacyDay2.positions.find((p) => p.rowId === "r-run")!;
    expect(legacyRun.handReports).toHaveLength(1);
    expect(legacyRun.handReports[0]).toMatchObject({ id: "g-pre-legacy", assignmentDay: "2026-06-21", assignmentDaySource: "inferred" });
    expect(legacyDay2.gpx.observedExpectedHandReports).toBe(1);
    // Read-side inference must not rewrite the historical record itself.
    expect((legacy.locationLogs || [])[0].day).toBeUndefined();
  });

  it("uses stable assignment rows for repeated visits to the same physical position", () => {
    const repeated = outdoor({
      tacticDays: [{
        date: "2026-06-20",
        rows: [
          row("r-visit-1", "Swim", "AA"),
          row("r-visit-2", "Swim", "AA"),
        ],
      }],
      locationLogs: [
        log("g-visit-2", "Swim", "AA", "2026-06-20T01:15:00Z", {
          day: "2026-06-20",
          tacticRowId: "r-visit-2",
          positionId: "pos-swim",
          positionSeq: 2,
          label: "AA2 - Swim (#1)",
        }),
      ],
    });
    const snap = buildOperationsSnapshot(repeated, [], [], "2026-06-20", NOW);
    expect(snap.positions.find((p) => p.rowId === "r-visit-1")!.handReports).toHaveLength(0);
    expect(snap.positions.find((p) => p.rowId === "r-visit-2")!.handReports).toHaveLength(1);
    expect(snap.positions.find((p) => p.rowId === "r-visit-2")!.handReports[0].label).toBe("AA2 - Swim (#1)");
  });

  it("attributes legacy LS reports through the assigned LS crew as well as the primary photographer", () => {
    const withLs = outdoor({
      tacticDays: [
        { date: "2026-06-20", rows: [row("r-swim", "Swim", "AA", { ls: "BB" })] },
        { date: "2026-06-21", rows: [row("r-run", "Run", "BB")] },
      ],
      locationLogs: [
        log("g-ls-pre", "Swim", "BB", "2026-06-19T10:00:00Z", { type: "ls", lsIndex: 2, label: "BB1LS2 - Swim (#1)" }),
      ],
    });
    const snap = buildOperationsSnapshot(withLs, [], [], "2026-06-20", NOW);
    const swim = snap.positions.find((p) => p.rowId === "r-swim")!;
    expect(swim.lsReports).toHaveLength(1);
    expect(swim.lsReports[0]).toMatchObject({ id: "g-ls-pre", lsIndex: 2, assignmentDay: "2026-06-20", assignmentDaySource: "inferred" });
  });

  it("uses the latest server-timestamped fix and preserves reports whose assignment later changed", () => {
    const event = outdoor({
      locationLogs: [
        // Deliberately out of array order: newer evidence must win by timestamp,
        // not by append position in a legacy/fixture array.
        log("g-new", "Swim", "AA", "2026-06-20T01:50:00Z", { seq: 2, accuracy: 8, label: "AA1 - Swim (#2)" }),
        log("g-old", "Swim", "AA", "2026-06-20T01:10:00Z", { seq: 1, accuracy: 30, label: "AA1 - Swim (#1)" }),
        log("g-prior-assignee", "Bike", "BB", "2026-06-20T01:40:00Z"),
      ],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    const swim = snap.positions.find((p) => p.rowId === "r-swim")!;
    expect(swim.handReports).toHaveLength(1);
    expect(swim.handReports[0]).toMatchObject({ id: "g-new", seq: 2, accuracy: 8, matchesAssignment: true });
    const bike = snap.positions.find((p) => p.rowId === "r-bike")!;
    expect(bike.handReports).toHaveLength(1);
    expect(bike.handReports[0]).toMatchObject({ acronym: "BB", matchesAssignment: false });
    // The mismatched historical fix does not satisfy the currently unassigned row.
    expect(snap.gpx.observedExpectedHandReports).toBe(1);
  });

  it("keeps unknown accuracy, missing planned coordinates and invalid submitted coordinates explicitly unavailable", () => {
    const missingPlanned = position("pos-swim", "Swim");
    missingPlanned.lat = null;
    missingPlanned.lng = null;
    const event = outdoor({
      positions: [missingPlanned],
      locationLogs: [
        log("g-unknown-accuracy", "Swim", "AA", "2026-06-20T01:15:00Z", { accuracy: NaN }),
        log("g-bad-coordinate", "Swim", "AA", "2026-06-20T01:16:00Z", { lat: NaN, seq: 2, label: "AA1 - Swim (#2)" }),
      ],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    const swim = snap.positions.find((p) => p.rowId === "r-swim")!;
    expect(swim.handReports).toHaveLength(1);
    // The invalid-coordinate retransmission is the latest logical report, so it
    // is visible but must never become a fabricated distance or map coordinate.
    expect(swim.handReports[0]).toMatchObject({ id: "g-bad-coordinate", accuracy: 12 });
    expect(swim.handReports[0].accuracy).toBe(12); // fixture default remains a confirmed number
    expect(swim.handReports[0].lat).toBeNaN();
    expect(swim.handReports[0].distanceToPlannedM).toBeNull();

    const displaced = outdoor({
      locationLogs: [log("g-displaced", "Swim", "AA", "2026-06-20T01:15:00Z", { lat: 25.034 })],
    });
    const displacedSnap = buildOperationsSnapshot(displaced, [], [], "2026-06-20", NOW);
    // One thousandth of a degree of latitude is approximately 111.195 m on the
    // WGS84 spherical haversine model used by the existing course analysis.
    expect(displacedSnap.positions.find((p) => p.rowId === "r-swim")!.handReports[0].distanceToPlannedM).toBeCloseTo(111.1949, 3);

    const accuracyOnly = outdoor({
      locationLogs: [log("g-unknown-accuracy", "Swim", "AA", "2026-06-20T01:15:00Z", { accuracy: NaN })],
    });
    const accurateSnap = buildOperationsSnapshot(accuracyOnly, [], [], "2026-06-20", NOW);
    expect(accurateSnap.positions.find((p) => p.rowId === "r-swim")!.handReports[0].accuracy).toBeNull();
    expect(accurateSnap.positions.find((p) => p.rowId === "r-swim")!.handReports[0].distanceToPlannedM).toBe(0);
  });

  it("day selection separates historical, current and upcoming evidence", () => {
    const event = outdoor({ locationLogs: [] });
    const future = buildOperationsSnapshot(event, [], [], "2026-06-21", NOW);
    expect(future.selectedRelation).toBe("future");
    expect(future.positions.map((p) => p.rowId)).toEqual(["r-run"]);
    expect(future.actions.some((a) => a.kind === "gpx")).toBe(false);

    const laterNow = "2026-06-21T02:30:00Z";
    const past = buildOperationsSnapshot(event, [], [], "2026-06-20", laterNow);
    expect(past.actualDay).toBe("2026-06-21");
    expect(past.selectedRelation).toBe("past");
    expect(past.actions.some((a) => a.id === "gpx-missing:r-swim:AA")).toBe(true);
    expect(past.actions.find((a) => a.id === "gpx-missing:r-swim:AA")!.severity).toBe("advisory");
  });

  it("does not accuse a photographer before a configured expected time on the actual day", () => {
    const event = outdoor({ locationLogs: [] });
    const early = buildOperationsSnapshot(event, [], [], "2026-06-20", "2026-06-19T23:30:00Z"); // 07:30 Taipei, before 08:00 arrival
    expect(early.actions.some((a) => a.id === "gpx-missing:r-swim:AA")).toBe(false);
    const afterFinish = buildOperationsSnapshot(event, [], [], "2026-06-20", "2026-06-20T03:30:00Z"); // 11:30 Taipei, after 11:00 finish
    const missing = afterFinish.actions.find((a) => a.id === "gpx-missing:r-swim:AA");
    expect(missing).toBeTruthy();
    expect(missing!.severity).toBe("critical");
  });
});


describe("lifecycle states and timezone boundaries", () => {
  it("preserves the authoritative lifecycle status while choosing truthful default days", () => {
    for (const status of ["planning", "ready"] as const) {
      const before = buildOperationsSnapshot(outdoor({ status }), [], [], "", "2026-06-01T00:00:00Z");
      expect(before.status).toBe(status);
      expect(before.selectedDay).toBe("2026-06-20");
      expect(before.selectedRelation).toBe("future");
    }

    const live = buildOperationsSnapshot(outdoor({ status: "live" }), [], [], "", NOW);
    expect(live.status).toBe("live");
    expect(live.selectedDay).toBe("2026-06-20");
    expect(live.selectedRelation).toBe("today");

    const completed = buildOperationsSnapshot(outdoor({ status: "completed" }), [], [], "", "2026-06-22T17:00:00Z");
    expect(completed.status).toBe("completed");
    expect(completed.selectedDay).toBe("2026-06-21");
    expect(completed.actualDay).toBe("");
    expect(completed.selectedRelation).toBe("past");
  });

  it("uses the event zone civil date across a negative-offset UTC boundary", () => {
    const event = outdoor({
      positions: [{ ...position("pos-chicago", "Swim"), lat: 41.878, lng: -87.629 }],
      course: null,
    });
    const lateUtcStillEventDay = buildOperationsSnapshot(event, [], [], "", "2026-06-21T04:30:00Z");
    expect(lateUtcStillEventDay.timezone.tz).toBe("America/Chicago");
    expect(lateUtcStillEventDay.timezone.localDate).toBe("2026-06-20");
    expect(lateUtcStillEventDay.actualDay).toBe("2026-06-20");
    expect(lateUtcStillEventDay.selectedDay).toBe("2026-06-20");

    const nextLocalDay = buildOperationsSnapshot(event, [], [], "", "2026-06-21T05:30:00Z");
    expect(nextLocalDay.timezone.localDate).toBe("2026-06-21");
    expect(nextLocalDay.actualDay).toBe("2026-06-21");
    expect(nextLocalDay.selectedDay).toBe("2026-06-21");
  });

  it("ages one-shot evidence transparently instead of treating stale data as current", () => {
    const event = outdoor({
      locationLogs: [
        log("g-stale", "Swim", "AA", "2026-06-19T20:00:00Z", { accuracy: 150 }),
        log("g-no-acc", "Bike", "BB", "2026-06-20T01:00:00Z", { accuracy: undefined as unknown as number }),
      ],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    const report = snap.positions.find((p) => p.rowId === "r-swim")!.handReports[0];
    expect(report.freshness).toBe("older");
    expect(report.ageMinutes).toBeGreaterThan(300);
    expect(report.accuracy).toBe(150);
    expect(snap.positions.find((p) => p.rowId === "r-bike")!.handReports[0].accuracy).toBeNull();
  });

  it("denied camera review is a critical operational action", () => {
    const snap = buildOperationsSnapshot(outdoor(), [
      { photographerId: "p-aa", acronym: "AA", createdAt: "2026-06-20T00:30:00Z", review: { status: "denied" } },
    ], [], "2026-06-20", NOW);
    expect(snap.camera.denied).toBe(1);
    expect(snap.actions.find((a) => a.id === "camera-denied:p-aa")!.severity).toBe("critical");
  });
});

describe("legacy, empty and uncertain fixtures", () => {
  it("materializes a legacy flat tactic only on the first event day", () => {
    const event = outdoor({
      tacticDays: [],
      tactic: [row("legacy-row", "Legacy Bridge", "AA")],
      locationLogs: [],
    });
    const first = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    const second = buildOperationsSnapshot(event, [], [], "2026-06-21", NOW);
    expect(first.positions.map((p) => p.rowId)).toEqual(["legacy-row"]);
    expect(second.positions).toEqual([]);
    expect(second.coverage.plannedRows).toBe(0);
  });

  it("unknown timezone does not fabricate current-day or GPX attribution", () => {
    const event = outdoor({
      positions: [],
      course: null,
      venue: { mapLink: "" },
      locationLogs: [log("g-tz", "Swim", "AA", "2026-06-20T01:15:00Z")],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    expect(snap.timezone.reliable).toBe(false);
    expect(snap.timezone.uncertain).toBe(true);
    expect(snap.actualDay).toBe("");
    expect(snap.selectedRelation).toBe("unknown");
    expect(snap.gpx.unattributedByTimezone).toBe(1);
    expect(snap.positions.find((p) => p.rowId === "r-swim")!.handReports).toEqual([]);
    expect(snap.actions.some((a) => a.kind === "gpx")).toBe(false);
  });

  it("manual camera confirmation is distinct from a system submission", () => {
    const event = outdoor({
      cameraCheck: { "2026-06-20": { "p-aa": { checked: true } } },
      locationLogs: [],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    expect(snap.camera.accepted).toBe(0);
    expect(snap.camera.notSubmitted).toBe(2);
    expect(snap.camera.manuallyConfirmed).toBe(1);
    expect(snap.actions.some((a) => a.id === "camera-missing:p-aa")).toBe(false);
    expect(snap.actions.some((a) => a.id === "camera-missing:p-bb")).toBe(true);
  });

  it("applies operational checklist groups conservatively without duplicating all custom tasks", () => {
    const event = outdoor({
      checklist: [
        { id: "cg-race", title: "Race day operations", items: [{ id: "ci-1", text: "Confirm radios", done: false }, { id: "ci-2", text: "Done item", done: true }] },
        { id: "cg-travel", title: "Travel packing", items: [{ id: "ci-3", text: "Pack chargers", done: false }] },
      ],
    });
    const snap = buildOperationsSnapshot(event, [], [], "2026-06-20", NOW);
    expect(snap.actions.some((a) => a.id === "checklist:ci-1")).toBe(true);
    expect(snap.actions.some((a) => a.id === "checklist:ci-2")).toBe(false);
    expect(snap.actions.some((a) => a.id === "checklist:ci-3")).toBe(false);
  });
});

describe("note validation and calendar helpers", () => {
  it("validates, normalizes and bounds note input", () => {
    const result = validateOperationsNoteInput({
      day: "2026-06-20",
      kind: "issue",
      text: "  Radio   battery\nlow  ",
      targetType: "position",
      targetId: "r-swim",
      targetLabel: "Swim",
      mutationId: "retry-123456",
    });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.value.text).toBe("Radio battery low");
      expect(result.value.targetType).toBe("position");
      expect(result.value.mutationId).toBe("retry-123456");
    }
    expect(validateOperationsNoteInput({ day: "2026-06-20", kind: "note", text: "x", mutationId: "retry-123456" }).ok).toBe(true);
    expect(validateOperationsNoteInput({ day: "20/06/2026", kind: "note", text: "x", mutationId: "retry-123456" })).toMatchObject({ ok: false });
    expect(validateOperationsNoteInput({ day: "2026-06-20", kind: "note", text: "x".repeat(501), mutationId: "retry-123456" })).toMatchObject({ ok: false });
    expect(validateOperationsNoteInput({ day: "2026-06-20", kind: "note", text: "x", mutationId: "bad" })).toMatchObject({ ok: false });
    expect(validateOperationsNoteInput({ day: "2026-06-20", kind: "confirmation", text: "x", targetType: "schedule", mutationId: "retry-123456" })).toMatchObject({ ok: false });
    for (const targetType of ["station", "shift"]) {
      expect(validateOperationsNoteInput({ day: "2026-06-20", kind: "confirmation", text: "x", targetType, targetId: "legacy-target", mutationId: "retry-123456" })).toMatchObject({ ok: false });
    }
  });

  it("keeps event day ranges civil and bounded", () => {
    expect(operationsEventDays({ date: "2026-06-30", endDate: "2026-07-02" })).toEqual(["2026-06-30", "2026-07-01", "2026-07-02"]);
    expect(operationsAddDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(operationsEventDays({ date: "bad", endDate: "" })).toEqual([]);
    expect(operationsEventDays({ date: "2026-02-30", endDate: "" })).toEqual([]);
    expect(validateOperationsNoteInput({ day: "2026-02-30", kind: "note", text: "x", mutationId: "retry-123456" })).toMatchObject({ ok: false });
  });
});

