/**
 * SG-21 — deterministic HYROX shift-transition planning.
 *
 * The planner is intentionally pure and bounded. It converts Shift 1 → Shift 2
 * primary-station movement into operational handover chains, validates temporary
 * coverage with explicit assumptions, schedules chains across the confirmed
 * daily jumper pool using jumper exclusion plus event-based coverage simulation,
 * and serializes the
 * result into the existing editable Switch schedule representation.
 */
import type { HyroxBreakTable, HyroxStationPlan, HyroxSwitchGroup } from "@/types";
import { normalizeHyroxStation } from "@/lib/hyrox-stations";
import { hasHyroxSwitchSchedulingMetadata, switchPositionMembers } from "@/lib/hyrox-switch";

export interface TransitionCoverageAssumption {
  stationIndex: number;
  station: string;
  assigned: number;
  shift2Assigned: number;
  minimumActive: number;
  estimatedOnBreak: number;
  basis: string;
}

export interface TransitionMovement {
  tag: string;
  from: number;
  to: number;
}

export interface TransitionBatch {
  from: number;
  to: number;
  photographers: string[];
}

export interface TransitionCycle {
  id: string;
  /** closed = one-jumper return chain; open = unequal-staffing path;
      segment = one concurrent part of a multi-jumper closed chain. */
  kind: "closed" | "open" | "segment";
  /** Retained for compatibility with earlier internal callers; true only for open paths. */
  open: boolean;
  stationPath: number[];
  batches: TransitionBatch[];
  terminalStation?: number;
  jumper?: string;
  /** Jumper whose temporary coverage at the final station is released by this chain. */
  releaseJumper?: string;
  jumperReleaseStage: number;
  segmentSetId?: string;
  segmentIndex?: number;
  segmentCount?: number;
  /** True when global initial-jumper allocation intends this chain/segment set
      to occupy initial jumper capacity. Unallocated chains wait for reuse. */
  initiallyAllocated?: boolean;
  /** Exact adaptive-pattern group code. Such groups are intentionally preserved
      whole: their defining operational property is that the same initiating
      jumper is also the final release endpoint. Generic flexible cycles may
      still be decomposed across multiple jumpers. */
  patternCode?: string;
  patternReferenceStartStage?: number;
  startStage: number;
  endStage: number;
  durationStages: number;
  complexity: number;
}

export interface TransitionValidationIssue {
  code: string;
  message: string;
  stationIndex?: number;
  subject?: string;
}

export interface TransitionCompletenessReport {
  expectedCount: number;
  coveredCount: number;
  scheduledMovementCount: number;
  complete: boolean;
  missing: string[];
  duplicated: string[];
  invented: string[];
  issues: TransitionValidationIssue[];
}

interface SwitchCompletenessInput {
  date: string;
  stations: string[];
  shootingIndexes: number[];
  shift1: HyroxStationPlan[];
  shift2: HyroxStationPlan[];
  jumpers: string[];
  switchGroups: HyroxSwitchGroup[];
}

function rosterRowsByStation(stations: string[], rows: HyroxStationPlan[], shootingIndexes: number[]) {
  const people = new Map<string, number>();
  const counts = new Map<number, number>();
  const duplicates: { tag: string; stationIndex: number; sameStation: boolean }[] = [];
  for (const stationIndex of shootingIndexes) {
    const wanted = stations[stationIndex];
    const row = (rows || []).find((entry) => stationIndexOf(stations, entry.station) === stationIndex || normalizeHyroxStation(entry.station) === wanted);
    const tags = (row?.photographers || []).map(clean).filter(Boolean);
    counts.set(stationIndex, tags.length);
    const seenHere = new Set<string>();
    for (const tag of tags) {
      if (seenHere.has(tag)) duplicates.push({ tag, stationIndex, sameStation: true });
      seenHere.add(tag);
      const prior = people.get(tag);
      if (prior !== undefined && prior !== stationIndex) duplicates.push({ tag, stationIndex, sameStation: false });
      else people.set(tag, stationIndex);
    }
  }
  return { people, counts, duplicates };
}

/** Validate serialized dependency-stage facts as a temporal graph. Release
    links may legitimately form a ring inside a simultaneous segmented exchange,
    so they are not start dependencies. Only explicit startAfterGroupIds edges
    are checked for self/future/circular waiting; jumper occupation intervals
    additionally prevent concurrent reuse before the actual release event. */
function validateHyroxSwitchDependencyIntegrity(
  groups: HyroxSwitchGroup[],
  add: (code: string, message: string, extra?: Partial<TransitionValidationIssue>) => void
) {
  const rows = (groups || []).filter((group) => !group.separator);
  const byId = new Map<string, HyroxSwitchGroup>();
  const duplicateIds = new Set<string>();
  for (const row of rows) {
    if (!row.id) continue;
    if (byId.has(row.id)) duplicateIds.add(row.id);
    else byId.set(row.id, row);
  }
  for (const id of duplicateIds) {
    add("transition-dependency-duplicate-group-id", `Switch group id ${id} is duplicated, so stable transition dependencies are ambiguous.`);
  }

  const schedulingRows = rows.filter((row) => hasHyroxSwitchSchedulingMetadata(row));
  if (!schedulingRows.length) return;

  const finiteStage = (value: number | undefined): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
  const dependencyEdges = new Map<string, string[]>();
  const uses: {
    row: HyroxSwitchGroup;
    jumper: string;
    start: number;
    releaseAt: number;
    releasedBy: string;
    dependencyIds: string[];
  }[] = [];

  for (const row of schedulingRows) {
    const label = row.name || row.id || "A Switch group";
    if (!clean(row.id)) {
      add("transition-dependency-missing-group-id", `${label} carries dependency-stage metadata but no stable group id.`);
      continue;
    }
    const start = row.startStage;
    const end = row.endStage;
    if (!finiteStage(start) || !finiteStage(end) || end <= start) {
      add("transition-dependency-invalid-stage-order", `${label} has missing or impossible dependency-stage timing; initiation must precede final completion.`);
    }

    const rawDependencyIds = Array.isArray(row.startAfterGroupIds) ? row.startAfterGroupIds.map((id) => String(id || "").trim()).filter(Boolean) : [];
    if ((row.startAfterGroupIds !== undefined && !Array.isArray(row.startAfterGroupIds)) || (Array.isArray(row.startAfterGroupIds) && row.startAfterGroupIds.some((id) => !String(id || "").trim()))) {
      add("transition-dependency-malformed-metadata", `${label} has malformed start-dependency metadata.`);
    }
    const dependencyIds = [...new Set(rawDependencyIds)];
    if (dependencyIds.length !== rawDependencyIds.length) {
      add("transition-dependency-duplicate-dependency", `${label} repeats the same start dependency.`);
    }
    dependencyEdges.set(row.id, dependencyIds.filter((id) => byId.has(id)));
    for (const dependencyId of dependencyIds) {
      const dependency = byId.get(dependencyId);
      if (dependencyId === row.id) {
        add("transition-dependency-self-dependency", `${label} cannot depend on itself before starting.`);
        continue;
      }
      if (!dependency) {
        add("transition-dependency-missing-group", `${label} depends on missing Switch group ${dependencyId}.`);
        continue;
      }
      const dependencyLabel = dependency.name || dependency.id;
      if (clean(dependency.releaseJumper) !== clean(row.startJumper)) {
        add(
          "transition-dependency-not-release-event",
          `${label} references ${dependencyLabel} as a prerequisite, but that group does not actually release initiating jumper ${clean(row.startJumper) || "(unknown)"}.`,
          { subject: clean(row.startJumper) || undefined }
        );
      }
      if (!finiteStage(dependency.endStage) || !finiteStage(start)) {
        add("transition-dependency-missing-schedule-metadata", `${label} or prerequisite ${dependencyLabel} is missing dependency-stage timing.`);
      } else if (dependency.endStage > start) {
        add(
          "transition-dependency-future-group",
          `${label} cannot wait for ${dependencyLabel}, whose final release completes after ${label} is scheduled to start.`,
          { subject: clean(row.startJumper) || undefined }
        );
      }
    }

    const startJumper = clean(row.startJumper);
    if (!startJumper) continue;
    const releasedBy = clean(row.jumperReleasedByGroupId);
    const releaseAt = row.jumperReleasedAtStage;
    if (!releasedBy || !finiteStage(releaseAt)) {
      add("transition-dependency-missing-release-metadata", `${label} initiates jumper ${startJumper} but does not identify the actual group and stage that release that jumper.`, { subject: startJumper });
      continue;
    }
    const releasingRow = byId.get(releasedBy);
    if (!releasingRow) {
      add("transition-dependency-missing-release-group", `${label} says ${startJumper} is released by missing Switch group ${releasedBy}.`, { subject: startJumper });
    } else {
      const releasingLabel = releasingRow.name || releasingRow.id;
      if (clean(releasingRow.releaseJumper) !== startJumper) {
        add("transition-dependency-incorrect-release-link", `${label} says ${releasingLabel} releases ${startJumper}, but that group's structured release endpoint is ${clean(releasingRow.releaseJumper) || "blank"}.`, { subject: startJumper });
      }
      if (finiteStage(releasingRow.endStage) && releasingRow.endStage !== releaseAt) {
        add("transition-dependency-inconsistent-release-stage", `${label} records ${startJumper}'s release at stage ${releaseAt}, but ${releasingLabel} completes at stage ${releasingRow.endStage}.`, { subject: startJumper });
      }
    }
    if (finiteStage(start) && releaseAt <= start) {
      add("transition-dependency-invalid-release-order", `${label} releases jumper ${startJumper} at or before that jumper starts coverage.`, { subject: startJumper });
    }
    if (finiteStage(start) && releaseAt > start) {
      uses.push({ row, jumper: startJumper, start, releaseAt, releasedBy, dependencyIds });
    }
  }

  const usesByJumper = new Map<string, typeof uses>();
  for (const use of uses) {
    const list = usesByJumper.get(use.jumper) || [];
    list.push(use);
    usesByJumper.set(use.jumper, list);
  }
  const reportedOverlaps = new Set<string>();
  for (const [jumper, list] of usesByJumper) {
    list.sort((a, b) => a.start - b.start || a.releaseAt - b.releaseAt || a.row.id.localeCompare(b.row.id));
    list.forEach((use, index) => {
      const priors = list.slice(0, index);
      const overlapping = priors.find((candidate) => use.start < candidate.releaseAt && candidate.start < use.releaseAt);
      if (overlapping) {
        const key = [overlapping.row.id, use.row.id].sort().join("|");
        if (!reportedOverlaps.has(key)) {
          reportedOverlaps.add(key);
          add("transition-dependency-concurrent-jumper-use", `${jumper} is used by overlapping Switch groups before the earlier actual release event.`, { subject: jumper });
        }
        return;
      }
      const immediatePrior = priors
        .filter((candidate) => candidate.releaseAt <= use.start)
        .sort((a, b) => b.releaseAt - a.releaseAt || b.start - a.start || a.row.id.localeCompare(b.row.id))[0];
      if (immediatePrior && !use.dependencyIds.includes(immediatePrior.releasedBy)) {
        const prerequisite = byId.get(immediatePrior.releasedBy);
        add(
          "transition-dependency-missing-reuse-dependency",
          `${use.row.name || use.row.id} reuses ${jumper} after ${prerequisite?.name || immediatePrior.releasedBy} releases that jumper, but does not serialize that one-directional start dependency.`,
          { subject: jumper }
        );
      }
    });
  }

  const visitState = new Map<string, 1 | 2>();
  let circularReported = false;
  const visit = (id: string) => {
    const state = visitState.get(id);
    if (state === 2) return;
    if (state === 1) {
      if (!circularReported) {
        circularReported = true;
        add("transition-dependency-circular-start-dependency", "The serialized Switch schedule contains a circular start-dependency relationship; no valid execution order exists.");
      }
      return;
    }
    visitState.set(id, 1);
    for (const dependencyId of dependencyEdges.get(id) || []) visit(dependencyId);
    visitState.set(id, 2);
  };
  for (const id of dependencyEdges.keys()) visit(id);
}

/** Independently cross-check the final serialized Switch rows against the two
    complete shift rosters. This deliberately does not trust the planner's
    internal cycle objects: jumper endpoint positions are excluded, batch members
    are expanded, position labels are checked directly as Shift 1 origins, the
    next-position/terminal destination relationship is checked against Shift 2,
    and every reconstructed movement is compared with the actual ownership maps. */
