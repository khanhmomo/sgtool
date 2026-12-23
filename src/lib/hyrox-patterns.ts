/**
 * SG-21 adaptive HYROX transition pattern library.
 *
 * Pure deterministic data and analysis helpers. Patterns describe aggregate
 * station-to-station movement slots, never individual photographer identity and
 * never measured minutes. Reference fixture stages are dependency stages only.
 */

export type HyroxPatternStationLetter = "S" | "P" | "L" | "B" | "R" | "G" | "W" | "F" | "H";

export interface HyroxPatternProfile {
  skiErg: 2 | 3 | 4;
  sledPush: 3 | 4;
  sledPull: 3 | 4;
  burpees: 0 | 1 | 2;
  jumpers: 3 | 4;
}

export interface HyroxExchangePatternGroup {
  /** Stable instance id inside one pattern. */
  id: string;
  /** Compact operational notation such as HG2 or FSP1. */
  code: string;
  /** Ordered distinct stations; the first station is the reference initiation station. */
  stations: HyroxPatternStationLetter[];
  batchSize: 1 | 2;
  /** Reference jumper lane, zero-based. Lanes are roles, not named people. */
  jumperLane: number;
  /** Constructive reference dependency start stage; never a minute. */
  referenceStartStage: number;
  /** Order inside the same jumper lane. */
  laneSequence: number;
}

export interface HyroxTransitionPattern {
  id: string;
  profile: HyroxPatternProfile;
  source: "reference" | "direction-variant" | "enumerated";
  label: string;
  groups: HyroxExchangePatternGroup[];
}

export interface HyroxPatternMovementSlot {
  groupId: string;
  groupCode: string;
  jumperLane: number;
  from: HyroxPatternStationLetter;
  to: HyroxPatternStationLetter;
  batchIndex: number;
  edgeIndex: number;
}

export interface HyroxPatternAnalysis {
  exactStaffing: boolean;
  coverageValid: boolean;
  issues: string[];
  movementSlots: number;
  exchangeGroups: number;
  initialJumperUtilization: number;
  followUpGroups: number;
  maxStationsPerGroup: number;
  batchedPhotographers: number;
  dependencyStages: number;
  batchMovements: number;
}

export const HYROX_PATTERN_STATION_LETTERS: HyroxPatternStationLetter[] = ["S", "P", "L", "B", "R", "G", "W", "F", "H"];

export const HYROX_PATTERN_STATION_INDEX: Record<HyroxPatternStationLetter, number> = {
  S: 0,
  P: 1,
  L: 2,
  B: 3,
  R: 4,
  G: 6,
  W: 7,
  F: 8,
  H: 9,
};

export const HYROX_PATTERN_INDEX_LETTER = new Map<number, HyroxPatternStationLetter>(
  Object.entries(HYROX_PATTERN_STATION_INDEX).map(([letter, index]) => [index, letter as HyroxPatternStationLetter])
);

/** Fixed primary counts implied by the standard domain. Variable counts are
    supplied separately in a profile because they define the 36 staffing rows. */
export function standardProfileCapacities(profile: Omit<HyroxPatternProfile, "jumpers">): Record<HyroxPatternStationLetter, number> {
  return {
    S: profile.skiErg,
    P: profile.sledPush,
    L: profile.sledPull,
    B: profile.burpees,
    R: 2,
    G: 2,
    W: 2,
    F: 1,
    H: 2,
  };
}

export function patternProfileKey(profile: Omit<HyroxPatternProfile, "jumpers">): string {
  return `${profile.skiErg},${profile.sledPush},${profile.sledPull},${profile.burpees}`;
}

export function patternProfileFromKey(key: string): Omit<HyroxPatternProfile, "jumpers"> | null {
  const match = key.match(/^([234]),([34]),([34]),([012])$/);
  if (!match) return null;
  return {
    skiErg: Number(match[1]) as 2 | 3 | 4,
    sledPush: Number(match[2]) as 3 | 4,
    sledPull: Number(match[3]) as 3 | 4,
    burpees: Number(match[4]) as 0 | 1 | 2,
  };
}

export function totalProfilePhotographers(profile: Omit<HyroxPatternProfile, "jumpers">): number {
  return Object.values(standardProfileCapacities(profile)).reduce((sum, count) => sum + count, 0);
}

