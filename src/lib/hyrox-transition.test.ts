import { describe, expect, it } from "vitest";
import type { HyroxStationPlan } from "@/types";
import { planHyroxTransition, validateHyroxSwitchCompleteness, type TransitionPreferredPattern } from "@/lib/hyrox-transition";
import { autoPopulateHyroxSwitchStationLabels, hyroxPrimaryStationPeople, hyroxSwitchScheduleWarnings, hyroxSwitchStartDependencies, stripHyroxSwitchSchedulingMetadata, switchPositionMembers } from "@/lib/hyrox-switch";

const STATIONS = [
  "SkiErg", "Sled Push", "Sled Pull", "Burpees", "Rowing", "Farmers Carry",
  "Sandbag Lunges", "Wall Ball", "Finish", "Hero Wall", "LS Arch",
];

function rows(entries: [number, string[]][]): HyroxStationPlan[] {
  return entries.map(([stationIndex, photographers]) => ({
    station: STATIONS[stationIndex],
    photographers,
    ls: [],
    breaks: [],
    cover: [],
    note: "",
  }));
}

function plan(input: {
  shift1: [number, string[]][];
  shift2: [number, string[]][];
  jumpers?: string[];
  shootingIndexes?: number[];
  shift1Breaks?: Record<number, { start: string; end: string }[]>;
  handoverTime?: string;
  preferredPattern?: TransitionPreferredPattern;
}) {
  const first = rows(input.shift1);
  for (const row of first) {
    const configured = input.shift1Breaks?.[STATIONS.indexOf(row.station)];
    if (configured) row.breaks = configured;
  }
  return planHyroxTransition({
    date: "2026-06-20",
    stations: STATIONS,
    shootingIndexes: input.shootingIndexes || [0, 1, 2, 3, 4, 6, 7, 8, 9],
    shift1: first,
    shift2: rows(input.shift2),
    jumpers: input.jumpers || [],
    handoverTime: input.handoverTime,
    preferredPattern: input.preferredPattern,
  });
}

/** Independent two-station reciprocal exchanges used by the dependency-graph
    regression scenarios. pairCount is capped at five so every fixture uses
    distinct station indexes from the existing test station list. */
function reciprocalPairInput(pairCount: number) {
  const shift1: [number, string[]][] = [];
  const shift2: [number, string[]][] = [];
  const shootingIndexes: number[] = [];
  for (let index = 0; index < pairCount; index++) {
    const firstStation = index * 2;
    const secondStation = firstStation + 1;
    shift1.push([firstStation, [`A${index + 1}`]], [secondStation, [`B${index + 1}`]]);
    shift2.push([firstStation, [`B${index + 1}`]], [secondStation, [`A${index + 1}`]]);
    shootingIndexes.push(firstStation, secondStation);
  }
  return { shift1, shift2, shootingIndexes };
}