export function validateHyroxSwitchCompleteness(input: SwitchCompletenessInput): TransitionCompletenessReport {
  const issues: TransitionValidationIssue[] = [];
  const add = (code: string, message: string, extra: Partial<TransitionValidationIssue> = {}) => {
    issues.push({ code, message, ...extra });
  };
  const first = rosterRowsByStation(input.stations, input.shift1, input.shootingIndexes);
  const second = rosterRowsByStation(input.stations, input.shift2, input.shootingIndexes);
  for (const duplicate of [...first.duplicates.map((item) => ({ ...item, shift: 1 })), ...second.duplicates.map((item) => ({ ...item, shift: 2 }))]) {
    add(
      "transition-completeness-duplicate-primary-assignment",
      `${duplicate.tag} appears ${duplicate.sameStation ? "more than once at" : "at multiple primary stations including"} ${input.stations[duplicate.stationIndex]} in Shift ${duplicate.shift}; the transition roster is ambiguous.`,
      { stationIndex: duplicate.stationIndex, subject: duplicate.tag }
    );
  }

  const expected = new Map<string, { from: number; to: number }>();
  let overlappingPrimaryCount = 0;
  for (const [tag, from] of first.people) {
    const to = second.people.get(tag);
    if (to === undefined) continue;
    overlappingPrimaryCount++;
    if (from === to) {
      add(
        "transition-completeness-same-station-retention",
        `${tag} remains at ${input.stations[from]} across Shift 1 and Shift 2, violating mandatory station rotation.`,
        { stationIndex: from, subject: tag }
      );
    } else {
      expected.set(tag, { from, to });
    }
  }
  const assignedUniverse = new Set([...first.people.keys(), ...second.people.keys()]);
  const jumperPool = new Set(uniqueTags(input.jumpers));
  const movementEdges: { tag: string; from: number; to: number; group: string }[] = [];
  const initiationCounts = new Map<string, number>();
  const releaseCounts = new Map<string, number>();
  const invented = new Set<string>();

  for (const group of (input.switchGroups || []).filter((item) => !item.separator)) {
    const label = group.name || group.id || "Switch group";
    const photographers = (group.photographers || []).map(clean);
    const length = photographers.length;
    if (!length) {
      add("transition-completeness-empty-group", `${label} contains no ordered photographer positions.`);
      continue;
    }
    const startJumper = clean(group.startJumper);
    const releaseJumper = clean(group.releaseJumper);
    const finalEndpoint = photographers[length - 1];
    if (startJumper) initiationCounts.set(startJumper, (initiationCounts.get(startJumper) || 0) + 1);
    if (releaseJumper) releaseCounts.set(releaseJumper, (releaseCounts.get(releaseJumper) || 0) + 1);
    for (const jumper of [startJumper, releaseJumper].filter(Boolean)) {
      if (!jumperPool.has(jumper)) {
        add("transition-completeness-unknown-jumper", `${label} uses ${jumper} as temporary coverage, but ${jumper} is not in the confirmed Daily Jumper Pool.`, { subject: jumper });
      }
      if (assignedUniverse.has(jumper)) {
        add("transition-completeness-jumper-is-primary", `${jumper} is used as a jumper endpoint in ${label} but also appears in a primary shift roster.`, { subject: jumper });
      }
    }
    if (startJumper && !releaseJumper) {
      add("transition-completeness-unreleased-jumper", `${label} names initiating jumper ${startJumper} but has no structured releasing jumper endpoint.`, { subject: startJumper });
    }
    if (!startJumper && releaseJumper) {
      add("transition-completeness-release-without-initiation", `${label} names releasing jumper ${releaseJumper} but has no initiating jumper.`, { subject: releaseJumper });
    }
    const endpointAligned = !!releaseJumper && finalEndpoint === releaseJumper;
    if (releaseJumper && !endpointAligned) {
      add(
        "transition-completeness-jumper-endpoint-mismatch",
        `${label} names ${releaseJumper} as the released jumper, but the final ordered endpoint is ${finalEndpoint || "blank"}; that endpoint cannot be excluded safely from movement validation.`,
        { subject: releaseJumper }
      );
    }
    const moverPositions = endpointAligned ? length - 1 : length;
    if (endpointAligned && (group.batchMembers?.[length - 1] || []).some((tag) => clean(tag))) {
      add("transition-completeness-jumper-endpoint-batch", `${label} incorrectly places additional batch members at the reserved jumper-release endpoint.`, { subject: releaseJumper });
    }

    for (let index = 0; index < moverPositions; index++) {
      const originText = clean(group.stations?.[index]);
      const from = stationIndexOf(input.stations, originText);
      if (!originText || from < 0 || !input.shootingIndexes.includes(from)) {
        add("transition-completeness-unknown-source-station", `${label} position ${index + 1} has missing or unknown source station ${originText || "(blank)"}.`, { stationIndex: from >= 0 ? from : undefined });
        continue;
      }
      const destinationText = index + 1 < length ? clean(group.stations?.[index + 1]) : clean(group.terminalStation);
      const to = stationIndexOf(input.stations, destinationText);
      if (!destinationText || to < 0 || !input.shootingIndexes.includes(to)) {
        add("transition-completeness-unknown-destination-station", `${label} position ${index + 1} has no valid destination station; open rows require a terminal station and closed rows require the final jumper endpoint station.`, { stationIndex: from });
        continue;
      }
      const rawMembers = [photographers[index], ...((group.batchMembers?.[index] || []).map(clean))].filter(Boolean);
      const positionalDuplicates = rawMembers.filter((tag, memberIndex) => rawMembers.indexOf(tag) !== memberIndex);
      for (const tag of [...new Set(positionalDuplicates)]) {
        add("transition-completeness-duplicated-movement", `${tag} is duplicated within position ${index + 1} of ${label}.`, { stationIndex: from, subject: tag });
      }
      const members = switchPositionMembers(group, index);
      const actualOrigins = new Set(members.map((tag) => first.people.get(tag)).filter((station): station is number => station !== undefined));
      if (actualOrigins.size > 1) {
        add(
          "transition-completeness-batch-origin-mismatch",
          `${label} position ${index + 1} batches ${members.join(" + ")}, but Shift 1 assigns those photographers to different stations; batched movers must share the displayed Shift 1 origin station.`,
          { stationIndex: from }
        );
      }
      for (const tag of members) {
        if (jumperPool.has(tag)) {
          add("transition-completeness-jumper-counted-as-mover", `${tag} is in the confirmed jumper pool but appears in a primary movement position in ${label}; jumper endpoints must not be counted as photographer movements.`, { stationIndex: from, subject: tag });
        }
        if (!assignedUniverse.has(tag)) {
          invented.add(tag);
          add("transition-completeness-invented-photographer", `${tag} appears in ${label} but has no primary assignment in either shift roster.`, { stationIndex: from, subject: tag });
        } else if (!first.people.has(tag) || !second.people.has(tag)) {
          add("transition-completeness-unassigned-photographer", `${tag} appears in ${label} but is assigned to a primary station in only one shift; one-sided staffing changes must not be represented as station-to-station movements.`, { stationIndex: from, subject: tag });
        }
        const actualFrom = first.people.get(tag);
        const actualTo = second.people.get(tag);
        const sourceMismatch = actualFrom !== undefined && actualFrom !== from;
        const destinationMismatch = actualTo !== undefined && actualTo !== to;
        if (sourceMismatch || destinationMismatch) {
          const sourceText = sourceMismatch
            ? `the displayed station is ${input.stations[from]} but Shift 1 assigns ${input.stations[actualFrom!]}`
            : "";
          const destinationText = destinationMismatch
            ? `${index + 1 < length ? "the next ordered position shows" : "the terminal destination is"} ${input.stations[to]} but Shift 2 assigns ${input.stations[actualTo!]}`
            : "";
          add(
            "transition-completeness-incorrect-endpoint",
            `${tag} violates the Switch station-label relationship in ${label} position ${index + 1}: ${[sourceText, destinationText].filter(Boolean).join("; ")}.`,
            { stationIndex: from, subject: tag }
          );
        }
        movementEdges.push({ tag, from, to, group: label });
      }
    }
  }

  const structuralRows = (input.switchGroups || []).filter((item) => !item.separator);
  for (const group of structuralRows) {
    const photographers = (group.photographers || []).map(clean);
    const length = photographers.length;
    const startJumper = clean(group.startJumper);
    const releaseJumper = clean(group.releaseJumper);
    const label = group.name || group.id || "A Switch group";
    const startStationText = clean(group.stations?.[0]);
    const startStation = stationIndexOf(input.stations, startStationText);
    if (length && startJumper) {
      if (!startStationText || startStation < 0 || !input.shootingIndexes.includes(startStation)) {
        add(
          "transition-completeness-incorrect-jumper-initiation",
          `${label} cannot establish where initiating jumper ${startJumper} begins temporary coverage because the first position has missing or unknown station ${startStationText || "(blank)"}.`,
          { stationIndex: startStation >= 0 ? startStation : undefined, subject: startJumper }
        );
      } else {
        const firstMover = switchPositionMembers(group, 0)[0] || photographers[0];
        const requiredStart = first.people.get(firstMover);
        if (requiredStart !== undefined && requiredStart !== startStation) {
          add(
            "transition-completeness-incorrect-jumper-initiation",
            `${label} sends initiating jumper ${startJumper} to ${input.stations[startStation]}, but the first photographer ${firstMover} starts Shift 1 at ${input.stations[requiredStart]}.`,
            { stationIndex: startStation, subject: startJumper }
          );
        }
      }
    }
    if (!length || !releaseJumper || photographers[length - 1] !== releaseJumper) continue;
    const releaseStationText = clean(group.stations?.[length - 1]);
    const releaseStation = stationIndexOf(input.stations, releaseStationText);
    if (!releaseStationText || releaseStation < 0 || !input.shootingIndexes.includes(releaseStation)) {
      add(
        "transition-completeness-incorrect-jumper-release",
        `${label} releases ${releaseJumper}, but the final endpoint has missing or unknown temporary-coverage station ${releaseStationText || "(blank)"}.`,
        { stationIndex: releaseStation >= 0 ? releaseStation : undefined, subject: releaseJumper }
      );
      continue;
    }
    const coveringRow = structuralRows.find((candidate) => {
      // A scheduling-aware releasing row uses its explicit causal release link.
      // The station/jumper-name structural fallback remains for rows whose
      // provenance was absent (legacy) or intentionally stripped by a manual edit.
      if (hasHyroxSwitchSchedulingMetadata(group) && (!clean(group.id) || clean(candidate.jumperReleasedByGroupId) !== clean(group.id))) return false;
      if (clean(candidate.startJumper) !== releaseJumper) return false;
      return stationIndexOf(input.stations, clean(candidate.stations?.[0])) === releaseStation;
    });
    if (!coveringRow) {
      add(
        "transition-completeness-incorrect-jumper-release",
        `${label} releases ${releaseJumper} at ${input.stations[releaseStation]}, but ${releaseJumper} never initiates coverage at that station; the jumper release endpoint is structurally incorrect.`,
        { stationIndex: releaseStation, subject: releaseJumper }
      );
    }
    if (startJumper) {
      if (startJumper === releaseJumper && startStation !== releaseStation) {
        add(
          "transition-completeness-incorrect-jumper-release",
          `${label} uses ${startJumper} as both initiating and released jumper, but its first station and final endpoint station differ.`,
          { stationIndex: releaseStation, subject: startJumper }
        );
      }
    }
  }

  validateHyroxSwitchDependencyIntegrity(input.switchGroups || [], add);

  for (const [jumper, count] of initiationCounts) {
    const releases = releaseCounts.get(jumper) || 0;
    if (releases !== count) {
      add("transition-completeness-unreleased-jumper", `${jumper} initiates ${count} group(s) but is structurally released ${releases} time(s); every initiating jumper must be released exactly once per initiation.`, { subject: jumper });
    }
  }
  for (const [jumper, count] of releaseCounts) {
    const initiations = initiationCounts.get(jumper) || 0;
    if (initiations !== count) {
      add("transition-completeness-release-without-initiation", `${jumper} is released ${count} time(s) but initiates only ${initiations} group(s).`, { subject: jumper });
    }
  }

  const edgesByTag = new Map<string, typeof movementEdges>();
  for (const edge of movementEdges) {
    const list = edgesByTag.get(edge.tag) || [];
    list.push(edge);
    edgesByTag.set(edge.tag, list);
  }
  const missing: string[] = [];
  const duplicated: string[] = [];
  for (const [tag, requirement] of expected) {
    const edges = edgesByTag.get(tag) || [];
    if (!edges.length) {
      missing.push(tag);
      add(
        "transition-completeness-missing-photographer",
        `${tag} is assigned to ${input.stations[requirement.from]} in Shift 1 and ${input.stations[requirement.to]} in Shift 2 but is missing from the generated Switch schedule.`,
        { stationIndex: requirement.from, subject: tag }
      );
    } else if (edges.length > 1) {
      duplicated.push(tag);
      add("transition-completeness-duplicated-movement", `${tag} appears ${edges.length} times as a transitioning primary photographer; exactly one movement is required.`, { stationIndex: requirement.from, subject: tag });
    }
  }

  const physical = new Map<number, number>(first.counts);
  for (const edge of movementEdges) {
    physical.set(edge.from, (physical.get(edge.from) || 0) - 1);
    physical.set(edge.to, (physical.get(edge.to) || 0) + 1);
  }
  for (const [tag, station] of first.people) if (!second.people.has(tag)) physical.set(station, (physical.get(station) || 0) - 1);
  for (const [tag, station] of second.people) if (!first.people.has(tag)) physical.set(station, (physical.get(station) || 0) + 1);
  for (const stationIndex of input.shootingIndexes) {
    const actual = physical.get(stationIndex) || 0;
    const expectedCount = second.counts.get(stationIndex) || 0;
    if (actual !== expectedCount) {
      add(
        "transition-completeness-final-staffing-mismatch",
        `Executing the serialized Switch movements ends with ${actual} photographer(s) at ${input.stations[stationIndex]}, but Shift 2 requires exactly ${expectedCount}.`,
        { stationIndex }
      );
    }
  }

  let coveredCount = 0;
  for (const [tag, requirement] of expected) {
    const edges = edgesByTag.get(tag) || [];
    if (edges.length === 1 && edges[0].from === requirement.from && edges[0].to === requirement.to) coveredCount++;
  }
  return {
    expectedCount: overlappingPrimaryCount,
    coveredCount,
    scheduledMovementCount: movementEdges.length,
    complete: issues.length === 0,
    missing: missing.sort((a, b) => a.localeCompare(b)),
    duplicated: duplicated.sort((a, b) => a.localeCompare(b)),
    invented: [...invented].sort((a, b) => a.localeCompare(b)),
    issues,
  };
}

export interface TransitionPlanMetrics {
  movementCount: number;
  batchCount: number;
  cycleCount: number;
  closedCycleCount: number;
  openPathCount: number;
  parallelStartCount: number;
  makespanStages: number;
  longestChainStages: number;
  jumperInitiations: number;
  maxJumperStages: number;
  jumperLoadImbalanceStages: number;
  maxJumperComplexity: number;
  jumperComplexityImbalance: number;
  maxConcurrentJumpers: number;
  initialJumperUtilization: number;
  availableJumperCount: number;
  structuralInitialJumperTarget: number;
  plannedInitialJumperUtilization: number;
  longChainCount: number;
  photographersTransitioning: number;
  coverageConflictCount: number;
}

