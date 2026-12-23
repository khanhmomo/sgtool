import { describe, expect, it } from "vitest";
import type { HyroxStationPlan } from "@/types";
import { planHyroxTransition } from "@/lib/hyrox-transition";
import {
  HYROX_PATTERN_STATION_INDEX,
  allReferencePatterns,
  analyzeHyroxTransitionPattern,
  expandPatternMovementSlots,
  patternCandidatesFor,
  patternMovementCounts,
  patternProfileKey,
  standardProfileCapacities,
  totalProfilePhotographers,
  type HyroxPatternStationLetter,
  type HyroxTransitionPattern,
} from "@/lib/hyrox-patterns";

const STATIONS = [
  "SkiErg", "Sled Push", "Sled Pull", "Burpees", "Rowing", "Farmers Carry",
  "Sandbag Lunges", "Wall Ball", "Finish", "Hero Wall", "LS Arch",
];
const SHOOTING = [0, 1, 2, 3, 4, 6, 7, 8, 9];
const LETTERS = Object.keys(HYROX_PATTERN_STATION_INDEX) as HyroxPatternStationLetter[];

function rowsByLetter(input: Map<HyroxPatternStationLetter, string[]>): HyroxStationPlan[] {
  return LETTERS
    .filter((letter) => (input.get(letter) || []).length > 0)
    .map((letter) => ({
      station: STATIONS[HYROX_PATTERN_STATION_INDEX[letter]],
      photographers: [...(input.get(letter) || [])],
      ls: [],
      breaks: [],
      cover: [],
      note: "",
    }));
}

/** Construct one concrete person-level realization of an aggregate pattern.
    The scenario deliberately uses synthetic station-coded identities only; it
    does not represent roster recommendations or production fixture data. */
function concreteAssignments(pattern: HyroxTransitionPattern) {
  const capacities = standardProfileCapacities(pattern.profile);
  const first = new Map<HyroxPatternStationLetter, string[]>();
  const second = new Map<HyroxPatternStationLetter, string[]>();
  for (const letter of LETTERS) {
    first.set(letter, Array.from({ length: capacities[letter] }, (_, index) => `${letter}${index + 1}`));
    second.set(letter, []);
  }
  const slots = expandPatternMovementSlots(pattern);
  for (const letter of LETTERS) {
    const outgoing = slots.filter((slot) => slot.from === letter);
    const people = first.get(letter) || [];
    expect(outgoing.length).toBe(people.length);
    people.forEach((tag, index) => {
      const destination = outgoing[index]?.to;
      if (!destination) throw new Error(`missing synthetic outgoing slot for ${tag}`);
      second.get(destination)!.push(tag);
    });
  }
  return { shift1: rowsByLetter(first), shift2: rowsByLetter(second) };
}

function preferredInput(pattern: HyroxTransitionPattern) {
  return {
    id: pattern.id,
    label: pattern.label,
    groups: pattern.groups.map((group) => ({
      code: group.code,
      stationPath: group.stations.map((letter) => HYROX_PATTERN_STATION_INDEX[letter]),
      batchSize: group.batchSize,
      referenceStartStage: group.referenceStartStage,
      jumperLane: group.jumperLane,
    })),
  };
}

