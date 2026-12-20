import { describe, expect, it } from "vitest";
import { diffTacticScope, summarizeTacticDiff } from "./tactic-diff";

const row = (id: string, spot: string, photographer = "", extra: Record<string, unknown> = {}) => ({
  id,
  spot,
  photographer,
  ls: "",
  lens: "",
  arrival: "",
  finish: "",
  mapLink: "",
  note: "",
  color: "",
  ...extra,
});

describe("tactic scoped diff", () => {
  it("ignores simple outdoor row reordering and reports stable-id field changes", () => {
    const before = { rows: [row("a", "Swim", "AA"), row("b", "Bike", "BB")], published: false };
    const reordered = { rows: [row("b", "Bike", "BB"), row("a", "Swim", "AA")], published: false };
    expect(diffTacticScope("tactic-day", before, reordered)).toEqual([]);

    const changed = { rows: [row("b", "Bike", "BB"), row("a", "Swim", "CC", { arrival: "7:00 AM" })], published: false };
    const diff = diffTacticScope("tactic-day", before, changed);
    expect(diff).toHaveLength(2);
    expect(diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Swim", field: "Photographer", before: "AA", after: "CC" }),
      expect.objectContaining({ label: "Swim", field: "Arrival", before: "", after: "7:00 AM" }),
    ]));
  });

  it("reports added and removed assignments without treating rows as raw JSON", () => {
    const before = { rows: [row("a", "Swim", "AA")], categories: [] };
    const after = { rows: [row("b", "Finish", "DD")], categories: [] };
    const diff = diffTacticScope("tactic-day", before, after);
    expect(diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "removed", label: "Swim", field: "Assignment" }),
      expect.objectContaining({ kind: "added", label: "Finish", field: "Assignment" }),
    ]));
    expect(diff.every((d) => !String(d.before).includes("{") && !String(d.after).includes("{"))).toBe(true);
  });

  it("treats HYROX switch rotation order as meaningful", () => {
    const base = {
      date: "2026-01-01",
      tactic: {
        shifts: [[{ station: "SkiErg", photographers: ["AA"], ls: [], cover: [], breaks: [] }]],
        switchGroups: [{ id: "g", name: "Round", photographers: ["AA", "BB"], stations: ["SkiErg", "Rowing"] }],
        breaks: [],
      },
    };
    const unordered = JSON.parse(JSON.stringify(base));
    unordered.tactic.switchGroups[0].photographers = ["BB", "AA"];
    const diff = diffTacticScope("hyrox-day", base, unordered);
    expect(diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "Rotation order", before: "AA, BB", after: "BB, AA" }),
    ]));
  });


  it("reports HYROX day jumper-pool changes in revision comparison", () => {
    const before = {
      date: "2026-01-01",
      jumpers: ["AA"],
      tactic: { shifts: [], switchGroups: [], breaks: [] },
    };
    const after = {
      date: "2026-01-01",
      jumpers: ["AA", "BB"],
      tactic: { shifts: [], switchGroups: [], breaks: [] },
    };
    expect(diffTacticScope("hyrox-day", before, after)).toEqual([
      expect.objectContaining({ section: "Day", label: "Jumper pool", field: "Jumpers", before: "AA", after: "AA, BB" }),
    ]);
  });

  it("summarizes meaningful counts and concise highlights", () => {
    const diff = diffTacticScope("legacy", { rows: [], published: false }, { rows: [row("a", "Swim", "AA")], published: true });
    const summary = summarizeTacticDiff(diff);
    expect(summary.total).toBe(diff.length);
    expect(summary.added).toBe(1);
    expect(summary.changed).toBe(1);
    expect(summary.highlights.length).toBeGreaterThan(0);
  });
});