export interface TransitionPlan {
  date: string;
  ok: boolean;
  issues: TransitionValidationIssue[];
  warnings: string[];
  assumptions: TransitionCoverageAssumption[];
  cycles: TransitionCycle[];
  unplannedMovements: TransitionMovement[];
  switchGroups: HyroxSwitchGroup[];
  switchNote: string;
  metrics: TransitionPlanMetrics;
  completeness: TransitionCompletenessReport;
  /** Per-jumper operational explanation when a confirmed jumper is not used at stage zero. */
  initialJumperIdleReasons: string[];
  /** Visible note when a selected abstract movement pattern could not execute
      as its exact simultaneous reference groups and a flexible regrouping was used. */
  patternExecutionNote?: string;
  /** Deterministic operational-efficiency proxy. Lower is better; it is not a time. */
  efficiencyScore: number;
}

export interface TransitionPreferredPatternGroup {
  code: string;
  /** Ordered station indexes. The first station is the intended jumper
      initiation and final release endpoint. */
  stationPath: number[];
  batchSize: 1 | 2;
  /** Constructive reference start stage and lane metadata. These guide initial
      allocation only; actual scheduling remains coverage/jumper dependent. */
  referenceStartStage?: number;
  jumperLane?: number;
}

export interface TransitionPreferredPattern {
  id: string;
  label: string;
  groups: TransitionPreferredPatternGroup[];
}

export interface TransitionPlanInput {
  date: string;
  stations: string[];
  shootingIndexes: number[];
  shift1: HyroxStationPlan[];
  shift2: HyroxStationPlan[];
  jumpers: string[];
  breaks?: HyroxBreakTable[];
  /** Literal event-local HH:MM planning value. Missing means break overlap is unknown. */
  handoverTime?: string;
  /** Optional aggregate movement-slot pattern selected by rotation generation.
      It is a decomposition preference only: coverage simulation and exact final
      validation remain authoritative, and unmatched remainder movement still
      receives the flexible open/closed-path treatment. */
  preferredPattern?: TransitionPreferredPattern;
}

const clean = (value: unknown) => String(value || "").trim();
const keyOf = (from: number, to: number) => `${from}->${to}`;

