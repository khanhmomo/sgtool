/** Shared helpers for the existing HYROX Switch schedule representation. */
import { isExternalHyroxStation } from "@/lib/hyrox-analysis";
import { normalizeHyroxStation } from "@/lib/hyrox-stations";
import type { HyroxDayPlan, HyroxStationPlan, HyroxSwitchGroup } from "@/types";

/** All simultaneous movers at one ordered logical position. `photographers[i]`
    remains the backward-compatible primary entry; `batchMembers[i]` contains
    only additional simultaneous movers, never a concatenated pseudo-identity. */
export function switchPositionMembers(group: Pick<HyroxSwitchGroup, "photographers" | "batchMembers">, index: number): string[] {
  const primary = String(group.photographers?.[index] || "").trim();
  const batch = group.batchMembers?.[index];
  const extra = Array.isArray(batch) ? batch : [];
  return [...new Set([primary, ...extra.map((tag) => String(tag || "").trim())].filter(Boolean))];
}

/** Dense aligned batch array for writes. Empty positions are preserved so the
    array remains index-aligned with photographers/stations. */
export function alignedBatchMembers(group: Pick<HyroxSwitchGroup, "photographers" | "batchMembers">): string[][] {
  return Array.from({ length: group.photographers?.length || 0 }, (_, index) => {
    const raw = group.batchMembers?.[index];
    return (Array.isArray(raw) ? raw : []).map((tag) => String(tag || "").trim()).filter(Boolean);
  });
}

/** Human-readable temporary-coverage endpoints for segmented generated rows.
    Returns null for legacy/manual rows that do not carry structured endpoint
    metadata; their existing ordered representation remains unchanged. */
export function switchJumperEndpointLabel(group: Pick<HyroxSwitchGroup, "photographers" | "startJumper" | "releaseJumper">, compact = false): string {
  const start = String(group.startJumper || "").trim();
  const release = String(group.releaseJumper || "").trim();
  const finalEndpoint = String(group.photographers?.[(group.photographers || []).length - 1] || "").trim();
  // Generated metadata is provenance, not a lock. If a TL manually changes the
  // final ordered endpoint, suppress the stale generated explanation rather than
  // publicly attributing the release to the wrong person.
  if (release && release !== finalEndpoint) return "";
  if (!start && !release) return "";
  if (start && release && start !== release) {
    return compact ? `${start} starts · ${release} released` : `Jumper ${start} starts coverage · final arrival releases Jumper ${release}`;
  }
  if (start) return compact ? `${start} starts/released` : `Jumper ${start} starts coverage and is released at the end`;
  return compact ? `${release} released` : `Final arrival releases Jumper ${release}`;
}

/** True when a row carries generated dependency-stage provenance. Rows with no
    such fields are treated as legacy/manual content and keep compatibility
    validation; rows in a scheduling-aware document use stable causal links. */
export function hasHyroxSwitchSchedulingMetadata(group: HyroxSwitchGroup): boolean {
  return group.startStage !== undefined
    || group.endStage !== undefined
    || group.startAfterGroupIds !== undefined
    || group.jumperReleasedByGroupId !== undefined
    || group.jumperReleasedAtStage !== undefined;
}

/** Stable serialized prerequisites for starting a group. This deliberately has
    no jumper-name fallback: independent closed rows often reuse the same jumper
    later, and matching names alone reverses the dependency direction. Invalid
    or incomplete timing references are omitted here and reported by validation. */
export function hyroxSwitchStartDependencies(group: HyroxSwitchGroup, groups: HyroxSwitchGroup[]): { id: string; name: string; jumper: string }[] {
  const startJumper = String(group.startJumper || "").trim();
  if (group.separator || !startJumper || !Array.isArray(group.startAfterGroupIds)) return [];
  const byId = new Map(groups.filter((candidate) => !candidate.separator).map((candidate) => [candidate.id, candidate]));
  const out: { id: string; name: string; jumper: string }[] = [];
  const seen = new Set<string>();
  for (const dependencyId of group.startAfterGroupIds) {
    const dependency = byId.get(dependencyId);
    if (!dependency || seen.has(dependencyId) || dependencyId === group.id) continue;
    seen.add(dependencyId);
    if (String(dependency.releaseJumper || "").trim() !== startJumper) continue;
    if (typeof dependency.endStage !== "number" || typeof group.startStage !== "number" || dependency.endStage > group.startStage) continue;
    out.push({ id: dependency.id, name: dependency.name || dependency.id, jumper: startJumper });
  }
  return out;
}

/** Generated dependency-stage facts describe one exact scheduler output. Manual
    structural edits or copying a day can invalidate them, so editable surfaces
    strip them rather than silently retaining stale operational dependencies. */
export function stripHyroxSwitchSchedulingMetadata(group: HyroxSwitchGroup): HyroxSwitchGroup {
  const copy = { ...group };
  delete copy.startStage;
  delete copy.endStage;
  delete copy.startAfterGroupIds;
  delete copy.jumperReleasedByGroupId;
  delete copy.jumperReleasedAtStage;
  return copy;
}

