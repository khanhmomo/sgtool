import { describe, expect, it } from "vitest";
import { analyzeTacticIssues } from "./tactic-issues";
import type { EventDTO, HyroxDayPlan, Photographer, TacticDay, TacticRow } from "@/types";
import { blankHyroxStation, HYROX_STATIONS } from "@/lib/hyrox-stations";

type Ev = Pick<EventDTO, "date" | "endDate" | "type" | "photographers" | "tactic" | "tacticDays" | "hyrox">;

function photographer(acronym: string, extra: Partial<Photographer> = {}): Photographer {
  return { id: acronym.toLowerCase(), acronym, name: `Name ${acronym}`, phone: "", email: "", role: "Photographer", vehicle: "", notes: "", ...extra };
}

function row(id: string, spot: string, photographer = "", extra: Partial<TacticRow> = {}): TacticRow {
  return { id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra };
}

function day(date: string, rows: TacticRow[], extra: Partial<TacticDay> = {}): TacticDay {
  return { date, rows, ...extra };
}

function outdoor(over: Partial<Ev> = {}): Ev {
  return {
    date: "2026-06-20",
    endDate: "2026-06-20",
    type: "Triathlon",
    photographers: [photographer("AA"), photographer("BB"), photographer("CC")],
    tactic: [],
    tacticDays: [],
    hyrox: [],
    ...over,
  };
}

function hyroxDay(date: string, build: (stations: ReturnType<typeof blankHyroxStation>[]) => void, extra: Partial<HyroxDayPlan> = {}): HyroxDayPlan {
  const stations = HYROX_STATIONS.map(blankHyroxStation);
  build(stations);
  return {
    date,
    callTime: "07:00",
    published: false,
    tactic: { shifts: [stations], switchGroups: [], breaks: [] },
    ...extra,
  };
}

function hyroxEvent(days: HyroxDayPlan[], over: Partial<Ev> = {}): Ev {
  return outdoor({ type: "HYROX", hyrox: days, ...over });
}

const rules = (report: ReturnType<typeof analyzeTacticIssues>, rule: string) =>
  report.issues.filter((i) => i.rule === rule);

describe("row tactics — unassigned and roster links", () => {
  it("flags unassigned rows as warnings with row deep links", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Swim In"), row("r2", "Bike 1", "AA")])],
    }));
    const unassigned = rules(report, "unassigned-row");
    expect(unassigned).toHaveLength(1);
    expect(unassigned[0]).toMatchObject({ severity: "warning", focus: "r1", subject: "Swim In", day: "2026-06-20" });
  });

  it("flags acronyms missing from the roster as conflicts, including LS crew", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA, ZZ", { ls: "YY" })])],
    }));
    const unknown = rules(report, "unknown-acronym");
    expect(unknown).toHaveLength(2);
    expect(unknown.every((i) => i.severity === "conflict")).toBe(true);
    expect(unknown.map((i) => i.subject).sort()).toEqual(["YY", "ZZ"]);
  });

  it("does not flag valid roster assignments", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { ls: "BB" })])],
    }));
    expect(report.issues).toHaveLength(0);
  });

  it("legacy flat tactics are validated on the first event day", () => {
    const report = analyzeTacticIssues(outdoor({
      tactic: [row("r1", "Swim In")],
    }));
    expect(rules(report, "unassigned-row")).toHaveLength(1);
    expect(rules(report, "unassigned-row")[0].day).toBe("2026-06-20");
  });

  it("category rows are validated with their category context", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [], { categories: [{ id: "c1", name: "Kids race", rows: [row("rx", "Kids start")] }] })],
    }));
    const hit = rules(report, "unassigned-row")[0];
    expect(hit.context).toContain("Kids race");
  });
});

