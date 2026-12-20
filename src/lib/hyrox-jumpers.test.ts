import { describe, expect, it } from "vitest";
import { jumperPrimaryConflicts, normalizeJumperPool } from "./hyrox-jumpers";
import { defaultHyroxTactic, HYROX_STATIONS } from "./hyrox-stations";
import type { HyroxDayPlan } from "@/types";

function dayWithJumpers(jumpers: string[]): HyroxDayPlan {
  const tactic = defaultHyroxTactic(HYROX_STATIONS);
  while (tactic.shifts.length < 2) tactic.shifts.push(HYROX_STATIONS.map((station) => ({ station, photographers: [], ls: [], breaks: [], cover: [], note: "" })));
  tactic.shifts[0][0].photographers = ["AA"];
  tactic.shifts[1][3].photographers = ["AA", "BB"];
  tactic.shifts[0][5].photographers = ["CC"]; // Farmers Carry — external/non-primary
  tactic.shifts[0][8].photographers = ["DD"]; // Finish remains a primary station
  tactic.shifts[0][4].cover = ["AA", "BB"];
  tactic.shifts[0][9].ls = ["AA"];
  return { date: "2026-10-24", callTime: "", jumpers, tactic };
}

describe("normalizeJumperPool", () => {
  it("deduplicates, sorts and limits jumpers to roster members", () => {
    expect(normalizeJumperPool(["BB", "AA", "BB", "", "OUT"], ["AA", "BB", "CC"])).toEqual(["AA", "BB"]);
  });

  it("tolerates missing or malformed persisted pools", () => {
    expect(normalizeJumperPool(undefined, ["AA"])).toEqual([]);
    expect(normalizeJumperPool("AA", ["AA"])).toEqual([]);
  });
});

describe("jumperPrimaryConflicts", () => {
  it("reports the exact station and shift for existing primary assignments in both shifts", () => {
    const conflicts = jumperPrimaryConflicts(dayWithJumpers(["AA", "BB"]));
    expect(conflicts).toEqual([
      { tag: "AA", shift: 0, station: "SkiErg", stationIndex: 0 },
      { tag: "AA", shift: 1, station: "Burpees", stationIndex: 3 },
      { tag: "BB", shift: 1, station: "Burpees", stationIndex: 3 },
    ]);
  });

  it("ignores external stations, cover assignments and LS responsibilities", () => {
    expect(jumperPrimaryConflicts(dayWithJumpers(["CC"]))).toEqual([]);
    expect(jumperPrimaryConflicts(dayWithJumpers(["AA"])).some((c) => c.station === "Hero Wall")).toBe(false);
  });

  it("keeps Finish classified as a primary station conflict", () => {
    expect(jumperPrimaryConflicts(dayWithJumpers(["DD"]))).toEqual([
      { tag: "DD", shift: 0, station: "Finish", stationIndex: 8 },
    ]);
  });

  it("is backward compatible with days that have no jumper data", () => {
    const day = dayWithJumpers(["AA"]);
    delete day.jumpers;
    expect(jumperPrimaryConflicts(day)).toEqual([]);
  });
});
