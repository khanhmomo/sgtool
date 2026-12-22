import { describe, expect, it } from "vitest";
import type { HyroxDayPlan, Photographer } from "@/types";
import { defaultHyroxTactic, hyroxStationsForType } from "@/lib/hyrox-stations";
import {
  generateHyroxRotation,
  rotationBasisFingerprint,
  type RotationConfig,
} from "@/lib/hyrox-rotation";

const REQUIRED = [0, 1, 2, 4, 6, 7];
const SHOOTING = [0, 1, 2, 3, 4, 6, 7, 8, 9];
const D1 = "2026-06-20";
const D2 = "2026-06-21";

function person(tag: string, lenses = ""): Photographer {
  return {
    id: `p-${tag}`,
    acronym: tag,
    name: `Photographer ${tag}`,
    phone: "",
    email: "",
    role: "Photographer",
    vehicle: "",
    notes: "",
    lenses,
  };
}

function roster(count: number, lenses = ""): Photographer[] {
  return Array.from({ length: count }, (_, i) => person(String.fromCharCode(65 + i) + String.fromCharCode(65 + i), lenses));
}

const tag = (p: Photographer) => p.acronym || p.name;

function day(date: string, shifts = 1, type = "HYROX"): HyroxDayPlan {
  const tactic = defaultHyroxTactic(hyroxStationsForType(type));
  while (tactic.shifts.length < shifts) tactic.shifts.push(hyroxStationsForType(type).map((station) => ({
    station,
    photographers: [],
    ls: [],
    breaks: [],
    cover: [],
    note: "",
  })));
  return { date, callTime: "", published: false, tactic };
}

function event(input: {
  photographers: Photographer[];
  days: HyroxDayPlan[];
  type?: string;
  date?: string;
  endDate?: string;
}) {
  return {
    id: "evt-rotation-test",
    type: input.type || "HYROX",
    date: input.date || D1,
    endDate: input.endDate || input.days[input.days.length - 1]?.date || D1,
    photographers: input.photographers,
    hyrox: input.days,
  };
}

function configFor(photographers: Photographer[], scope: RotationConfig["scope"], overrides: Partial<RotationConfig> = {}): RotationConfig {
  return {
    scope,
    photographers: photographers.map((p) => ({
      tag: tag(p),
      eligible: true,
      unavailable: [],
      allowedStations: null,
    })),
    stations: SHOOTING.map((stationIndex) => ({
      stationIndex,
      required: REQUIRED.includes(stationIndex),
      slots: REQUIRED.includes(stationIndex) ? 1 : 0,
    })),
    locks: [],
    options: {
      avoidConsecutiveDays: true,
      avoidSameDayRepeats: true,
      avoidSeparateRepeats: true,
      balanceWorkload: true,
      preferEquipmentFit: true,
      preserveExisting: true,
    },
    ...overrides,
  };
}

function assigned(result: ReturnType<typeof generateHyroxRotation>, date: string, shift: number, stationIndex: number) {
  return result.cells.find((c) => c.date === date && c.shift === shift && c.stationIndex === stationIndex)?.after || [];
}