describe("overlap detection", () => {
  it("flags genuine overlapping primary assignments", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "AA", { arrival: "8:00 AM", finish: "10:00 AM" }),
        row("r2", "Bike 2", "AA", { arrival: "9:30 AM", finish: "11:00 AM" }),
      ])],
    }));
    const hits = rules(report, "overlap");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ severity: "warning", subject: "AA" });
    expect(hits[0].description).toContain("Bike 1");
    expect(hits[0].description).toContain("Bike 2");
  });

  it("does not flag sequential assignments, including touching boundaries", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "AA", { arrival: "8:00 AM", finish: "10:00 AM" }),
        row("r2", "Bike 2", "AA", { arrival: "10:00 AM", finish: "12:00 PM" }),
      ])],
    }));
    expect(rules(report, "overlap")).toHaveLength(0);
  });

  it("missing timing never produces an overlap", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "AA", { arrival: "8:00 AM" }),
        row("r2", "Bike 2", "AA", { arrival: "8:00 AM" }),
        row("r3", "Bike 3", "AA"),
      ])],
    }));
    expect(rules(report, "overlap")).toHaveLength(0);
  });

  it("handles cross-midnight windows correctly", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Night finish", "AA", { arrival: "10:00 PM", finish: "2:00 AM" }),
        row("r2", "Midnight bridge", "AA", { arrival: "11:00 PM", finish: "1:00 AM" }),
        row("r3", "Evening crowd", "AA", { arrival: "6:00 PM", finish: "9:00 PM" }),
      ])],
    }));
    const hits = rules(report, "overlap");
    // r1 overlaps r2 across midnight; r3 does not overlap either
    expect(hits).toHaveLength(1);
    expect(hits[0].description).toContain("Night finish");
    expect(hits[0].description).toContain("Midnight bridge");
  });

  it("early-morning rows before an evening window do not falsely overlap", () => {
    // 01:00–03:00 on the same civil day ends long before a 22:00–02:00 window
    // starts — these must not be reported as overlapping.
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Night finish", "AA", { arrival: "10:00 PM", finish: "2:00 AM" }),
        row("r2", "Pre-dawn setup", "AA", { arrival: "1:00 AM", finish: "3:00 AM" }),
      ])],
    }));
    expect(rules(report, "overlap")).toHaveLength(0);
  });

  it("overnight spillover overlaps the next event day", () => {
    const report = analyzeTacticIssues(outdoor({
      endDate: "2026-06-21",
      tacticDays: [
        day("2026-06-20", [row("r1", "Finish line", "AA", { arrival: "8:00 PM", finish: "2:00 AM" })]),
        day("2026-06-21", [row("r2", "Morning start", "AA", { arrival: "1:00 AM", finish: "6:00 AM" })]),
      ],
    }));
    expect(rules(report, "overlap")).toHaveLength(1);
  });

  it("different photographers can overlap freely; shared rows are fine", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "AA, BB", { arrival: "8:00 AM", finish: "10:00 AM" }),
        row("r2", "Bike 2", "BB", { arrival: "9:00 AM", finish: "11:00 AM" }),
      ])],
    }));
    // BB overlaps — AA does not (only on r1)
    const hits = rules(report, "overlap");
    expect(hits).toHaveLength(1);
    expect(hits[0].subject).toBe("BB");
  });

  it("LS crew assignments never produce overlaps", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "AA", { ls: "CC", arrival: "8:00 AM", finish: "10:00 AM" }),
        row("r2", "Bike 2", "BB", { ls: "CC", arrival: "8:00 AM", finish: "10:00 AM" }),
      ])],
    }));
    expect(rules(report, "overlap")).toHaveLength(0);
  });

  it("overlap across parallel categories on the same day is flagged", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20",
        [row("r1", "Bike 1", "AA", { arrival: "8:00 AM", finish: "10:00 AM" })],
        { categories: [{ id: "c1", name: "Kids race", rows: [row("r2", "Kids start", "AA", { arrival: "9:00 AM", finish: "11:00 AM" })] }] }
      )],
    }));
    expect(rules(report, "overlap")).toHaveLength(1);
  });
});

describe("invalid time ranges", () => {
  it("flags unparseable times as warnings", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { arrival: "8 o clock", finish: "25:99" })])],
    }));
    expect(rules(report, "invalid-time-range")).toHaveLength(2);
  });

  it("flags zero-length windows", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { arrival: "8:00 AM", finish: "8:00 AM" })])],
    }));
    expect(rules(report, "invalid-time-range")).toHaveLength(1);
    expect(rules(report, "invalid-time-range")[0].description).toContain("zero-length");
  });

  it("finish before arrival is a valid overnight window, not an error", () => {
    const report = analyzeTacticIssues(outdoor({
      tacticDays: [day("2026-06-20", [row("r1", "Night spot", "AA", { arrival: "10:00 PM", finish: "2:00 AM" })])],
    }));
    expect(rules(report, "invalid-time-range")).toHaveLength(0);
  });
});

describe("outdoor lens advisories", () => {
  it("advises when no lens in the assigned kit overlaps the requested band", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: "16-35 f2.8, 24-70 f2.8" })],
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { lens: "70-200" })])],
    }));
    const hits = rules(report, "lens-mismatch");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("advisory");
  });

  it("stays silent when a lens covers the band or data is missing", () => {
    const covered = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: "70-200 f2.8" })],
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { lens: "70-200" })])],
    }));
    expect(rules(covered, "lens-mismatch")).toHaveLength(0);

    const noData = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA")],
      tacticDays: [day("2026-06-20", [row("r1", "Bike 1", "AA", { lens: "70-200" })])],
    }));
    expect(rules(noData, "lens-mismatch")).toHaveLength(0);
  });

  it("prime requirements are covered by zooms reaching that focal length", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: "16-35 f2.8" })],
      tacticDays: [day("2026-06-20", [row("r1", "Swim In", "AA", { lens: "35mm" })])],
    }));
    expect(rules(report, "lens-mismatch")).toHaveLength(0);
  });

  it("dual-band requirements accept either band", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: "16-35 f2.8" })],
      tacticDays: [day("2026-06-20", [row("r1", "Swim In", "AA", { lens: "24-70 / 16-35" })])],
    }));
    expect(rules(report, "lens-mismatch")).toHaveLength(0);
  });
});