/** Primary-station ownership for one shift. External LS rows are not primary
    Switch stations and therefore cannot supply Shift 1 origin labels. */
export function hyroxPrimaryStationPeople(shift: HyroxStationPlan[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of shift || []) {
    const station = normalizeHyroxStation(String(row.station || "").trim());
    if (!station || isExternalHyroxStation(station)) continue;
    for (const tag of row.photographers || []) {
      const cleaned = String(tag || "").trim();
      if (cleaned && !out.has(cleaned)) out.set(cleaned, station);
    }
  }
  return out;
}

/** Number of ordered positions interpreted as primary movers. Closed rows
    reserve the final ordered position for the jumper coverage endpoint; open
    unequal-staffing rows instead use terminalStation and every position moves. */
export function switchMoverPositionCount(group: Pick<HyroxSwitchGroup, "photographers" | "terminalStation">): number {
  const length = group.photographers?.length || 0;
  return group.terminalStation ? length : Math.max(0, length - 1);
}


/** Automatically populate blank Shift 1 origin labels for mover positions, and
    refresh the label when the photographer occupying that position changes.
    Subsequent manual station edits remain possible and are surfaced through
    advisory warnings. Closed-row final positions are coverage endpoints and are
    never given a fabricated Shift 1 label. */
export function autoPopulateHyroxSwitchStationLabels(input: {
  group: Pick<HyroxSwitchGroup, "terminalStation">;
  photographers: string[];
  currentStations?: string[];
  shift1Stations: Map<string, string>;
  jumperTags: Set<string>;
  changedIndex?: number;
  previousTag?: string;
}): string[] {
  const photographers = input.photographers;
  const stations = Array.from({ length: photographers.length }, (_, index) => input.currentStations?.[index] || "");
  const changedIndex = input.changedIndex ?? -1;
  const previousTag = String(input.previousTag || "").trim();
  for (let index = 0; index < photographers.length; index++) {
    const tag = String(photographers[index] || "").trim();
    const actual = input.shift1Stations.get(tag);
    if (!tag || !actual || input.jumperTags.has(tag)) continue;
    const isFinal = index === photographers.length - 1;
    if (!input.group.terminalStation && isFinal) continue;
    const existing = stations[index];
    const photographerChanged = index === changedIndex && tag !== previousTag;
    if (!existing || photographerChanged) stations[index] = actual;
  }
  return stations;
}

/** Concise consistency warnings used after manual edits. This is advisory, not
    an ownership lock: TLs may intentionally maintain partial/manual schedules. */