const REFERENCE_CATALOGUE = `
2,3,3,0   0:HG2>2:LS2 0:LPF1 0:PRW2          0:HG2 0:LS2 0:FPL1 0:PRW2
2,3,3,1   0:HG2>2:PL1 0:LS2>2:BF1 0:PRW2    0:HG2>2:PL1 0:LS2 0:PRW2 0:BF1
2,3,3,2   0:HG2>2:LRW2 0:PSB2 0:LPF1         0:HG2 0:PSB2 0:FPL1 0:LRW2
2,3,4,0   0:HG2>2:PF1 0:PSL2 0:LRW2          0:HG2 0:PSL2 0:FP1 0:LRW2
2,3,4,1   0:HG2>2:LRW2 0:PSL2 0:BPF1         0:HG2 0:PSL2 0:BPF1 0:LRW2
2,3,4,2   0:HG2>3:LS2 0:PR2>2:PF1 0:LBW2     0:HG2>3:LS2 0:PR2 0:FP1 0:LBW2
2,4,3,0   0:HG2>2:LF1 0:LSP2 0:PRW2          0:HG2 0:LSP2 0:PRW2 0:FL1
2,4,3,1   0:HG2>2:LBF1 0:LSP2 0:PRW2         0:HG2 0:LSP2 0:PRW2 0:BLF1
2,4,3,2   0:HG2>3:PW2 0:LS2>2:LF1 0:PBR2     0:HG2>3:PW2 0:LS2 0:PBR2 0:FL1
2,4,4,0   0:HG2>2:PW1 0:LS2>2:PWF1 0:PLR2    0:HG2>2:PW1 0:LS2 0:PLR2 0:WPF1
2,4,4,1   0:HG2>3:PW2 0:LS2>2:BF1 0:PLR2     0:HG2>3:PW2 0:LS2 0:PLR2 0:BF1
2,4,4,2   0:HG2>2:PRF1 0:PSL2 0:RP1>2:LBW2   0:HG2>2:PR1 0:PSL2 0:RPF1 0:LBW2
3,3,3,0   0:HG2>2:SL1 0:SL2>2:PF1 0:PRW2     0:HG2>2:PF1 0:SL2 0:LS1 0:PRW2
3,3,3,1   0:HG2>2:PBF1 0:SL2>2:PRW2 0:LS1    0:HG2>2:SL1 0:SL2 0:BPF1 0:PRW2
3,3,3,2   0:HG2>2:PF1 0:SPB2 0:LS1>2:LRW2    0:HG2>2:PF1 0:PSB2 0:SL1 0:LRW2
3,3,4,0   0:HG2>2:LRW2 0:SPL2 0:PSF1         0:HG2 0:SPL2 0:PSF1 0:LRW2
3,3,4,1   0:HG2>2:LRW2 0:SP1>2:BF1 0:PSL2    0:HG2>2:BF1 0:SP1 0:PSL2 0:LRW2
3,3,4,2   0:HG2>2:PR2 0:SPF1 0:LS2>2:LBW2    0:HG2>2:PR2 0:PSF1 0:SL2 0:LBW2
3,4,3,0   0:HG2>2:PRW2 0:SPL2 0:LSF1         0:HG2 0:SPL2 0:LSF1 0:PRW2
3,4,3,1   0:HG2>2:PRW2 0:SPL2>3:BF1 0:LS1    0:HG2>2:BF1 0:SPL2 0:LS1 0:PRW2
3,4,3,2   0:HG2>2:LSF1 0:SL2>3:PW2 0:PBR2    0:HG2>3:PW2 0:SL2 0:LSF1 0:PBR2
3,4,4,0   0:HG2>2:SF1 0:SL2>2:PW2 0:LPR2     0:HG2>2:PW2 0:SL2 0:FS1 0:LPR2
3,4,4,1   0:HG2>2:LPR2 0:SL2>2:PW2 0:BSF1    0:HG2>2:PW2 0:SL2 0:BSF1 0:LPR2
3,4,4,2   0:HG2>2:PR2 0:SPL2 0:FS1>2:LBW2    0:HG2>2:PR2 0:SPL2 0:FS1 0:LBW2
4,3,3,0   0:HG2>2:PLF1 0:PSL2 0:SRW2         0:HG2 0:PSL2 0:SRW2 0:LPF1
4,3,3,1   0:HG2>2:PL1 0:PSL2>3:BF1 0:SRW2    0:HG2>2:BF1 0:PSL2 0:SRW2 0:LP1
4,3,3,2   0:HG2>2:PLF1 0:LS2>2:PW2 0:SBR2    0:HG2>2:PW2 0:LS2 0:SBR2 0:PLF1
4,3,4,0   0:HG2>2:SL2 0:SL2>2:PF1 0:PRW2     0:HG2>2:PF1 0:SL2 0:LS2 0:PRW2
4,3,4,1   0:HG2>2:PBF1 0:SL2>2:PRW2 0:LS2    0:HG2>2:SL2 0:SL2 0:BPF1 0:PRW2
4,3,4,2   0:HG2>2:PF1 0:SPB2 0:LS2>2:LRW2    0:HG2>2:PF1 0:PSB2 0:SL2 0:LRW2
4,4,3,0   0:HG2>2:PW2 0:SPR2 0:LS2>2:LF1     0:HG2>2:LF1 0:SPR2 0:LS2 0:PW2
4,4,3,1   0:HG2>2:PW2 0:SPR2 0:LS2>2:LBF1    0:HG2>2:PW2 0:SPR2 0:LS2 0:BLF1
4,4,3,2   0:HG2>3:PW2 0:PSL2>3:LF1 0:SBR2    0:HG2>2:LF1 0:LSP2 0:SBR2 0:PW2
4,4,4,0   0:HG2>2:SLF1 0:SPL2 0:LS1>2:PRW2   0:HG2>2:SL1 0:SPL2 0:LSF1 0:PRW2
4,4,4,1   0:HG2>2:PRW2 0:SPL2>3:BF1 0:LS2    0:HG2>2:BF1 0:SPL2 0:LS2 0:PRW2
4,4,4,2   0:HGW2>3:FSP1 0:LRB2>3:SP1 0:SLP2  0:HGW2 0:LRB2>3:SP1 0:SLP2 0:FSP1
`;