describe("HYROX deterministic rotation generator", () => {
  it("fills required coverage in a single day while preserving LS, cover, breaks, switch groups, notes and publication", () => {
    const people = roster(8);
    const d = day(D1);
    d.published = true;
    d.note = "keep the day note";
    d.tactic.switchNote = "keep switch instruction";
    d.tactic.breakNote = "keep break instruction";
    d.tactic.switchGroups = [{ id: "sg1", name: "Round 1", photographers: ["AA"], stations: ["SkiErg"] }];
    d.tactic.shifts[0][5].photographers = ["EXT1"]; // Farmers Carry external crew
    d.tactic.shifts[0][8].ls = ["LS1"];
    d.tactic.shifts[0][4].cover = ["JJ"];
    d.tactic.shifts[0][4].breaks = [{ start: "10:00", end: "10:30" }];
    d.tactic.breaks = [{ rows: { SkiErg: [{ start: "09:00", end: "09:30", cover: "AA" }] } }];

    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), configFor(people, [{ date: D1, shifts: [0] }]));
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.summary.filledSlots).toBe(6);
    const used = result.cells.filter((c) => c.date === D1).flatMap((c) => c.after);
    expect(new Set(used).size).toBe(used.length);
    const out = result.hyrox[0];
    expect(out.published).toBe(true);
    expect(out.note).toBe("keep the day note");
    expect(out.tactic.switchNote).toBe("keep switch instruction");
    expect(out.tactic.breakNote).toBe("keep break instruction");
    expect(out.tactic.switchGroups).toEqual(d.tactic.switchGroups);
    expect(out.tactic.shifts[0][5].photographers).toEqual(["EXT1"]);
    expect(out.tactic.shifts[0][8].ls).toEqual(["LS1"]);
    expect(out.tactic.shifts[0][4].cover).toEqual(["JJ"]);
    expect(out.tactic.shifts[0][4].breaks).toEqual([{ start: "10:00", end: "10:30" }]);
    expect(out.tactic.breaks).toEqual(d.tactic.breaks);
    expect(result.summary.affectedPublishedDays).toEqual([D1]);
  });

  it("reduces consecutive-day station repetition across multi-day scopes", () => {
    const people = roster(8);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [day(D1), day(D2)] }),
      configFor(people, [{ date: D1, shifts: [0] }, { date: D2, shifts: [0] }])
    );
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    for (const stationIndex of REQUIRED) {
      const first = assigned(result, D1, 0, stationIndex)[0];
      const second = assigned(result, D2, 0, stationIndex)[0];
      expect(second, `station ${stationIndex} repeated ${first}`).not.toBe(first);
    }
    expect(result.summary.soft.consecutiveDayStationRepeats).toBe(0);
  });

  it("enforces mandatory same-day station rotation as a hard constraint even when the legacy flag is false", () => {
    const people = roster(8);
    const d1 = day(D1, 2);
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1] }]);
    cfg.options.avoidSameDayRepeats = false; // caller cannot disable the hard constraint
    const result = generateHyroxRotation(event({ photographers: people, days: [d1] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    const byTag = new Map<string, Set<number>>();
    for (const shiftIndex of [0, 1]) {
      for (const cell of result.cells.filter((c) => c.shift === shiftIndex)) {
        for (const tag of cell.after) {
          const key = `${tag}|${cell.stationIndex}`;
          expect(byTag.has(key), `${tag} repeated station ${cell.stationIndex} across shifts on ${D1}`).toBe(false);
          byTag.set(key, new Set([shiftIndex]));
        }
      }
    }
    expect(result.summary.soft.sameDayStationRepeats).toBe(0);
  });

  it("reports conflicting locks that make mandatory station rotation impossible instead of relaxing it", () => {
    const people = roster(8);
    const d1 = day(D1, 2);
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1] }]);
    cfg.locks = [
      { date: D1, shift: 0, stationIndex: 1, photographers: ["AA"] },
      { date: D1, shift: 1, stationIndex: 1, photographers: ["AA"] },
    ];
    const result = generateHyroxRotation(event({ photographers: people, days: [d1] }), cfg);
    expect(result.ok).toBe(false);
    const repetition = result.problems.find((p) => p.code === "same-day-station-repetition");
    expect(repetition, JSON.stringify(result.problems)).toBeTruthy();
    expect(repetition!.message).toContain("AA");
    expect(repetition!.message).toContain(D1);
  });

  it("handles multiple shifts and reduces unnecessary same-day station repetition", () => {
    const people = roster(8);
    const d1 = day(D1, 2);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [d1] }),
      configFor(people, [{ date: D1, shifts: [0, 1] }])
    );
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    for (const shiftIndex of [0, 1]) {
      const used = result.cells.filter((c) => c.shift === shiftIndex).flatMap((c) => c.after);
      expect(new Set(used).size).toBe(used.length);
    }
    for (const stationIndex of REQUIRED) {
      expect(assigned(result, D1, 1, stationIndex)[0]).not.toBe(assigned(result, D1, 0, stationIndex)[0]);
    }
    expect(result.summary.soft.sameDayStationRepeats).toBe(0);
  });

  it("honors explicit availability without inventing schedule facts", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1] }]);
    cfg.photographers.find((p) => p.tag === "AA")!.unavailable = [`${D1}|0`];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1, 2)] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.cells.filter((c) => c.shift === 0).flatMap((c) => c.after)).not.toContain("AA");
  });

  it("keeps exact locked assignments, including shared locks, and may replace unlocked manual cells", () => {
    const people = roster(8);
    const d = day(D1);
    d.tactic.shifts[0][1].photographers = ["BB"];
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.locks = [{ date: D1, shift: 0, stationIndex: 0, photographers: ["AA"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D1, 0, 0)).toEqual(["AA"]);
    expect(result.cells.find((c) => c.stationIndex === 0)?.locked).toBe(true);
  });

  it("rejects simultaneously incompatible locked assignments with a hard-constraint explanation", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.locks = [
      { date: D1, shift: 0, stationIndex: 0, photographers: ["AA"] },
      { date: D1, shift: 0, stationIndex: 1, photographers: ["AA"] },
    ];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "locked-simultaneous-conflict")).toBe(true);
  });

  it("explains insufficient photographers instead of forcing invalid simultaneous coverage", () => {
    const people = roster(4);
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), configFor(people, [{ date: D1, shifts: [0] }]));
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "insufficient-photographers")).toBe(true);
    expect(result.hyrox).toEqual([]);
  });

  it("supports explicit station qualification restrictions and shared roles", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.photographers.find((p) => p.tag === "AA")!.allowedStations = [0];
    cfg.stations.find((s) => s.stationIndex === 0)!.slots = 2;
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D1, 0, 0)).toHaveLength(2);
    expect(new Set(assigned(result, D1, 0, 0)).size).toBe(2);
    if (assigned(result, D1, 0, 0).includes("AA")) {
      expect(result.cells.flatMap((c) => c.after).filter((x) => x === "AA")).toHaveLength(1);
    }
  });

  it("uses Youngstars station variants without treating Farmers Carry or LS Arch as generated primary stations", () => {
    const people = roster(8);
    const type = "HYROX Youngstars";
    const d = day(D1, 1, type);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [d], type }),
      configFor(people, [{ date: D1, shifts: [0] }])
    );
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.cells.some((c) => /farmers|ls\s*arch/i.test(c.station))).toBe(false);
    expect(result.cells.find((c) => c.stationIndex === 4)?.station).toBe("Row");
    expect(result.hyrox[0].tactic.shifts[0][5].photographers).toEqual([]);
  });

  it("is deterministic for identical event data and configuration", () => {
    const people = roster(8);
    const e = event({ photographers: people, days: [day(D1, 2), day(D2, 2)] });
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1] }, { date: D2, shifts: [0, 1] }]);
    const a = generateHyroxRotation(e, cfg);
    const b = generateHyroxRotation(e, cfg);
    expect(a.ok).toBe(true);
    expect(a.resultFingerprint).toBe(b.resultFingerprint);
    expect(a.cells).toEqual(b.cells);
    expect(rotationBasisFingerprint(e, cfg)).toBe(rotationBasisFingerprint(e, cfg));
  });

  it("leaves unselected days and unselected shifts unchanged", () => {
    const people = roster(8);
    const d1 = day(D1, 2);
    const d2 = day(D2, 2);
    d1.tactic.shifts[1][0].photographers = ["AA"];
    d1.tactic.shifts[1][0].note = "unselected shift note";
    d2.tactic.shifts[0][1].photographers = ["BB"];
    d2.tactic.shifts[1][2].photographers = ["CC"];
    d2.tactic.shifts[1][2].ls = ["DD"];
    d2.tactic.switchGroups = [{ id: "keep-sw", name: "Keep", photographers: ["AA"], stations: ["SkiErg"] }];
    const beforeShift = JSON.parse(JSON.stringify(d1.tactic.shifts[1]));
    const beforeDay2 = JSON.parse(JSON.stringify(d2.tactic));
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    const result = generateHyroxRotation(event({ photographers: people, days: [d1, d2], endDate: D2 }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    const out1 = result.hyrox.find((d) => d.date === D1)!;
    const out2 = result.hyrox.find((d) => d.date === D2)!;
    expect(out1.tactic.shifts[1]).toEqual(beforeShift);
    expect(out2.tactic).toEqual(beforeDay2);
    expect(result.changedDates).not.toContain(D2);
  });

  it("uses unselected prior-day assignments as repetition context", () => {
    const people = roster(8);
    const prior = day(D1);
    prior.tactic.shifts[0][0].photographers = ["AA"];
    const selected = day(D2);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [prior, selected] }),
      configFor(people, [{ date: D2, shifts: [0] }])
    );
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D2, 0, 0)[0]).not.toBe("AA");
  });

  it("prefers verified suitable equipment without treating unknown kit as disqualifying", () => {
    const people = roster(8);
    people[0].lenses = "16-35mm f/2.8"; // AA is verified green for SkiErg
    const result = generateHyroxRotation(
      event({ photographers: people, days: [day(D1)] }),
      configFor(people, [{ date: D1, shifts: [0] }])
    );
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D1, 0, 0)).toContain("AA");
  });

  it("reports impossible qualification constraints rather than guessing", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    for (const p of cfg.photographers) p.allowedStations = [1]; // nobody can cover SkiErg
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "no-candidate-for-station" && p.stationIndex === 0)).toBe(true);
  });

  it("requires an explicit eligibility decision for every current roster member", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.photographers = cfg.photographers.slice(1);
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "missing-photographer-config")).toBe(true);
  });
});

