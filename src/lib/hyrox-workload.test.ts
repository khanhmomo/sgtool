import { describe, expect, it } from "vitest";
import type { HyroxDayPlan, HyroxWorkloadConfig, Photographer } from "@/types";
import { defaultHyroxTactic, hyroxStationsForType } from "@/lib/hyrox-stations";
import {
  calculateHyroxWorkload,
  formatWorkloadScore,
  normalizeHyroxWorkloadConfig,
} from "@/lib/hyrox-workload";

const D1 = "2026-06-20";
const STATIONS = hyroxStationsForType("HYROX");

function person(tag: string): Photographer {
  return { id: `p-${tag}`, acronym: tag, name: `Photographer ${tag}`, phone: "", email: "", role: "Photographer", vehicle: "", notes: "" };
}

function day(date = D1, shifts = 1): HyroxDayPlan {
  const tactic = defaultHyroxTactic(STATIONS);
  while (tactic.shifts.length < shifts) {
    tactic.shifts.push(STATIONS.map((station) => ({ station, photographers: [], ls: [], breaks: [], cover: [], note: "" })));
  }
  return { date, callTime: "", published: false, tactic };
}

function event(days: HyroxDayPlan[], photographers = [person("AA"), person("BB"), person("CC")]) {
  return { type: "HYROX", date: D1, endDate: days[days.length - 1]?.date || D1, photographers, hyrox: days };
}

function assign(d: HyroxDayPlan, shift: number, stationIndex: number, photographers: string[]) {
  d.tactic.shifts[shift][stationIndex].photographers = photographers;
}

function config(patch: Partial<HyroxWorkloadConfig> = {}): HyroxWorkloadConfig {
  return normalizeHyroxWorkloadConfig({
    timing: {
      firstWaveStart: "08:00",
      lastWaveStart: "19:00",
      expectedFinish: "22:00",
      handoverTime: "15:00",
      shortestRaceMinutes: 60,
      longestRaceMinutes: 180,
    },
    ...patch,
  });
}