describe("HYROX station checks", () => {
  it("flags unmanned required stations once staffing has begun", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"]; // SkiErg staffed — shift started
      }),
    ]));
    const hits = rules(report, "unmanned-station");
    // Sled Push, Sled Pull, Rowing, Sandbag Lunges, Wall Ball are unmanned;
    // Burpees (optional) and Farmers Carry (external) are never flagged.
    expect(hits.map((h) => h.subject).sort()).toEqual(["Rowing", "Sandbag Lunges", "Sled Pull", "Sled Push", "Wall Ball"]);
    expect(hits.every((h) => h.severity === "warning")).toBe(true);
    expect(hits[0].focus).toMatch(/^s1r\d+$/);
  });

  it("does not flag stations in completely unstaffed shifts", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", () => {}),
    ]));
    expect(rules(report, "unmanned-station")).toHaveLength(0);
  });

  it("cover-only and LS-only stations are intentional support, not unmanned", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"];
        stations[1].cover = ["BB"];       // Sled Push cover-only
        stations[2].ls = ["EXT"];         // Sled Pull LS-only
      }),
    ]));
    const hits = rules(report, "unmanned-station");
    expect(hits.map((h) => h.subject)).not.toContain("Sled Push");
    expect(hits.map((h) => h.subject)).not.toContain("Sled Pull");
  });

  it("flags the same photographer at two stations in one shift as a conflict", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"];
        stations[1].photographers = ["AA"];
      }),
    ]));
    const hits = rules(report, "same-shift-duplicate");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ severity: "conflict", subject: "AA" });
    expect(hits[0].description).toContain("SkiErg");
    expect(hits[0].description).toContain("Sled Push");
  });

  it("the same photographer in different shifts is fine", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      (() => {
        const d = hyroxDay("2026-06-20", (stations) => {
          stations[0].photographers = ["AA"];
        });
        const shift2 = HYROX_STATIONS.map(blankHyroxStation);
        shift2[1].photographers = ["AA"];
        shift2[0].photographers = ["BB"]; // keep shift started meaningfully
        d.tactic.shifts.push(shift2);
        return d;
      })(),
    ]));
    expect(rules(report, "same-shift-duplicate")).toHaveLength(0);
  });

  it("cover, LS and external-station repeats never produce duplicate conflicts", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"];
        stations[1].cover = ["AA"];          // covering while shooting — cover is exempt
        stations[2].ls = ["AA"];             // LS duty — exempt
        stations[5].photographers = ["AA"];  // Farmers Carry — external, exempt
      }),
    ]));
    expect(rules(report, "same-shift-duplicate")).toHaveLength(0);
  });

  it("flags names missing from the roster at regular stations only", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["ZZ"];      // not in roster — conflict
        stations[5].photographers = ["YY"];      // Farmers Carry external — exempt
        stations[2].ls = ["XX"];                 // LS external — exempt
      }),
    ]));
    const hits = rules(report, "unknown-acronym");
    expect(hits).toHaveLength(1);
    expect(hits[0].subject).toBe("ZZ");
    expect(hits[0].severity).toBe("conflict");
  });

  it("station kit advisories fire only for red fits with lens data", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[2].photographers = ["AA"];  // Sled Pull needs ≥135mm
        stations[0].photographers = ["BB"];  // SkiErg wide — fine with 16-35
      }),
    ], {
      photographers: [
        photographer("AA", { lenses: "16-35 f2.8, 24-70 f2.8" }),
        photographer("BB", { lenses: "16-35 f2.8" }),
      ],
    }));
    const hits = rules(report, "station-kit-mismatch");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ severity: "advisory", subject: "AA" });
    expect(hits[0].description).toContain("Sled Pull");
  });

  it("no lens data means no kit advisory", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[2].photographers = ["AA"];
      }),
    ]));
    expect(rules(report, "station-kit-mismatch")).toHaveLength(0);
    expect(report.complete).toBe(false);
  });

  it("Finish without a flash is a red fit advisory", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[8].photographers = ["AA"];  // Finish — needs 16-70 + flash
      }),
    ], {
      photographers: [photographer("AA", { lenses: "24-70 f2.8", flashes: "no" })],
    }));
    expect(rules(report, "station-kit-mismatch")).toHaveLength(1);
  });

  it("flags invalid break times but accepts valid windows", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"];
      }, {
        tactic: {
          shifts: [HYROX_STATIONS.map((s) => ({ ...blankHyroxStation(s), photographers: s === "SkiErg" ? ["AA"] : [] }))],
          switchGroups: [],
          breaks: [{ rows: {
            "SkiErg": [
              { start: "09:00", end: "09:30", cover: "BB" },   // valid
              { start: "10:00", end: "10:00", cover: "BB" },   // zero-length
              { start: "11:00", end: "", cover: "" },          // incomplete
            ],
          } }],
        },
      }),
    ]));
    const hits = rules(report, "invalid-break-time");
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.severity === "warning")).toBe(true);
  });

  it("validates per-station break windows on non-matrix stations", () => {
    const report = analyzeTacticIssues(hyroxEvent([
      hyroxDay("2026-06-20", (stations) => {
        stations[0].photographers = ["AA"];
        stations[7].breaks = [{ start: "12:00", end: "11:00" }]; // Wall Ball inverted
      }),
    ]));
    const hits = rules(report, "invalid-break-time");
    expect(hits).toHaveLength(1);
    expect(hits[0].context).toContain("Wall Ball");
  });

  it("non-operational shell days produce no station issues", () => {
    const shell: HyroxDayPlan = {
      date: "2026-06-21",
      callTime: "",
      published: false,
      tactic: { shifts: [HYROX_STATIONS.map(blankHyroxStation)], switchGroups: [], breaks: [] },
    };
    const report = analyzeTacticIssues(hyroxEvent([shell]));
    expect(report.issues).toHaveLength(0);
  });
});