describe("HYROX rotation operational refinements", () => {
  it("creates explicitly configured missing shifts from the station template without overwriting existing rows", () => {
    const people = roster(16);
    const d = day(D1, 1);
    d.tactic.shifts[0][0].photographers = ["AA"];
    d.tactic.shifts[0][0].cover = ["JJ"];
    d.tactic.shifts[0][0].note = "keep shift one note";
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1], shiftCount: 2, createShifts: [1] }]);
    cfg.locks = [{ date: D1, shift: 0, stationIndex: 0, photographers: ["AA"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.hyrox[0].tactic.shifts).toHaveLength(2);
    expect(result.hyrox[0].tactic.shifts[0][0].cover).toEqual(["JJ"]);
    expect(result.hyrox[0].tactic.shifts[0][0].note).toBe("keep shift one note");
    expect(result.hyrox[0].tactic.shifts[1].map((row) => row.station)).toEqual(hyroxStationsForType("HYROX"));
    expect(result.summary.createdShifts).toEqual([{ date: D1, shift: 1 }]);
    expect(result.changedDates).toEqual([D1]);
  });

  it("warns when explicit shift creation changes a published day even without assignment edits", () => {
    const people = roster(4);
    const d = day(D1, 1);
    d.published = true;
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1], shiftCount: 2, createShifts: [1] }]);
    for (const station of cfg.stations) {
      station.required = false;
      station.slots = 0;
    }
    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.summary.changedCells).toBe(0);
    expect(result.changedDates).toEqual([D1]);
    expect(result.summary.affectedPublishedDays).toEqual([D1]);
  });

  it("rejects a selected missing shift unless shift creation is explicit", () => {
    const people = roster(8);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [day(D1, 1)] }),
      configFor(people, [{ date: D1, shifts: [0, 1] }])
    );
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "shift-not-present" && p.shift === 1)).toBe(true);
  });

  it("rejects attempts to configure more than the operational two shifts per day", () => {
    const people = roster(8);
    const result = generateHyroxRotation(
      event({ photographers: people, days: [day(D1, 1)] }),
      configFor(people, [{ date: D1, shifts: [0, 1], shiftCount: 3, createShifts: [1] }])
    );
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "invalid-shift-count" && p.message.includes("between 1 and 2"))).toBe(true);
  });

  it("supports sparse per-day and per-shift station staffing overrides", () => {
    const people = roster(18);
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1], shiftCount: 2, createShifts: [1] }]);
    for (const station of cfg.stations) {
      station.slots = 0;
      station.required = false;
    }
    cfg.stationUnits = [
      { date: D1, shift: 0, stationIndex: 0, slots: 4 },
      { date: D1, shift: 0, stationIndex: 1, slots: 2 },
      { date: D1, shift: 1, stationIndex: 0, slots: 1 },
    ];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1, 1)] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D1, 0, 0)).toHaveLength(4);
    expect(assigned(result, D1, 0, 1)).toHaveLength(2);
    expect(assigned(result, D1, 1, 0)).toHaveLength(1);
    expect(result.summary.units.find((u) => u.date === D1 && u.shift === 0)?.targetSlots).toBe(6);
    expect(result.summary.units.find((u) => u.date === D1 && u.shift === 1)?.targetSlots).toBe(1);
  });

  it("excludes confirmed jumpers from generated primaries for their day while preserving LS and cover data", () => {
    const people = roster(12);
    const d = day(D1, 2);
    d.tactic.shifts[0][8].ls = ["AA"];
    d.tactic.shifts[0][4].cover = ["AA"];
    const cfg = configFor(people, [{ date: D1, shifts: [0, 1] }]);
    cfg.jumpers = [{ date: D1, photographers: ["AA"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.cells.filter((c) => c.date === D1).flatMap((c) => c.after)).not.toContain("AA");
    expect(result.hyrox[0].jumpers).toEqual(["AA"]);
    expect(result.hyrox[0].tactic.shifts[0][8].ls).toEqual(["AA"]);
    expect(result.hyrox[0].tactic.shifts[0][4].cover).toEqual(["AA"]);
    expect(result.summary.units.every((u) => u.jumpers.includes("AA"))).toBe(true);
  });

  it("allows the same photographer as a primary on another day when not in that day's jumper pool", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D2, shifts: [0] }]);
    cfg.jumpers = [{ date: D1, photographers: ["AA"] }, { date: D2, photographers: [] }];
    for (const station of cfg.stations) {
      station.required = station.stationIndex === 0;
      station.slots = station.stationIndex === 0 ? 1 : 0;
    }
    for (const p of cfg.photographers) {
      if (p.tag !== "AA") p.allowedStations = [1];
    }
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1), day(D2)] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D2, 0, 0)).toContain("AA");
    expect(result.hyrox.find((d) => d.date === D1)?.jumpers).toEqual(["AA"]);
    expect(result.hyrox.find((d) => d.date === D2)?.jumpers).toBeUndefined();
  });

  it("explains locked primary conflicts with the jumper pool without removing the lock", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.jumpers = [{ date: D1, photographers: ["AA"] }];
    cfg.locks = [{ date: D1, shift: 0, stationIndex: 0, photographers: ["AA"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "locked-jumper-conflict" && p.subject === "AA")).toBe(true);
    expect(result.hyrox).toEqual([]);
  });

  it("explains insufficient photographers after daily jumper exclusion", () => {
    const people = roster(7);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.jumpers = [{ date: D1, photographers: ["AA", "BB"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1)] }), cfg);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "insufficient-photographers")).toBe(true);
  });
});