export function hyroxSwitchScheduleWarnings(day: Pick<HyroxDayPlan, "tactic" | "jumpers">): string[] {
  const groups = (day.tactic?.switchGroups || []).filter((group) => !group.separator);
  if (!groups.length || (day.tactic?.shifts || []).length < 2) return [];
  // Generated ids/note survive ordinary TL edits and act as provenance. Missing-
  // movement completeness is only demanded of generated rows; station-label
  // consistency itself is checked for manual rows as well because the same
  // serialized semantics drive editor, public and PDF rendering.
  const generatedProvenance = groups.some((group) => String(group.id || "").startsWith("swg-"))
    || (day.tactic?.switchGroups || []).some((group) => String(group.id || "").startsWith("swsep-"))
    || String(day.tactic?.switchNote || "").includes("Generated transition guide");
  const before = hyroxPrimaryStationPeople(day.tactic.shifts[0]);
  const after = hyroxPrimaryStationPeople(day.tactic.shifts[1]);
  const jumpers = new Set((day.jumpers || []).map((tag) => String(tag || "").trim()));
  const warnings = new Set<string>();
  const represented = new Set<string>();

  for (const group of groups) {
    const length = group.photographers.length;
    if (!length) continue;
    const groupLabel = group.name || "A switch group";
    const labelledJumper = String(group.name || "").match(/\bJumper\s+(.+)$/i)?.[1]?.trim();
    if (labelledJumper && !jumpers.has(labelledJumper)) {
      warnings.add(`${groupLabel} names jumper ${labelledJumper}, but ${labelledJumper} is not in the current Daily Jumper Pool.`);
    }
    const startJumper = String(group.startJumper || "").trim();
    const releaseJumper = String(group.releaseJumper || "").trim();
    for (const endpoint of [startJumper, releaseJumper].filter(Boolean)) {
      if (!jumpers.has(endpoint)) {
        warnings.add(`${groupLabel} uses jumper ${endpoint} as temporary coverage, but ${endpoint} is not in the current Daily Jumper Pool.`);
      }
    }
    if (startJumper && !releaseJumper) {
      warnings.add(`${groupLabel} starts jumper ${startJumper} but does not identify the releasing jumper endpoint.`);
    }
    if (!startJumper && releaseJumper) {
      warnings.add(`${groupLabel} releases jumper ${releaseJumper} but does not identify where that jumper started coverage.`);
    }
    const finalEndpoint = String(group.photographers[length - 1] || "").trim();
    if (releaseJumper && releaseJumper !== finalEndpoint) {
      warnings.add(`${groupLabel} names ${releaseJumper} as the released jumper, but the final ordered endpoint is ${finalEndpoint || "blank"}.`);
    }
    if (!group.terminalStation && finalEndpoint && releaseJumper !== finalEndpoint && !jumpers.has(finalEndpoint)) {
      warnings.add(`${groupLabel} treats final position ${finalEndpoint} as a temporary-coverage endpoint, but ${finalEndpoint} is not identified as a jumper. If ${finalEndpoint} is a moving photographer, add the correct jumper endpoint after them; use an open-end terminal station only for an unequal-staffing chain that does not close.`);
    }

    // Closed rows reserve their final ordered entry for the temporary-coverage
    // endpoint, so only the preceding entries move. Open rows have no jumper
    // endpoint: every entry is a mover and terminalStation is the final mover's
    // destination instead of a nonexistent next ordered station.
    const moverPositions = switchMoverPositionCount(group);
    const leadingJumper = jumpers.has(String(group.photographers[0] || "").trim());
    for (let index = 0; index < moverPositions; index++) {
      const originStation = String(group.stations?.[index] || "").trim();
      const destinationStation = index + 1 < length
        ? String(group.stations?.[index + 1] || "").trim()
        : String(group.terminalStation || "").trim();
      const members = switchPositionMembers(group, index);
      const batchOrigins = new Map<string, string>();
      for (const member of members) {
        const actualOrigin = before.get(member);
        if (actualOrigin) batchOrigins.set(member, actualOrigin);
      }
      if (new Set(batchOrigins.values()).size > 1) {
        warnings.add(`${[...batchOrigins.keys()].join(" + ")} share one batch position in ${groupLabel} but Shift 1 places them at different stations; batched photographers must share the displayed Shift 1 station.`);
      }
      for (const member of members) {
        // A leading jumper is temporary coverage rather than a Shift 1 →
        // Shift 2 primary mover. The repeated final endpoint in a closed row
        // is already outside moverPositions.
        if (!member || (index === 0 && leadingJumper)) continue;
        represented.add(member);
        if (originStation) {
          const actualOrigin = before.get(member);
          if (actualOrigin !== originStation) {
            warnings.add(`${member} is listed at ${originStation} in the Switch schedule but Shift 1 currently has ${actualOrigin || "no primary station"}.`);
          }
        }
        if (destinationStation) {
          const actualDestination = after.get(member);
          if (actualDestination !== destinationStation) {
            warnings.add(`${member} should move to ${destinationStation} in the Switch schedule but Shift 2 currently has ${actualDestination || "no primary station"}.`);
          }
        }
      }
    }
  }

  // A release endpoint label is operational coverage data, not a primary Shift
  // 1 assignment. Verify it against the row where the same jumper initiates
  // coverage at that station; segmented handovers may span separate rows.
  for (const group of groups) {
    const length = group.photographers.length;
    const releaseJumper = String(group.releaseJumper || "").trim();
    if (!length || !releaseJumper || String(group.photographers[length - 1] || "").trim() !== releaseJumper) continue;
    const endpointStation = String(group.stations?.[length - 1] || "").trim();
    const groupLabel = group.name || "A switch group";
    if (!endpointStation) {
      warnings.add(`${groupLabel} does not show where released jumper ${releaseJumper} is providing temporary coverage.`);
      continue;
    }
    const coveringRow = groups.find((candidate) => {
      // Generated scheduling-aware releasing rows use the stable causal release
      // link; the name/station fallback is for legacy rows or rows whose
      // provenance was intentionally stripped by a manual structural edit.
      if (hasHyroxSwitchSchedulingMetadata(group) && (!group.id || String(candidate.jumperReleasedByGroupId || "").trim() !== group.id)) return false;
      return String(candidate.startJumper || "").trim() === releaseJumper
        && String(candidate.stations?.[0] || "").trim() === endpointStation;
    });
    if (!coveringRow) {
      warnings.add(`${groupLabel} releases jumper ${releaseJumper} at ${endpointStation}, but no row shows ${releaseJumper} starting temporary coverage at that station.`);
    }
  }

  const requiredMovers = new Set<string>();
  for (const [tag, origin] of before) {
    const destination = after.get(tag);
    if (destination && destination !== origin && !jumpers.has(tag)) requiredMovers.add(tag);
  }
  const missing = [...requiredMovers].filter((tag) => !represented.has(tag));
  if (generatedProvenance && missing.length) {
    warnings.add(`${missing.length} Shift 1 → Shift 2 station change${missing.length === 1 ? " is" : "s are"} not represented in the current Switch schedule: ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? ", …" : ""}.`);
  }
  return [...warnings].sort().slice(0, 8);
}