function parseCycle(input: string, jumperLane: number, laneSequence: number, patternId: string): HyroxExchangePatternGroup | null {
  const match = input.match(/^(\d+):([SPLBRGWFH]{2,3})([12])$/);
  if (!match) return null;
  const stations = match[2].split("") as HyroxPatternStationLetter[];
  if (new Set(stations).size !== stations.length) return null;
  const code = `${match[2]}${match[3]}`;
  return {
    id: `${patternId}-g${jumperLane}-${laneSequence}`,
    code,
    stations,
    batchSize: Number(match[3]) as 1 | 2,
    jumperLane,
    referenceStartStage: Number(match[1]),
    laneSequence,
  };
}

function parseSchedule(tokens: string[], laneCount: 3 | 4, patternId: string): HyroxExchangePatternGroup[] | null {
  if (tokens.length !== laneCount) return null;
  const groups: HyroxExchangePatternGroup[] = [];
  for (let lane = 0; lane < laneCount; lane++) {
    const parts = tokens[lane].split(">").filter(Boolean);
    for (let sequence = 0; sequence < parts.length; sequence++) {
      const parsed = parseCycle(parts[sequence], lane, sequence, patternId);
      if (!parsed) return null;
      groups.push(parsed);
    }
  }
  return groups;
}

function parseReferenceCatalogue(): Map<string, HyroxTransitionPattern> {
  const out = new Map<string, HyroxTransitionPattern>();
  for (const rawLine of REFERENCE_CATALOGUE.trim().split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const tokens = line.split(/\s+/);
    const profileKey = tokens[0];
    const profileBase = patternProfileFromKey(profileKey);
    if (!profileBase || tokens.length !== 8) {
      throw new Error(`Invalid HYROX pattern catalogue row: ${line}`);
    }
    for (const jumpers of [3, 4] as const) {
      const laneCount = jumpers;
      const start = jumpers === 3 ? 1 : 4;
      const scheduleTokens = tokens.slice(start, start + laneCount);
      const profile = { ...profileBase, jumpers };
      const id = `ref-${profileKey}-${jumpers}`;
      const groups = parseSchedule(scheduleTokens, laneCount, id);
      if (!groups) throw new Error(`Invalid HYROX pattern catalogue schedule: ${line}`);
      out.set(`${profileKey}|${jumpers}`, {
        id,
        profile,
        source: "reference",
        label: `Reference ${profileKey} · ${jumpers} jumpers`,
        groups,
      });
    }
  }
  return out;
}

const REFERENCE_PATTERNS = parseReferenceCatalogue();

export function referencePatternFor(profile: HyroxPatternProfile): HyroxTransitionPattern | null {
  return REFERENCE_PATTERNS.get(`${patternProfileKey(profile)}|${profile.jumpers}`) || null;
}

export function allReferencePatterns(): HyroxTransitionPattern[] {
  return [...REFERENCE_PATTERNS.values()];
}

export function patternEdges(group: HyroxExchangePatternGroup): { from: HyroxPatternStationLetter; to: HyroxPatternStationLetter }[] {
  return group.stations.map((from, index) => ({ from, to: group.stations[(index + 1) % group.stations.length] }));
}