describe("HYROX workload calculation", () => {
  it("gives equal shift counts different net time when edge-station coverage is longer", () => {
    const d = day(D1, 2);
    assign(d, 0, 0, ["AA"]); // SkiErg shift 1
    assign(d, 1, 7, ["AA"]); // Wall Ball shift 2
    assign(d, 0, 4, ["BB"]); // Rowing shift 1
    assign(d, 1, 3, ["BB"]); // Burpees shift 2
    const result = calculateHyroxWorkload(event(d ? [d] : [d]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    const bb = result.rows.find((r) => r.tag === "BB")!;
    expect(aa.days[0].assignments).toHaveLength(2);
    expect(bb.days[0].assignments).toHaveLength(2);
    expect(aa.netMinutes).toBeGreaterThan(bb.netMinutes);
  });

  it("gives equal net hours different workload scores by station difficulty", () => {
    const d = day();
    assign(d, 0, 1, ["AA"]); // Sled Push, difficulty 5
    assign(d, 0, 0, ["BB"]); // SkiErg, difficulty 2
    const cfg = config();
    cfg.timing!.stationCoverage = {
      sledPush: { start: "08:00", end: "20:00" },
      skiErg: { start: "08:00", end: "20:00" },
    };
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    const bb = result.rows.find((r) => r.tag === "BB")!;
    expect(aa.netMinutes).toBe(bb.netMinutes);
    expect(formatWorkloadScore(aa.weightedCentiminutes)).toBe("24.0");
    expect(formatWorkloadScore(bb.weightedCentiminutes)).toBe("15.0");
    expect(aa.weightedCentiminutes).toBeGreaterThan(bb.weightedCentiminutes);
  });

  it("uses the event's persisted workload configuration when no explicit calculation config is passed", () => {
    const d = day();
    assign(d, 0, 1, ["AA"]); // Sled Push
    const persisted = config({ difficultyOverrides: { sledPush: 1 } });
    persisted.timing!.stationCoverage = { sledPush: { start: "08:00", end: "18:00" } };
    const result = calculateHyroxWorkload({ ...event([d]), hyroxWorkload: persisted });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(600);
    expect(formatWorkloadScore(aa.weightedCentiminutes)).toBe("10.0");
  });

  it("uses one-sided station coverage overrides while labelling the other edge as estimated", () => {
    const d = day();
    assign(d, 0, 1, ["AA"]); // Sled Push
    const base = calculateHyroxWorkload(event([d]), { config: config() });
    const baseItem = base.rows.find((r) => r.tag === "AA")!.days[0].assignments[0];
    const cfg = config();
    cfg.timing!.stationCoverage = { sledPush: { start: "09:00" } };
    const partial = calculateHyroxWorkload(event([d]), { config: cfg });
    const item = partial.rows.find((r) => r.tag === "AA")!.days[0].assignments[0];
    expect(item.startMinute).toBe(540);
    expect(item.endMinute).toBe(baseItem.endMinute);
    expect(item.timingSource).toBe("estimated");
  });

  it("deducts multiple non-overlapping breaks exactly once", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    d.tactic.shifts[0][4].breaks = [
      { start: "10:00", end: "11:00" },
      { start: "12:00", end: "12:30" },
    ];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.breakMinutes).toBe(90);
    expect(aa.netMinutes).toBe(720 - 90);
  });

  it("merges overlapping breaks instead of double-deducting them", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    d.tactic.shifts[0][4].breaks = [
      { start: "10:00", end: "11:00" },
      { start: "10:30", end: "11:30" },
    ];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.breakMinutes).toBe(90);
  });

  it("does not deduct breaks outside the assignment coverage window", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    d.tactic.shifts[0][4].breaks = [{ start: "21:00", end: "22:00" }];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.breakMinutes).toBe(0);
    expect(aa.netMinutes).toBe(720);
  });

  it("counts scheduled cover work for the covering photographer with the covered station difficulty", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    d.tactic.shifts[0][4].breaks = [{ start: "10:00", end: "11:00" }];
    d.tactic.shifts[0][4].cover = ["BB"];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    const bb = result.rows.find((r) => r.tag === "BB")!;
    expect(aa.breakMinutes).toBe(60);
    expect(bb.coverMinutes).toBe(60);
    expect(bb.netMinutes).toBe(60);
    expect(bb.weightedCentiminutes).toBe(60 * 150); // rowing difficulty 3 × 1.50
  });

  it("does not count a photographer as resting while covering in the same interval", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    // Future/explicit owner fields are optional compatibility input. This row
    // deliberately makes BB both break owner and cover to verify cover priority.
    d.tactic.shifts[0][4].breaks = [{ start: "10:00", end: "11:00", photographer: "BB", cover: "BB" } as never];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const bb = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "BB")!;
    expect(bb.coverMinutes).toBe(60);
    expect(bb.breakMinutes).toBe(0);
    expect(bb.netMinutes).toBe(60);
  });

  it("does not double-count overlapping working intervals", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    assign(d, 0, 3, ["AA"]);
    const cfg = config();
    cfg.timing!.stationCoverage = {
      rowing: { start: "08:00", end: "20:00" },
      burpees: { start: "08:00", end: "20:00" },
    };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(720);
    expect(aa.incompleteReasons.join(" ")).toMatch(/overlapping/);
  });

  it("marks missing timing honestly rather than fabricating precise hours", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    const cfg = config();
    cfg.timing!.firstWaveStart = "";
    cfg.timing!.expectedFinish = "";
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(0);
    expect(aa.status).toBe("incomplete");
    expect(aa.incompleteReasons.join(" ")).toMatch(/first wave start|station coverage/);
  });

  it("supports cross-midnight exact coverage windows", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    const cfg = config();
    cfg.timing!.shiftWindows = [{ start: "22:00", end: "02:00" }];
    cfg.timing!.stationCoverage = { rowing: { start: "22:00", end: "02:00" } };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(240);
  });

  it("uses a labelled preliminary break allowance only when no actual deduction exists", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    assign(d, 0, 0, ["BB"]);
    d.tactic.shifts[0][0].breaks = [{ start: "10:00", end: "10:30" }];
    const cfg = config({ preliminaryBreakMinutesPerShift: 45 });
    cfg.timing!.stationCoverage = {
      rowing: { start: "08:00", end: "20:00" },
      skiErg: { start: "08:00", end: "20:00" },
    };
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    const bb = result.rows.find((r) => r.tag === "BB")!;
    expect(aa.breakMinutes).toBe(45);
    expect(aa.estimatedBreakMinutes).toBe(45);
    expect(bb.breakMinutes).toBe(30);
    expect(bb.estimatedBreakMinutes).toBe(0);
    expect(aa.provisionalReasons.join(" ")).toMatch(/preliminary|estimated/);
  });

  it("labels untimed switch schedules instead of inventing switch intervals", () => {
    const d = day();
    assign(d, 0, 0, ["AA"]);
    d.tactic.switchGroups = [{ id: "sw1", name: "Group 1", photographers: ["AA", "BB"], stations: ["SkiErg", "Sled Push"] }];
    const result = calculateHyroxWorkload(event([d]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.status).toBe("provisional");
    expect(aa.provisionalReasons.join(" ")).toContain("untimed switch schedule");
    expect(result.assumptions.join(" ")).toContain("Switch groups do not carry times");
  });

  it("reports an unscheduled jumper as incomplete rather than zero workload", () => {
    const d = day();
    d.jumpers = ["AA"];
    const result = calculateHyroxWorkload(event([d]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(0);
    expect(aa.status).toBe("incomplete");
    expect(aa.incompleteReasons.join(" ")).toMatch(/jumper cover or standby/);
  });

  it("counts a manual external-station photographer assignment as unscored work rather than zero", () => {
    const d = day();
    assign(d, 0, 5, ["AA"]); // Farmers Carry remains outside generated rotation, but manual work is still work.
    const result = calculateHyroxWorkload(event([d]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBeGreaterThan(0);
    expect(aa.weightedCentiminutes).toBe(0);
    expect(aa.unscoredMinutes).toBe(aa.netMinutes);
    expect(aa.status).toBe("incomplete");
    expect(aa.incompleteReasons.join(" ")).toContain("no difficulty rating");
  });

  it("handles unknown station variants explicitly without inventing a difficulty", () => {
    const d = day();
    d.tactic.shifts[0].push({ station: "Mystery Zone", photographers: ["AA"], ls: [], breaks: [], cover: [], note: "" });
    const cfg = config();
    cfg.timing!.shiftWindows = [{ start: "08:00", end: "20:00" }];
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(720);
    expect(aa.unscoredMinutes).toBe(720);
    expect(aa.status).toBe("incomplete");
    expect(aa.incompleteReasons.join(" ")).toMatch(/difficulty|unknown station/);
  });

  it("uses explicit matrix cover assignments and does not count cover as rest", () => {
    const d = day();
    assign(d, 0, 0, ["AA"]); // SkiErg is one of the matrix-managed first stations
    d.tactic.breaks = [{ rows: { SkiErg: [{ start: "10:00", end: "11:00", cover: "BB" }] } }];
    const cfg = config();
    cfg.timing!.stationCoverage = { skiErg: { start: "08:00", end: "20:00" } };
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    const bb = result.rows.find((r) => r.tag === "BB")!;
    expect(aa.breakMinutes).toBe(60);
    expect(aa.netMinutes).toBe(720 - 60);
    expect(bb.coverMinutes).toBe(60);
    expect(bb.breakMinutes).toBe(0);
    expect(bb.netMinutes).toBe(60);
  });

  it("reports cover without a valid interval as unscheduled rather than fabricating minutes", () => {
    const d = day();
    assign(d, 0, 4, ["AA"]);
    d.tactic.shifts[0][4].cover = ["BB"];
    const cfg = config();
    cfg.timing!.stationCoverage = { rowing: { start: "08:00", end: "20:00" } };
    const bb = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "BB")!;
    expect(bb.netMinutes).toBe(0);
    expect(bb.status).not.toBe("complete");
  });

  it("counts rostered LS assignments as unscored net work instead of zero", () => {
    const d = day();
    d.tactic.shifts[0][5].ls = ["AA", "EXTERNAL"]; // Farmers Carry LS drop zone; EXTERNAL is not rostered.
    const cfg = config();
    cfg.timing!.stationCoverage = { farmersCarry: { start: "08:00", end: "20:00" } };
    const result = calculateHyroxWorkload(event([d]), { config: cfg });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(720);
    expect(aa.lsMinutes).toBe(720);
    expect(aa.weightedCentiminutes).toBe(0);
    expect(aa.unscoredMinutes).toBe(720);
    expect(aa.status).toBe("incomplete");
    expect(aa.incompleteReasons.join(" ")).toContain("LS work");
    expect(result.rows.some((r) => r.tag === "EXTERNAL")).toBe(false);
  });

  it("keeps LS time unscored even at a rated photography station", () => {
    const d = day();
    d.tactic.shifts[0][1].ls = ["AA"]; // Sled Push is difficulty 5 for photographers, not for LS operation.
    const cfg = config();
    cfg.timing!.stationCoverage = { sledPush: { start: "08:00", end: "20:00" } };
    const aa = calculateHyroxWorkload(event([d]), { config: cfg }).rows.find((r) => r.tag === "AA")!;
    expect(aa.netMinutes).toBe(720);
    expect(aa.weightedCentiminutes).toBe(0);
    expect(aa.days[0].assignments[0].difficulty).toBeNull();
  });
});

describe("HYROX repetition detection", () => {
  const D2 = "2026-06-21";
  const D4 = "2026-06-23";

  it("detects consecutive-day repetition across different shift indices", () => {
    const d1 = day(D1, 2);
    const d2 = day(D2, 2);
    assign(d1, 1, 7, ["AA"]); // Wall Ball, day 1, shift 2
    assign(d2, 0, 7, ["AA"]); // Wall Ball, day 2, shift 1
    const result = calculateHyroxWorkload(event([d1, d2]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.consecutiveDayRepeats).toBe(1);
    expect(aa.sameDayRepeats).toBe(0);
    expect(aa.separateDayRepeats).toBe(0);
  });

  it("does not treat non-consecutive calendar days as consecutive repetitions", () => {
    const d1 = day(D1, 1);
    const d4 = day(D4, 1);
    assign(d1, 0, 7, ["AA"]);
    assign(d4, 0, 7, ["AA"]);
    const result = calculateHyroxWorkload(event([d1, d4]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.consecutiveDayRepeats).toBe(0);
    expect(aa.separateDayRepeats).toBe(1);
  });

  it("detects same-day cross-shift repetition as a distinct category", () => {
    const d1 = day(D1, 2);
    assign(d1, 0, 7, ["AA"]);
    assign(d1, 1, 7, ["AA"]);
    const result = calculateHyroxWorkload(event([d1]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.sameDayRepeats).toBe(1);
    expect(aa.consecutiveDayRepeats).toBe(0);
    expect(aa.separateDayRepeats).toBe(0);
  });

  it("explains each repetition with station, kind and exact occurrences", () => {
    const d1 = day(D1, 2);
    const d2 = day(D2, 2);
    assign(d1, 1, 7, ["AA"]); // Wall Ball day 1 shift 2
    assign(d2, 0, 7, ["AA"]); // Wall Ball day 2 shift 1
    const result = calculateHyroxWorkload(event([d1, d2]), { config: config() });
    const aa = result.rows.find((r) => r.tag === "AA")!;
    expect(aa.repeatDetails).toHaveLength(1);
    const detail = aa.repeatDetails[0];
    expect(detail.kind).toBe("consecutive-day");
    expect(detail.stationIndex).toBe(7);
    expect(detail.occurrences).toEqual([
      { date: D1, shift: 1 },
      { date: D2, shift: 0 },
    ]);
  });
});