function uniqueTags(values: unknown): string[] {
  return [...new Set((Array.isArray(values) ? values : []).map(clean).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function stationIndexOf(stations: string[], rowStation: string): number {
  return stations.indexOf(normalizeHyroxStation(rowStation));
}

function peopleAt(shift: HyroxStationPlan[], stations: string[], stationIndex: number): string[] {
  const wanted = stations[stationIndex];
  const row = (shift || []).find((entry) => stationIndexOf(stations, entry.station) === stationIndex || normalizeHyroxStation(entry.station) === wanted);
  return uniqueTags(row?.photographers || []);
}

function clockMinute(value: string | undefined): number | null {
  const match = clean(value).match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function breakOverlapCount(input: TransitionPlanInput, stationIndex: number): number {
  const handover = clockMinute(input.handoverTime);
  if (handover === null) return 0;
  const station = input.stations[stationIndex];
  let count = 0;
  const countedIntervals = new Set<string>();
  // The transition starts at the end of Shift 1, so the Shift 1 matrix is the
  // relevant evidence when the TL has supplied exact rows. Missing rows are
  // unknown rather than zero; the assumption text discloses that distinction.
  const countOverlap = (startValue: string | undefined, endValue: string | undefined) => {
    const start = clockMinute(startValue);
    const end = clockMinute(endValue);
    if (start === null || end === null) return;
    const overlaps = end > start
      ? handover >= start && handover < end
      : handover >= start || handover < end;
    const intervalKey = `${start}-${end}`;
    if (overlaps && !countedIntervals.has(intervalKey)) {
      countedIntervals.add(intervalKey);
      count++;
    }
  };
  const rows = input.breaks?.[0]?.rows || {};
  for (const [name, list] of Object.entries(rows)) {
    if (normalizeHyroxStation(name) !== station) continue;
    for (const row of list || []) countOverlap(row.start, row.end);
  }
  const stationRow = (input.shift1 || []).find((entry) => normalizeHyroxStation(entry.station) === station);
  for (const row of stationRow?.breaks || []) countOverlap(row.start, row.end);
  return count;
}

/** Explicit, conservative active-coverage assumptions. Ordinary stations use
    their full Shift 1 staffing as required active coverage because SGTool has
    no separate minimum-active input. The first three HYROX stations use the
    established rolling-break arrangement: with three or four assigned people,
    one person may be on break, so minimum active coverage is one lower. */
export function minimumActiveCoverage(stationIndex: number, assigned: number): { minimum: number; basis: string } {
  if (assigned <= 0) return { minimum: 0, basis: "No assigned photographers; no active coverage requirement." };
  if (stationIndex >= 0 && stationIndex <= 2 && assigned >= 3) {
    return {
      minimum: assigned - 1,
      basis: "Rolling-break station assumption: one of the assigned photographers may be on break, so minimum active coverage is one below assigned staffing.",
    };
  }
  return {
    minimum: assigned,
    basis: "Conservative default: all assigned photographers are treated as required active coverage because no separate minimum-active coverage input exists.",
  };
}

interface MutableEdge {
  id: string;
  from: number;
  to: number;
  tag: string;
}

function buildMovements(input: TransitionPlanInput): {
  movements: TransitionMovement[];
  origin: Map<string, number>;
  destination: Map<string, number>;
  shift1People: Map<number, string[]>;
  shift2People: Map<number, string[]>;
  entering: { tag: string; station: number }[];
  leaving: { tag: string; station: number }[];
} {
  const shift1People = new Map<number, string[]>();
  const shift2People = new Map<number, string[]>();
  const origin = new Map<string, number>();
  const destination = new Map<string, number>();
  for (const stationIndex of input.shootingIndexes) {
    const before = peopleAt(input.shift1, input.stations, stationIndex);
    const after = peopleAt(input.shift2, input.stations, stationIndex);
    shift1People.set(stationIndex, before);
    shift2People.set(stationIndex, after);
    for (const tag of before) if (!origin.has(tag)) origin.set(tag, stationIndex);
    for (const tag of after) if (!destination.has(tag)) destination.set(tag, stationIndex);
  }
  const tags = [...new Set([...origin.keys(), ...destination.keys()])].sort((a, b) => a.localeCompare(b));
  const movements: TransitionMovement[] = [];
  const entering: { tag: string; station: number }[] = [];
  const leaving: { tag: string; station: number }[] = [];
  for (const tag of tags) {
    const from = origin.get(tag);
    const to = destination.get(tag);
    if (from !== undefined && to !== undefined && from !== to) movements.push({ tag, from, to });
    else if (from !== undefined && to === undefined) leaving.push({ tag, station: from });
    else if (from === undefined && to !== undefined) entering.push({ tag, station: to });
  }
  movements.sort((a, b) => a.from - b.from || a.to - b.to || a.tag.localeCompare(b.tag));
  return { movements, origin, destination, shift1People, shift2People, entering, leaving };
}

function rotate<T>(values: T[], start: number): T[] {
  return values.map((_, i) => values[(start + i) % values.length]);
}

function distributedLengths(length: number, count: number): number[] {
  const baseLength = Math.floor(length / count);
  const remainder = length % count;
  return Array.from({ length: count }, (_, index) => baseLength + (index < remainder ? 1 : 0));
}

function sanitizeIdPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "day";
}

function coverageNote(input: TransitionPlanInput, assumptions: TransitionCoverageAssumption[]): string {
  const rolling = assumptions.filter((a) => a.stationIndex >= 0 && a.stationIndex <= 2 && a.assigned >= 3);
  const rollingText = rolling.length
    ? rolling.map((a) => `${a.station} minimum active ${a.minimumActive}`).join("; ")
    : "no three-plus-person rolling-break stations in Shift 1";
  const heroWall = assumptions.find((a) => a.stationIndex === 9 && a.assigned === 2);
  const heroWallException = input.preferredPattern && heroWall
    ? " Hero Wall exception: during the validated pattern row, one ready jumper may temporarily cover both assigned Hero Wall photographers; replacement coverage must be established before that jumper is released."
    : "";
  return `Coverage basis: rolling stations use the existing one-fewer-active model for three-plus-person stations (3->2, 4->3) (${rollingText}). Stations without a disclosed exception require their assigned staffing unless Shift 2 explicitly reduces it.${heroWallException} Exact break overlap is counted only when handover time and break rows are configured.`;
}

function transitionInstructionNote(input: TransitionPlanInput, assumptions: TransitionCoverageAssumption[]): string {
  const guide = [
    "**Generated transition guide.**",
    "- Groups under the same start separator can start together once their named jumpers are ready. Later groups start when their jumper is free and coverage is safe.",
    "- People in the same table position move together after handover. The station under a photographer is that photographer's current Shift 1 station.",
    "- Position 1 moves to the station shown at Position 2, and so on along the row.",
    "- The named jumper covers the first photographer's Shift 1 station before Position 1 leaves. The jumper shown as the final endpoint is temporary cover being released; its station is the coverage location, not a Shift 1 assignment.",
    "- If a row shows an “ends → station” label, the final mover finishes at that labelled terminal station because staffing changes between shifts.",
  ].join("\n");
  return [guide, coverageNote(input, assumptions)].join("\n\n");
}

/** Build the movement graph, decompose it into preferably short/batched cycles,
    schedule those cycles deterministically and simulate the resulting handover
    sequence. The implementation deliberately uses stage proxies rather than
    invented walking times. */
export function planHyroxTransition(input: TransitionPlanInput): TransitionPlan {
  const issues: TransitionValidationIssue[] = [];
  const warnings: string[] = [];
  const graph = buildMovements(input);
  const assumptions = input.shootingIndexes.map((stationIndex) => {
    const assigned = (graph.shift1People.get(stationIndex) || []).length;
    const shift2Assigned = (graph.shift2People.get(stationIndex) || []).length;
    const shift1Minimum = minimumActiveCoverage(stationIndex, assigned);
    const shift2Minimum = minimumActiveCoverage(stationIndex, shift2Assigned);
    // Open paths exist precisely because explicit Shift 2 staffing can be lower.
    // At the supported shift boundary, the lower final staffing is the relevant
    // coverage floor for a net-loss station; stations with equal/higher final
    // staffing keep the conservative Shift 1 floor. This is disclosed rather
    // than silently inferred as a universal minimum-active setting.
    const usesFinalLowerFloor = shift2Assigned < assigned && shift2Minimum.minimum < shift1Minimum.minimum;
    const minimum = usesFinalLowerFloor ? shift2Minimum : shift1Minimum;
    const basis = (usesFinalLowerFloor
      ? `${shift1Minimum.basis} Shift 2 explicitly reduces staffing from ${assigned} to ${shift2Assigned}; because the transition occurs at the shift boundary, the lower final active floor (${minimum.minimum}) is used for this net-loss station.`
      : minimum.basis) + (stationIndex === 9 && assigned === 2 && !!input.preferredPattern
      ? " Pattern-specific Hero Wall assumption: one ready jumper may temporarily cover both assigned Hero Wall photographers; this is disclosed operational coverage, not permanent staffing."
      : "");
    const onBreak = breakOverlapCount(input, stationIndex);
    return {
      stationIndex,
      station: input.stations[stationIndex],
      assigned,
      shift2Assigned,
      minimumActive: minimum.minimum,
      estimatedOnBreak: Math.min(onBreak, assigned),
      basis,
    };
  });
  const coverage = new Map(assumptions.map((a) => [a.stationIndex, a]));
  const baseActive = new Map<number, number>();
  const finalPhysical = new Map<number, number>();
  for (const assumption of assumptions) {
    baseActive.set(assumption.stationIndex, Math.max(0, assumption.assigned - assumption.estimatedOnBreak));
    finalPhysical.set(assumption.stationIndex, assumption.assigned);
    if (assumption.assigned - assumption.estimatedOnBreak < assumption.minimumActive) {
      issues.push({
        code: "coverage-below-minimum-before-transition",
        message: `${assumption.station} starts transition with at most ${Math.max(0, assumption.assigned - assumption.estimatedOnBreak)} active photographer(s), below its assumed minimum of ${assumption.minimumActive}.`,
        stationIndex: assumption.stationIndex,
      });
    }
  }

  const edgeList: MutableEdge[] = graph.movements.map((movement, index) => ({
    id: `m${index}`,
    from: movement.from,
    to: movement.to,
    tag: movement.tag,
  }));
  const groups = new Map<string, MutableEdge[]>();
  const rebuildGroups = () => {
    groups.clear();
    for (const edge of edgeList) {
      const key = keyOf(edge.from, edge.to);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(edge);
    }
    for (const list of groups.values()) list.sort((a, b) => a.tag.localeCompare(b.tag));
  };
  rebuildGroups();

  const takeEdges = (from: number, to: number, count: number): MutableEdge[] => {
    const key = keyOf(from, to);
    const list = groups.get(key) || [];
    const taken = list.slice(0, count);
    const takenIds = new Set(taken.map((edge) => edge.id));
    for (let i = edgeList.length - 1; i >= 0; i--) if (takenIds.has(edgeList[i].id)) edgeList.splice(i, 1);
    rebuildGroups();
    return taken;
  };

  const activeCoverage = (stationIndex: number) => {
    const c = coverage.get(stationIndex);
    return Math.max(0, (c?.assigned || 0) - (c?.estimatedOnBreak || 0));
  };
  const minimumCoverage = (stationIndex: number) => coverage.get(stationIndex)?.minimumActive || 0;
  // Hero Wall is the single explicit pattern-specific exception: with the
  // standard two-person assignment one ready jumper can temporarily cover both
  // photographers. The assumption is disclosed in Review and remains temporary
  // coverage only; it never changes final physical staffing requirements.
  const jumperCoverageUnits = (stationIndex: number) =>
    stationIndex === 9 && !!input.preferredPattern && (coverage.get(stationIndex)?.assigned || 0) === 2 ? 2 : 1;
  const initiationCapacity = (stationIndex: number) =>
    Math.max(0, activeCoverage(stationIndex) + jumperCoverageUnits(stationIndex) - minimumCoverage(stationIndex));

  const cycles: TransitionCycle[] = [];
  const unplannedMovements: TransitionMovement[] = [];
  const jumpers = uniqueTags(input.jumpers);
  let cycleSerial = 0;
  const makeCycle = (open: boolean, stationPath: number[], edgeChunks: MutableEdge[][], terminalStation?: number): TransitionCycle => {
    const batches = edgeChunks.map((chunk, index) => ({
      from: stationPath[index],
      to: open
        ? (index + 1 < stationPath.length ? stationPath[index + 1] : terminalStation!)
        : stationPath[(index + 1) % stationPath.length],
      photographers: chunk.map((edge) => edge.tag),
    }));
    const movementTotal = batches.reduce((sum, batch) => sum + batch.photographers.length, 0);
    cycleSerial++;
    return {
      id: `c${cycleSerial}`,
      kind: open ? "open" : "closed",
      open,
      stationPath: [...stationPath],
      batches,
      terminalStation,
      jumperReleaseStage: 0,
      startStage: 0,
      endStage: 0,
      durationStages: Math.max(1, batches.length),
      complexity: batches.length + movementTotal / 4,
    };
  };

  /** A segment is a contiguous part of one closed movement cycle. Its final
      batch ends at the next segment's jumper-covered cut station, so it is not
      an unequal-staffing open path and must not use terminalStation. */
  const makeSegmentCycle = (edgeChunks: MutableEdge[][], segmentSetId: string, segmentIndex: number, segmentCount: number): TransitionCycle => {
    const batches = edgeChunks.map((chunk) => ({
      from: chunk[0].from,
      to: chunk[0].to,
      photographers: chunk.map((edge) => edge.tag),
    }));
    const movementTotal = batches.reduce((sum, batch) => sum + batch.photographers.length, 0);
    cycleSerial++;
    return {
      id: `c${cycleSerial}`,
      kind: "segment",
      open: false,
      stationPath: batches.map((batch) => batch.from),
      batches,
      jumperReleaseStage: 0,
      segmentSetId,
      segmentIndex,
      segmentCount,
      startStage: 0,
      endStage: 0,
      durationStages: Math.max(1, batches.length),
      complexity: batches.length + movementTotal / 4,
    };
  };

  // 0. If rotation generation selected an adaptive exchange pattern, first
  //    extract those exact aggregate cycle shapes. Edge units are interchangeable,
  //    so this does not choose people specially; it preserves the selected 2–3
  //    station operational grouping before the generic repair-oriented extraction.
  //    If constrained assignment fell back or actual movement deviates, missing
  //    arcs simply remain for the flexible extraction below.
  const unmatchedPreferredGroups: string[] = [];
  let patternExecutionNote: string | undefined;
  if (input.preferredPattern?.groups.length) {
    const preferredGroups = [...input.preferredPattern.groups].sort((a, b) =>
      (a.referenceStartStage ?? 0) - (b.referenceStartStage ?? 0) ||
      (a.jumperLane ?? 0) - (b.jumperLane ?? 0) ||
      a.code.localeCompare(b.code)
    );
    for (const preferred of preferredGroups) {
      rebuildGroups();
      const path = preferred.stationPath;
      const validShape = path.length >= 2 && path.length <= 3 && new Set(path).size === path.length;
      if (!validShape) {
        unmatchedPreferredGroups.push(preferred.code);
        continue;
      }
      const arcCounts = path.map((from, index) => (groups.get(keyOf(from, path[(index + 1) % path.length])) || []).length);
      // Extraction matches only the abstract shape and batch size. Coverage is
      // deliberately not pre-judged from the initial static state here: a group
      // intended as a follow-up may become safe only after earlier arrivals,
      // so the event-based scheduler/independent validator remain authoritative.
      if (!arcCounts.length || Math.min(...arcCounts) < preferred.batchSize) {
        unmatchedPreferredGroups.push(preferred.code);
        continue;
      }
      const chunks: MutableEdge[][] = [];
      let extracted = true;
      path.forEach((from, index) => {
        const chunk = takeEdges(from, path[(index + 1) % path.length], preferred.batchSize);
        if (chunk.length !== preferred.batchSize) extracted = false;
        chunks.push(chunk);
      });
      if (!extracted || chunks.some((chunk) => chunk.length !== preferred.batchSize)) {
        edgeList.push(...chunks.flat());
        rebuildGroups();
        unmatchedPreferredGroups.push(preferred.code);
        continue;
      }
      const patternedCycle = makeCycle(false, path, chunks);
      patternedCycle.patternCode = preferred.code;
      patternedCycle.patternReferenceStartStage = preferred.referenceStartStage;
      cycles.push(patternedCycle);
    }
    if (unmatchedPreferredGroups.length) {
      patternExecutionNote = `Selected exchange pattern could not be reproduced exactly for ${unmatchedPreferredGroups.join(", ")}; remaining movement was planned with the flexible coverage-aware fallback.`;
      warnings.push(patternExecutionNote);
    }
  }

  // 1. Prefer reciprocal two-station exchanges and extract the largest batch
  //    that the chosen initiation station can release with one jumper.
  for (;;) {
    rebuildGroups();
    const pairCandidates: { a: number; b: number; count: number }[] = [];
    for (const [key, list] of groups) {
      const [aText, bText] = key.split("->");
      const a = Number(aText), b = Number(bText);
      if (a >= b) continue;
      const reverse = groups.get(keyOf(b, a)) || [];
      if (list.length && reverse.length) pairCandidates.push({ a, b, count: Math.min(list.length, reverse.length) });
    }
    if (!pairCandidates.length) break;
    pairCandidates.sort((x, y) => y.count - x.count || x.a - y.a || x.b - y.b);
    const pair = pairCandidates[0];
    const startOptions = [pair.a, pair.b].map((start) => ({ start, capacity: initiationCapacity(start) }));
    startOptions.sort((x, y) => y.capacity - x.capacity || x.start - y.start);
    const start = startOptions[0].start;
    // A reciprocal cycle is a prime initial-parallelism candidate: with two or
    // more jumpers it can become two simultaneous single-handover segments.
    // Both endpoint stations must then support the same batch because each one
    // is a jumper-covered cut station. With only one jumper the historical
    // single-initiation capacity remains sufficient.
    const reciprocalCapacity = jumpers.length >= 2
      ? Math.min(initiationCapacity(pair.a), initiationCapacity(pair.b))
      : startOptions[0].capacity;
    const batchSize = Math.min(pair.count, Math.max(1, reciprocalCapacity));
    const forward = takeEdges(start, start === pair.a ? pair.b : pair.a, batchSize);
    const reverse = takeEdges(start === pair.a ? pair.b : pair.a, start, batchSize);
    cycles.push(makeCycle(false, [start, start === pair.a ? pair.b : pair.a], [forward, reverse]));
  }

  // 2. Extract short directed cycles, rotating them to the initiation station
  //    that supports the largest simultaneous batch.
  const directedAdjacency = () => {
    const adjacency = new Map<number, Set<number>>();
    for (const [key, list] of groups) {
      if (!list.length) continue;
      const [fromText, toText] = key.split("->");
      const from = Number(fromText), to = Number(toText);
      if (!adjacency.has(from)) adjacency.set(from, new Set());
      adjacency.get(from)!.add(to);
    }
    return adjacency;
  };
  const findDirectedCycle = (): number[] | null => {
    const adjacency = directedAdjacency();
    const starts = [...adjacency.keys()].sort((a, b) => a - b);
    let best: number[] | null = null;
    // Deterministic breadth-first search per start finds short operational
    // cycles before longer ones; lexicographic ordering is only a stable tie-break.
    for (const start of starts) {
      // BFS tree ordered by deterministic neighbor index. Tracking the first
      // shortest route to each node avoids enumerating every simple path on
      // dense movement graphs — important because refinement evaluates many candidates.
      const queue: number[] = [start];
      const depth = new Map<number, number>([[start, 0]]);
      const parent = new Map<number, number>();
      let found: number[] | null = null;
      for (let head = 0; head < queue.length && !found; head++) {
        const current = queue[head];
        for (const next of [...(adjacency.get(current) || [])].sort((a, b) => a - b)) {
          if (next === start && (depth.get(current) || 0) + 1 >= 3) {
            const path = [current];
            let cursor = current;
            while (cursor !== start) {
              cursor = parent.get(cursor)!;
              path.unshift(cursor);
            }
            found = path;
            break;
          }
          if (next === start || depth.has(next) || (depth.get(current) || 0) + 1 >= input.shootingIndexes.length) continue;
          depth.set(next, (depth.get(current) || 0) + 1);
          parent.set(next, current);
          queue.push(next);
        }
      }
      if (found && (!best || found.length < best.length || (found.length === best.length && found.join("|").localeCompare(best.join("|")) < 0))) best = found;
    }
    return best;
  };

  for (;;) {
    rebuildGroups();
    if (!edgeList.length) break;
    const cyclePath = findDirectedCycle();
    if (!cyclePath) break;
    const arcCounts = cyclePath.map((from, i) => (groups.get(keyOf(from, cyclePath[(i + 1) % cyclePath.length])) || []).length);
    const bottleneck = Math.min(...arcCounts);
    const rotations = cyclePath.map((_, startIndex) => {
      const rotated = rotate(cyclePath, startIndex);
      return { rotated, capacity: initiationCapacity(rotated[0]), start: rotated[0] };
    }).sort((a, b) => b.capacity - a.capacity || a.start - b.start);
    const chosen = rotations[0];
    // Cycles may later be cut at several stations for concurrent jumper
    // segments. Their uniform batch has to fit the weakest selected cut station,
    // but stations that are not cut stations do not need initiation capacity.
    // Use the maximum structurally useful initial allocation here; the later
    // global allocator may select fewer segments, never more. This is therefore
    // conservative for batching while preserving the preferred parallel form.
    const multiJumperCandidate = cyclePath.length >= 2 && jumpers.length >= 2;
    let segmentedCapacity = 0;
    if (multiJumperCandidate) {
      const segmentCount = Math.min(jumpers.length, cyclePath.length);
      if (segmentCount >= 2) {
        const lengths = distributedLengths(cyclePath.length, segmentCount);
        for (let rotationIndex = 0; rotationIndex < cyclePath.length; rotationIndex++) {
          const rotated = rotate(cyclePath, rotationIndex);
          let cursor = 0;
          const cutMinimum = Math.min(...lengths.map((partLength) => {
            const station = rotated[cursor];
            cursor += partLength;
            return initiationCapacity(station);
          }));
          segmentedCapacity = Math.max(segmentedCapacity, cutMinimum);
        }
      }
    }
    const batchSize = Math.min(bottleneck, Math.max(1, multiJumperCandidate ? segmentedCapacity : chosen.capacity));
    const chunks: MutableEdge[][] = [];
    let impossible = false;
    chosen.rotated.forEach((from, index) => {
      const to = chosen.rotated[(index + 1) % chosen.rotated.length];
      const chunk = takeEdges(from, to, batchSize);
      if (chunk.length !== batchSize) impossible = true;
      chunks.push(chunk);
    });
    if (impossible || chunks.some((chunk) => !chunk.length)) {
      // Defensive restore: a malformed repeated-arc remainder must never make
      // movements disappear silently from validation simply because extraction failed.
      edgeList.push(...chunks.flat());
      rebuildGroups();
      break;
    }
    cycles.push(makeCycle(false, chosen.rotated, chunks));
  }

  // 3. Remaining directed movement is decomposed into open paths caused by
  //    unequal Shift 1/Shift 2 staffing. Batches are deliberately conservative
  //    because open paths do not receive a closing replacement at the terminal.
  for (;;) {
    rebuildGroups();
    if (!edgeList.length) break;
    const outdegree = new Map<number, number>();
    const indegree = new Map<number, number>();
    for (const edge of edgeList) {
      outdegree.set(edge.from, (outdegree.get(edge.from) || 0) + 1);
      indegree.set(edge.to, (indegree.get(edge.to) || 0) + 1);
    }
    const starts = [...outdegree.keys()].filter((station) => (outdegree.get(station) || 0) > (indegree.get(station) || 0)).sort((a, b) => a - b);
    const start = starts[0] ?? edgeList.map((edge) => edge.from).sort((a, b) => a - b)[0];
    const path: number[] = [start];
    const arcKeys: string[] = [];
    let current = start;
    const seen = new Set([start]);
    for (let guard = 0; guard < input.shootingIndexes.length + 1; guard++) {
      const nextOptions = edgeList.filter((edge) => edge.from === current).map((edge) => edge.to).sort((a, b) => a - b);
      if (!nextOptions.length) break;
      // Prefer moving toward a station that needs net additional people; this
      // keeps open paths short and avoids accidental cycles in the remainder.
      const next = nextOptions.sort((a, b) => {
        const needA = (indegree.get(a) || 0) - (outdegree.get(a) || 0);
        const needB = (indegree.get(b) || 0) - (outdegree.get(b) || 0);
        return needB - needA || a - b;
      })[0];
      arcKeys.push(keyOf(current, next));
      path.push(next);
      current = next;
      if (seen.has(next)) break;
      seen.add(next);
      if ((indegree.get(current) || 0) > (outdegree.get(current) || 0)) break;
    }
    if (!arcKeys.length) break;
    // Open paths have no jumper initiation, so simultaneous batch size is the
    // smaller of the arc bottleneck and genuine slack at the net-loss origin.
    // When there is no slack we still extract one deterministic chain and let
    // the independent simulation report the coverage conflict instead of hiding it.
    const arcCounts = arcKeys.map((arcKey) => {
      const [fromText, toText] = arcKey.split("->");
      return (groups.get(keyOf(Number(fromText), Number(toText))) || []).length;
    });
    const bottleneck = Math.min(...arcCounts);
    const originSlack = Math.max(0, activeCoverage(start) - minimumCoverage(start));
    const batchSize = Math.max(1, Math.min(bottleneck, originSlack || 1));
    const chunks: MutableEdge[][] = [];
    let valid = true;
    for (const arcKey of arcKeys) {
      const [fromText, toText] = arcKey.split("->");
      const chunk = takeEdges(Number(fromText), Number(toText), batchSize);
      if (chunk.length !== batchSize) valid = false;
      chunks.push(chunk);
    }
    if (!valid || chunks.some((chunk) => !chunk.length)) {
      edgeList.push(...chunks.flat());
      rebuildGroups();
      break;
    }
    const terminal = chunks[chunks.length - 1][0].to;
    // stationPath contains the origins only; terminalStation is explicit so no
    // fake endpoint person has to be invented in the existing schedule format.
    cycles.push(makeCycle(true, path.slice(0, -1), chunks, terminal));
  }

  // 4. Allocate initial jumper capacity across independent closed cycles and
  //    multi-jumper decomposition together. This is deliberately structural:
  //    no movement is invented, a cycle can never use more simultaneous jumpers
  //    than it has movement edges, and open unequal-staffing paths remain non-
  //    jumper work. Utilization is deliberately dominant, but not absolute:
  //    the transparent parallel-job makespan proxy, one-handover fragmentation
  //    and the preferred two-to-three-handover shape decide whether another
  //    simultaneous segment is useful or merely extra operational complexity.
  const closedCyclesBeforeDecomposition = cycles.filter((cycle) => cycle.kind === "closed");
  const initialCapacityUnits = closedCyclesBeforeDecomposition.reduce((sum, cycle) =>
    // Exact pattern groups are indivisible closed operational units, so each
    // can contribute at most one initial jumper. Flexible cycles may be cut up
    // to their handover-edge count.
    sum + (cycle.patternCode ? 1 : cycle.batches.length), 0);
  const structuralInitialJumperTarget = Math.min(jumpers.length, initialCapacityUnits);
  const initialAllocationCounts = new Map<string, number>();
  let plannedInitialJumperUtilization = 0;

  if (jumpers.length && closedCyclesBeforeDecomposition.length && structuralInitialJumperTarget) {
    const orderedClosed = closedCyclesBeforeDecomposition
      .map((cycle, originalIndex) => ({ cycle, originalIndex, length: cycle.batches.length }))
      .sort((a, b) => b.length - a.length || b.cycle.complexity - a.cycle.complexity || a.cycle.id.localeCompare(b.cycle.id));
    const candidateLimit = jumpers.length <= 5 ? 8 : 5;
    const allocationCandidates = orderedClosed.slice(0, candidateLimit);

    const approximateParallelMakespan = (counts: Map<string, number>): number => {
      const jobs = closedCyclesBeforeDecomposition.map((cycle, originalIndex) => {
        const length = cycle.batches.length;
        const width = Math.max(1, counts.get(cycle.id) || 0);
        return {
          originalIndex,
          width: Math.min(width, jumpers.length),
          duration: Math.ceil(length / Math.max(1, counts.get(cycle.id) || 1)),
          length,
        };
      }).sort((a, b) => b.duration - a.duration || b.width - a.width || b.length - a.length || a.originalIndex - b.originalIndex);
      const availability = Array.from({ length: jumpers.length }, () => 0);
      for (const job of jobs) {
        const machineOrder = availability.map((available, index) => ({ available, index }))
          .sort((a, b) => a.available - b.available || a.index - b.index);
        const selected = machineOrder.slice(0, job.width);
        const start = Math.max(...selected.map((machine) => machine.available));
        const end = start + job.duration;
        for (const machine of selected) availability[machine.index] = end;
      }
      // Open unequal-staffing paths do not consume jumpers, but they still
      // contribute to the overall critical path. Without this floor the
      // allocator could fragment a closed cycle into one-handover rows whose
      // local improvement is operationally irrelevant beside a longer open path.
      const openPathBaseline = cycles.reduce((maximum, cycle) => cycle.open ? Math.max(maximum, cycle.durationStages) : maximum, 0);
      return Math.max(openPathBaseline, availability.length ? Math.max(...availability) : 0);
    };

    const evaluateAllocation = (counts: Map<string, number>) => {
      const initialUsed = [...counts.values()].reduce((sum, count) => sum + count, 0);
      let oneHandoverSegments = 0;
      let overPreferredSegments = 0;
      let operationalGroups = 0;
      let longestAllocatedSegment = 0;
      for (const cycle of closedCyclesBeforeDecomposition) {
        const length = cycle.batches.length;
        const count = counts.get(cycle.id) || 0;
        const effectiveCount = Math.max(1, count);
        const lengths = distributedLengths(length, effectiveCount);
        oneHandoverSegments += lengths.filter((part) => part === 1).length;
        overPreferredSegments += lengths.filter((part) => part > 3).length;
        operationalGroups += effectiveCount;
        longestAllocatedSegment = Math.max(longestAllocatedSegment, ...lengths);
      }
      const approximateMakespan = approximateParallelMakespan(counts);
      const utilizationDeficit = structuralInitialJumperTarget - initialUsed;
      let referenceLanePenalty = 0;
      for (const cycle of closedCyclesBeforeDecomposition) {
        if (!cycle.patternCode) continue;
        const shouldStartInitially = (cycle.patternReferenceStartStage ?? 0) === 0;
        const allocatedInitially = (counts.get(cycle.id) || 0) > 0;
        // The reference stage is not a rigid barrier, but it is meaningful
        // constructive evidence about which groups were designed to start
        // together. Since utilization already fixes how many groups can start,
        // this moderate term chooses the intended subset without overriding
        // coverage validation or critical-path shape.
        if (shouldStartInitially !== allocatedInitially) referenceLanePenalty += 45;
      }
      return {
        initialUsed,
        approximateMakespan,
        score: utilizationDeficit * 160 + approximateMakespan * 80 + oneHandoverSegments * 90 + overPreferredSegments * 20 + operationalGroups * 10 + longestAllocatedSegment * 5 + referenceLanePenalty,
      };
    };

    const bestCounts = new Map<string, number>();
    let bestEvaluation: ReturnType<typeof evaluateAllocation> | null = null;
    let bestVectorText = "";
    const evaluateCandidateVector = (counts: Map<string, number>) => {
      const evaluation = evaluateAllocation(counts);
      const vectorText = allocationCandidates.map((item) => counts.get(item.cycle.id) || 0).join(",");
      if (!bestEvaluation ||
        evaluation.score < bestEvaluation.score ||
        (evaluation.score === bestEvaluation.score && evaluation.approximateMakespan < bestEvaluation.approximateMakespan) ||
        (evaluation.score === bestEvaluation.score && evaluation.approximateMakespan === bestEvaluation.approximateMakespan && evaluation.initialUsed > bestEvaluation.initialUsed) ||
        (evaluation.score === bestEvaluation.score && evaluation.approximateMakespan === bestEvaluation.approximateMakespan && evaluation.initialUsed === bestEvaluation.initialUsed && vectorText.localeCompare(bestVectorText) < 0)) {
        bestCounts.clear();
        for (const [key, value] of counts) bestCounts.set(key, value);
        bestEvaluation = evaluation;
        bestVectorText = vectorText;
      }
    };

    if (jumpers.length <= 5) {
      const current = new Map<string, number>();
      const walk = (position: number, used: number) => {
        if (position >= allocationCandidates.length) {
          evaluateCandidateVector(current);
          return;
        }
        const item = allocationCandidates[position];
        const maxCount = item.cycle.patternCode
          ? Math.min(1, Math.max(0, structuralInitialJumperTarget - used))
          : Math.min(item.length, jumpers.length, Math.max(0, structuralInitialJumperTarget - used));
        for (let count = 0; count <= maxCount; count++) {
          if (count) current.set(item.cycle.id, count);
          else current.delete(item.cycle.id);
          walk(position + 1, used + count);
        }
        current.delete(item.cycle.id);
      };
      walk(0, 0);
    } else {
      // Very large jumper pools are unusual for HYROX. Keep the fallback bounded:
      // seed the longest independent cycles, then use spare capacity on the
      // longest reducible critical chain instead of exploring a large lattice.
      const counts = new Map<string, number>();
      let used = 0;
      for (const item of allocationCandidates) {
        if (used >= structuralInitialJumperTarget) break;
        counts.set(item.cycle.id, 1);
        used++;
      }
      while (used < structuralInitialJumperTarget) {
        const expandable = allocationCandidates
          .filter((item) => !item.cycle.patternCode && (counts.get(item.cycle.id) || 0) < item.length)
          .sort((a, b) => {
            const aCount = counts.get(a.cycle.id) || 0;
            const bCount = counts.get(b.cycle.id) || 0;
            const aCurrent = Math.ceil(a.length / Math.max(1, aCount));
            const bCurrent = Math.ceil(b.length / Math.max(1, bCount));
            return bCurrent - aCurrent || b.length - a.length || a.cycle.id.localeCompare(b.cycle.id);
          });
        const chosen = expandable[0];
        if (!chosen) break;
        counts.set(chosen.cycle.id, (counts.get(chosen.cycle.id) || 0) + 1);
        used++;
      }
      evaluateCandidateVector(counts);
    }

    for (const [cycleId, count] of bestCounts) initialAllocationCounts.set(cycleId, count);
    plannedInitialJumperUtilization = [...initialAllocationCounts.values()].reduce((sum, count) => sum + count, 0);
    for (const cycle of closedCyclesBeforeDecomposition) {
      cycle.initiallyAllocated = (initialAllocationCounts.get(cycle.id) || 0) > 0;
    }
  }

  // Apply the global allocation. Counts above one produce contiguous concurrent
  // segments; count zero means the closed chain waits for jumper reuse rather
  // than occupying scarce initial capacity. Single-handover segments are therefore
  // possible, but only because the transparent allocation score found their
  // critical-path/utilization benefit worth the additional operational group.
  if (jumpers.length >= 2) {
    const decomposed: TransitionCycle[] = [];
    let segmentSetSerial = 0;
    for (const cycle of cycles) {
      const length = cycle.batches.length;
      const segmentCount = cycle.kind === "closed" && !cycle.patternCode ? Math.min(length, initialAllocationCounts.get(cycle.id) || 0) : 0;
      if (cycle.kind !== "closed" || segmentCount < 2) {
        decomposed.push(cycle);
        continue;
      }

      const lengths = distributedLengths(length, segmentCount);
      let bestRotation = 0;
      let bestMinCapacity = -1;
      let bestCapacitySum = -1;
      for (let rotationIndex = 0; rotationIndex < length; rotationIndex++) {
        const rotatedBatches = rotate(cycle.batches, rotationIndex);
        const cutStations: number[] = [];
        let cursor = 0;
        for (const partLength of lengths) {
          cutStations.push(rotatedBatches[cursor].from);
          cursor += partLength;
        }
        const capacities = cutStations.map((station) => initiationCapacity(station));
        const minCapacity = Math.min(...capacities);
        const capacitySum = capacities.reduce((sum, value) => sum + value, 0);
        if (minCapacity > bestMinCapacity ||
          (minCapacity === bestMinCapacity && capacitySum > bestCapacitySum)) {
          bestRotation = rotationIndex;
          bestMinCapacity = minCapacity;
          bestCapacitySum = capacitySum;
        }
      }

      const rotatedBatches = rotate(cycle.batches, bestRotation);
      segmentSetSerial++;
      const segmentSetId = `seg${segmentSetSerial}`;
      let cursor = 0;
      lengths.forEach((partLength, segmentIndex) => {
        const pseudoChunks = rotatedBatches.slice(cursor, cursor + partLength).map((batch) => batch.photographers.map((tag) => ({
          id: `${segmentSetId}-${segmentIndex}-${batch.from}-${batch.to}-${tag}`,
          from: batch.from,
          to: batch.to,
          tag,
        })));
        const segment = makeSegmentCycle(pseudoChunks, segmentSetId, segmentIndex, segmentCount);
        segment.initiallyAllocated = true;
        decomposed.push(segment);
        cursor += partLength;
      });
    }
    cycles.length = 0;
    cycles.push(...decomposed);
  }

  for (const edge of edgeList) unplannedMovements.push({ tag: edge.tag, from: edge.from, to: edge.to });
  if (unplannedMovements.length) {
    issues.push({
      code: "unplanned-transition-movements",
      message: `${unplannedMovements.length} photographer movement(s) could not be decomposed into a feasible transition chain: ${unplannedMovements.map((m) => `${m.tag} ${input.stations[m.from]}→${input.stations[m.to]}`).join(", ")}.`,
    });
  }

  // Deterministic coverage-aware list scheduling. Duration is a handover-stage
  // proxy, never minutes. Stations are not locked for a whole chain: a shared
  // station may be reused concurrently only when a silent coverage simulation of
  // the already scheduled events plus the candidate chain still preserves every
  // active-coverage floor. Jumper identity remains a hard exclusive resource.
  const jumperAvailable = new Map<string, number>();
  const jumperLoad = new Map<string, number>();
  const jumperComplexityLoad = new Map<string, number>();
  for (const jumper of jumpers) {
    jumperAvailable.set(jumper, 0);
    jumperLoad.set(jumper, 0);
    jumperComplexityLoad.set(jumper, 0);
  }
  const cycleMovementCount = (cycle: TransitionCycle) => cycle.batches.reduce((n, batch) => n + batch.photographers.length, 0);

  const coverageFeasibleWith = (scheduledCycles: TransitionCycle[]): boolean => {
    const active = new Map(baseActive);
    type BatchEvent = { batch: TransitionBatch; departStage: number; arriveStage: number };
    const batchEvents: BatchEvent[] = [];
    const initiations: { stage: number; station: number }[] = [];
    const releases: { stage: number; station: number }[] = [];
    for (const cycle of scheduledCycles) {
      if (!cycle.batches.length) continue;
      if (cycle.jumper) {
        initiations.push({ stage: cycle.startStage, station: cycle.stationPath[0] });
        releases.push({ stage: cycle.jumperReleaseStage || cycle.endStage, station: cycle.stationPath[0] });
      }
      cycle.batches.forEach((batch, index) => {
        const departStage = cycle.startStage + index;
        batchEvents.push({ batch, departStage, arriveStage: departStage + 1 });
      });
    }
    const maxStage = Math.max(0, ...batchEvents.map((event) => event.arriveStage), ...releases.map((event) => event.stage));
    // Bucket once rather than filtering every event at every stage; refinement
    // may evaluate this scheduler hundreds of times for one generated rotation.
    const initiationsByStage: typeof initiations[] = Array.from({ length: maxStage + 1 }, () => []);
    const releasesByStage: typeof releases[] = Array.from({ length: maxStage + 1 }, () => []);
    const arrivalsByStage: BatchEvent[][] = Array.from({ length: maxStage + 1 }, () => []);
    const departuresByStage: BatchEvent[][] = Array.from({ length: maxStage + 1 }, () => []);
    for (const event of initiations) if (event.stage <= maxStage) initiationsByStage[event.stage].push(event);
    for (const event of releases) if (event.stage <= maxStage) releasesByStage[event.stage].push(event);
    for (const event of batchEvents) {
      if (event.arriveStage <= maxStage) arrivalsByStage[event.arriveStage].push(event);
      if (event.departStage <= maxStage) departuresByStage[event.departStage].push(event);
    }
    for (let stage = 0; stage <= maxStage; stage++) {
      for (const event of initiationsByStage[stage]) {
        active.set(event.station, (active.get(event.station) || 0) + jumperCoverageUnits(event.station));
      }
      for (const event of arrivalsByStage[stage]) {
        active.set(event.batch.to, (active.get(event.batch.to) || 0) + event.batch.photographers.length);
        if ((active.get(event.batch.to) || 0) < minimumCoverage(event.batch.to)) return false;
      }
      for (const event of departuresByStage[stage]) {
        if ((active.get(event.batch.from) || 0) - event.batch.photographers.length < minimumCoverage(event.batch.from)) return false;
        active.set(event.batch.from, Math.max(0, (active.get(event.batch.from) || 0) - event.batch.photographers.length));
      }
      for (const event of releasesByStage[stage]) {
        active.set(event.station, Math.max(0, (active.get(event.station) || 0) - jumperCoverageUnits(event.station)));
        if ((active.get(event.station) || 0) < minimumCoverage(event.station)) return false;
      }
    }
    return true;
  };

  type ScheduleUnit = { key: string; cycles: TransitionCycle[]; complexity: number; movementCount: number; initiallyAllocated: boolean };
  const segmentSets = new Map<string, TransitionCycle[]>();
  const units: ScheduleUnit[] = [];
  for (const cycle of cycles) {
    if (cycle.kind === "segment" && cycle.segmentSetId) {
      const list = segmentSets.get(cycle.segmentSetId) || [];
      list.push(cycle);
      segmentSets.set(cycle.segmentSetId, list);
    } else {
      units.push({ key: cycle.id, cycles: [cycle], complexity: cycle.complexity, movementCount: cycleMovementCount(cycle), initiallyAllocated: !!cycle.initiallyAllocated });
    }
  }
  for (const [key, list] of segmentSets) {
    list.sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0) || a.id.localeCompare(b.id));
    units.push({
      key,
      cycles: list,
      complexity: list.reduce((sum, cycle) => sum + cycle.complexity, 0),
      movementCount: list.reduce((sum, cycle) => sum + cycleMovementCount(cycle), 0),
      initiallyAllocated: list.some((cycle) => cycle.initiallyAllocated),
    });
  }
  // Globally allocated initial work must claim the free jumper pool before
  // deferred chains. Otherwise a long waiting cycle can be greedy-scheduled
  // first and consume the very utilization the allocation was designed to create.
  units.sort((a, b) => Number(b.initiallyAllocated) - Number(a.initiallyAllocated) || b.complexity - a.complexity || b.movementCount - a.movementCount || a.key.localeCompare(b.key));

  const noJumperIssue = (cycle: TransitionCycle) => {
    issues.push({
      code: "no-jumper-available",
      message: `A closed transition cycle involving ${cycle.stationPath.map((station) => input.stations[station]).join(" → ")} requires temporary coverage, but the confirmed Daily Jumper Pool for ${input.date} is empty.`,
    });
  };

  const scheduledCycles: TransitionCycle[] = [];
  const maxStartSearch = Math.max(10, graph.movements.length + input.shootingIndexes.length + jumpers.length + 4);
  const scheduleSingleCycle = (cycle: TransitionCycle) => {
    const placeOpen = (startStage: number) => {
      cycle.startStage = startStage;
      cycle.endStage = startStage + cycle.durationStages;
      cycle.jumperReleaseStage = 0;
    };
    if (cycle.open) {
      let feasibleStart: number | null = null;
      for (let startStage = 0; startStage <= maxStartSearch; startStage++) {
        placeOpen(startStage);
        if (coverageFeasibleWith([...scheduledCycles, cycle])) {
          feasibleStart = startStage;
          break;
        }
      }
      placeOpen(feasibleStart ?? 0);
      scheduledCycles.push(cycle);
      return;
    }
    if (!jumpers.length) {
      placeOpen(0);
      cycle.jumperReleaseStage = cycle.endStage;
      noJumperIssue(cycle);
      scheduledCycles.push(cycle);
      return;
    }

    type SingleCandidate = { jumper: string; start: number; end: number; load: number; feasible: boolean };
    const candidates: SingleCandidate[] = [];
    // Coverage depends on where this chain is staged, not on which distinct real
    // jumper provides coverage. Memoize by start because refinement evaluates
    // this scheduler many times and jumper pools are commonly three/four people.
    const singleFeasibility = new Map<number, boolean>();
    const singleFeasibleAt = (startStage: number) => {
      if (!singleFeasibility.has(startStage)) {
        cycle.startStage = startStage;
        cycle.endStage = startStage + cycle.durationStages;
        cycle.jumperReleaseStage = cycle.endStage;
        singleFeasibility.set(startStage, coverageFeasibleWith([...scheduledCycles, cycle]));
      }
      return singleFeasibility.get(startStage)!;
    };
    for (const jumper of jumpers) {
      const earliest = jumperAvailable.get(jumper) || 0;
      let feasibleStart: number | null = null;
      for (let startStage = earliest; startStage <= earliest + maxStartSearch; startStage++) {
        cycle.jumper = jumper;
        cycle.releaseJumper = jumper;
        cycle.startStage = startStage;
        cycle.endStage = startStage + cycle.durationStages;
        cycle.jumperReleaseStage = cycle.endStage;
        if (singleFeasibleAt(startStage)) {
          feasibleStart = startStage;
          break;
        }
      }
      const start = feasibleStart ?? earliest;
      cycle.jumper = jumper;
      cycle.releaseJumper = jumper;
      cycle.startStage = start;
      cycle.endStage = start + cycle.durationStages;
      cycle.jumperReleaseStage = cycle.endStage;
      candidates.push({
        jumper,
        start,
        end: cycle.endStage,
        load: (jumperComplexityLoad.get(jumper) || 0) + cycle.complexity,
        feasible: feasibleStart !== null,
      });
    }
    candidates.sort((a, b) =>
      Number(b.feasible) - Number(a.feasible) ||
      a.end - b.end ||
      a.start - b.start ||
      a.load - b.load ||
      a.jumper.localeCompare(b.jumper)
    );
    const best = candidates[0];
    cycle.jumper = best.jumper;
    cycle.releaseJumper = best.jumper;
    cycle.startStage = best.start;
    cycle.endStage = best.end;
    cycle.jumperReleaseStage = best.end;
    jumperAvailable.set(best.jumper, best.end);
    jumperLoad.set(best.jumper, (jumperLoad.get(best.jumper) || 0) + cycle.durationStages);
    jumperComplexityLoad.set(best.jumper, best.load);
    scheduledCycles.push(cycle);
  };

  const scheduleSegmentSet = (segments: TransitionCycle[]) => {
    segments.sort((a, b) => (a.segmentIndex || 0) - (b.segmentIndex || 0) || a.id.localeCompare(b.id));
    if (segments.length > jumpers.length) {
      for (const cycle of segments) noJumperIssue(cycle);
      return;
    }
    const assignments: string[][] = [];
    const walkAssignments = (chosen: string[], remaining: string[]) => {
      if (chosen.length === segments.length) {
        assignments.push([...chosen]);
        return;
      }
      for (let index = 0; index < remaining.length; index++) {
        walkAssignments([...chosen, remaining[index]], remaining.filter((_, remainingIndex) => remainingIndex !== index));
      }
    };
    walkAssignments([], jumpers);

    const count = segments.length;
    const applyAssignment = (assignment: string[], commonStart: number) => {
      const ends = segments.map((cycle) => commonStart + cycle.durationStages);
      segments.forEach((cycle, index) => {
        cycle.jumper = assignment[index];
        cycle.releaseJumper = assignment[(index + 1) % count];
        cycle.startStage = commonStart;
        cycle.endStage = ends[index];
        cycle.jumperReleaseStage = ends[(index - 1 + count) % count];
      });
    };

    const segmentFeasibility = new Map<number, boolean>();
    const segmentFeasibleAt = (startStage: number) => {
      if (!segmentFeasibility.has(startStage)) {
        applyAssignment(assignments[0], startStage);
        segmentFeasibility.set(startStage, coverageFeasibleWith([...scheduledCycles, ...segments]));
      }
      return segmentFeasibility.get(startStage)!;
    };

    type SegmentCandidate = {
      assignment: string[];
      start: number;
      ends: number[];
      maxEnd: number;
      endSum: number;
      imbalance: number;
      feasible: boolean;
    };
    const candidates: SegmentCandidate[] = [];
    for (const assignment of assignments) {
      const earliest = Math.max(...assignment.map((jumper) => jumperAvailable.get(jumper) || 0));
      let feasibleStart: number | null = null;
      for (let startStage = earliest; startStage <= earliest + maxStartSearch; startStage++) {
        if (segmentFeasibleAt(startStage)) {
          feasibleStart = startStage;
          break;
        }
      }
      const start = feasibleStart ?? earliest;
      applyAssignment(assignment, start);
      const ends = segments.map((cycle) => cycle.endStage);
      const projectedLoads = jumpers.map((jumper) => {
        const index = assignment.indexOf(jumper);
        return (jumperComplexityLoad.get(jumper) || 0) + (index >= 0 ? segments[index].complexity : 0);
      });
      candidates.push({
        assignment: [...assignment],
        start,
        ends: [...ends],
        maxEnd: Math.max(...ends),
        endSum: ends.reduce((sum, value) => sum + value, 0),
        imbalance: Math.max(...projectedLoads) - Math.min(...projectedLoads),
        feasible: feasibleStart !== null,
      });
    }
    candidates.sort((a, b) =>
      Number(b.feasible) - Number(a.feasible) ||
      a.maxEnd - b.maxEnd ||
      a.start - b.start ||
      a.endSum - b.endSum ||
      a.imbalance - b.imbalance ||
      a.assignment.join("|").localeCompare(b.assignment.join("|"))
    );
    const chosen = candidates[0];
    applyAssignment(chosen.assignment, chosen.start);
    segments.forEach((cycle, index) => {
      const initiating = chosen.assignment[index];
      jumperAvailable.set(initiating, Math.max(jumperAvailable.get(initiating) || 0, cycle.jumperReleaseStage));
      jumperLoad.set(initiating, (jumperLoad.get(initiating) || 0) + Math.max(1, cycle.jumperReleaseStage - cycle.startStage));
      jumperComplexityLoad.set(initiating, (jumperComplexityLoad.get(initiating) || 0) + cycle.complexity);
    });
    scheduledCycles.push(...segments);
  };

  for (const unit of units) {
    if (unit.cycles.length === 1) scheduleSingleCycle(unit.cycles[0]);
    else scheduleSegmentSet(unit.cycles);
  }
  // Restore stable operational display order after resource scheduling.
  cycles.sort((a, b) => {
    const startOrder = a.startStage - b.startStage;
    if (startOrder) return startOrder;
    if (a.segmentSetId && a.segmentSetId === b.segmentSetId) return (a.segmentIndex || 0) - (b.segmentIndex || 0) || a.id.localeCompare(b.id);
    return a.endStage - b.endStage || (a.jumper || "").localeCompare(b.jumper || "") || a.id.localeCompare(b.id);
  });

  // Independent handover simulation. Physical counts track final staffing;
  // active counts include temporary jumper coverage only while the jumper is
  // present. Every departure occurs only after its replacement has completed
  // the preceding handover step in the chain.
  const activeNow = new Map(baseActive);
  const physicalNow = new Map(finalPhysical);
  const validateDeparture = (station: number, count: number, label: string) => {
    const active = activeNow.get(station) || 0;
    const minimum = minimumCoverage(station);
    if (active - count < minimum) {
      issues.push({
        code: "transition-coverage-violation",
        message: `${label} would leave ${input.stations[station]} with ${active - count} active photographer(s), below the assumed minimum of ${minimum}.`,
        stationIndex: station,
      });
    }
  };
  const validateActiveFloor = (station: number, label: string, code = "transition-coverage-violation") => {
    const active = activeNow.get(station) || 0;
    const minimum = minimumCoverage(station);
    if (active < minimum) {
      issues.push({
        code,
        message: `${label} leaves ${input.stations[station]} with ${active} active photographer(s), below the assumed minimum of ${minimum}.`,
        stationIndex: station,
      });
    }
  };
  type BatchEvent = { cycle: TransitionCycle; batch: TransitionBatch; index: number; departStage: number; arriveStage: number };
  const batchEvents: BatchEvent[] = [];
  const jumperInitiations: { stage: number; station: number; jumper: string; cycle: TransitionCycle }[] = [];
  const jumperReleases: { stage: number; station: number; jumper: string; cycle: TransitionCycle }[] = [];
  for (const cycle of cycles) {
    if (!cycle.batches.length) continue;
    const initiationStation = cycle.stationPath[0];
    if (cycle.jumper) {
      jumperInitiations.push({ stage: cycle.startStage, station: initiationStation, jumper: cycle.jumper, cycle });
      jumperReleases.push({
        stage: cycle.jumperReleaseStage || cycle.endStage,
        station: initiationStation,
        jumper: cycle.jumper,
        cycle,
      });
    }
    cycle.batches.forEach((batch, index) => {
      const departStage = cycle.startStage + index;
      batchEvents.push({ cycle, batch, index, departStage, arriveStage: departStage + 1 });
    });
  }
  const maxSimulationStage = Math.max(
    0,
    ...batchEvents.map((event) => event.arriveStage),
    ...jumperReleases.map((event) => event.stage),
  );
  const stageSort = <T extends { stage: number }>(events: T[], stage: number) => events.filter((event) => event.stage === stage);

  // Event-based independent simulation. The ordered display list is not execution
  // order: concurrent groups may be at different chain steps in the same stage.
  // Within a stage, completed arrivals are credited before new departures;
  // jumpers remain present through departures and are released only afterwards.
  for (let stage = 0; stage <= maxSimulationStage; stage++) {
    for (const event of stageSort(jumperInitiations, stage).sort((a, b) => a.jumper.localeCompare(b.jumper) || a.cycle.id.localeCompare(b.cycle.id))) {
      activeNow.set(event.station, (activeNow.get(event.station) || 0) + jumperCoverageUnits(event.station));
    }
    const arrivals = batchEvents.filter((event) => event.arriveStage === stage)
      .sort((a, b) => a.batch.to - b.batch.to || a.cycle.id.localeCompare(b.cycle.id) || a.batch.photographers.join("|").localeCompare(b.batch.photographers.join("|")));
    for (const event of arrivals) {
      activeNow.set(event.batch.to, (activeNow.get(event.batch.to) || 0) + event.batch.photographers.length);
      physicalNow.set(event.batch.to, (physicalNow.get(event.batch.to) || 0) + event.batch.photographers.length);
      validateActiveFloor(event.batch.to, `${event.batch.photographers.join(", ")} completing handover at ${input.stations[event.batch.to]}`);
    }
    const departures = batchEvents.filter((event) => event.departStage === stage)
      .sort((a, b) => a.batch.from - b.batch.from || a.cycle.id.localeCompare(b.cycle.id) || a.batch.photographers.join("|").localeCompare(b.batch.photographers.join("|")));
    for (const event of departures) {
      validateDeparture(event.batch.from, event.batch.photographers.length, `${event.batch.photographers.join(", ")} moving to ${input.stations[event.batch.to]}`);
      activeNow.set(event.batch.from, Math.max(0, (activeNow.get(event.batch.from) || 0) - event.batch.photographers.length));
      physicalNow.set(event.batch.from, Math.max(0, (physicalNow.get(event.batch.from) || 0) - event.batch.photographers.length));
    }
    for (const event of stageSort(jumperReleases, stage).sort((a, b) => a.jumper.localeCompare(b.jumper) || a.cycle.id.localeCompare(b.cycle.id))) {
      activeNow.set(event.station, Math.max(0, (activeNow.get(event.station) || 0) - jumperCoverageUnits(event.station)));
      validateActiveFloor(event.station, `${event.jumper} being released from ${input.stations[event.station]}`, "transition-jumper-release-coverage");
    }
  }
  // Shift-only entrances/exits are real staffing changes rather than station-to-
  // station movements. They do not require a false edge in the movement graph,
  // but they are part of final-state validation.
  for (const item of graph.leaving) physicalNow.set(item.station, Math.max(0, (physicalNow.get(item.station) || 0) - 1));
  for (const item of graph.entering) physicalNow.set(item.station, (physicalNow.get(item.station) || 0) + 1);
  for (const stationIndex of input.shootingIndexes) {
    const expected = (graph.shift2People.get(stationIndex) || []).length;
    const actual = physicalNow.get(stationIndex) || 0;
    if (actual !== expected) {
      issues.push({
        code: "transition-final-state-mismatch",
        message: `Simulated transition ends with ${actual} photographer(s) at ${input.stations[stationIndex]}, but Shift 2 requires ${expected}.`,
        stationIndex,
      });
    }
  }

  // Exact movement inclusion validation: every station-changing photographer
  // appears once, never twice, and each planned edge agrees with the proposed
  // Shift 2 assignment map rather than merely forming a balanced-looking graph.
  const requiredByTag = new Map(graph.movements.map((movement) => [movement.tag, movement]));
  const plannedCounts = new Map<string, number>();
  for (const cycle of cycles) {
    if (cycle.kind === "closed") {
      const start = cycle.stationPath[0];
      const finalBatch = cycle.batches[cycle.batches.length - 1];
      if (!finalBatch || finalBatch.to !== start) {
        issues.push({
          code: "closed-cycle-missing-return-leg",
          message: `Closed transition cycle involving ${cycle.stationPath.map((station) => input.stations[station]).join(" → ")} does not return replacement coverage to its initiation station.`,
          stationIndex: start,
        });
      }
    }
    if (cycle.kind === "segment") {
      const finalBatch = cycle.batches[cycle.batches.length - 1];
      const nextIndex = ((cycle.segmentIndex || 0) + 1) % (cycle.segmentCount || 1);
      const next = cycles.find((candidate) => candidate.segmentSetId === cycle.segmentSetId && candidate.segmentIndex === nextIndex);
      if (!next || !finalBatch || finalBatch.to !== next.stationPath[0]) {
        issues.push({
          code: "segment-missing-release-leg",
          message: `A multi-jumper transition segment does not end at the next segment's jumper-covered station.`,
          stationIndex: cycle.stationPath[0],
        });
      }
      if (!cycle.jumper || !cycle.releaseJumper || cycle.jumper === cycle.releaseJumper) {
        issues.push({
          code: "segment-jumper-endpoint-conflict",
          message: `A multi-jumper transition segment must initiate and release different real jumpers.`,
          subject: cycle.jumper || cycle.releaseJumper,
        });
      }
    }
    for (const batch of cycle.batches) {
      for (const tag of batch.photographers) {
        plannedCounts.set(tag, (plannedCounts.get(tag) || 0) + 1);
        const required = requiredByTag.get(tag);
        if (required && (required.from !== batch.from || required.to !== batch.to)) {
          issues.push({
            code: "transition-movement-endpoint-mismatch",
            message: `${tag} is planned from ${input.stations[batch.from]} to ${input.stations[batch.to]}, but Shift 1 → Shift 2 requires ${input.stations[required.from]} → ${input.stations[required.to]}.`,
            stationIndex: batch.from,
            subject: tag,
          });
        }
      }
    }
  }
  for (const movement of graph.movements) {
    const count = plannedCounts.get(movement.tag) || 0;
    if (count !== 1) {
      issues.push({
        code: count ? "duplicate-transition-movement" : "missing-transition-movement",
        message: `${movement.tag} ${count ? `appears ${count} times` : "is missing"} in the transition plan; exactly one movement is required.`,
        subject: movement.tag,
      });
    }
  }

  for (const cycle of cycles) {
    if (cycle.jumper && (cycle.jumperReleaseStage || cycle.endStage) <= cycle.startStage) {
      issues.push({
        code: "transition-invalid-jumper-release-order",
        message: `${cycle.jumper} is released at or before temporary coverage begins at ${input.stations[cycle.stationPath[0]]}.`,
        stationIndex: cycle.stationPath[0],
        subject: cycle.jumper,
      });
    }
  }

  // Defensive concurrency validation. Stations may be shared when the event
  // simulation proves coverage, but a real jumper can never be in two places at
  // once. Release time, not merely the end of the jumper-initiated chain, is the
  // authoritative occupation interval for segmented cross-group releases.
  for (let a = 0; a < cycles.length; a++) {
    for (let b = a + 1; b < cycles.length; b++) {
      const first = cycles[a];
      const second = cycles[b];
      if (first.jumper && first.jumper === second.jumper) {
        const firstRelease = first.jumperReleaseStage || first.endStage;
        const secondRelease = second.jumperReleaseStage || second.endStage;
        const jumperOverlaps = first.startStage < secondRelease && second.startStage < firstRelease;
        if (jumperOverlaps) {
          issues.push({
            code: "conflicting-concurrent-jumper-use",
            message: `${first.jumper} is scheduled for two concurrent transition chains.`,
            subject: first.jumper,
          });
        }
      }
    }
  }

  // Initial utilization is measured as distinct real jumpers whose temporary
  // coverage begins at stage zero. This is deliberately separate from peak
  // concurrency later in the dependency graph: reusing a released jumper can
  // raise peak overlap but can never repair an unnecessarily idle start.
  const initialJumpers = new Set(cycles
    .filter((cycle) => cycle.jumper && cycle.startStage === 0)
    .map((cycle) => cycle.jumper!));
  const initialJumperUtilization = initialJumpers.size;
  const firstUseStageByJumper = new Map<string, number>();
  for (const cycle of cycles) {
    if (!cycle.jumper) continue;
    firstUseStageByJumper.set(cycle.jumper, Math.min(firstUseStageByJumper.get(cycle.jumper) ?? Number.POSITIVE_INFINITY, cycle.startStage));
  }
  const initialJumperIdleReasons: string[] = [];
  for (const jumper of jumpers) {
    if (initialJumpers.has(jumper)) continue;
    const firstUseStage = firstUseStageByJumper.get(jumper);
    const allocatedInitialCycle = cycles.find((cycle) => cycle.jumper === jumper && cycle.initiallyAllocated);
    let reason: string;
    if (!closedCyclesBeforeDecomposition.length) {
      reason = "no closed movement cycle exists in the Shift 1 → Shift 2 graph, so there is no temporary jumper-coverage work to initiate";
    } else if (allocatedInitialCycle && allocatedInitialCycle.startStage > 0) {
      reason = `this jumper was selected for initial work, but the coverage-aware simulation delayed that chain to dependency stage ${allocatedInitialCycle.startStage}; simultaneous initiation was not validated as coverage-safe beside the already scheduled stage-zero handovers`;
    } else if (structuralInitialJumperTarget < jumpers.length && initialJumperUtilization >= structuralInitialJumperTarget) {
      reason = `the movement graph contains only ${structuralInitialJumperTarget} usable closed-group/handover capacity unit${structuralInitialJumperTarget === 1 ? "" : "s"}; using another jumper at stage zero would require invented movement or splitting an indivisible exchange group`;
    } else if (plannedInitialJumperUtilization < Math.min(jumpers.length, structuralInitialJumperTarget)) {
      reason = "the joint initial allocation kept this jumper idle because the remaining simultaneous split would add one-handover fragmentation or another operational group without enough critical-path benefit";
    } else if (firstUseStage !== undefined && firstUseStage > 0) {
      reason = `no additional useful stage-zero group remained after the global allocation; the jumper is scheduled for reuse at dependency stage ${firstUseStage} after actual release/coverage permits it`;
    } else if (firstUseStage === undefined) {
      reason = "all remaining closed-cycle work is already covered by initially used or earlier-released jumpers, so assigning this jumper would add no useful movement";
    } else {
      reason = "the deterministic scheduler did not select this jumper for an initial group because another free jumper produced an earlier or more balanced safe start";
    }
    initialJumperIdleReasons.push(`${jumper}: ${reason}.`);
  }

  const operationallyLongChains = cycles.filter((cycle) => cycle.durationStages > 4).length;
  if (operationallyLongChains) {
    warnings.push(`${operationallyLongChains} transition chain${operationallyLongChains === 1 ? "" : "s"} exceed${operationallyLongChains === 1 ? "s" : ""} four handovers. This is operationally undesirable; it remains only because the current assignments, coverage floors, or confirmed jumper pool did not yield a shorter feasible decomposition.`);
  }
  if (jumpers.length && initialJumperUtilization < jumpers.length) {
    warnings.push(`Initial jumper utilization is ${initialJumperUtilization}/${jumpers.length}. Review the per-jumper idle explanation below; full simultaneous use is not claimed when coverage, useful-work structure, or fragmentation limits make it unsafe or unnecessary.`);
  }
  if (plannedInitialJumperUtilization > initialJumperUtilization) {
    warnings.push(`The structural initial allocation planned ${plannedInitialJumperUtilization} simultaneous jumper start${plannedInitialJumperUtilization === 1 ? "" : "s"}, but only ${initialJumperUtilization} actually begin${initialJumperUtilization === 1 ? "s" : ""} at stage zero after coverage-aware scheduling.`);
  }
  const utilizedJumpers = new Set(cycles.map((cycle) => cycle.jumper).filter(Boolean));
  if (jumpers.length >= 2 && utilizedJumpers.size < Math.min(2, jumpers.length) && cycles.some((cycle) => cycle.jumper)) {
    warnings.push(`Only ${utilizedJumpers.size} of ${jumpers.length} confirmed jumpers is used for temporary transition coverage; review whether assignments can be regenerated for a more parallel handover.`);
  }

  if (!input.handoverTime) {
    warnings.push("No shift handover time is configured, so break overlap at transition is unknown. Coverage uses the explicit rolling-break minimum assumptions rather than claiming exact break-state knowledge.");
  } else {
    const hasBreakEvidence = Object.values(input.breaks?.[0]?.rows || {}).some((list) =>
      (list || []).some((row) => clockMinute(row.start) !== null && clockMinute(row.end) !== null)
    ) || (input.shift1 || []).some((station) => (station.breaks || []).some((row) => clockMinute(row.start) !== null && clockMinute(row.end) !== null));
    if (!hasBreakEvidence) {
      warnings.push("A handover time is configured but no timed Shift 1 break rows exist, so no photographer is counted as on break; this is a reviewable absence-of-evidence assumption, not proof that everyone is active.");
    }
  }
  if (graph.entering.length || graph.leaving.length) {
    warnings.push(`Unequal shift staffing includes ${graph.entering.length} Shift-2-only arrival(s) and ${graph.leaving.length} Shift-1-only departure(s); these are validated as staffing changes, not fake station-to-station movements.`);
  }

  // Serialize operational chains into the existing editable Switch schedule.
  const switchGroups: HyroxSwitchGroup[] = [];
  let previousStart: number | null = null;
  let displayIndex = 0;
  let startCohort = 0;
  const idBase = sanitizeIdPart(input.date);
  const groupIdByCycle = new Map<TransitionCycle, string>();
  cycles.forEach((cycle, cycleIndex) => groupIdByCycle.set(cycle, `swg-${idBase}-${cycleIndex + 1}`));

  // A release relationship is causal but is not itself permission to start:
  // in a simultaneous segmented exchange, each jumper starts before another
  // segment releases it. Only a later reuse of that already-released jumper is
  // serialized as a start dependency, using the stable group ID whose final
  // arrival caused the actual release event.
  const releaseCauserByCycle = new Map<TransitionCycle, TransitionCycle>();
  for (const cycle of cycles) {
    if (!cycle.jumper) continue;
    let releasingCycle: TransitionCycle | undefined;
    if (cycle.kind === "segment" && cycle.segmentSetId && cycle.segmentCount) {
      const previousIndex = (((cycle.segmentIndex || 0) - 1) + cycle.segmentCount) % cycle.segmentCount;
      releasingCycle = cycles.find((candidate) => candidate.segmentSetId === cycle.segmentSetId && (candidate.segmentIndex || 0) === previousIndex);
    } else if (cycle.releaseJumper === cycle.jumper) {
      releasingCycle = cycle;
    }
    if (!releasingCycle || releasingCycle.releaseJumper !== cycle.jumper || releasingCycle.endStage !== cycle.jumperReleaseStage) {
      issues.push({
        code: "transition-release-link-invalid",
        message: `${cycle.jumper} does not have a consistent serialized release event; the initiating group, releasing group and release stage do not agree.`,
        subject: cycle.jumper,
      });
      continue;
    }
    releaseCauserByCycle.set(cycle, releasingCycle);
  }

  const startDependencyCycles = new Map<TransitionCycle, TransitionCycle[]>();
  const jumperUses = cycles
    .filter((cycle) => cycle.jumper && releaseCauserByCycle.has(cycle))
    .map((cycle) => ({
      cycle,
      jumper: cycle.jumper!,
      start: cycle.startStage,
      releaseAt: cycle.jumperReleaseStage,
    }));
  const usesByJumper = new Map<string, typeof jumperUses>();
  for (const use of jumperUses) {
    const list = usesByJumper.get(use.jumper) || [];
    list.push(use);
    usesByJumper.set(use.jumper, list);
  }
  for (const list of usesByJumper.values()) {
    list.sort((a, b) => a.start - b.start || a.releaseAt - b.releaseAt || a.cycle.id.localeCompare(b.cycle.id));
    list.forEach((use, index) => {
      const priorUse = list.slice(0, index)
        .filter((candidate) => candidate.releaseAt <= use.start)
        .sort((a, b) => b.releaseAt - a.releaseAt || b.start - a.start || a.cycle.id.localeCompare(b.cycle.id))[0];
      const releasingCycle = priorUse ? releaseCauserByCycle.get(priorUse.cycle) : undefined;
      if (priorUse && releasingCycle) startDependencyCycles.set(use.cycle, [releasingCycle]);
    });
  }

  cycles.forEach((cycle, cycleIndex) => {
    if (previousStart !== cycle.startStage) {
      startCohort++;
      switchGroups.push({
        id: `swsep-${idBase}-${cycle.startStage}`,
        name: cycle.startStage === 0 ? "PARALLEL START — BEGIN TOGETHER" : `FOLLOW-UP ${startCohort - 1} — START AS SOON AS JUMPER/COVERAGE IS READY`,
        photographers: [],
        separator: true,
      });
      previousStart = cycle.startStage;
    }
    displayIndex++;
    const photographers: string[] = [];
    const stations: string[] = [];
    const batchMembers: string[][] = [];
    for (const batch of cycle.batches) {
      photographers.push(batch.photographers[0] || "");
      batchMembers.push(batch.photographers.slice(1));
      stations.push(input.stations[batch.from]);
    }
    if (cycle.releaseJumper) {
      photographers.push(cycle.releaseJumper);
      batchMembers.push([]);
      // In a segmented chain the final endpoint is the next segment's
      // initiating jumper, stationed at this segment's final destination.
      const releaseStation = cycle.kind === "segment"
        ? cycle.batches[cycle.batches.length - 1]?.to ?? cycle.stationPath[0]
        : cycle.stationPath[0];
      stations.push(input.stations[releaseStation]);
    }
    const group: HyroxSwitchGroup = {
      id: groupIdByCycle.get(cycle) || `swg-${idBase}-${cycleIndex + 1}`,
      name: cycle.jumper
        ? cycle.releaseJumper && cycle.releaseJumper !== cycle.jumper
          ? `Group ${displayIndex} — ${cycle.jumper} starts; releases ${cycle.releaseJumper}`
          : `Group ${displayIndex} — Jumper ${cycle.jumper}`
        : `Group ${displayIndex} — Open handover`,
      photographers,
      stations,
      startStage: cycle.startStage,
      endStage: cycle.endStage,
    };
    if (cycle.jumper) group.startJumper = cycle.jumper;
    if (cycle.releaseJumper) group.releaseJumper = cycle.releaseJumper;
    const releaseCauser = releaseCauserByCycle.get(cycle);
    if (cycle.jumper && releaseCauser) {
      group.jumperReleasedByGroupId = groupIdByCycle.get(releaseCauser);
      group.jumperReleasedAtStage = cycle.jumperReleaseStage;
    }
    const startDependencies = (startDependencyCycles.get(cycle) || [])
      .map((dependency) => groupIdByCycle.get(dependency))
      .filter((id): id is string => !!id);
    if (startDependencies.length) group.startAfterGroupIds = [...new Set(startDependencies)];
    if (batchMembers.some((list) => list.length)) group.batchMembers = batchMembers;
    if (cycle.open && cycle.terminalStation !== undefined) group.terminalStation = input.stations[cycle.terminalStation];
    switchGroups.push(group);
  });
  const switchNote = switchGroups.length ? transitionInstructionNote(input, assumptions) : "";
  const completeness = validateHyroxSwitchCompleteness({
    date: input.date,
    stations: input.stations,
    shootingIndexes: input.shootingIndexes,
    shift1: input.shift1,
    shift2: input.shift2,
    jumpers,
    switchGroups,
  });
  issues.push(...completeness.issues);

  const closed = cycles.filter((cycle) => cycle.kind === "closed");
  const open = cycles.filter((cycle) => cycle.open);
  const longChainCount = cycles.filter((cycle) => cycle.durationStages > 4).length;
  const movementMakespan = cycles.length ? Math.max(...cycles.map((cycle) => cycle.endStage)) : 0;
  let maxConcurrentJumpers = 0;
  for (let stage = 0; stage <= movementMakespan; stage++) {
    const activeJumpers = new Set(cycles
      .filter((cycle) => cycle.jumper && cycle.startStage <= stage && stage < (cycle.jumperReleaseStage || cycle.endStage))
      .map((cycle) => cycle.jumper!));
    maxConcurrentJumpers = Math.max(maxConcurrentJumpers, activeJumpers.size);
  }
  const startCohortCounts = new Map<number, number>();
  for (const cycle of cycles) startCohortCounts.set(cycle.startStage, (startCohortCounts.get(cycle.startStage) || 0) + 1);
  const loads = jumpers.map((jumper) => jumperLoad.get(jumper) || 0);
  const complexityLoads = jumpers.map((jumper) => jumperComplexityLoad.get(jumper) || 0);
  const movementCount = graph.movements.length;
  const batchCount = cycles.reduce((sum, cycle) => sum + cycle.batches.length, 0);
  const coverageConflictCount = issues.filter((issue) => issue.code.includes("coverage")).length;
  const metrics: TransitionPlanMetrics = {
    movementCount,
    batchCount,
    cycleCount: cycles.length,
    closedCycleCount: closed.length,
    openPathCount: open.length,
    parallelStartCount: startCohortCounts.size ? Math.max(...startCohortCounts.values()) : 0,
    makespanStages: movementMakespan,
    longestChainStages: cycles.length ? Math.max(...cycles.map((cycle) => cycle.durationStages)) : 0,
    jumperInitiations: cycles.filter((cycle) => cycle.jumper).length,
    maxJumperStages: loads.length ? Math.max(...loads) : 0,
    jumperLoadImbalanceStages: loads.length ? Math.max(...loads) - Math.min(...loads) : 0,
    maxJumperComplexity: complexityLoads.length ? Math.max(...complexityLoads) : 0,
    jumperComplexityImbalance: complexityLoads.length ? Math.max(...complexityLoads) - Math.min(...complexityLoads) : 0,
    maxConcurrentJumpers,
    initialJumperUtilization,
    availableJumperCount: jumpers.length,
    structuralInitialJumperTarget,
    plannedInitialJumperUtilization,
    longChainCount,
    photographersTransitioning: movementCount,
    coverageConflictCount,
  };

  // Transparent proxy score used by rotation refinement. It strongly penalizes
  // infeasible, serialized or over-long chains; rewards batching implicitly by
  // reducing chain/initiation count; rewards real concurrent jumper use; and
  // balances jumper work. It is dimensionless and
  // deliberately not presented as time or optimality proof.
  const efficiencyScore =
    // Operational invalidity is a hard barrier during rotation refinement, not
    // a small trade-off. The exact count remains visible in issues/metrics;
    // this large proxy penalty simply prevents fairness noise from outweighing
    // an infeasible handover while still allowing monotonic repair when the
    // initial bounded assignment itself is invalid.
    issues.length * 5000 +
    unplannedMovements.length * 450 +
    metrics.makespanStages * 55 +
    metrics.longestChainStages * 30 +
    cycles.reduce((sum, cycle) => sum + Math.max(0, cycle.durationStages - 3), 0) * 40 +
    metrics.longChainCount * 180 +
    metrics.cycleCount * 22 +
    metrics.openPathCount * 15 +
    Math.max(0, metrics.movementCount - metrics.batchCount) * 4 +
    metrics.jumperComplexityImbalance * 18 +
    metrics.movementCount * 2 +
    // Initial utilization is an explicit high-priority objective. The reward is
    // large enough to matter against operational-chain shape, while coverage
    // invalidity above remains dominant and SG-19 fairness remains a separate
    // joint objective outside this pure transition score. A planned initial
    // chain that cannot actually start at zero is penalized especially strongly.
    Math.max(0, metrics.plannedInitialJumperUtilization - metrics.initialJumperUtilization) * 500 -
    metrics.initialJumperUtilization * 320 -
    // Peak concurrency remains useful but is deliberately secondary and distinct:
    // later overlap through jumper reuse must not masquerade as a simultaneous start.
    metrics.maxConcurrentJumpers * 35 -
    Math.min(metrics.parallelStartCount, jumpers.length) * 5;

  const ok = !issues.length;
  if (!ok) {
    warnings.push("The assignment graph alone is not treated as sufficient proof: this plan failed independent operational simulation or resource validation.");
  }

  // A reference pattern is an operational starting candidate, not permission to
  // fail the day. If simultaneous exact pattern groups prove coverage-unsafe
  // under the real break/handover evidence, independently retry the same people
  // and movement edges without the preferred grouping. The retry is deliberately
  // more conservative (in particular it does not inherit the pattern-specific
  // Hero Wall dual-coverage assumption) and is used only when it strictly
  // reduces coverage conflicts; the substitution is disclosed in warnings.
  if (input.preferredPattern && coverageConflictCount > 0) {
    const flexibleRetry = planHyroxTransition({ ...input, preferredPattern: undefined });
    if (flexibleRetry.metrics.coverageConflictCount < coverageConflictCount) {
      const note = `Selected exchange pattern ${input.preferredPattern.label} was not coverage-safe as exact simultaneous groups under the actual break/coverage evidence; the validated flexible regrouping of the same assignments is shown instead.`;
      flexibleRetry.patternExecutionNote = note;
      flexibleRetry.warnings.unshift(note);
      return flexibleRetry;
    }
  }

  return {
    date: input.date,
    ok,
    issues,
    warnings,
    assumptions,
    cycles,
    unplannedMovements,
    switchGroups,
    switchNote,
    metrics,
    completeness,
    initialJumperIdleReasons,
    patternExecutionNote,
    efficiencyScore,
  };
}

/** Count every photographer represented at one logical switch position,
    including the backward-compatible primary entry and batch extension. */
export function switchGroupMovementCount(group: HyroxSwitchGroup): number {
  if (group.separator) return 0;
  const length = (group.photographers || []).length;
  const moverPositions = group.terminalStation ? length : Math.max(0, length - 1);
  let total = 0;
  for (let index = 0; index < moverPositions; index++) total += switchPositionMembers(group, index).length;
  return total;
}