describe("SG-19 workload-aware rotation optimization", () => {
  const benchDates = ["2026-06-20", "2026-06-21", "2026-06-22", "2026-06-23"];
  function benchEventAndConfig(people: Photographer[], mode: "legacy-count" | "workload-aware") {
    const ev = event({ photographers: people, days: benchDates.map((date) => day(date, 2)), endDate: benchDates[3] });
    const cfg = configFor(people, benchDates.map((date) => ({ date, shifts: [0, 1] })), {
      stations: SHOOTING.map((stationIndex) => ({ stationIndex, required: false, slots: 1 })),
    });
    cfg.options.preferEquipmentFit = false;
    cfg.options.preserveExisting = false;
    cfg.options.balanceWorkingHours = mode === "workload-aware";
    cfg.options.balanceWeightedWorkload = mode === "workload-aware";
    cfg.options.avoidHardStationSequences = mode === "workload-aware";
    return { ev, cfg };
  }

  it("improves net-time and difficulty-weighted fairness without reducing coverage", () => {
    const people = roster(16);
    const legacyInput = benchEventAndConfig(people, "legacy-count");
    const awareInput = benchEventAndConfig(people, "workload-aware");
    const legacy = generateHyroxRotation(legacyInput.ev, legacyInput.cfg);
    const aware = generateHyroxRotation(awareInput.ev, awareInput.cfg);
    expect(legacy.ok, JSON.stringify(legacy.problems)).toBe(true);
    expect(aware.ok, JSON.stringify(aware.problems)).toBe(true);
    expect(aware.summary.filledSlots).toBe(legacy.summary.filledSlots);
    expect(aware.summary.soft.sameDayStationRepeats).toBeLessThanOrEqual(legacy.summary.soft.sameDayStationRepeats);
    expect(aware.summary.soft.consecutiveDayStationRepeats).toBeLessThanOrEqual(legacy.summary.soft.consecutiveDayStationRepeats);
    expect(aware.summary.workloadIntelligence?.stats.netSpreadMinutes ?? Infinity)
      .toBeLessThan(legacy.summary.workloadIntelligence?.stats.netSpreadMinutes ?? Infinity);
    expect(aware.summary.workloadIntelligence?.stats.weightedSpreadCentiminutes ?? Infinity)
      .toBeLessThan(legacy.summary.workloadIntelligence?.stats.weightedSpreadCentiminutes ?? Infinity);
    expect(aware.summary.optimization?.strategy).toBe("bounded-deterministic-refinement");
  });

  it("includes locked assignment workload while leaving the lock unchanged", () => {
    const people = roster(8);
    const d = day(D1);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    cfg.locks = [{ date: D1, shift: 0, stationIndex: 1, photographers: ["AA"] }];
    const result = generateHyroxRotation(event({ photographers: people, days: [d] }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D1, 0, 1)).toEqual(["AA"]);
    const row = result.summary.workloadIntelligence?.rows.find((r) => r.tag === "AA");
    expect(row?.netMinutes).toBeGreaterThan(0);
    expect(row?.hardAssignments).toBe(1);
  });

  it("returns analysis identical to the shared calculation engine for identical inputs", async () => {
    const { calculateHyroxWorkload } = await import("@/lib/hyrox-workload");
    const people = roster(8);
    const ev = event({ photographers: people, days: [day(D1)] });
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    const result = generateHyroxRotation(ev, cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    const participation = cfg.photographers.map((p) => ({ tag: p.tag, eligible: p.eligible, unavailable: p.unavailable, jumperDates: [] }));
    const scopeUnits = [{ date: D1, shift: 0 }];
    const recalculated = calculateHyroxWorkload({ ...ev, hyrox: result.hyrox }, {
      config: cfg.workload,
      participation,
      scopeUnits,
    });
    expect(recalculated).toEqual(result.summary.workloadIntelligence);
  });

  it("exposes a current-vs-generated fairness comparison with disclosed soft targets", () => {
    const people = roster(8);
    const ev = event({ photographers: people, days: [day(D1)] });
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    const result = generateHyroxRotation(ev, cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    const fairness = result.summary.fairness;
    expect(fairness).toBeTruthy();
    expect(fairness!.generated.comparableCount).toBeGreaterThan(0);
    expect(fairness!.targets.map((target) => target.key)).toEqual(["net-spread", "workload-range", "consecutive-repeats"]);
    // The pre-existing tactic here is empty, so it must not be presented as a
    // meaningful low-workload baseline.
    expect(fairness!.currentReliable).toBe(false);
    expect(fairness!.generated.consecutiveDayRepeats).toBeGreaterThanOrEqual(0);
  });

  it("uses persisted event workload configuration when the generation request omits it", () => {
    const people = roster(8);
    const baseEvent = event({ photographers: people, days: [day(D1)] });
    const ev = { ...baseEvent, hyroxWorkload: { timing: { firstWaveStart: "09:00" }, difficultyOverrides: { sledPush: 4 } } };
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    delete cfg.workload;
    const result = generateHyroxRotation(ev, cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(result.summary.workloadIntelligence?.config.timing?.firstWaveStart).toBe("09:00");
    expect(result.summary.workloadIntelligence?.config.difficultyOverrides?.sledPush).toBe(4);
  });

  it("changes the protected preview basis when workload-relevant inputs change", () => {
    const people = roster(8);
    const ev = event({ photographers: people, days: [day(D1)] });
    const cfg = configFor(people, [{ date: D1, shifts: [0] }]);
    const base = rotationBasisFingerprint(ev, cfg);
    const changedDifficulty = structuredClone(cfg);
    changedDifficulty.workload = { difficultyOverrides: { sledPush: 4 } };
    expect(rotationBasisFingerprint(ev, changedDifficulty)).not.toBe(base);
    const changedTiming = structuredClone(cfg);
    changedTiming.workload = { timing: { firstWaveStart: "09:00" } };
    expect(rotationBasisFingerprint(ev, changedTiming)).not.toBe(base);
    // Fallback path: when the request omits workload assumptions, the persisted
    // event configuration is the effective solver input, so editing it must
    // invalidate the preview.
    const changedEvent = { ...ev, hyroxWorkload: { difficultyOverrides: { wallBall: 5 } } };
    expect(rotationBasisFingerprint(changedEvent, cfg)).not.toBe(base);
    // Explicit path: when the request carries the assumptions (the UI always
    // does), they are the exact solver input — saving or editing the persisted
    // event copy is not an independent input and must not spuriously stale the
    // preview.
    const explicit = structuredClone(cfg);
    explicit.workload = { difficultyOverrides: { sledPush: 5 } };
    const explicitBase = rotationBasisFingerprint(ev, explicit);
    expect(rotationBasisFingerprint(changedEvent, explicit)).toBe(explicitBase);
  });

  it("reduces consecutive difficult-station exposure when feasible", () => {
    const people = roster(16);
    const make = (avoid: boolean) => {
      const input = benchEventAndConfig(people, "legacy-count");
      input.cfg.options.avoidConsecutiveDays = false;
      input.cfg.options.avoidSameDayRepeats = false;
      input.cfg.options.avoidSeparateRepeats = false;
      input.cfg.options.balanceWorkload = false;
      input.cfg.options.balanceWorkingHours = false;
      input.cfg.options.balanceWeightedWorkload = false;
      input.cfg.options.avoidHardStationSequences = avoid;
      return generateHyroxRotation(input.ev, input.cfg);
    };
    const hard = new Set([1, 2, 7]);
    const hardToHard = (result: ReturnType<typeof generateHyroxRotation>) => result.cells
      .filter((cell) => cell.shift === 0 && hard.has(cell.stationIndex))
      .reduce((count, cell) => count + cell.after.filter((tag) =>
        result.cells.some((other) => other.date === cell.date && other.shift === 1 && hard.has(other.stationIndex) && other.after.includes(tag))
      ).length, 0);
    const baseline = make(false);
    const aware = make(true);
    expect(baseline.ok, JSON.stringify(baseline.problems)).toBe(true);
    expect(aware.ok, JSON.stringify(aware.problems)).toBe(true);
    expect(hardToHard(baseline)).toBeGreaterThan(0);
    expect(hardToHard(aware)).toBeLessThan(hardToHard(baseline));
    expect(aware.summary.filledSlots).toBe(baseline.summary.filledSlots);
  });

  it("marks limited availability separately instead of comparing it as a full-event schedule", () => {
    const people = roster(8);
    const cfg = configFor(people, [{ date: D1, shifts: [0] }, { date: D2, shifts: [0] }]);
    cfg.photographers.find((p) => p.tag === "AA")!.unavailable = [`${D2}|0`];
    const result = generateHyroxRotation(event({ photographers: people, days: [day(D1), day(D2)], endDate: D2 }), cfg);
    expect(result.ok, JSON.stringify(result.problems)).toBe(true);
    expect(assigned(result, D2, 0, 0)).not.toContain("AA");
    const aa = result.summary.workloadIntelligence?.rows.find((row) => row.tag === "AA");
    expect(aa?.availabilityLimited).toBe(true);
    expect(aa?.comparable).toBe(false);
  });

  it("is deterministic for identical workload-aware inputs", () => {
    const people = roster(16);
    const input = benchEventAndConfig(people, "workload-aware");
    const a = generateHyroxRotation(input.ev, input.cfg);
    const b = generateHyroxRotation(input.ev, input.cfg);
    expect(a.resultFingerprint).toBe(b.resultFingerprint);
    expect(a.cells).toEqual(b.cells);
    expect(a.summary.workloadIntelligence).toEqual(b.summary.workloadIntelligence);
    expect(a.summary.optimization).toEqual(b.summary.optimization);
  });
});