describe("SG-21 adaptive HYROX transition pattern catalogue regression scenarios", () => {
  it("contains exactly 72 reference staffing/jumper configurations", () => {
    const patterns = allReferencePatterns();
    expect(patterns).toHaveLength(72);
    expect(new Set(patterns.map((pattern) => `${patternProfileKey(pattern.profile)}|${pattern.profile.jumpers}`)).size).toBe(72);
    expect(Math.min(...patterns.map((pattern) => totalProfilePhotographers(pattern.profile)))).toBe(17);
    expect(Math.max(...patterns.map((pattern) => totalProfilePhotographers(pattern.profile)))).toBe(23);
  });

  for (const pattern of allReferencePatterns()) {
    it(`reference ${patternProfileKey(pattern.profile)} with ${pattern.profile.jumpers} jumpers satisfies the standard pattern targets`, () => {
      const analysis = analyzeHyroxTransitionPattern(pattern);
      expect(analysis.issues).toEqual([]);
      expect(analysis.exactStaffing).toBe(true);
      expect(analysis.coverageValid).toBe(true);
      expect(analysis.initialJumperUtilization).toBe(pattern.profile.jumpers);
      expect(analysis.exchangeGroups).toBeLessThanOrEqual(5);
      expect(analysis.maxStationsPerGroup).toBeLessThanOrEqual(3);
      expect(analysis.maxStationsPerGroup).toBeGreaterThanOrEqual(2);

      const concrete = concreteAssignments(pattern);
      for (const letter of LETTERS) {
        const before = new Set((concrete.shift1.find((row) => row.station === STATIONS[HYROX_PATTERN_STATION_INDEX[letter]])?.photographers || []));
        const after = new Set((concrete.shift2.find((row) => row.station === STATIONS[HYROX_PATTERN_STATION_INDEX[letter]])?.photographers || []));
        expect([...before].filter((tag) => after.has(tag))).toEqual([]);
      }
      const result = planHyroxTransition({
        date: "2026-06-20",
        stations: STATIONS,
        shootingIndexes: SHOOTING,
        shift1: concrete.shift1,
        shift2: concrete.shift2,
        jumpers: Array.from({ length: pattern.profile.jumpers }, (_, index) => `J${index + 1}`),
        preferredPattern: preferredInput(pattern),
      });
      expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      expect(result.metrics.movementCount).toBe(totalProfilePhotographers(pattern.profile));
      expect(result.metrics.photographersTransitioning).toBe(totalProfilePhotographers(pattern.profile));
      expect(result.metrics.coverageConflictCount).toBe(0);
      expect(result.metrics.initialJumperUtilization).toBe(pattern.profile.jumpers);
      expect(result.metrics.cycleCount).toBeLessThanOrEqual(5);
      expect(result.cycles).toHaveLength(pattern.groups.length);
      expect(result.cycles.every((cycle) => cycle.kind === "closed" && !!cycle.patternCode)).toBe(true);
      expect(result.metrics.longestChainStages).toBeLessThanOrEqual(3);
      expect(result.cycles.every((cycle) => new Set(cycle.stationPath).size <= 3)).toBe(true);
      expect(result.cycles.every((cycle) => cycle.batches.every((batch) => batch.from !== batch.to))).toBe(true);
    });
  }


  it("exposes bounded direction/exact-cover alternatives with distinct aggregate movement slots", () => {
    const reference = allReferencePatterns().find((pattern) => patternProfileKey(pattern.profile) === "2,3,3,0" && pattern.profile.jumpers === 3)!;
    const candidates = patternCandidatesFor(reference.profile);
    expect(candidates.length).toBeGreaterThan(1);
    const movementKeys = new Set(candidates.map((pattern) =>
      [...patternMovementCounts(pattern).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `${key}:${count}`).join(";")
    ));
    expect(movementKeys.size).toBe(candidates.length);
    expect(candidates.some((pattern) => pattern.source !== "reference")).toBe(true);
  });

  it("an overlapping break invalidates the all-ready reference assumption instead of being silently ignored", () => {
    const pattern = allReferencePatterns().find((candidate) => patternProfileKey(candidate.profile) === "2,3,3,0" && candidate.profile.jumpers === 4)!;
    const concrete = concreteAssignments(pattern);
    const firstWithBreak = concrete.shift1.map((row) => row.station === "Sled Pull"
      ? { ...row, breaks: [{ start: "09:45", end: "10:15" }] }
      : row);
    const result = planHyroxTransition({
      date: "2026-06-20",
      stations: STATIONS,
      shootingIndexes: SHOOTING,
      shift1: firstWithBreak,
      shift2: concrete.shift2,
      jumpers: ["J1", "J2", "J3", "J4"],
      handoverTime: "10:00",
      preferredPattern: preferredInput(pattern),
    });
    // The exact outcome may be a smaller-batch flexible regrouping or a hard
    // coverage failure, but the break evidence must be visible either way.
    expect(result.assumptions.some((assumption) => assumption.station === "Sled Pull" && assumption.estimatedOnBreak > 0)).toBe(true);
    expect(
      result.warnings.some((warning) => warning.includes("Selected exchange pattern"))
        || result.issues.some((issue) => issue.message.includes("coverage"))
    ).toBe(true);
  });

  it("contains no same-station self-loop in any reference movement slot", () => {
    for (const pattern of allReferencePatterns()) {
      for (const slot of expandPatternMovementSlots(pattern)) {
        expect(slot.from).not.toBe(slot.to);
      }
    }
  });
});