export function expandPatternMovementSlots(pattern: HyroxTransitionPattern): HyroxPatternMovementSlot[] {
  const slots: HyroxPatternMovementSlot[] = [];
  for (const group of pattern.groups) {
    patternEdges(group).forEach((edge, edgeIndex) => {
      for (let batchIndex = 0; batchIndex < group.batchSize; batchIndex++) {
        slots.push({
          groupId: group.id,
          groupCode: group.code,
          jumperLane: group.jumperLane,
          from: edge.from,
          to: edge.to,
          batchIndex,
          edgeIndex,
        });
      }
    });
  }
  return slots.sort((a, b) => a.groupId.localeCompare(b.groupId) || a.edgeIndex - b.edgeIndex || a.batchIndex - b.batchIndex);
}

export function patternMovementCounts(pattern: HyroxTransitionPattern): Map<string, number> {
  const counts = new Map<string, number>();
  for (const slot of expandPatternMovementSlots(pattern)) {
    const key = `${slot.from}->${slot.to}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function outgoingCounts(pattern: HyroxTransitionPattern): Map<HyroxPatternStationLetter, number> {
  const counts = new Map<HyroxPatternStationLetter, number>();
  for (const slot of expandPatternMovementSlots(pattern)) {
    counts.set(slot.from, (counts.get(slot.from) || 0) + 1);
  }
  return counts;
}

function incomingCounts(pattern: HyroxTransitionPattern): Map<HyroxPatternStationLetter, number> {
  const counts = new Map<HyroxPatternStationLetter, number>();
  for (const slot of expandPatternMovementSlots(pattern)) {
    counts.set(slot.to, (counts.get(slot.to) || 0) + 1);
  }
  return counts;
}

/** Minimum active coverage under the explicit standard-pattern assumptions. */
export function standardPatternMinimumActive(letter: HyroxPatternStationLetter, assigned: number): number {
  if (!assigned) return 0;
  if ((letter === "S" || letter === "P" || letter === "L") && assigned >= 3) return assigned - 1;
  return assigned;
}

/** One ready jumper is a disclosed two-person temporary coverage unit only at
    Hero Wall in the standard pattern domain. Everywhere else one jumper is one
    coverage unit. */
export function standardPatternJumperCoverageUnits(letter: HyroxPatternStationLetter): 1 | 2 {
  return letter === "H" ? 2 : 1;
}

/** Revalidate a constructive reference/variant fixture with the same event
    ordering vocabulary as the production transition validator: initiations,
    completed arrivals, simultaneous departures, then releases. This is still a
    dependency-stage simulation, never minutes, and it assumes every assigned
    photographer is initially ready unless actual break evidence is later applied
    by the production planner. */
export function analyzeHyroxTransitionPattern(pattern: HyroxTransitionPattern): HyroxPatternAnalysis {
  const issues: string[] = [];
  const capacities = standardProfileCapacities(pattern.profile);
  const outgoing = outgoingCounts(pattern);
  const incoming = incomingCounts(pattern);
  let exactStaffing = true;
  for (const letter of HYROX_PATTERN_STATION_LETTERS) {
    const expected = capacities[letter];
    const outCount = outgoing.get(letter) || 0;
    const inCount = incoming.get(letter) || 0;
    if (outCount !== expected || inCount !== expected) {
      exactStaffing = false;
      issues.push(`${letter} requires ${expected} outgoing and incoming movement slot(s), but the pattern has ${outCount}/${inCount}.`);
    }
  }

  const active = new Map<HyroxPatternStationLetter, number>();
  const physical = new Map<HyroxPatternStationLetter, number>();
  for (const letter of HYROX_PATTERN_STATION_LETTERS) {
    active.set(letter, capacities[letter]);
    physical.set(letter, capacities[letter]);
  }
  type BatchEvent = {
    station: HyroxPatternStationLetter;
    destination: HyroxPatternStationLetter;
    count: number;
    departStage: number;
    arriveStage: number;
    group: HyroxExchangePatternGroup;
  };
  const batchEvents: BatchEvent[] = [];
  const initiations: { stage: number; station: HyroxPatternStationLetter; units: number; group: HyroxExchangePatternGroup }[] = [];
  const releases: { stage: number; station: HyroxPatternStationLetter; units: number; group: HyroxExchangePatternGroup }[] = [];
  for (const group of pattern.groups) {
    const initiationStation = group.stations[0];
    const units = standardPatternJumperCoverageUnits(initiationStation);
    initiations.push({ stage: group.referenceStartStage, station: initiationStation, units, group });
    releases.push({ stage: group.referenceStartStage + group.stations.length, station: initiationStation, units, group });
    patternEdges(group).forEach((edge, edgeIndex) => {
      batchEvents.push({
        station: edge.from,
        destination: edge.to,
        count: group.batchSize,
        departStage: group.referenceStartStage + edgeIndex,
        arriveStage: group.referenceStartStage + edgeIndex + 1,
        group,
      });
    });
  }
  const maxStage = Math.max(0, ...batchEvents.map((event) => event.arriveStage), ...releases.map((event) => event.stage));
  let coverageValid = true;
  const coverageFailure = (message: string) => {
    coverageValid = false;
    issues.push(message);
  };
  for (let stage = 0; stage <= maxStage; stage++) {
    for (const event of initiations.filter((item) => item.stage === stage)) {
      active.set(event.station, (active.get(event.station) || 0) + event.units);
    }
    for (const event of batchEvents.filter((item) => item.arriveStage === stage)) {
      active.set(event.destination, (active.get(event.destination) || 0) + event.count);
      physical.set(event.destination, (physical.get(event.destination) || 0) + event.count);
    }
    for (const event of batchEvents.filter((item) => item.departStage === stage)) {
      const minimum = standardPatternMinimumActive(event.station, capacities[event.station]);
      const remaining = (active.get(event.station) || 0) - event.count;
      if (remaining < minimum) {
        coverageFailure(`${event.group.code} departure of ${event.count} at stage ${stage} leaves ${event.station} with ${remaining} active, below minimum ${minimum}.`);
      }
      active.set(event.station, Math.max(0, remaining));
      physical.set(event.station, Math.max(0, (physical.get(event.station) || 0) - event.count));
    }
    for (const event of releases.filter((item) => item.stage === stage)) {
      active.set(event.station, Math.max(0, (active.get(event.station) || 0) - event.units));
      const minimum = standardPatternMinimumActive(event.station, capacities[event.station]);
      if ((active.get(event.station) || 0) < minimum) {
        coverageFailure(`${event.group.code} releases its jumper at stage ${stage} before replacement coverage is established at ${event.station}.`);
      }
    }
  }
  for (const letter of HYROX_PATTERN_STATION_LETTERS) {
    if ((physical.get(letter) || 0) !== capacities[letter]) {
      coverageValid = false;
      issues.push(`${letter} ends with ${physical.get(letter) || 0} physical photographer(s), not required staffing ${capacities[letter]}.`);
    }
  }

  for (let lane = 0; lane < pattern.profile.jumpers; lane++) {
    const laneGroups = pattern.groups.filter((group) => group.jumperLane === lane)
      .sort((a, b) => a.referenceStartStage - b.referenceStartStage || a.laneSequence - b.laneSequence);
    for (let index = 1; index < laneGroups.length; index++) {
      const prior = laneGroups[index - 1];
      const current = laneGroups[index];
      const priorRelease = prior.referenceStartStage + prior.stations.length;
      if (current.referenceStartStage < priorRelease) {
        coverageValid = false;
        issues.push(`Reference lane ${lane + 1} starts ${current.code} at stage ${current.referenceStartStage} before ${prior.code} releases its jumper at stage ${priorRelease}.`);
      }
    }
  }

  const initialLanes = new Set(pattern.groups.filter((group) => group.referenceStartStage === 0).map((group) => group.jumperLane));
  const batchedPhotographers = expandPatternMovementSlots(pattern).filter((slot) => {
    const group = pattern.groups.find((candidate) => candidate.id === slot.groupId);
    return group?.batchSize === 2;
  }).length;
  return {
    exactStaffing,
    coverageValid,
    issues,
    movementSlots: expandPatternMovementSlots(pattern).length,
    exchangeGroups: pattern.groups.length,
    initialJumperUtilization: initialLanes.size,
    followUpGroups: pattern.groups.filter((group) => group.referenceStartStage > 0).length,
    maxStationsPerGroup: Math.max(0, ...pattern.groups.map((group) => group.stations.length)),
    batchedPhotographers,
    dependencyStages: maxStage,
    batchMovements: expandPatternMovementSlots(pattern).length - pattern.groups.reduce((sum, group) => sum + group.stations.length, 0),
  };
}

function reverseGroup(group: HyroxExchangePatternGroup, suffix: string): HyroxExchangePatternGroup {
  if (group.stations.length < 3) return { ...group };
  // Preserve the reference initiation station while reversing travel direction:
  // A→B→C→A becomes A→C→B→A. Rotating would not change the movement edge set.
  const stations = [group.stations[0], ...group.stations.slice(1).reverse()] as HyroxPatternStationLetter[];
  const code = `${stations.join("")}${group.batchSize}`;
  return { ...group, id: `${group.id}${suffix}`, stations, code };
}

/** Bounded direction variants. Two-station cycles are already symmetric, so
    only three-station cycles produce distinct movement slots. */
export function patternDirectionVariants(pattern: HyroxTransitionPattern, limit = 8): HyroxTransitionPattern[] {
  const reversible = pattern.groups.filter((group) => group.stations.length === 3);
  if (!reversible.length) return [];
  const variants: HyroxTransitionPattern[] = [];
  const maximumMaskExclusive = Math.min(1 << reversible.length, Math.max(1, limit) + 1);
  for (let mask = 1; mask < maximumMaskExclusive; mask++) {
    const reversedIds = new Set(reversible.filter((_, index) => (mask & (1 << index)) !== 0).map((group) => group.id));
    variants.push({
      ...pattern,
      id: `${pattern.id}-dir${mask}`,
      source: "direction-variant",
      label: `${pattern.label} · direction variant ${mask}`,
      groups: pattern.groups.map((group) => reversedIds.has(group.id) ? reverseGroup(group, `-d${mask}`) : { ...group }),
    });
  }
  return variants;
}

type CoverBlock = {
  stations: HyroxPatternStationLetter[];
  batchSize: 1 | 2;
  familiarity: number;
};

function pairFamiliarity(a: HyroxPatternStationLetter, b: HyroxPatternStationLetter): number {
  const key = [a, b].sort().join("");
  if (key === "GH") return 8;
  if (key === "LP") return 6;
  if (key === "LS" || key === "PS") return 5;
  if (key === "RW" || key === "RW".split("").reverse().join("")) return 4;
  if (key === "GW" || key === "HW") return 3;
  return 0;
}

function coverBlocks(): CoverBlock[] {
  const blocks: CoverBlock[] = [];
  const letters = HYROX_PATTERN_STATION_LETTERS;
  const add = (stations: HyroxPatternStationLetter[]) => {
    let familiarity = 0;
    for (let i = 0; i < stations.length; i++) {
      for (let j = i + 1; j < stations.length; j++) familiarity += pairFamiliarity(stations[i], stations[j]);
    }
    for (const batchSize of [2, 1] as const) blocks.push({ stations, batchSize, familiarity });
  };
  for (let i = 0; i < letters.length; i++) for (let j = i + 1; j < letters.length; j++) add([letters[i], letters[j]]);
  for (let i = 0; i < letters.length; i++) for (let j = i + 1; j < letters.length; j++) for (let k = j + 1; k < letters.length; k++) add([letters[i], letters[j], letters[k]]);
  return blocks.sort((a, b) => b.batchSize - a.batchSize || b.familiarity - a.familiarity || a.stations.join("").localeCompare(b.stations.join("")));
}

const COVER_BLOCKS = coverBlocks();

function orientBlockStations(
  stations: HyroxPatternStationLetter[],
  capacities: Record<HyroxPatternStationLetter, number>,
  batchSize: 1 | 2
): HyroxPatternStationLetter[] {
  const initiationCapacity = (letter: HyroxPatternStationLetter) =>
    capacities[letter] - standardPatternMinimumActive(letter, capacities[letter]) + standardPatternJumperCoverageUnits(letter);
  const rotationVariants = (cycle: HyroxPatternStationLetter[]) =>
    cycle.map((_, index) => [...cycle.slice(index), ...cycle.slice(0, index)] as HyroxPatternStationLetter[]);
  const directional = stations.length === 3
    ? [stations, [stations[0], stations[2], stations[1]] as HyroxPatternStationLetter[]]
    : [stations];
  const candidates: HyroxPatternStationLetter[][] = [];
  const seen = new Set<string>();
  for (const cycle of directional) {
    for (const rotated of rotationVariants(cycle)) {
      const key = rotated.join("");
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(rotated);
      }
    }
  }
  const orientationScore = (values: HyroxPatternStationLetter[]) =>
    values.reduce((sum, from, index) => sum + pairFamiliarity(from, values[(index + 1) % values.length]), 0);
  candidates.sort((a, b) => {
    const aCapacity = initiationCapacity(a[0]);
    const bCapacity = initiationCapacity(b[0]);
    const aFeasible = aCapacity >= batchSize;
    const bFeasible = bCapacity >= batchSize;
    return Number(bFeasible) - Number(aFeasible) ||
      bCapacity - aCapacity ||
      orientationScore(b) - orientationScore(a) ||
      a.join("").localeCompare(b.join(""));
  });
  return candidates[0];
}


/** Bounded constructive exact-cover enumeration over station capacity slots.
    It deliberately returns a small deterministic shortlist rather than an
    unbounded mathematical optimum proof. Orientation and lane packing are
    constructive; the production coverage-aware scheduler remains authoritative. */
export function enumerateExactCoverPatterns(profile: HyroxPatternProfile, limit = 4): HyroxTransitionPattern[] {
  const capacities = standardProfileCapacities(profile);
  const results: CoverBlock[][] = [];
  const seenStates = new Set<string>();
  const maxGroups = 5;
  // Hard deterministic bound. The reference catalogue already covers every
  // standard configuration; this supplementary search must never make rotation
  // generation unbounded on unusual capacity combinations.
  let searchSteps = 0;
  const maxSearchSteps = 20000;
  const walk = (remaining: Record<HyroxPatternStationLetter, number>, chosen: CoverBlock[], startIndex: number) => {
    if (results.length >= limit || searchSteps >= maxSearchSteps) return;
    searchSteps++;
    if (Object.values(remaining).every((count) => count === 0)) {
      results.push([...chosen]);
      return;
    }
    if (chosen.length >= maxGroups) return;
    const stateKey = `${HYROX_PATTERN_STATION_LETTERS.map((letter) => remaining[letter]).join(",")}|${chosen.length}|${startIndex}`;
    if (seenStates.has(stateKey)) return;
    seenStates.add(stateKey);
    const first = HYROX_PATTERN_STATION_LETTERS.find((letter) => remaining[letter] > 0);
    if (!first) return;
    for (let index = startIndex; index < COVER_BLOCKS.length; index++) {
      const block = COVER_BLOCKS[index];
      if (!block.stations.includes(first)) continue;
      if (block.stations.some((station) => remaining[station] < block.batchSize)) continue;
      const nextRemaining = { ...remaining };
      for (const station of block.stations) nextRemaining[station] -= block.batchSize;
      walk(nextRemaining, [...chosen, block], index);
      if (results.length >= limit || searchSteps >= maxSearchSteps) return;
    }
  };
  walk({ ...capacities }, [], 0);

  return results.slice(0, limit).map((blocks, variantIndex) => {
    const groups: HyroxExchangePatternGroup[] = [];
    const laneEnd = Array.from({ length: profile.jumpers }, () => 0);
    const orderedBlocks = [...blocks].sort((a, b) =>
      b.batchSize - a.batchSize || b.stations.length - a.stations.length || b.familiarity - a.familiarity || a.stations.join("").localeCompare(b.stations.join(""))
    );
    orderedBlocks.forEach((block, blockIndex) => {
      // Pack lanes by earliest constructive release. This is only a starting
      // candidate; production scheduling performs real coverage-aware placement.
      const lane = laneEnd.indexOf(Math.min(...laneEnd));
      const stations = orientBlockStations(block.stations, capacities, block.batchSize);
      const start = laneEnd[lane];
      const code = `${stations.join("")}${block.batchSize}`;
      groups.push({
        id: `enum-${patternProfileKey(profile)}-${profile.jumpers}-${variantIndex}-g${blockIndex}`,
        code,
        stations,
        batchSize: block.batchSize,
        jumperLane: lane,
        referenceStartStage: start,
        laneSequence: groups.filter((group) => group.jumperLane === lane).length,
      });
      laneEnd[lane] = start + stations.length;
    });
    return {
      id: `enum-${patternProfileKey(profile)}-${profile.jumpers}-${variantIndex}`,
      profile,
      source: "enumerated" as const,
      label: `Enumerated ${patternProfileKey(profile)} · ${profile.jumpers} jumpers · ${variantIndex + 1}`,
      groups,
    };
  });
}

/** Candidate shortlist for solver use: the independent reference fixture first,
    bounded direction variants, then bounded constructive exact-cover alternatives. */
const PATTERN_CANDIDATE_CACHE = new Map<string, HyroxTransitionPattern[]>();

export function patternCandidatesFor(profile: HyroxPatternProfile): HyroxTransitionPattern[] {
  const cacheKey = `${patternProfileKey(profile)}|${profile.jumpers}`;
  const cached = PATTERN_CANDIDATE_CACHE.get(cacheKey);
  if (cached) return cached;
  const reference = referencePatternFor(profile);
  const candidates: HyroxTransitionPattern[] = [];
  if (reference) {
    candidates.push(reference, ...patternDirectionVariants(reference, 5));
  }
  for (const enumerated of enumerateExactCoverPatterns(profile, 3)) {
    candidates.push(enumerated, ...patternDirectionVariants(enumerated, 3));
  }
  const seen = new Set<string>();
  const result = candidates.filter((pattern) => {
    const movementKey = [...patternMovementCounts(pattern).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `${key}:${count}`).join(";");
    if (seen.has(movementKey)) return false;
    seen.add(movementKey);
    return true;
  });
  PATTERN_CANDIDATE_CACHE.set(cacheKey, result);
  return result;
}


/** Detect whether a complete set of primary-station counts belongs to the
    supported standard staffing domain. Counts are keyed by compact pattern
    letters; Farmers Carry is intentionally absent because it remains LS-only. */
export function detectStandardPatternProfile(
  counts: Record<HyroxPatternStationLetter, number>,
  jumpers: number
): HyroxPatternProfile | null {
  const skiErg = counts.S;
  const sledPush = counts.P;
  const sledPull = counts.L;
  const burpees = counts.B;
  if (![2, 3, 4].includes(skiErg)) return null;
  if (![3, 4].includes(sledPush) || ![3, 4].includes(sledPull)) return null;
  if (![0, 1, 2].includes(burpees)) return null;
  if (counts.R !== 2 || counts.G !== 2 || counts.W !== 2 || counts.F !== 1 || counts.H !== 2) return null;
  if (![3, 4].includes(jumpers)) return null;
  return {
    skiErg: skiErg as 2 | 3 | 4,
    sledPush: sledPush as 3 | 4,
    sledPull: sledPull as 3 | 4,
    burpees: burpees as 0 | 1 | 2,
    jumpers: jumpers as 3 | 4,
  };
}

function candidateFamiliarity(pattern: HyroxTransitionPattern): number {
  let total = 0;
  for (const group of pattern.groups) {
    for (const edge of patternEdges(group)) total += pairFamiliarity(edge.from, edge.to);
  }
  return total;
}

/** Transparent operational ordering for compatible candidates. Exact staffing
    and simulated coverage are gates; simplicity, initial utilization, short
    critical paths and familiar pairings then decide. This is a deterministic
    preference ordering, not a proof that no better mathematical pattern exists. */
export function patternCandidateScore(pattern: HyroxTransitionPattern): { score: number; analysis: HyroxPatternAnalysis } {
  const analysis = analyzeHyroxTransitionPattern(pattern);
  if (!analysis.exactStaffing || !analysis.coverageValid) {
    return { analysis, score: 1_000_000 + analysis.issues.length * 1000 };
  }
  const utilizationDeficit = pattern.profile.jumpers - analysis.initialJumperUtilization;
  const groupTargetPenalty = Math.max(0, analysis.exchangeGroups - 5) * 600 + Math.max(0, analysis.exchangeGroups - 4) * 90;
  const score =
    utilizationDeficit * 900 +
    groupTargetPenalty +
    analysis.exchangeGroups * 120 +
    analysis.followUpGroups * 65 +
    analysis.dependencyStages * 35 +
    Math.max(0, analysis.maxStationsPerGroup - 3) * 500 +
    analysis.maxStationsPerGroup * 8 -
    analysis.batchedPhotographers * 8 -
    candidateFamiliarity(pattern) * 3 +
    (pattern.source === "reference" ? -12 : pattern.source === "direction-variant" ? 0 : 10);
  return { analysis, score };
}

export function selectRecommendedPattern(
  profile: HyroxPatternProfile,
  preferredPatternId?: string
): { pattern: HyroxTransitionPattern; analysis: HyroxPatternAnalysis; score: number; candidates: number } | null {
  const candidates = patternCandidatesFor(profile);
  if (!candidates.length) return null;
  const ranked = candidates
    .map((pattern) => ({ pattern, ...patternCandidateScore(pattern) }))
    .sort((a, b) => a.score - b.score || a.pattern.id.localeCompare(b.pattern.id));
  if (preferredPatternId) {
    const preferred = ranked.find((entry) => entry.pattern.id === preferredPatternId);
    if (preferred) return { ...preferred, candidates: ranked.length };
  }
  const best = ranked[0];
  return best ? { ...best, candidates: ranked.length } : null;
}

export function patternById(id: string): HyroxTransitionPattern | null {
  for (const reference of allReferencePatterns()) {
    const candidate = patternCandidatesFor(reference.profile).find((pattern) => pattern.id === id);
    if (candidate) return candidate;
  }
  return null;
}