describe("SG-21 HYROX transition planner regression scenarios", () => {
  it("batches two simultaneous movers when rolling-break coverage permits and balances follow-up cycles", () => {
    const result = plan({
      shift1: [
        [0, ["AA", "BB", "CC", "DD"]],
        [1, ["EE", "FF", "GG", "HH"]],
      ],
      shift2: [
        [0, ["EE", "FF", "GG", "HH"]],
        [1, ["AA", "BB", "CC", "DD"]],
      ],
      jumpers: ["J1", "J2"],
      shootingIndexes: [0, 1],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(2);
    expect(result.cycles.every((cycle) => cycle.batches.every((batch) => batch.photographers.length === 2))).toBe(true);
    expect(new Set(result.cycles.map((cycle) => cycle.jumper))).toEqual(new Set(["J1", "J2"]));
    const rowsOut = result.switchGroups.filter((group) => !group.separator);
    expect(rowsOut).toHaveLength(2);
    expect(rowsOut.every((group) => group.batchMembers?.[0]?.length === 1 && group.batchMembers?.[1]?.length === 1)).toBe(true);
    expect(result.metrics.coverageConflictCount).toBe(0);
  });


  it("counts a timed station break at handover when deciding simultaneous release capacity", () => {
    const result = plan({
      shift1: [
        [0, ["AA", "BB", "CC", "DD"]],
        [1, ["EE", "FF", "GG", "HH"]],
      ],
      shift2: [
        [0, ["EE", "FF", "GG", "HH"]],
        [1, ["AA", "BB", "CC", "DD"]],
      ],
      jumpers: ["J1", "J2"],
      shootingIndexes: [0, 1],
      shift1Breaks: { 0: [{ start: "09:45", end: "10:15" }], 1: [{ start: "09:45", end: "10:15" }] },
      handoverTime: "10:00",
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.assumptions.find((item) => item.station === "SkiErg")?.estimatedOnBreak).toBe(1);
    expect(result.cycles.every((cycle) => cycle.batches.every((batch) => batch.photographers.length === 1))).toBe(true);
  });

  it("starts independent reciprocal exchanges simultaneously on different jumpers", () => {
    const result = plan({
      shift1: [
        [0, ["AA"]],
        [1, ["BB"]],
        [6, ["CC"]],
        [7, ["DD"]],
      ],
      shift2: [
        [0, ["BB"]],
        [1, ["AA"]],
        [6, ["DD"]],
        [7, ["CC"]],
      ],
      jumpers: ["J1", "J2"],
      shootingIndexes: [0, 1, 6, 7],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(2);
    expect(result.cycles.every((cycle) => cycle.startStage === 0)).toBe(true);
    expect(new Set(result.cycles.map((cycle) => cycle.jumper))).toEqual(new Set(["J1", "J2"]));
    expect(result.metrics.parallelStartCount).toBe(2);
    expect(result.switchGroups.some((group) => group.separator && /PARALLEL START/.test(group.name))).toBe(true);
  });

  it("serializes four independent closed exchanges as simultaneous rows without cross-group dependencies", () => {
    const fixture = reciprocalPairInput(4);
    const result = plan({ ...fixture, jumpers: ["BIC", "NNG", "NP", "NTA"] });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const rowsOut = result.switchGroups.filter((group) => !group.separator);
    expect(rowsOut).toHaveLength(4);
    expect(rowsOut.every((group) => group.startStage === 0)).toBe(true);
    expect(new Set(rowsOut.map((group) => group.startJumper))).toEqual(new Set(["BIC", "NNG", "NP", "NTA"]));
    for (const group of rowsOut) {
      expect(group.jumperReleasedByGroupId).toBe(group.id);
      expect(group.jumperReleasedAtStage).toBe(group.endStage);
      expect(group.startAfterGroupIds || []).toEqual([]);
      expect(hyroxSwitchStartDependencies(group, rowsOut)).toEqual([]);
    }
    expect(result.completeness.complete, JSON.stringify(result.completeness.issues)).toBe(true);
  });

  it("serializes a fifth follow-up reuse as a one-directional stable dependency on the actual releasing group", () => {
    const fixture = reciprocalPairInput(5);
    const result = plan({ ...fixture, jumpers: ["BIC", "NNG", "NP", "NTA"] });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const rowsOut = result.switchGroups.filter((group) => !group.separator);
    expect(rowsOut).toHaveLength(5);
    const initialRows = rowsOut.filter((group) => group.startStage === 0);
    const followUpRows = rowsOut.filter((group) => (group.startStage || 0) > 0);
    expect(initialRows).toHaveLength(4);
    expect(followUpRows).toHaveLength(1);
    expect(new Set(initialRows.map((group) => group.startJumper)).size).toBe(4);

    const followUp = followUpRows[0];
    const dependencyIds = followUp.startAfterGroupIds || [];
    expect(dependencyIds).toHaveLength(1);
    expect(new Set(dependencyIds).size).toBe(dependencyIds.length);
    const releasing = rowsOut.find((group) => group.id === dependencyIds[0]);
    expect(releasing).toBeTruthy();
    expect(releasing?.startStage).toBe(0);
    expect(releasing?.startJumper).toBe(followUp.startJumper);
    expect(releasing?.releaseJumper).toBe(followUp.startJumper);
    expect(releasing?.endStage).toBeLessThanOrEqual(followUp.startStage || 0);
    expect(releasing?.startAfterGroupIds || []).toEqual([]);
    expect(hyroxSwitchStartDependencies(followUp, rowsOut)).toEqual([{
      id: releasing?.id,
      name: releasing?.name,
      jumper: followUp.startJumper,
    }]);
    expect(hyroxSwitchStartDependencies(releasing!, rowsOut)).toEqual([]);
    expect(rowsOut.filter((group) => hyroxSwitchStartDependencies(group, rowsOut).length)).toHaveLength(1);

    const independent = validateHyroxSwitchCompleteness({
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: fixture.shootingIndexes,
      shift1: rows(fixture.shift1),
      shift2: rows(fixture.shift2),
      jumpers: ["BIC", "NNG", "NP", "NTA"],
      switchGroups: result.switchGroups,
    });
    expect(independent.complete, JSON.stringify(independent.issues)).toBe(true);
    expect(independent.coveredCount).toBe(independent.expectedCount);
  });

  it("never infers a start dependency solely because another row shares the same jumper identity", () => {
    const earlier = {
      id: "manual-earlier",
      name: "Group 4 — Jumper NTA",
      photographers: ["AA", "BB", "NTA"],
      stations: [STATIONS[0], STATIONS[1], STATIONS[0]],
      startJumper: "NTA",
      releaseJumper: "NTA",
    };
    const later = {
      id: "manual-later",
      name: "Group 5 — Jumper NTA",
      photographers: ["CC", "DD", "NTA"],
      stations: [STATIONS[2], STATIONS[3], STATIONS[2]],
      startJumper: "NTA",
      releaseJumper: "NTA",
    };
    expect(hyroxSwitchStartDependencies(earlier, [earlier, later])).toEqual([]);
    expect(hyroxSwitchStartDependencies(later, [earlier, later])).toEqual([]);
  });

  it("chains reuse of one jumper across three sequential groups without reverse or transitive dependencies", () => {
    const fixture = reciprocalPairInput(3);
    const result = plan({ ...fixture, jumpers: ["NTA"] });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const rowsOut = result.switchGroups.filter((group) => !group.separator);
    expect(rowsOut).toHaveLength(3);
    expect(rowsOut.map((group) => group.startJumper)).toEqual(["NTA", "NTA", "NTA"]);
    expect(rowsOut.map((group) => group.startStage)).toEqual([0, 2, 4]);
    expect(rowsOut[0].startAfterGroupIds || []).toEqual([]);
    expect(rowsOut[1].startAfterGroupIds).toEqual([rowsOut[0].id]);
    expect(rowsOut[2].startAfterGroupIds).toEqual([rowsOut[1].id]);
    expect(rowsOut[0].startAfterGroupIds || []).not.toContain(rowsOut[2].id);
    expect(hyroxSwitchStartDependencies(rowsOut[2], rowsOut).map((dependency) => dependency.id)).toEqual([rowsOut[1].id]);
  });

  it("rejects circular, self, duplicated, missing and concurrent serialized jumper dependencies", () => {
    const fixture = reciprocalPairInput(3);
    const valid = plan({ ...fixture, jumpers: ["NTA"] });
    expect(valid.ok, JSON.stringify(valid.issues)).toBe(true);
    const validRows = valid.switchGroups.filter((group) => !group.separator);
    const cloneRows = () => JSON.parse(JSON.stringify(validRows)) as typeof validRows;
    const base = {
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: fixture.shootingIndexes,
      shift1: rows(fixture.shift1),
      shift2: rows(fixture.shift2),
      jumpers: ["NTA"],
    };

    const circularRows = cloneRows();
    circularRows[0].startAfterGroupIds = [circularRows[2].id];
    circularRows[2].startAfterGroupIds = [circularRows[0].id];
    const circular = validateHyroxSwitchCompleteness({ ...base, switchGroups: circularRows });
    expect(circular.complete).toBe(false);
    expect(circular.issues.some((issue) => issue.code === "transition-dependency-circular-start-dependency")).toBe(true);
    expect(circular.issues.some((issue) => issue.code === "transition-dependency-future-group")).toBe(true);

    const selfRows = cloneRows();
    selfRows[1].startAfterGroupIds = [selfRows[1].id];
    const self = validateHyroxSwitchCompleteness({ ...base, switchGroups: selfRows });
    expect(self.issues.some((issue) => issue.code === "transition-dependency-self-dependency")).toBe(true);

    const duplicatedRows = cloneRows();
    duplicatedRows[1].startAfterGroupIds = [duplicatedRows[0].id, duplicatedRows[0].id];
    const duplicated = validateHyroxSwitchCompleteness({ ...base, switchGroups: duplicatedRows });
    expect(duplicated.issues.some((issue) => issue.code === "transition-dependency-duplicate-dependency")).toBe(true);

    const missingRows = cloneRows();
    delete missingRows[1].startAfterGroupIds;
    const missing = validateHyroxSwitchCompleteness({ ...base, switchGroups: missingRows });
    expect(missing.issues.some((issue) => issue.code === "transition-dependency-missing-reuse-dependency" && issue.subject === "NTA")).toBe(true);

    const concurrentRows = cloneRows();
    concurrentRows[1].startStage = 0;
    const concurrent = validateHyroxSwitchCompleteness({ ...base, switchGroups: concurrentRows });
    expect(concurrent.issues.some((issue) => issue.code === "transition-dependency-concurrent-jumper-use" && issue.subject === "NTA")).toBe(true);
  });

  it("keeps manually edited rows without provenance in legacy compatibility mode instead of blocking them as malformed generated rows", () => {
    const fixture = reciprocalPairInput(3);
    const generated = plan({ ...fixture, jumpers: ["NTA"] });
    expect(generated.ok, JSON.stringify(generated.issues)).toBe(true);
    const strippedRows = generated.switchGroups
      .filter((group) => !group.separator)
      .map(stripHyroxSwitchSchedulingMetadata);
    const manual = validateHyroxSwitchCompleteness({
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: fixture.shootingIndexes,
      shift1: rows(fixture.shift1),
      shift2: rows(fixture.shift2),
      jumpers: ["NTA"],
      switchGroups: strippedRows,
    });
    expect(manual.complete, JSON.stringify(manual.issues)).toBe(true);
    expect(manual.issues.some((issue) => issue.code.startsWith("transition-dependency-"))).toBe(false);
  });

  it("represents unequal staffing as an open handover path with an explicit terminal station", () => {
    const result = plan({
      shift1: [
        [0, ["AA"]],
        [1, ["BB"]],
      ],
      shift2: [
        [1, ["AA"]],
        [2, ["BB"]],
      ],
      shootingIndexes: [0, 1, 2],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.metrics.openPathCount).toBe(1);
    const row = result.switchGroups.find((group) => !group.separator);
    expect(row?.terminalStation).toBe("Sled Pull");
    expect(row?.photographers).toEqual(["AA", "BB"]);
    expect(row?.stations).toEqual(["SkiErg", "Sled Push"]);
    expect(result.switchNote).toContain("terminal station");
  });

  it("refuses to call a closed cycle operationally valid without temporary jumper coverage", () => {
    const result = plan({
      shift1: [
        [3, ["AA"]],
        [4, ["BB"]],
      ],
      shift2: [
        [3, ["BB"]],
        [4, ["AA"]],
      ],
      shootingIndexes: [3, 4],
    });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "no-jumper-available")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "transition-coverage-violation")).toBe(true);
  });

  it("serializes closed cycles using the jumper as the final endpoint rather than inventing a second jumper", () => {
    const result = plan({
      shift1: [
        [3, ["AA"]],
        [4, ["BB"]],
      ],
      shift2: [
        [3, ["BB"]],
        [4, ["AA"]],
      ],
      jumpers: ["JMP"],
      shootingIndexes: [3, 4],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const row = result.switchGroups.find((group) => !group.separator);
    expect(row?.photographers).toEqual(["AA", "BB", "JMP"]);
    expect(row?.stations).toEqual(["Burpees", "Rowing", "Burpees"]);
    expect(row?.photographers.filter((tag) => tag === "JMP")).toHaveLength(1);
    expect(result.switchNote).toContain("not an additional person");
  });


  it("splits a six-station closed cycle into concurrent multi-jumper segments with cross-group releases", () => {
    const result = plan({
      shift1: [
        [1, ["AA"]],
        [9, ["BB"]],
        [7, ["CC"]],
        [8, ["DD"]],
        [3, ["EE"]],
        [2, ["FF"]],
      ],
      shift2: [
        [1, ["FF"]],
        [9, ["AA"]],
        [7, ["BB"]],
        [8, ["CC"]],
        [3, ["DD"]],
        [2, ["EE"]],
      ],
      jumpers: ["J1", "J2", "J3"],
      shootingIndexes: [1, 9, 7, 8, 3, 2],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(3);
    expect(result.cycles.every((cycle) => cycle.kind === "segment")).toBe(true);
    expect(result.cycles.every((cycle) => cycle.durationStages === 2 && cycle.startStage === 0)).toBe(true);
    expect(new Set(result.cycles.map((cycle) => cycle.jumper))).toEqual(new Set(["J1", "J2", "J3"]));
    expect(new Set(result.cycles.map((cycle) => cycle.releaseJumper))).toEqual(new Set(["J1", "J2", "J3"]));
    expect(result.cycles.every((cycle) => cycle.jumper && cycle.releaseJumper && cycle.jumper !== cycle.releaseJumper)).toBe(true);
    expect(result.metrics.maxConcurrentJumpers).toBe(3);
    expect(result.metrics.longestChainStages).toBe(2);
    const rowsOut = result.switchGroups.filter((group) => !group.separator);
    expect(rowsOut).toHaveLength(3);
    for (const row of rowsOut) {
      expect(row.startJumper).toBeTruthy();
      expect(row.releaseJumper).toBeTruthy();
      expect(row.startJumper).not.toBe(row.releaseJumper);
      expect(row.photographers[row.photographers.length - 1]).toBe(row.releaseJumper);
      expect(row.startStage).toBe(0);
      expect(row.startAfterGroupIds || []).toEqual([]);
      expect(row.jumperReleasedByGroupId).toBeTruthy();
      expect(row.jumperReleasedByGroupId).not.toBe(row.id);
      expect(rowsOut.some((candidate) => candidate.id === row.jumperReleasedByGroupId)).toBe(true);
      expect(hyroxSwitchStartDependencies(row, rowsOut)).toEqual([]);
    }
  });

  it("keeps and discloses an unavoidably long chain when too few jumpers are confirmed", () => {
    const result = plan({
      shift1: [
        [1, ["AA"]],
        [9, ["BB"]],
        [7, ["CC"]],
        [8, ["DD"]],
        [3, ["EE"]],
        [2, ["FF"]],
      ],
      shift2: [
        [1, ["FF"]],
        [9, ["AA"]],
        [7, ["BB"]],
        [8, ["CC"]],
        [3, ["DD"]],
        [2, ["EE"]],
      ],
      jumpers: ["J1"],
      shootingIndexes: [1, 9, 7, 8, 3, 2],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0].kind).toBe("closed");
    expect(result.metrics.longestChainStages).toBe(6);
    expect(result.metrics.longChainCount).toBe(1);
    expect(result.metrics.maxConcurrentJumpers).toBe(1);
    expect(result.warnings.some((warning) => warning.includes("four handovers"))).toBe(true);
  });

  it("allocates initial jumpers jointly across independent cycles and decomposition", () => {
    const result = plan({
      shift1: [
        [1, ["AA"]],
        [9, ["BB"]],
        [7, ["CC"]],
        [8, ["DD"]],
        [3, ["EE"]],
        [2, ["FF"]],
        [0, ["GG"]],
        [4, ["HH"]],
      ],
      shift2: [
        [1, ["FF"]],
        [9, ["AA"]],
        [7, ["BB"]],
        [8, ["CC"]],
        [3, ["DD"]],
        [2, ["EE"]],
        [0, ["HH"]],
        [4, ["GG"]],
      ],
      jumpers: ["J1", "J2", "J3", "J4"],
      shootingIndexes: [1, 9, 7, 8, 3, 2, 0, 4],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.metrics.initialJumperUtilization).toBe(4);
    expect(result.metrics.maxConcurrentJumpers).toBe(4);
    expect(result.initialJumperIdleReasons).toEqual([]);
    expect(result.cycles.filter((cycle) => cycle.kind === "segment")).toHaveLength(3);
    expect(result.cycles.filter((cycle) => cycle.kind === "closed")).toHaveLength(1);
    expect(result.cycles.every((cycle) => cycle.startStage === 0)).toBe(true);
    expect(new Set(result.cycles.map((cycle) => cycle.jumper))).toEqual(new Set(["J1", "J2", "J3", "J4"]));
    expect(result.metrics.longestChainStages).toBe(2);
  });

  it("uses single-handover segments when they materially reduce the critical path", () => {
    const result = plan({
      shift1: [
        [1, ["AA"]],
        [9, ["BB"]],
        [7, ["CC"]],
        [8, ["DD"]],
      ],
      shift2: [
        [1, ["DD"]],
        [9, ["AA"]],
        [7, ["BB"]],
        [8, ["CC"]],
      ],
      jumpers: ["J1", "J2", "J3", "J4"],
      shootingIndexes: [1, 9, 7, 8],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(4);
    expect(result.cycles.every((cycle) => cycle.kind === "segment" && cycle.durationStages === 1 && cycle.startStage === 0)).toBe(true);
    expect(result.metrics.initialJumperUtilization).toBe(4);
    expect(result.metrics.longestChainStages).toBe(1);
  });

  it("does not fragment into extra single-handover rows when they do not reduce the critical path", () => {
    const result = plan({
      shift1: [
        [1, ["AA"]],
        [9, ["BB"]],
        [7, ["CC"]],
        [8, ["DD"]],
        [3, ["EE"]],
        [2, ["FF"]],
      ],
      shift2: [
        [1, ["FF"]],
        [9, ["AA"]],
        [7, ["BB"]],
        [8, ["CC"]],
        [3, ["DD"]],
        [2, ["EE"]],
      ],
      jumpers: ["J1", "J2", "J3", "J4"],
      shootingIndexes: [1, 9, 7, 8, 3, 2],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.cycles).toHaveLength(3);
    expect(result.cycles.every((cycle) => cycle.durationStages === 2)).toBe(true);
    expect(result.metrics.initialJumperUtilization).toBe(3);
    expect(result.metrics.longestChainStages).toBe(2);
    expect(result.initialJumperIdleReasons).toHaveLength(1);
    expect(result.initialJumperIdleReasons[0]).toContain("one-handover fragmentation");
    expect(result.initialJumperIdleReasons[0]).toContain("critical-path benefit");
  });

  it("post-apply consistency warnings understand terminal open-path movers", () => {
    const result = plan({
      shift1: [
        [0, ["AA"]],
        [1, ["BB"]],
      ],
      shift2: [
        [1, ["AA"]],
        [2, ["BB"]],
      ],
      shootingIndexes: [0, 1, 2],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const day = {
      jumpers: [],
      tactic: {
        shifts: [rows([[0, ["AA"]], [1, ["BB"]]]), rows([[1, ["AA"]], [2, ["BB"]]] )],
        switchGroups: result.switchGroups,
        breaks: [],
        switchNote: result.switchNote,
      },
    };
    expect(hyroxSwitchScheduleWarnings(day)).toEqual([]);
    day.tactic.shifts[1] = rows([[1, ["AA"]], [2, ["CC"]]]);
    expect(hyroxSwitchScheduleWarnings(day).some((warning) => warning.includes("BB"))).toBe(true);
  });

  it("post-apply consistency warnings stay quiet for generated rows but detect later assignment edits", () => {
    const result = plan({
      shift1: [
        [3, ["AA"]],
        [4, ["BB"]],
      ],
      shift2: [
        [3, ["BB"]],
        [4, ["AA"]],
      ],
      jumpers: ["JMP"],
      shootingIndexes: [3, 4],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const day = {
      jumpers: ["JMP"],
      tactic: {
        shifts: [rows([[3, ["AA"]], [4, ["BB"]]]), rows([[3, ["BB"]], [4, ["AA"]]] )],
        switchGroups: result.switchGroups,
        breaks: [],
        switchNote: result.switchNote,
      },
    };
    expect(hyroxSwitchScheduleWarnings(day)).toEqual([]);
    day.tactic.shifts[1] = rows([[3, ["AA"]], [4, ["BB"]]]);
    expect(hyroxSwitchScheduleWarnings(day).length).toBeGreaterThan(0);
    day.tactic.shifts[1] = rows([[3, ["BB"]], [4, ["AA"]]]);
    day.jumpers = [];
    expect(hyroxSwitchScheduleWarnings(day).some((warning) => warning.includes("Daily Jumper Pool"))).toBe(true);
  });

  it("serializes mover labels as Shift 1 origins, next-position destinations and endpoint coverage stations", () => {
    const result = plan({
      shift1: [
        [3, ["AA"]],
        [4, ["BB"]],
      ],
      shift2: [
        [3, ["BB"]],
        [4, ["AA"]],
      ],
      jumpers: ["JMP"],
      shootingIndexes: [3, 4],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    const row = result.switchGroups.find((group) => !group.separator);
    expect(row).toBeTruthy();
    expect(row?.releaseJumper).toBe("JMP");
    expect(row?.photographers[row.photographers.length - 1]).toBe("JMP");
    const before = new Map([["AA", STATIONS[3]], ["BB", STATIONS[4]]]);
    const after = new Map([["AA", STATIONS[4]], ["BB", STATIONS[3]]]);
    const moverPositions = row!.photographers.length - 1;
    for (let index = 0; index < moverPositions; index++) {
      const destinationLabel = index + 1 < row!.photographers.length ? row!.stations?.[index + 1] : row!.terminalStation;
      for (const member of switchPositionMembers(row!, index)) {
        expect(row!.stations?.[index]).toBe(before.get(member));
        expect(destinationLabel).toBe(after.get(member));
      }
    }
    expect(row!.stations?.[row!.photographers.length - 1]).toBe(row!.stations?.[0]);
    expect(row!.terminalStation).toBeUndefined();
  });

  it("manual Switch autofill uses Shift 1 only for mover positions and never fabricates endpoint assignments", () => {
    const shift1 = rows([[3, ["AA"]], [4, ["BB"]]]);
    const labels = autoPopulateHyroxSwitchStationLabels({
      group: {},
      photographers: ["AA", "BB", "JMP"],
      currentStations: ["", "", ""],
      shift1Stations: hyroxPrimaryStationPeople(shift1),
      jumperTags: new Set(["JMP"]),
    });
    expect(labels).toEqual([STATIONS[3], STATIONS[4], ""]);

    const manualOverride = autoPopulateHyroxSwitchStationLabels({
      group: {},
      photographers: ["AA", "BB", "JMP"],
      currentStations: [STATIONS[6], "", ""],
      shift1Stations: hyroxPrimaryStationPeople(shift1),
      jumperTags: new Set(["JMP"]),
    });
    expect(manualOverride[0]).toBe(STATIONS[6]);

    const changedPhotographer = autoPopulateHyroxSwitchStationLabels({
      group: {},
      photographers: ["BB", "AA", "JMP"],
      currentStations: [STATIONS[6], "", ""],
      shift1Stations: hyroxPrimaryStationPeople(shift1),
      jumperTags: new Set(["JMP"]),
      changedIndex: 0,
      previousTag: "AA",
    });
    expect(changedPhotographer[0]).toBe(STATIONS[4]);

    const openFinalMover = autoPopulateHyroxSwitchStationLabels({
      group: { terminalStation: STATIONS[3] },
      photographers: ["AA", "BB"],
      currentStations: ["", ""],
      shift1Stations: hyroxPrimaryStationPeople(shift1),
      jumperTags: new Set(["JMP"]),
    });
    expect(openFinalMover).toEqual([STATIONS[3], STATIONS[4]]);
  });

  it("warns about inconsistent station selections in manual rows without requiring generated provenance", () => {
    const correctRow = {
      id: "manual-row",
      name: "Manual round",
      photographers: ["AA", "BB", "JMP"],
      stations: [STATIONS[3], STATIONS[4], STATIONS[3]],
      startJumper: "JMP",
      releaseJumper: "JMP",
    };
    const day = {
      jumpers: ["JMP"],
      tactic: {
        shifts: [rows([[3, ["AA"]], [4, ["BB"]]]), rows([[3, ["BB"]], [4, ["AA"]]] )],
        switchGroups: [correctRow],
        breaks: [],
      },
    };
    expect(hyroxSwitchScheduleWarnings(day)).toEqual([]);
    day.tactic.switchGroups = [{ ...correctRow, stations: [STATIONS[4], STATIONS[4], STATIONS[3]] }];
    expect(hyroxSwitchScheduleWarnings(day).some((warning) => warning.includes(`AA is listed at ${STATIONS[4]}`) && warning.includes(`Shift 1 currently has ${STATIONS[3]}`))).toBe(true);
  });

  it("independently validates complete serialized transition coverage without counting jumper endpoints", () => {
    const result = plan({
      shift1: [
        [3, ["AA"]],
        [4, ["BB"]],
      ],
      shift2: [
        [3, ["BB"]],
        [4, ["AA"]],
      ],
      jumpers: ["JMP"],
      shootingIndexes: [3, 4],
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.completeness.complete, JSON.stringify(result.completeness.issues)).toBe(true);
    expect(result.completeness.expectedCount).toBe(2);
    expect(result.completeness.coveredCount).toBe(2);
    expect(result.completeness.scheduledMovementCount).toBe(2);
    expect(result.completeness.invented).not.toContain("JMP");
  });

  it("completeness validation rejects missing, duplicated, incorrect, invented and unreleased serialized movements", () => {
    const shift1 = rows([[3, ["AA"]], [4, ["BB"]]]);
    const shift2 = rows([[3, ["BB"]], [4, ["AA"]]]);
    const valid = plan({ shift1: [[3, ["AA"]], [4, ["BB"]]], shift2: [[3, ["BB"]], [4, ["AA"]]], jumpers: ["JMP"], shootingIndexes: [3, 4] });
    expect(valid.completeness.complete, JSON.stringify(valid.completeness.issues)).toBe(true);
    const row = valid.switchGroups.find((group) => !group.separator);
    expect(row).toBeTruthy();
    const base = {
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: [3, 4],
      shift1,
      shift2,
      jumpers: ["JMP"],
    };
    const cloneRow = () => JSON.parse(JSON.stringify(row)) as NonNullable<typeof row>;

    const missing = validateHyroxSwitchCompleteness({ ...base, switchGroups: [] });
    expect(missing.complete).toBe(false);
    expect(missing.coveredCount).toBe(0);
    expect(missing.expectedCount).toBe(2);
    expect(missing.missing).toEqual(["AA", "BB"]);
    expect(missing.issues.some((issue) => issue.code === "transition-completeness-missing-photographer" && issue.subject === "AA")).toBe(true);

    const duplicatedRow = cloneRow();
    const duplicated = validateHyroxSwitchCompleteness({ ...base, switchGroups: [duplicatedRow, cloneRow()] });
    expect(duplicated.complete).toBe(false);
    expect(duplicated.duplicated).toEqual(["AA", "BB"]);
    expect(duplicated.issues.some((issue) => issue.code === "transition-completeness-duplicated-movement")).toBe(true);

    const wrongEndpointRow = cloneRow();
    wrongEndpointRow.stations = ["Rowing", "Burpees", "Rowing"];
    const wrongEndpoint = validateHyroxSwitchCompleteness({ ...base, switchGroups: [wrongEndpointRow] });
    expect(wrongEndpoint.complete).toBe(false);
    expect(wrongEndpoint.issues.some((issue) => issue.code === "transition-completeness-incorrect-endpoint" && issue.subject === "AA")).toBe(true);
    expect(wrongEndpoint.issues.some((issue) => issue.code === "transition-completeness-incorrect-jumper-initiation" && issue.subject === "JMP")).toBe(true);

    const wrongDestinationRow = cloneRow();
    wrongDestinationRow.stations = [STATIONS[3], STATIONS[3], STATIONS[3]];
    const wrongDestination = validateHyroxSwitchCompleteness({ ...base, switchGroups: [wrongDestinationRow] });
    expect(wrongDestination.complete).toBe(false);
    expect(wrongDestination.issues.some((issue) => issue.code === "transition-completeness-incorrect-endpoint" && issue.subject === "AA" && issue.message.includes("next ordered position shows"))).toBe(true);
    expect(wrongDestination.issues.some((issue) => issue.code === "transition-completeness-incorrect-endpoint" && issue.subject === "BB" && issue.message.includes("displayed station"))).toBe(true);

    const inventedRow = cloneRow();
    inventedRow.photographers[0] = "XX";
    const invented = validateHyroxSwitchCompleteness({ ...base, switchGroups: [inventedRow] });
    expect(invented.complete).toBe(false);
    expect(invented.invented).toContain("XX");
    expect(invented.issues.some((issue) => issue.code === "transition-completeness-invented-photographer" && issue.subject === "XX")).toBe(true);

    const unreleasedRow = cloneRow();
    delete unreleasedRow.releaseJumper;
    const unreleased = validateHyroxSwitchCompleteness({ ...base, switchGroups: [unreleasedRow] });
    expect(unreleased.complete).toBe(false);
    expect(unreleased.issues.some((issue) => issue.code === "transition-completeness-unreleased-jumper" && issue.subject === "JMP")).toBe(true);
  });

  it("completeness validation requires every simultaneous batch to share one Shift 1 origin station", () => {
    const report = validateHyroxSwitchCompleteness({
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: [3, 4, 6],
      shift1: rows([[3, ["AA"]], [4, ["BB"]], [6, ["CC"]]]),
      shift2: rows([[3, ["BB"]], [4, ["AA", "CC"]]]),
      jumpers: ["JMP"],
      switchGroups: [{
        id: "manual-batch",
        name: "Manual batch",
        photographers: ["AA", "BB", "JMP"],
        stations: [STATIONS[3], STATIONS[4], STATIONS[3]],
        batchMembers: [["CC"], [], []],
        startJumper: "JMP",
        releaseJumper: "JMP",
      }],
    });
    expect(report.complete).toBe(false);
    expect(report.issues.some((issue) => issue.code === "transition-completeness-batch-origin-mismatch" && issue.message.includes("AA + CC"))).toBe(true);
  });

  it("completeness validation counts same-station stayers in the denominator and rejects them", () => {
    const report = validateHyroxSwitchCompleteness({
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: [3, 4],
      shift1: rows([[3, ["AA"]], [4, ["BB"]]]),
      shift2: rows([[3, ["AA"]], [4, ["BB"]]]),
      jumpers: [],
      switchGroups: [],
    });
    expect(report.complete).toBe(false);
    expect(report.expectedCount).toBe(2);
    expect(report.coveredCount).toBe(0);
    expect(report.issues.filter((issue) => issue.code === "transition-completeness-same-station-retention")).toHaveLength(2);
  });

  it("enforces and discloses the Hero Wall dual-coverage exception only for validated pattern execution", () => {
    const heroPattern: TransitionPreferredPattern = {
      id: "test-hg2",
      label: "Test HG2",
      groups: [{ code: "HG2", stationPath: [9, 6], batchSize: 2, referenceStartStage: 0, jumperLane: 0 }],
    };
    const input = {
      shift1: [[9, ["H1", "H2"]], [6, ["G1", "G2"]]] as [number, string[]][],
      shift2: [[9, ["G1", "G2"]], [6, ["H1", "H2"]]] as [number, string[]][],
      jumpers: ["JMP"],
      shootingIndexes: [6, 9],
    };
    const patterned = plan({ ...input, preferredPattern: heroPattern });
    expect(patterned.ok, JSON.stringify(patterned.issues)).toBe(true);
    expect(patterned.cycles.some((cycle) => cycle.batches.every((batch) => batch.photographers.length === 2))).toBe(true);
    expect(patterned.metrics.coverageConflictCount).toBe(0);
    expect(patterned.completeness.complete, JSON.stringify(patterned.completeness.issues)).toBe(true);
    expect(patterned.completeness.coveredCount).toBe(4);
    expect(patterned.assumptions.find((item) => item.stationIndex === 9)?.basis).toContain("one ready jumper");
    expect(patterned.switchNote).toContain("Hero Wall exception");

    const flexible = plan(input);
    expect(flexible.ok, JSON.stringify(flexible.issues)).toBe(true);
    expect(Math.max(...flexible.cycles.flatMap((cycle) => cycle.batches.map((batch) => batch.photographers.length)))).toBe(1);
    expect(flexible.switchNote).not.toContain("Hero Wall exception");
  });

});