describe("report shape and ordering", () => {
  it("sorts conflicts before warnings before advisories and counts them", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: "16-35 f2.8" })],
      tacticDays: [day("2026-06-20", [
        row("r1", "Bike 1", "ZZ"),                                        // conflict (unknown)
        row("r2", "Bike 2"),                                              // warning (unassigned)
        row("r3", "Bike 3", "AA", { lens: "70-200" }),                    // advisory (lens)
      ])],
    }));
    expect(report.conflicts).toBe(1);
    expect(report.warnings).toBe(1);
    expect(report.advisories).toBe(1);
    expect(report.issues.map((i) => i.severity)).toEqual(["conflict", "warning", "advisory"]);
    expect(new Set(report.issues.map((i) => i.id)).size).toBe(report.issues.length);
  });

  it("empty tactics produce an empty but complete report", () => {
    const report = analyzeTacticIssues(outdoor());
    expect(report.issues).toHaveLength(0);
    expect(report.complete).toBe(true);
  });
});

describe("non-string legacy data robustness", () => {
  it("lens kit stored as an array still parses and never crashes", () => {
    const report = analyzeTacticIssues(outdoor({
      // legacy/imported records can hold arrays instead of comma-joined strings
      photographers: [photographer("AA", { lenses: ["16-35 f2.8", "70-200 f2.8"] as unknown as string })],
      tacticDays: [day("2026-06-20", [row("r1", "Finish", "AA", { lens: "70-200" })])],
    }));
    expect(report.issues).toHaveLength(0); // array kit covers the requirement
  });

  it("lens kit stored as an array is still checked for mismatches", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [photographer("AA", { lenses: ["16-35 f2.8"] as unknown as string })],
      tacticDays: [day("2026-06-20", [row("r1", "Finish", "AA", { lens: "70-200" })])],
    }));
    expect(rules(report, "lens-mismatch")).toHaveLength(1);
  });

  it("non-string junk in equipment and time fields never throws and never false-positives", () => {
    const report = analyzeTacticIssues(outdoor({
      photographers: [
        photographer("AA", { lenses: 42 as unknown as string, flashes: ["yes"] as unknown as string }),
        photographer("BB", { lenses: { canon: "rf" } as unknown as string }),
      ],
      tacticDays: [day("2026-06-20", [
        row("r1", "A", "AA", { arrival: 700 as unknown as string, finish: true as unknown as string }),
        row("r2", "B", "BB", { lens: ["70-200"] as unknown as string }),
      ])],
    }));
    // unparseable junk times/equipment are unknown — never proof of a problem,
    // and crucially the analysis completes instead of crashing the workspace.
    expect(rules(report, "overlap")).toHaveLength(0);
    expect(rules(report, "lens-mismatch")).toHaveLength(0);
  });

  it("hyrox station rosters tolerate non-string entries without throwing", () => {
    const shell = hyroxDay("2026-06-20", (stations) => {
      const ski = stations.find((s) => s.station === "SkiErg")!;
      ski.photographers = [null as unknown as string, "AA"];
    });
    expect(() => analyzeTacticIssues(hyroxEvent([shell]))).not.toThrow();
    const report = analyzeTacticIssues(hyroxEvent([shell]));
    expect(rules(report, "unknown-acronym").map((i) => i.subject)).not.toContain(null);
  });
});
