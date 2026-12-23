/**
 * SG-10 — deterministic HYROX rotation generation.
 *
 * Pure constraint-solving helpers shared by the preview/apply API and tests.
 * No AI or randomness: identical event data + identical configuration always
 * produce the same assignment plan. The generator writes only primary
 * photographer arrays on non-external HYROX stations plus the Shift 1 → Shift 2
 * Switch schedule on supported two-shift days. LS crew, jumper cover, break
 * windows, unrelated notes and publication state are facts outside the generated
 * decision surface and are preserved verbatim; generated Switch rows remain ordinary
 * editable schedule content.
 */
import type { EventDTO, HyroxDayPlan, HyroxStationPlan, HyroxSwitchGroup, HyroxWorkloadConfig, Photographer } from "@/types";
import { dateRangeYmd } from "@/lib/utils";
import { isExternalHyroxStation } from "@/lib/hyrox-analysis";
import {
  isYoungstarsEventType,
  blankHyroxStation,
  defaultHyroxTactic,
  hyroxStationsForType,
  normalizeHyroxTactic,
  normalizeHyroxStation,
} from "@/lib/hyrox-stations";
import { hasFlash, lensRanges, stationFit, type Fit } from "@/lib/hyrox-station-fit";
import { canon, canonScopeContent, stripTacticScopeMeta, withTacticScopeMeta } from "@/lib/tactic-meta";
import {
  calculateHyroxWorkload,
  createHyroxWorkloadResolver,
  evaluateFairnessTargets,
  normalizeHyroxWorkloadConfig,
  summarizeFairnessMetrics,
  type HyroxFairnessMetrics,
  type HyroxFairnessTargetResult,
  type HyroxWorkloadAnalysisResult,
} from "@/lib/hyrox-workload";
import { planHyroxTransition, type TransitionCompletenessReport } from "@/lib/hyrox-transition";
import { stripHyroxSwitchSchedulingMetadata } from "@/lib/hyrox-switch";
import {
  HYROX_PATTERN_STATION_INDEX,
  analyzeHyroxTransitionPattern,
  detectStandardPatternProfile,
  expandPatternMovementSlots,
  patternCandidateScore,
  patternCandidatesFor,
  patternProfileKey,
  referencePatternFor,
  type HyroxPatternProfile,
  type HyroxPatternStationLetter,
  type HyroxTransitionPattern,
} from "@/lib/hyrox-patterns";

export interface RotationScopeDay {
  date: string; // YYYY-MM-DD
  shifts: number[]; // zero-based shift indexes selected for generation
  /** Explicit desired contiguous shift-row count for this day. Omitted means
      the existing row count; larger counts create blank template shifts only
      when the generated plan is explicitly applied. */
  shiftCount?: number;
  /** Missing contiguous shift indexes the TL explicitly chose to create. */
  createShifts?: number[];
}

export interface RotationPhotographerConfig {
  tag: string; // roster acronym (or name on legacy/roster-edge fixtures)
  eligible: boolean;
  /** Explicitly unavailable scope units, encoded `${date}|${shiftIndex}` */
  unavailable: string[];
  /** Explicit qualification restriction. null means no configured restriction. */
  allowedStations: number[] | null;
}

export interface RotationStationConfig {
  stationIndex: number;
  required: boolean;
  /** Default target primary photographers per selected shift. Shared roles are slots > 1. */
  slots: number;
}

/** Sparse per-day/shift staffing override. Units without an override use the
    station's default slots, keeping common two-shift events compact to configure. */
export interface RotationStationUnitConfig {
  date: string;
  shift: number;
  stationIndex: number;
  slots: number;
}

/** TL-confirmed daily jumper pool. Jumpers are excluded from generated primary
    coverage for that civil day but keep LS/cover/break data untouched. */
export interface RotationJumperConfig {
  date: string;
  photographers: string[];
}

export interface RotationLock {
  date: string;
  shift: number;
  stationIndex: number;
  /** Exact cell contents to preserve. Empty means the cell must remain empty. */
  photographers: string[];
}

export interface RotationOptions {
  avoidConsecutiveDays: boolean;
  avoidSameDayRepeats: boolean;
  avoidSeparateRepeats: boolean;
  /** Legacy umbrella workload preference retained for SG-10 compatibility. */
  balanceWorkload: boolean;
  /** SG-19 separate net-time fairness preference. */
  balanceWorkingHours?: boolean;
  /** SG-19 separate difficulty-weighted fairness preference. */
  balanceWeightedWorkload?: boolean;
  /** SG-19 soft preference against difficult-station sequences. */
  avoidHardStationSequences?: boolean;
  preferEquipmentFit: boolean;
  preserveExisting: boolean;
}

export interface RotationTransitionPatternConfig {
  /** auto = best compatible pattern per day; consistent = retain the selected
      abstract pattern across compatible matching days; selected = explicit
      catalogue/variant id; flexible = unrestricted existing optimization. */
  mode?: "auto" | "consistent" | "selected" | "flexible";
  patternId?: string;
}

export interface RotationConfig {
  scope: RotationScopeDay[];
  photographers: RotationPhotographerConfig[];
  stations: RotationStationConfig[];
  /** Optional sparse per-unit staffing overrides. */
  stationUnits?: RotationStationUnitConfig[];
  /** Optional explicit jumper pools. A listed date replaces its persisted pool;
      omitted dates conservatively use the pool already stored on the event. */
  jumpers?: RotationJumperConfig[];
  locks: RotationLock[];
  options: RotationOptions;
  /** Adaptive SG-21 exchange-pattern selection. Omitted means automatic. */
  transitionPattern?: RotationTransitionPatternConfig;
  /** Event-specific private timing, difficulty and break-planning input. */
  workload?: HyroxWorkloadConfig;
}

export interface RotationProblem {
  code: string;
  message: string;
  date?: string;
  shift?: number;
  stationIndex?: number;
  subject?: string;
}

export interface RotationCellResult {
  date: string;
  shift: number;
  stationIndex: number;
  station: string;
  before: string[];
  after: string[];
  changed: boolean;
  locked: boolean;
  required: boolean;
  targetSlots: number;
}

export interface RotationWorkloadRow {
  tag: string;
  name: string;
  /** Primary station assignments in the final plan inside the selected scope. */
  primary: number;
  /** Generated primary assignments inside the selected scope. */
  generated: number;
  /** Existing LS/external/cover appearances inside the selected scope. */
  support: number;
}

export interface RotationUnitSummary {
  date: string;
  shift: number;
  targetSlots: number;
  eligiblePool: number;
  jumpers: string[];
  created: boolean;
}

/** Compact operational preview of one generated Shift 1 → Shift 2 transition.
    It uses the same editable group shape as the canonical Switch schedule so
    Review does not present an abstract plan that Apply might serialize differently. */
export interface RotationTransitionSummary {
  date: string;
  availableJumpers: string[];
  usedJumpers: string[];
  photographersTransitioning: number;
  transitionCycles: number;
  closedCycles: number;
  openPaths: number;
  parallelStarts: number;
  maxConcurrentJumpers: number;
  initialJumperUtilization: number;
  structuralInitialJumperTarget: number;
  plannedInitialJumperUtilization: number;
  initialJumperIdleReasons: string[];
  longestChainStages: number;
  longChainCount: number;
  makespanStages: number;
  maxJumperStages: number;
  jumperLoadImbalanceStages: number;
  maxJumperComplexity: number;
  jumperComplexityImbalance: number;
  coverageConflicts: number;
  completeness?: TransitionCompletenessReport;
  replacesExistingSchedule: boolean;
  warnings: string[];
  assumptions: string[];
  groups: HyroxSwitchGroup[];
  switchNote?: string;
  /** Existing editable content disclosed in Review when it will be replaced. */
  existingGroups?: HyroxSwitchGroup[];
  existingSwitchNote?: string;
  /** Adaptive pattern decision and honest fallback disclosure. */
  pattern?: RotationTransitionPatternSummary;
}

export interface RotationTransitionPatternSummary {
  status: "selected" | "fallback" | "unavailable" | "disabled";
  staffingProfile?: string;
  patternId?: string;
  patternLabel?: string;
  patternSource?: HyroxTransitionPattern["source"];
  patternCodes?: string[];
  candidateCount?: number;
  exactStaffing?: boolean;
  referenceCoverageValid?: boolean;
  exchangeGroups?: number;
  initialJumperUtilization?: number;
  availableJumpers?: number;
  followUpGroups?: number;
  maxStationsPerGroup?: number;
  batchedPhotographers?: number;
  dependencyStages?: number;
  enforcedMovementSlots?: boolean;
  fallbackReason?: string;
  /** Explains a compatible alternative-pattern substitution when the leading
      abstract pattern was valid but impractical for these people/constraints. */
  selectionNote?: string;
  executionNote?: string;
  analysisIssues?: string[];
}

export interface RotationOptimizationSummary {
  strategy: "bounded-deterministic-refinement";
  evaluations: number;
  acceptedChanges: number;
  budgetExhausted: boolean;
  beforeNetSpreadMinutes: number | null;
  afterNetSpreadMinutes: number | null;
  beforeWeightedSpreadCentiminutes: number | null;
  afterWeightedSpreadCentiminutes: number | null;
  /** Honest local-search outcome; never a claim of a proven global optimum. */
  note: string;
  /** TL-facing directional disclosure when the joint bounded search traded one objective family against another. */
  tradeoffNote?: string;
}

export interface RotationEquipmentWarning {
  date: string;
  shift: number;
  stationIndex: number;
  station: string;
  tag: string;
  fit: "yellow" | "red";
}

export interface RotationSummary {
  selectedDays: number;
  selectedUnits: number;
  targetSlots: number;
  filledSlots: number;
  lockedCells: number;
  changedCells: number;
  unchangedCells: number;
  affectedPublishedDays: string[];
  createdShifts: { date: string; shift: number }[];
  jumperChanges: { date: string; before: string[]; after: string[] }[];
  units: RotationUnitSummary[];
  /** Yellow/red generated station-fit assignments, exposed so Review can
      disclose exactly who is affected without recalculating equipment rules. */
  equipmentWarnings?: RotationEquipmentWarning[];
  workload: RotationWorkloadRow[];
  workloadIntelligence?: HyroxWorkloadAnalysisResult;
  optimization?: RotationOptimizationSummary;
  fairness?: RotationFairnessComparison;
  transitions?: RotationTransitionSummary[];
  soft: {
    sameDayStationRepeats: number;
    consecutiveDayStationRepeats: number;
    separateDayStationRepeats: number;
    equipmentGreen: number;
    equipmentYellow: number;
    equipmentRed: number;
    equipmentUnknown: number;
  };
}

/** Current-vs-generated event-level fairness comparison. Both columns derive
    from the same shared calculation, scope and configuration. `currentReliable`
    is false when the pre-existing tactic is too incomplete to serve as a
    meaningful baseline; the UI must then avoid presenting its low numbers as
    evidence of fairness. */
export interface RotationFairnessComparison {
  current: HyroxFairnessMetrics;
  generated: HyroxFairnessMetrics;
  currentReliable: boolean;
  targets: HyroxFairnessTargetResult[];
  note: string;
}

export interface RotationGeneration {
  ok: boolean;
  problems: RotationProblem[];
  cells: RotationCellResult[];
  /** Complete canonical HYROX day array after applying the generated cells. */
  hyrox: HyroxDayPlan[];
  changedDates: string[];
  summary: RotationSummary;
  /** Fingerprint of the generated decision output, not of the write metadata. */
  resultFingerprint: string;
}

export type RotationEvent = Pick<EventDTO, "id" | "type" | "date" | "endDate" | "photographers" | "hyrox" | "hyroxWorkload">;

const MAX_EVENT_DAYS = 60;
const MAX_SHIFT_INDEX = 1; // HYROX operationally has at most two shifts per day.
const MAX_SLOTS_PER_CELL = 6;
const MAX_ROSTER = 200;
const MAX_SCOPE_UNITS = 120;
const MAX_GENERATED_SLOTS = 720;

const cellKey = (date: string, shift: number, stationIndex: number) => `${date}|${shift}|${stationIndex}`;
const unitKey = (date: string, shift: number) => `${date}|${shift}`;
const cleanTag = (v: unknown) => String(v || "").trim();
const sameList = (a: string[], b: string[]) => canon([...a]) === canon([...b]);

/** Civil serial day for YYYY-MM-DD — timezone-independent date arithmetic. */
function daySerial(ymd: string): number | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y0 = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const y = mo <= 2 ? y0 - 1 : y0;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const mp = (mo + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function addDaysYmd(ymd: string, delta: number): string {
  const serial = daySerial(ymd);
  if (serial === null) return "";
  // Civil-from-serial inverse, arithmetic only. This deliberately avoids Date.UTC
  // and host timezone parsing for event dates.
  const z = serial + 719468 + delta;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  let y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mo = mp + (mp < 10 ? 3 : -9);
  y += mo <= 2 ? 1 : 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(y).padStart(4, "0")}-${pad(mo)}-${pad(d)}`;
}

function fnv1a32(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function fingerprintText(input: string): string {
  return `${fnv1a32(input, 0x811c9dc5)}${fnv1a32(input, 0x01000193)}`;
}

function sortedUniqueNumbers(values: unknown, max: number): number[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(Number))].filter((n) => Number.isInteger(n) && n >= 0 && n <= max).sort((a, b) => a - b);
}

/** Canonical config ordering — semantically irrelevant client array ordering
    must not change fingerprints or deterministic output. Photographer tie-break
    order still comes from the event roster, not from this sorted config. */
export function canonicalRotationConfig(config: RotationConfig, workloadFallback?: unknown): RotationConfig {
  return {
    scope: (config.scope || [])
      .map((d) => ({
        date: String(d.date || ""),
        shifts: sortedUniqueNumbers(d.shifts, MAX_SHIFT_INDEX),
        shiftCount: d.shiftCount === undefined ? undefined : Number(d.shiftCount),
        createShifts: d.createShifts === undefined ? undefined : sortedUniqueNumbers(d.createShifts, MAX_SHIFT_INDEX),
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    photographers: (config.photographers || [])
      .map((p) => ({
        tag: cleanTag(p.tag),
        eligible: !!p.eligible,
        unavailable: [...new Set((p.unavailable || []).map(String))].sort(),
        allowedStations: p.allowedStations === null ? null : sortedUniqueNumbers(p.allowedStations, 99),
      }))
      .sort((a, b) => a.tag.localeCompare(b.tag)),
    stations: (config.stations || [])
      .map((s) => ({ stationIndex: Number(s.stationIndex), required: !!s.required, slots: Number(s.slots) }))
      .sort((a, b) => a.stationIndex - b.stationIndex),
    stationUnits: config.stationUnits === undefined ? undefined : (config.stationUnits || [])
      .map((s) => ({
        date: String(s.date || ""),
        shift: Number(s.shift),
        stationIndex: Number(s.stationIndex),
        slots: Number(s.slots),
      }))
      .sort((a, b) => cellKey(a.date, a.shift, a.stationIndex).localeCompare(cellKey(b.date, b.shift, b.stationIndex))),
    jumpers: config.jumpers === undefined ? undefined : (config.jumpers || [])
      .map((j) => ({
        date: String(j.date || ""),
        photographers: [...new Set((j.photographers || []).map(cleanTag).filter(Boolean))].sort(),
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    locks: (config.locks || [])
      .map((l) => ({
        date: String(l.date || ""),
        shift: Number(l.shift),
        stationIndex: Number(l.stationIndex),
        photographers: (l.photographers || []).map(cleanTag).filter(Boolean),
      }))
      .sort((a, b) => cellKey(a.date, a.shift, a.stationIndex).localeCompare(cellKey(b.date, b.shift, b.stationIndex))),
    options: {
      avoidConsecutiveDays: !!config.options?.avoidConsecutiveDays,
      // Mandatory station rotation between shifts is a hard constraint, never
      // a preference: the flag is retained for backward-compatible transport
      // but is always enforced regardless of the caller's value.
      avoidSameDayRepeats: true,
      avoidSeparateRepeats: !!config.options?.avoidSeparateRepeats,
      balanceWorkload: !!config.options?.balanceWorkload,
      balanceWorkingHours: config.options?.balanceWorkingHours ?? !!config.options?.balanceWorkload,
      balanceWeightedWorkload: config.options?.balanceWeightedWorkload ?? !!config.options?.balanceWorkload,
      avoidHardStationSequences: config.options?.avoidHardStationSequences ?? true,
      preferEquipmentFit: !!config.options?.preferEquipmentFit,
      preserveExisting: !!config.options?.preserveExisting,
    },
    transitionPattern: config.transitionPattern === undefined ? undefined : {
      mode: config.transitionPattern.mode || "auto",
      patternId: config.transitionPattern.patternId ? String(config.transitionPattern.patternId) : undefined,
    },
    workload: normalizeHyroxWorkloadConfig(config.workload === undefined ? workloadFallback : config.workload),
  };
}

function problem(code: string, message: string, extra: Partial<RotationProblem> = {}): RotationProblem {
  return { code, message, ...extra };
}

interface Prepared {
  stations: string[];
  shootingIndexes: number[];
  range: string[];
  days: HyroxDayPlan[];
  dayByDate: Map<string, HyroxDayPlan>;
  roster: Photographer[];
  rosterIndex: Map<string, number>;
  rosterName: Map<string, string>;
  photoCfg: Map<string, RotationPhotographerConfig>;
  stationCfg: Map<number, RotationStationConfig>;
  stationUnitCfg: Map<string, RotationStationUnitConfig>;
  slotsFor: (date: string, shift: number, stationIndex: number) => number;
  jumperByDate: Map<string, Set<string>>;
  createdShifts: { date: string; shift: number }[];
  locks: Map<string, RotationLock>;
  scopeUnits: { date: string; shift: number }[];
  scopeUnitSet: Set<string>;
  scopeCellSet: Set<string>;
  config: RotationConfig;
  problems: RotationProblem[];
}

function conceptualStationIndex(stations: string[], rowStation: string): number {
  return stations.indexOf(normalizeHyroxStation(rowStation));
}

function stationPlanAt(shift: HyroxStationPlan[], stations: string[], stationIndex: number): HyroxStationPlan | undefined {
  const wanted = stations[stationIndex];
  return shift.find((row) => conceptualStationIndex(stations, row.station) === stationIndex || normalizeHyroxStation(row.station) === wanted);
}

function prepareRotation(event: RotationEvent, rawConfig: RotationConfig): Prepared {
  const config = canonicalRotationConfig(rawConfig, event.hyroxWorkload);
  const problems: RotationProblem[] = [];
  const stations = hyroxStationsForType(event.type);
  const shootingIndexes = stations
    .map((station, index) => ({ station, index }))
    .filter(({ station }) => !isExternalHyroxStation(station))
    .map(({ index }) => index);
  const range = dateRangeYmd((event.date || "").slice(0, 10), (event.endDate || "").slice(0, 10), MAX_EVENT_DAYS);

  if (!/hyrox/i.test(event.type || "")) {
    problems.push(problem("not-hyrox", "Rotation generation is available only for HYROX events."));
  }
  if (!range.length) {
    problems.push(problem("missing-event-dates", "The event needs a valid civil start date before rotations can be generated."));
  }
  if ((event.photographers || []).length > MAX_ROSTER) {
    problems.push(problem("roster-too-large", `The roster exceeds the ${MAX_ROSTER}-photographer safety bound.`));
  }

  // Canonicalize exactly like the editor does, while keeping every non-tactic
  // day field untouched. Missing in-range days are local skeletons so a first
  // generation can create them through the normal scoped writer.
  const dayByDate = new Map<string, HyroxDayPlan>();
  const existingDates = new Set<string>();
  for (const raw of event.hyrox || []) {
    const date = String(raw?.date || "");
    if (existingDates.has(date)) {
      problems.push(problem("duplicate-event-day", `The event already contains duplicate HYROX day ${date}; resolve that data conflict before generation.`, { date }));
    }
    existingDates.add(date);
  }
  for (const date of range) {
    const raw = (event.hyrox || []).find((d) => String(d?.date || "") === date);
    const normalized = {
      ...(raw || {}),
      date,
      callTime: raw?.callTime || "",
      note: raw?.note,
      published: !!raw?.published,
      tactic: normalizeHyroxTactic(raw?.tactic || defaultHyroxTactic(stations), stations),
    } as HyroxDayPlan;
    dayByDate.set(date, withTacticScopeMeta(event.id, "hyrox-day", date, normalized));
  }
  const days = range.map((date) => dayByDate.get(date)!);

  // Scope validation. Existing shift rows are selectable as before; missing
  // rows are valid only when the TL explicitly expands the day's contiguous
  // shift count. Creation is still preview-only here — the blank template rows
  // are materialized in the generated result and persisted only by Apply.
  const scopeUnits: { date: string; shift: number }[] = [];
  const scopeUnitSet = new Set<string>();
  const seenScopeDays = new Set<string>();
  const createdShifts: { date: string; shift: number }[] = [];
  for (const d of config.scope) {
    if (!range.includes(d.date)) {
      problems.push(problem("scope-date-outside-event", `Selected date ${d.date || "(empty)"} is outside the event date range.`, { date: d.date }));
      continue;
    }
    if (seenScopeDays.has(d.date)) {
      problems.push(problem("duplicate-scope-day", `Date ${d.date} is selected more than once.`, { date: d.date }));
      continue;
    }
    seenScopeDays.add(d.date);
    if (!d.shifts.length) {
      problems.push(problem("empty-shift-scope", `Select at least one shift for ${d.date}.`, { date: d.date }));
      continue;
    }
    const day = dayByDate.get(d.date)!;
    const existingCount = day.tactic.shifts.length;
    const explicitCreates = d.createShifts;
    let desiredCount = d.shiftCount === undefined
      ? (explicitCreates?.length ? Math.max(...explicitCreates) + 1 : existingCount)
      : d.shiftCount;
    if (!Number.isInteger(desiredCount) || desiredCount < 1 || desiredCount > MAX_SHIFT_INDEX + 1) {
      problems.push(problem("invalid-shift-count", `Shift count for ${d.date} must be between 1 and ${MAX_SHIFT_INDEX + 1}.`, { date: d.date }));
      continue;
    }
    if (desiredCount < existingCount) {
      problems.push(problem("shift-count-removes-existing", `Shift count ${desiredCount} on ${d.date} would remove ${existingCount - desiredCount} existing shift row${existingCount - desiredCount === 1 ? "" : "s"}; generation never deletes shift content.`, { date: d.date }));
      continue;
    }
    const expectedCreates = Array.from({ length: desiredCount - existingCount }, (_, i) => existingCount + i);
    const creates = explicitCreates === undefined ? expectedCreates : explicitCreates;
    if (canon(creates) !== canon(expectedCreates)) {
      problems.push(problem("invalid-shift-creation", `Missing shifts on ${d.date} must be created contiguously after the existing ${existingCount} row${existingCount === 1 ? "" : "s"}; arbitrary shift indexes cannot be inserted.`, { date: d.date }));
      continue;
    }
    desiredCount = Math.max(desiredCount, existingCount);
    for (const shift of creates) createdShifts.push({ date: d.date, shift });
    for (const shift of d.shifts) {
      if (!Number.isInteger(shift) || shift < 0 || shift >= desiredCount) {
        problems.push(problem("shift-not-present", `Shift ${shift + 1} does not exist on ${d.date} and is not part of the explicit shift-creation configuration.`, { date: d.date, shift }));
        continue;
      }
      const key = unitKey(d.date, shift);
      if (!scopeUnitSet.has(key)) {
        scopeUnitSet.add(key);
        scopeUnits.push({ date: d.date, shift });
      }
    }
  }
  scopeUnits.sort((a, b) => a.date.localeCompare(b.date) || a.shift - b.shift);
  if (!scopeUnits.length && !problems.some((p) => p.code.startsWith("scope") || p.code === "empty-shift-scope")) {
    problems.push(problem("empty-scope", "Select at least one event day and shift."));
  }
  if (scopeUnits.length > MAX_SCOPE_UNITS) {
    problems.push(problem("scope-too-large", `Rotation generation is bounded to ${MAX_SCOPE_UNITS} day/shift units per preview; split a larger plan into smaller batches.`));
  }
  const scopeCellSet = new Set<string>();
  for (const unit of scopeUnits) {
    for (const stationIndex of shootingIndexes) scopeCellSet.add(cellKey(unit.date, unit.shift, stationIndex));
  }

  // Roster identity and explicit per-generation configuration. Every current
  // roster member must be represented; a roster edit therefore invalidates the
  // preview instead of silently changing the meaning of the plan.
  const roster = event.photographers || [];
  const rosterIndex = new Map<string, number>();
  const rosterName = new Map<string, string>();
  for (const [index, p] of roster.entries()) {
    const tag = cleanTag(p?.acronym || p?.name);
    if (!tag) {
      problems.push(problem("roster-member-unidentified", `Roster member ${p?.name || index + 1} has no acronym or name and cannot be assigned safely.`));
      continue;
    }
    if (rosterIndex.has(tag)) {
      problems.push(problem("duplicate-roster-tag", `Roster identifier ${tag} is duplicated; assignments would be ambiguous.`, { subject: tag }));
    } else {
      rosterIndex.set(tag, index);
      rosterName.set(tag, p?.name || tag);
    }
  }
  const photoCfg = new Map<string, RotationPhotographerConfig>();
  const seenCfg = new Set<string>();
  for (const cfg of config.photographers) {
    if (!cfg.tag || seenCfg.has(cfg.tag)) {
      problems.push(problem("duplicate-photographer-config", `Photographer configuration for ${cfg.tag || "(empty)"} is missing or duplicated.`, { subject: cfg.tag }));
      continue;
    }
    seenCfg.add(cfg.tag);
    if (!rosterIndex.has(cfg.tag)) {
      problems.push(problem("unknown-photographer-config", `${cfg.tag} is not in the current event roster.`, { subject: cfg.tag }));
      continue;
    }
    for (const key of cfg.unavailable) {
      if (!scopeUnitSet.has(key)) {
        problems.push(problem("unknown-availability-unit", `${cfg.tag} has an availability restriction for a day/shift outside the selected scope.`, { subject: cfg.tag }));
      }
    }
    if (cfg.allowedStations !== null) {
      for (const index of cfg.allowedStations) {
        if (!shootingIndexes.includes(index)) {
          problems.push(problem("unknown-qualification-station", `${cfg.tag} has a qualification restriction for a station that is not a primary shooting station in this template.`, { subject: cfg.tag, stationIndex: index }));
        }
      }
    }
    photoCfg.set(cfg.tag, cfg);
  }
  for (const tag of rosterIndex.keys()) {
    if (!photoCfg.has(tag)) {
      problems.push(problem("missing-photographer-config", `The generation configuration does not say whether roster member ${tag} is eligible.`, { subject: tag }));
    }
  }
  if (![...photoCfg.values()].some((p) => p.eligible)) {
    problems.push(problem("no-eligible-photographers", "No eligible photographers are selected, so no station coverage can be generated."));
  }

  // Template-specific station requirements. Every non-external station in the
  // active template must have an explicit coverage/slot decision.
  const stationCfg = new Map<number, RotationStationConfig>();
  for (const cfg of config.stations) {
    if (!shootingIndexes.includes(cfg.stationIndex)) {
      problems.push(problem("unknown-station-config", `Station index ${cfg.stationIndex} is not a primary shooting station in this event template.`, { stationIndex: cfg.stationIndex }));
      continue;
    }
    if (stationCfg.has(cfg.stationIndex)) {
      problems.push(problem("duplicate-station-config", `Station ${stations[cfg.stationIndex]} is configured more than once.`, { stationIndex: cfg.stationIndex }));
      continue;
    }
    if (!Number.isInteger(cfg.slots) || cfg.slots < 0 || cfg.slots > MAX_SLOTS_PER_CELL) {
      problems.push(problem("invalid-station-slots", `Station ${stations[cfg.stationIndex]} must have a slot count from 0 to ${MAX_SLOTS_PER_CELL}.`, { stationIndex: cfg.stationIndex }));
      continue;
    }
    if (cfg.required && cfg.slots < 1) {
      problems.push(problem("required-station-without-slot", `${stations[cfg.stationIndex]} is marked required but has zero configured slots.`, { stationIndex: cfg.stationIndex }));
      continue;
    }
    stationCfg.set(cfg.stationIndex, cfg);
  }
  for (const index of shootingIndexes) {
    if (!stationCfg.has(index)) {
      problems.push(problem("missing-station-config", `No coverage decision was configured for ${stations[index]}.`, { stationIndex: index }));
    }
  }
  const stationUnitCfg = new Map<string, RotationStationUnitConfig>();
  for (const override of config.stationUnits || []) {
    const key = cellKey(override.date, override.shift, override.stationIndex);
    if (!scopeUnitSet.has(unitKey(override.date, override.shift))) {
      problems.push(problem("station-override-outside-scope", `A station staffing override at ${override.date}, shift ${override.shift + 1} is outside the selected scope.`, { date: override.date, shift: override.shift, stationIndex: override.stationIndex }));
      continue;
    }
    if (!shootingIndexes.includes(override.stationIndex)) {
      problems.push(problem("unknown-station-override", `Station index ${override.stationIndex} is not a primary shooting station in this event template.`, { date: override.date, shift: override.shift, stationIndex: override.stationIndex }));
      continue;
    }
    if (stationUnitCfg.has(key)) {
      problems.push(problem("duplicate-station-override", `Station ${stations[override.stationIndex]} has more than one staffing override on ${override.date}, shift ${override.shift + 1}.`, { date: override.date, shift: override.shift, stationIndex: override.stationIndex }));
      continue;
    }
    if (!Number.isInteger(override.slots) || override.slots < 0 || override.slots > MAX_SLOTS_PER_CELL) {
      problems.push(problem("invalid-station-override-slots", `Station ${stations[override.stationIndex]} must have a slot count from 0 to ${MAX_SLOTS_PER_CELL} on ${override.date}, shift ${override.shift + 1}.`, { date: override.date, shift: override.shift, stationIndex: override.stationIndex }));
      continue;
    }
    stationUnitCfg.set(key, override);
  }
  const slotsFor = (date: string, shift: number, stationIndex: number) =>
    stationUnitCfg.get(cellKey(date, shift, stationIndex))?.slots ?? stationCfg.get(stationIndex)?.slots ?? 0;
  const configuredSlots = scopeUnits.reduce((total, unit) =>
    total + shootingIndexes.reduce((n, stationIndex) => n + slotsFor(unit.date, unit.shift, stationIndex), 0), 0);
  if (configuredSlots > MAX_GENERATED_SLOTS) {
    problems.push(problem("generation-too-large", `The selected scope asks for ${configuredSlots} generated slots; the deterministic preview is bounded to ${MAX_GENERATED_SLOTS}. Reduce the scope or slot counts and apply smaller batches.`));
  }

  // Daily jumper pools are explicit TL facts. When the client omits the optional
  // jumper collection entirely, persisted pools remain authoritative; when a
  // date is listed, that list replaces the persisted pool for this preview/apply.
  const jumperByDate = new Map<string, Set<string>>();
  for (const day of days) {
    const existing = [...new Set((Array.isArray(day.jumpers) ? day.jumpers : []).map(cleanTag).filter(Boolean))];
    if (existing.length) jumperByDate.set(day.date, new Set(existing));
  }
  if (config.jumpers !== undefined) {
    const seenJumperDays = new Set<string>();
    for (const entry of config.jumpers) {
      if (!range.includes(entry.date)) {
        problems.push(problem("jumper-date-outside-event", `The jumper pool date ${entry.date || "(empty)"} is outside the event date range.`, { date: entry.date }));
        continue;
      }
      if (seenJumperDays.has(entry.date)) {
        problems.push(problem("duplicate-jumper-day", `The jumper pool for ${entry.date} is configured more than once.`, { date: entry.date }));
        continue;
      }
      seenJumperDays.add(entry.date);
      const next = new Set<string>();
      for (const tag of entry.photographers) {
        if (!rosterIndex.has(tag)) {
          problems.push(problem("unknown-jumper", `${tag} is configured as a jumper but is not in the current event roster.`, { date: entry.date, subject: tag }));
          continue;
        }
        next.add(tag);
      }
      if (next.size) jumperByDate.set(entry.date, next);
      else jumperByDate.delete(entry.date);
    }
  }

  // Locks are exact cell contents. They may originate from a current manual
  // assignment or from a prior generated preview the TL deliberately pinned.
  const locks = new Map<string, RotationLock>();
  for (const lock of config.locks) {
    const key = cellKey(lock.date, lock.shift, lock.stationIndex);
    const unit = unitKey(lock.date, lock.shift);
    if (!scopeUnitSet.has(unit)) {
      problems.push(problem("lock-outside-scope", `A locked assignment at ${lock.date}, shift ${lock.shift + 1} is outside the selected scope.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex }));
      continue;
    }
    if (!shootingIndexes.includes(lock.stationIndex)) {
      problems.push(problem("lock-nonprimary-station", "LS/external stations are preserved rather than generated and cannot be locked in the rotation generator.", { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex }));
      continue;
    }
    if (locks.has(key)) {
      problems.push(problem("duplicate-lock", "The same assignment cell is locked more than once.", { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex }));
      continue;
    }
    const unique = new Set<string>();
    for (const tag of lock.photographers) {
      if (!rosterIndex.has(tag)) {
        problems.push(problem("locked-unknown-photographer", `${tag} is locked but is not in the current roster.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
      if (unique.has(tag)) {
        problems.push(problem("duplicate-lock-photographer", `${tag} is locked twice in one station cell.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
      unique.add(tag);
    }
    if (lock.photographers.length > MAX_SLOTS_PER_CELL) {
      problems.push(problem("too-many-locked-photographers", `A locked cell contains more than ${MAX_SLOTS_PER_CELL} photographers.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex }));
    }
    locks.set(key, { ...lock, photographers: [...unique] });
  }

  // Hard per-lock eligibility / availability / qualification / simultaneity.
  for (const lock of locks.values()) {
    const byPhotographer = new Map<string, string[]>();
    for (const tag of lock.photographers) {
      const cfg = photoCfg.get(tag);
      const where = `${stations[lock.stationIndex]} on ${lock.date}, shift ${lock.shift + 1}`;
      if (!cfg?.eligible) {
        problems.push(problem("locked-ineligible", `${tag} is locked to ${where} but is not eligible for generation.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
      if (cfg?.unavailable.includes(unitKey(lock.date, lock.shift))) {
        problems.push(problem("locked-unavailable", `${tag} is locked to ${where} but is explicitly unavailable in that shift.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
      if (jumperByDate.get(lock.date)?.has(tag)) {
        problems.push(problem("locked-jumper-conflict", `${tag} is locked to ${where} but is in the confirmed jumper pool for ${lock.date}. Unlock the cell or remove the jumper selection; the generator never silently removes a lock.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
      if (cfg?.allowedStations !== null && cfg && !cfg.allowedStations.includes(lock.stationIndex)) {
        problems.push(problem("locked-unqualified", `${tag} is locked to ${where} but the explicit qualification restriction does not include that station.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
      }
    }
    for (const other of locks.values()) {
      if (other.date !== lock.date || other.shift !== lock.shift || other === lock) continue;
      for (const tag of other.photographers) {
        if (!lock.photographers.includes(tag)) continue;
        byPhotographer.set(tag, [stations[lock.stationIndex], stations[other.stationIndex]]);
      }
    }
    for (const [tag, pair] of byPhotographer) {
      problems.push(problem("locked-simultaneous-conflict", `${tag} is locked to both ${pair[0]} and ${pair[1]} in the same shift; one photographer cannot hold two simultaneous primary stations.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex, subject: tag }));
    }
    const required = stationCfg.get(lock.stationIndex)?.required;
    if (required && lock.photographers.length === 0) {
      problems.push(problem("locked-required-empty", `${stations[lock.stationIndex]} is required on ${lock.date}, shift ${lock.shift + 1}, but the cell is locked empty. Unlock it or change coverage.`, { date: lock.date, shift: lock.shift, stationIndex: lock.stationIndex }));
    }
  }

  return {
    stations,
    shootingIndexes,
    range,
    days,
    dayByDate,
    roster,
    rosterIndex,
    rosterName,
    photoCfg,
    stationCfg,
    stationUnitCfg,
    slotsFor,
    jumperByDate,
    createdShifts,
    locks,
    scopeUnits,
    scopeUnitSet,
    scopeCellSet,
    config,
    problems,
  };
}

interface FlowEdge {
  to: number;
  rev: number;
  cap: number;
  cost: number;
}

function addFlowEdge(graph: FlowEdge[][], from: number, to: number, cap: number, cost: number): number {
  const forward: FlowEdge = { to, rev: graph[to].length, cap, cost };
  const backward: FlowEdge = { to: from, rev: graph[from].length, cap: 0, cost: -cost };
  const index = graph[from].length;
  graph[from].push(forward);
  graph[to].push(backward);
  return index;
}

interface FlowAssignment {
  ok: boolean;
  byStation: Map<number, string[]>;
}

/** Deterministic unit-capacity min-cost flow. Nodes and adjacency insertion
    order are fixed by sorted event/config input; no random tie-breaks exist. */
function assignShiftByFlow(
  demands: { stationIndex: number; slots: number }[],
  candidates: Map<number, { tag: string; cost: number }[]>,
  photographerOrder: string[],
  requiredFlow: number
): FlowAssignment {
  const stationNodes = demands.map((_, i) => 1 + i);
  const photoBase = 1 + demands.length;
  const sink = photoBase + photographerOrder.length;
  const graph: FlowEdge[][] = Array.from({ length: sink + 1 }, () => []);
  const source = 0;
  const edgeMeta: { stationIndex: number; node: number; edge: number; tag: string }[] = [];

  demands.forEach((demand, i) => {
    addFlowEdge(graph, source, stationNodes[i], demand.slots, 0);
    for (const candidate of candidates.get(demand.stationIndex) || []) {
      const pIndex = photographerOrder.indexOf(candidate.tag);
      if (pIndex < 0) continue;
      const edge = addFlowEdge(graph, stationNodes[i], photoBase + pIndex, 1, candidate.cost);
      edgeMeta.push({ stationIndex: demand.stationIndex, node: stationNodes[i], edge, tag: candidate.tag });
    }
  });
  photographerOrder.forEach((_, i) => addFlowEdge(graph, photoBase + i, sink, 1, 0));

  let flow = 0;
  while (flow < requiredFlow) {
    const n = graph.length;
    const dist = Array<number>(n).fill(Number.POSITIVE_INFINITY);
    const prevNode = Array<number>(n).fill(-1);
    const prevEdge = Array<number>(n).fill(-1);
    dist[source] = 0;
    // Fixed-order Bellman-Ford. Negative preference costs are legitimate, and
    // residual backward edges can create cycles; a queueing SPFA implementation
    // can be sensitive to those cycles. Fixed passes are deterministic and
    // bounded while still finding a minimum-cost augmenting path in this small
    // unit-capacity network.
    for (let pass = 0; pass < n - 1; pass++) {
      let updated = false;
      for (let u = 0; u < n; u++) {
        if (!Number.isFinite(dist[u])) continue;
        for (let ei = 0; ei < graph[u].length; ei++) {
          const edge = graph[u][ei];
          if (edge.cap <= 0) continue;
          const next = dist[u] + edge.cost;
          if (next < dist[edge.to]) {
            dist[edge.to] = next;
            prevNode[edge.to] = u;
            prevEdge[edge.to] = ei;
            updated = true;
          }
        }
      }
      if (!updated) break;
    }
    if (!Number.isFinite(dist[sink])) break;
    let v = sink;
    while (v !== source) {
      const u = prevNode[v];
      const ei = prevEdge[v];
      if (u < 0 || ei < 0) break;
      graph[u][ei].cap -= 1;
      graph[v][graph[u][ei].rev].cap += 1;
      v = u;
    }
    flow += 1;
  }

  const byStation = new Map<number, string[]>();
  if (flow === requiredFlow) {
    for (const meta of edgeMeta) {
      if (graph[meta.node][meta.edge].cap === 0) {
        const list = byStation.get(meta.stationIndex) || [];
        list.push(meta.tag);
        byStation.set(meta.stationIndex, list);
      }
    }
  }
  return { ok: flow === requiredFlow, byStation };
}

/** Pattern-constrained unit-capacity flow. Unlike ordinary shift assignment,
    each Shift 1 photographer is an explicit origin-person node and can send its
    single unit only through aggregate origin→destination movement edge nodes
    present in the selected exchange pattern. Edge nodes carry the pattern's
    exact movement-slot capacity, so the resulting Shift 2 composition exhausts
    the abstract movement slots rather than merely resembling them. */
function assignPatternedShiftByFlow(
  movementCounts: Map<string, number>,
  originPeople: { tag: string; stationIndex: number }[],
  demands: { stationIndex: number; slots: number }[],
  candidates: Map<number, { tag: string; cost: number }[]>
): FlowAssignment {
  const source = 0;
  const personBase = 1;
  const edgeKeys = [...movementCounts.keys()].filter((key) => (movementCounts.get(key) || 0) > 0).sort();
  const edgeBase = personBase + originPeople.length;
  const destinationBase = edgeBase + edgeKeys.length;
  const sink = destinationBase + demands.length;
  const graph: FlowEdge[][] = Array.from({ length: sink + 1 }, () => []);
  const demandNode = new Map<number, number>();
  demands.forEach((demand, index) => demandNode.set(demand.stationIndex, destinationBase + index));
  const edgeNode = new Map<string, number>();
  edgeKeys.forEach((key, index) => edgeNode.set(key, edgeBase + index));
  const candidateCost = new Map<string, number>();
  for (const demand of demands) {
    for (const candidate of candidates.get(demand.stationIndex) || []) {
      candidateCost.set(`${demand.stationIndex}|${candidate.tag}`, candidate.cost);
    }
  }
  const personEdges: { personNode: number; edge: number; destination: number; tag: string }[] = [];
  originPeople.forEach((person, personIndex) => {
    const personNode = personBase + personIndex;
    addFlowEdge(graph, source, personNode, 1, 0);
    for (const key of edgeKeys) {
      const [fromText, toText] = key.split("->");
      if (Number(fromText) !== person.stationIndex) continue;
      const destination = Number(toText);
      const destinationNode = demandNode.get(destination);
      const cost = candidateCost.get(`${destination}|${person.tag}`);
      if (destinationNode === undefined || cost === undefined) continue;
      const edgeIndex = addFlowEdge(graph, personNode, edgeNode.get(key)!, 1, cost);
      personEdges.push({ personNode, edge: edgeIndex, destination, tag: person.tag });
    }
  });
  for (const key of edgeKeys) {
    const [, toText] = key.split("->");
    const destinationNode = demandNode.get(Number(toText));
    if (destinationNode === undefined) continue;
    addFlowEdge(graph, edgeNode.get(key)!, destinationNode, movementCounts.get(key) || 0, 0);
  }
  for (const demand of demands) {
    addFlowEdge(graph, demandNode.get(demand.stationIndex)!, sink, demand.slots, 0);
  }

  const requiredFlow = demands.reduce((sum, demand) => sum + demand.slots, 0);
  let flow = 0;
  while (flow < requiredFlow) {
    const n = graph.length;
    const dist = Array<number>(n).fill(Number.POSITIVE_INFINITY);
    const prevNode = Array<number>(n).fill(-1);
    const prevEdge = Array<number>(n).fill(-1);
    dist[source] = 0;
    for (let pass = 0; pass < n - 1; pass++) {
      let updated = false;
      for (let u = 0; u < n; u++) {
        if (!Number.isFinite(dist[u])) continue;
        for (let ei = 0; ei < graph[u].length; ei++) {
          const edge = graph[u][ei];
          if (edge.cap <= 0) continue;
          const next = dist[u] + edge.cost;
          if (next < dist[edge.to]) {
            dist[edge.to] = next;
            prevNode[edge.to] = u;
            prevEdge[edge.to] = ei;
            updated = true;
          }
        }
      }
      if (!updated) break;
    }
    if (!Number.isFinite(dist[sink])) break;
    let v = sink;
    while (v !== source) {
      const u = prevNode[v];
      const ei = prevEdge[v];
      if (u < 0 || ei < 0) break;
      graph[u][ei].cap -= 1;
      graph[v][graph[u][ei].rev].cap += 1;
      v = u;
    }
    flow += 1;
  }

  const byStation = new Map<number, string[]>();
  if (flow === requiredFlow) {
    for (const meta of personEdges) {
      if (graph[meta.personNode][meta.edge].cap === 0) {
        const list = byStation.get(meta.destination) || [];
        list.push(meta.tag);
        byStation.set(meta.destination, list);
      }
    }
  }
  return { ok: flow === requiredFlow, byStation };
}

interface AssignmentFact {
  tag: string;
  stationIndex: number;
  date: string;
  shift: number;
  generated: boolean;
}

function fitFor(photographer: Photographer | undefined, station: string): Fit {
  if (!photographer) return "na";
  const lenses = lensRanges(photographer.lenses);
  if (!lenses.length) return "na";
  return stationFit(station, lenses, hasFlash(photographer));
}

function emptySummary(): RotationSummary {
  return {
    selectedDays: 0,
    selectedUnits: 0,
    targetSlots: 0,
    filledSlots: 0,
    lockedCells: 0,
    changedCells: 0,
    unchangedCells: 0,
    affectedPublishedDays: [],
    createdShifts: [],
    jumperChanges: [],
    units: [],
    workload: [],
    soft: {
      sameDayStationRepeats: 0,
      consecutiveDayStationRepeats: 0,
      separateDayStationRepeats: 0,
      equipmentGreen: 0,
      equipmentYellow: 0,
      equipmentRed: 0,
      equipmentUnknown: 0,
    },
  };
}

/** Generate a complete rotation plan or explain the hard constraints that make
    it impossible. Soft preferences influence deterministic choices but never
    invalidate an otherwise feasible plan. */
export function generateHyroxRotation(event: RotationEvent, rawConfig: RotationConfig): RotationGeneration {
  const prepared = prepareRotation(event, rawConfig);
  const problems = [...prepared.problems];
  const cells: RotationCellResult[] = [];
  const summary = emptySummary();
  if (problems.length) {
    return { ok: false, problems, cells, hyrox: [], changedDates: [], summary, resultFingerprint: "" };
  }

  const { config, stations, shootingIndexes, scopeUnits, scopeCellSet } = prepared;
  const workingDays = prepared.days.map((day) => JSON.parse(JSON.stringify(day)) as HyroxDayPlan);
  const workingByDate = new Map(workingDays.map((d) => [d.date, d]));
  const generatedTagsByUnit = new Map<string, Map<number, string[]>>();

  // Materialize explicitly configured shift rows from the fixed station template.
  // Rows are appended only; existing shift content is never overwritten or reordered.
  const createsByDate = new Map<string, number[]>();
  for (const created of prepared.createdShifts) {
    const list = createsByDate.get(created.date) || [];
    list.push(created.shift);
    createsByDate.set(created.date, list);
  }
  for (const [date, shiftsToCreate] of createsByDate) {
    const day = workingByDate.get(date);
    if (!day) continue;
    for (const shiftIndex of shiftsToCreate.sort((a, b) => a - b)) {
      while (day.tactic.shifts.length <= shiftIndex) {
        day.tactic.shifts.push(stations.map(blankHyroxStation));
      }
    }
  }

  // Persist the confirmed jumper pool in the generated day documents. Empty pools
  // are represented by absence so documents stay clean; removing a previously
  // non-empty pool is still a real content change and therefore checkpointed.
  for (const day of workingDays) {
    const jumpers = [...(prepared.jumperByDate.get(day.date) || [])].sort();
    if (jumpers.length) day.jumpers = jumpers;
    else delete day.jumpers;
  }

  // SG-21 adaptive pattern detection happens before individual assignment.
  // The pattern is an aggregate movement-slot constraint; people are then
  // assigned into those slots by the fairness/equipment-aware flow below.
  type DayPatternState = {
    date: string;
    status: "selected" | "fallback" | "unavailable" | "disabled";
    profile?: HyroxPatternProfile;
    selection?: {
      pattern: HyroxTransitionPattern;
      analysis: ReturnType<typeof analyzeHyroxTransitionPattern>;
      score: number;
      candidates: number;
    };
    /** Operational-ranked compatible alternatives available if the leading
        pattern cannot accept a complete person-level assignment. Manual
        "selected" mode deliberately contains only the TL-chosen pattern. */
    candidateSelections?: NonNullable<DayPatternState["selection"]>[];
    movementCounts?: Map<string, number>;
    fallbackReason?: string;
    selectionNote?: string;
    enforcedMovementSlots: boolean;
  };
  const patternMode = config.transitionPattern?.mode || "auto";
  const patternStates = new Map<string, DayPatternState>();
  const selectedPatternCache = new Map<string, NonNullable<DayPatternState["selection"]>>();
  const rankedPatternSelections = (profile: HyroxPatternProfile) => {
    const candidates = patternCandidatesFor(profile);
    return candidates
      .map((pattern) => ({ pattern, ...patternCandidateScore(pattern), candidates: candidates.length }))
      .sort((a, b) => a.score - b.score || a.pattern.id.localeCompare(b.pattern.id));
  };
  const fixtureCompatiblePatternSelections = (profile: HyroxPatternProfile) =>
    rankedPatternSelections(profile).filter((entry) => entry.analysis.exactStaffing && entry.analysis.coverageValid);
  const movementCountsForPattern = (pattern: HyroxTransitionPattern) => {
    const counts = new Map<string, number>();
    for (const slot of expandPatternMovementSlots(pattern)) {
      const from = HYROX_PATTERN_STATION_INDEX[slot.from];
      const to = HYROX_PATTERN_STATION_INDEX[slot.to];
      const key = `${from}->${to}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  };
  const scopedGenerationDates = [...new Set(scopeUnits.map((unit) => unit.date))].sort();
  const patternCountsForShift = (date: string, shift: number) => {
    const counts = Object.fromEntries(
      Object.entries(HYROX_PATTERN_STATION_INDEX).map(([letter, stationIndex]) => {
        // A locked cell is exact staffing truth for generation, not merely a
        // preference. Profile detection must therefore use its actual locked
        // size; otherwise a reduced or enlarged lock could be falsely treated
        // as the standard equal-staffing domain.
        const lock = prepared.locks.get(cellKey(date, shift, stationIndex));
        return [letter, lock ? lock.photographers.length : prepared.slotsFor(date, shift, stationIndex)];
      })
    ) as Record<HyroxPatternStationLetter, number>;
    return counts;
  };
  for (const date of scopedGenerationDates) {
    const state: DayPatternState = { date, status: "unavailable", enforcedMovementSlots: false };
    patternStates.set(date, state);
    if (isYoungstarsEventType(event.type)) {
      state.status = "disabled";
      state.fallbackReason = "HYROX Youngstars does not use the adult Switch transition pattern library.";
      continue;
    }
    if (patternMode === "flexible") {
      state.status = "disabled";
      state.fallbackReason = "Flexible unrestricted transition optimization was explicitly selected.";
      continue;
    }
    const shifts = [...new Set(scopeUnits.filter((unit) => unit.date === date).map((unit) => unit.shift))].sort((a, b) => a - b);
    if (!shifts.includes(0) || !shifts.includes(1)) {
      state.fallbackReason = "Both Shift 1 and Shift 2 must be selected before a closed standard exchange pattern can constrain the day; flexible optimization remains available.";
      continue;
    }
    const jumperCount = prepared.jumperByDate.get(date)?.size || 0;
    const firstCounts = patternCountsForShift(date, 0);
    const secondCounts = patternCountsForShift(date, 1);
    const equalStaffing = (Object.keys(firstCounts) as HyroxPatternStationLetter[]).every((letter) => firstCounts[letter] === secondCounts[letter]);
    if (!equalStaffing) {
      state.fallbackReason = "Shift 1 and Shift 2 primary staffing differ, so the standard closed-pattern domain does not apply; flexible open-path optimization is used.";
      continue;
    }
    const profile = detectStandardPatternProfile(firstCounts, jumperCount);
    if (!profile) {
      const jumperText = jumperCount === 3 || jumperCount === 4 ? `${jumperCount} jumpers` : `${jumperCount} jumper(s), not the supported 3 or 4`;
      state.fallbackReason = `Configured staffing (${Object.entries(firstCounts).map(([letter, count]) => `${letter}${count}`).join(" ")}) with ${jumperText} is outside the standard 36-profile pattern domain; flexible optimization is used.`;
      continue;
    }
    state.profile = profile;
    const cacheKey = `${patternProfileKey(profile)}|${profile.jumpers}`;
    const ranked = fixtureCompatiblePatternSelections(profile);
    let selection: NonNullable<DayPatternState["selection"]> | undefined;
    let alternatives: NonNullable<DayPatternState["selection"]>[] = [];
    if (patternMode === "selected" && !config.transitionPattern?.patternId) {
      state.status = "fallback";
      state.fallbackReason = "Manual pattern strategy was selected without choosing a compatible pattern; flexible optimization is used instead of silently substituting one.";
      continue;
    }
    if (patternMode === "selected" && config.transitionPattern?.patternId) {
      selection = ranked.find((entry) => entry.pattern.id === config.transitionPattern?.patternId);
      if (!selection) {
        state.status = "fallback";
        state.fallbackReason = `The explicitly selected transition pattern ${config.transitionPattern.patternId} is not compatible with detected profile ${cacheKey}; flexible optimization is used.`;
        continue;
      }
      // An explicit TL choice is never silently replaced by another abstract
      // pattern. If people cannot be assigned into it, the disclosed fallback
      // is flexible optimization.
      alternatives = [selection];
    } else if (patternMode === "consistent") {
      // Consistent mode deliberately prefers the stable reference fixture over
      // a possibly marginally better enumerated variant. Compatible alternatives
      // remain available only when that reference cannot accept a complete
      // person-level assignment.
      if (!selectedPatternCache.has(cacheKey)) {
        const reference = referencePatternFor(profile);
        if (reference) {
          const scored = patternCandidateScore(reference);
          selectedPatternCache.set(cacheKey, {
            pattern: reference,
            analysis: scored.analysis,
            score: scored.score,
            candidates: ranked.length,
          });
        }
      }
      selection = selectedPatternCache.get(cacheKey);
      alternatives = selection ? [selection, ...ranked.filter((entry) => entry.pattern.id !== selection!.pattern.id)] : [];
    } else {
      selection = ranked[0];
      alternatives = ranked;
    }
    if (!selection) {
      state.status = "fallback";
      state.fallbackReason = `No bounded exact-cover exchange pattern was available for detected profile ${cacheKey}; flexible optimization is used.`;
      continue;
    }
    if (!selection.analysis.exactStaffing || !selection.analysis.coverageValid) {
      state.status = "fallback";
      state.fallbackReason = `The best compatible pattern candidate failed its fixture validation (${selection.analysis.issues.slice(0, 2).join(" ") || "unknown issue"}); flexible optimization is used.`;
      continue;
    }
    state.status = "selected";
    state.selection = selection;
    state.candidateSelections = alternatives.length ? alternatives : [selection];
    state.movementCounts = movementCountsForPattern(selection.pattern);
  }

  const movementMismatchForRows = (expected: Map<string, number>, firstRows: HyroxStationPlan[], secondRows: HyroxStationPlan[]) => {
    const originByTag = new Map<string, number>();
    const destinationByTag = new Map<string, number>();
    for (const stationIndex of shootingIndexes) {
      const firstRow = stationPlanAt(firstRows, stations, stationIndex);
      const secondRow = stationPlanAt(secondRows, stations, stationIndex);
      for (const tag of firstRow?.photographers || []) {
        const clean = cleanTag(tag);
        if (clean && !originByTag.has(clean)) originByTag.set(clean, stationIndex);
      }
      for (const tag of secondRow?.photographers || []) {
        const clean = cleanTag(tag);
        if (clean && !destinationByTag.has(clean)) destinationByTag.set(clean, stationIndex);
      }
    }
    const actual = new Map<string, number>();
    for (const [tag, from] of originByTag) {
      const to = destinationByTag.get(tag);
      if (to === undefined || to === from) continue;
      const key = `${from}->${to}`;
      actual.set(key, (actual.get(key) || 0) + 1);
    }
    let mismatch = 0;
    for (const key of new Set([...actual.keys(), ...expected.keys()])) {
      mismatch += Math.abs((actual.get(key) || 0) - (expected.get(key) || 0));
    }
    return mismatch;
  };

  const preferredTransitionPatternFor = (date: string, firstRows: HyroxStationPlan[], secondRows: HyroxStationPlan[]) => {
    const state = patternStates.get(date);
    if (!state?.enforcedMovementSlots || !state.selection || !state.movementCounts) return undefined;
    // The pattern-specific Hero Wall coverage assumption and exact grouping are
    // legitimate only while the person-level movement graph still matches the
    // selected slots. A fairness-driven deviation must become a conservative
    // flexible transition before it is disclosed as fallback.
    if (movementMismatchForRows(state.movementCounts, firstRows, secondRows)) return undefined;
    return {
      id: state.selection.pattern.id,
      label: state.selection.pattern.label,
      groups: state.selection.pattern.groups.map((group) => ({
        code: group.code,
        stationPath: group.stations.map((letter) => HYROX_PATTERN_STATION_INDEX[letter]),
        batchSize: group.batchSize,
        referenceStartStage: group.referenceStartStage,
        jumperLane: group.jumperLane,
      })),
    };
  };

  // The shared SG-19 workload resolver supplies deterministic station/shift
  // timing estimates to the optimizer. It is the same calculation vocabulary
  // used by Review and HYROX Analysis; only the assignment search itself is
  // specific to generation.
  const workloadEvent = { ...event, hyrox: workingDays };
  const workloadResolver = createHyroxWorkloadResolver(workloadEvent, config.workload);
  const estimateAssignment = (date: string, shift: number, stationIndex: number) =>
    workloadResolver.assignment(date, shift, stationIndex, stations[stationIndex]);
  const hardStationCache = new Map<number, boolean>();
  const isHardStation = (stationIndex: number) => {
    if (!hardStationCache.has(stationIndex)) {
      const difficulty = workloadResolver.difficultyFor(stations[stationIndex], stationIndex).difficulty;
      hardStationCache.set(stationIndex, difficulty !== null && difficulty >= 4);
    }
    return hardStationCache.get(stationIndex)!;
  };

  // Fixed assignment facts outside generated cells provide repetition and
  // workload context. Assignments inside unlocked generated cells are being
  // replaced, so they are continuity preferences only — not false history.
  const facts: AssignmentFact[] = [];
  const workload = new Map<string, number>();
  const netMinutesSoFar = new Map<string, number>();
  const weightedCentiSoFar = new Map<string, number>();
  const hardAssignmentsSoFar = new Map<string, number>();
  const dailyMinutesSoFar = new Map<string, number>();
  const addFact = (fact: AssignmentFact) => {
    facts.push(fact);
    workload.set(fact.tag, (workload.get(fact.tag) || 0) + 1);
    const estimate = estimateAssignment(fact.date, fact.shift, fact.stationIndex);
    if (estimate.minutes > 0) {
      netMinutesSoFar.set(fact.tag, (netMinutesSoFar.get(fact.tag) || 0) + estimate.minutes);
      weightedCentiSoFar.set(fact.tag, (weightedCentiSoFar.get(fact.tag) || 0) + estimate.minutes * (estimate.multiplierCenti ?? 0));
      const dayKey = `${fact.tag}|${fact.date}`;
      dailyMinutesSoFar.set(dayKey, (dailyMinutesSoFar.get(dayKey) || 0) + estimate.minutes);
    }
    if (estimate.difficulty !== null && estimate.difficulty >= 4) {
      hardAssignmentsSoFar.set(fact.tag, (hardAssignmentsSoFar.get(fact.tag) || 0) + 1);
    }
  };
  for (const day of workingDays) {
    day.tactic.shifts.forEach((shift, shiftIndex) => {
      shift.forEach((stationPlan) => {
        const stationIndex = conceptualStationIndex(stations, stationPlan.station);
        if (!shootingIndexes.includes(stationIndex)) return;
        const key = cellKey(day.date, shiftIndex, stationIndex);
        const inScopeCell = scopeCellSet.has(key);
        const lock = prepared.locks.get(key);
        if (!inScopeCell) {
          for (const tag of stationPlan.photographers || []) {
            if (prepared.rosterIndex.has(tag)) addFact({ tag, stationIndex, date: day.date, shift: shiftIndex, generated: false });
          }
        } else if (lock) {
          for (const tag of lock.photographers) addFact({ tag, stationIndex, date: day.date, shift: shiftIndex, generated: false });
        }
      });
    });
  }

  // Precheck every selected unit so failures identify concrete hard constraints
  // rather than surfacing as an unexplained search failure.
  for (const unit of scopeUnits) {
    const fixedUsed = new Set<string>();
    for (const stationIndex of shootingIndexes) {
      const lock = prepared.locks.get(cellKey(unit.date, unit.shift, stationIndex));
      for (const tag of lock?.photographers || []) fixedUsed.add(tag);
    }
    const available = [...prepared.rosterIndex.keys()].filter((tag) => {
      if (fixedUsed.has(tag)) return true; // already validated as locked; capacity still counts once
      const cfg = prepared.photoCfg.get(tag);
      return !!cfg?.eligible && !cfg.unavailable.includes(unitKey(unit.date, unit.shift)) && !prepared.jumperByDate.get(unit.date)?.has(tag);
    });
    let demand = 0;
    for (const stationIndex of shootingIndexes) {
      const key = cellKey(unit.date, unit.shift, stationIndex);
      const lock = prepared.locks.get(key);
      const stationConfig = prepared.stationCfg.get(stationIndex)!;
      const target = lock ? lock.photographers.length : prepared.slotsFor(unit.date, unit.shift, stationIndex);
      if (stationConfig.required && target < 1) {
        problems.push(problem("required-coverage-impossible", `${stations[stationIndex]} requires coverage on ${unit.date}, shift ${unit.shift + 1}, but its target is zero.`, { date: unit.date, shift: unit.shift, stationIndex }));
      }
      if (lock) continue; // exact locked cells need no generated slot
      demand += target;
      if (!target) continue;
      const candidates = available.filter((tag) => {
        if (fixedUsed.has(tag)) return false;
        const cfg = prepared.photoCfg.get(tag)!;
        return cfg.allowedStations === null || cfg.allowedStations.includes(stationIndex);
      });
      if (!candidates.length) {
        problems.push(problem("no-candidate-for-station", `No eligible, available and explicitly qualified photographer can cover ${stations[stationIndex]} on ${unit.date}, shift ${unit.shift + 1}.`, { date: unit.date, shift: unit.shift, stationIndex }));
      } else if (candidates.length < target) {
        problems.push(problem("insufficient-station-candidates", `${stations[stationIndex]} needs ${target} simultaneous photographer${target === 1 ? "" : "s"} on ${unit.date}, shift ${unit.shift + 1}, but only ${candidates.length} candidate${candidates.length === 1 ? "" : "s"} satisfy the hard constraints.`, { date: unit.date, shift: unit.shift, stationIndex }));
      }
    }
    const distinctFree = available.filter((tag) => !fixedUsed.has(tag)).length;
    if (demand > distinctFree) {
      problems.push(problem("insufficient-photographers", `${unit.date}, shift ${unit.shift + 1} needs ${demand} simultaneous primary assignments but only ${distinctFree} distinct photographers satisfy eligibility and availability.`, { date: unit.date, shift: unit.shift }));
    }
  }
  if (problems.length) {
    return { ok: false, problems, cells, hyrox: [], changedDates: [], summary, resultFingerprint: "" };
  }

  const fits = new Map<string, Fit>();
  const fitForTag = (tag: string, stationIndex: number) => {
    const key = `${tag}|${stationIndex}`;
    if (!fits.has(key)) {
      const p = prepared.roster[prepared.rosterIndex.get(tag) || 0];
      fits.set(key, fitFor(p, stations[stationIndex]));
    }
    return fits.get(key)!;
  };

  for (const unit of scopeUnits) {
    const day = workingByDate.get(unit.date)!;
    const shift = day.tactic.shifts[unit.shift];
    const fixedUsed = new Set<string>();
    const demands: { stationIndex: number; slots: number }[] = [];
    const beforeByStation = new Map<number, string[]>();

    for (const stationIndex of shootingIndexes) {
      const key = cellKey(unit.date, unit.shift, stationIndex);
      const stationPlan = stationPlanAt(shift, stations, stationIndex);
      const before = [...(stationPlan?.photographers || [])];
      beforeByStation.set(stationIndex, before);
      const lock = prepared.locks.get(key);
      if (lock) for (const tag of lock.photographers) fixedUsed.add(tag);
    }

    for (const stationIndex of shootingIndexes) {
      const key = cellKey(unit.date, unit.shift, stationIndex);
      if (prepared.locks.has(key)) continue;
      const target = prepared.slotsFor(unit.date, unit.shift, stationIndex);
      if (target > 0) demands.push({ stationIndex, slots: target });
    }

    const photographerOrder = [...prepared.rosterIndex.keys()].sort((a, b) =>
      (prepared.rosterIndex.get(a) || 0) - (prepared.rosterIndex.get(b) || 0)
    );
    const opportunityCount = new Map<string, number>();
    for (const tag of photographerOrder) {
      let opportunities = 0;
      const cfg = prepared.photoCfg.get(tag)!;
      for (const opportunityUnit of scopeUnits) {
        if (!cfg.eligible) continue;
        if (cfg.unavailable.includes(unitKey(opportunityUnit.date, opportunityUnit.shift))) continue;
        if (prepared.jumperByDate.get(opportunityUnit.date)?.has(tag)) continue;
        opportunities++;
      }
      opportunityCount.set(tag, Math.max(1, opportunities));
    }
    const candidates = new Map<number, { tag: string; cost: number }[]>();
    const prevDate = addDaysYmd(unit.date, -1);
    const nextDate = addDaysYmd(unit.date, 1);

    const rotationExcluded: { tag: string; stationIndex: number }[] = [];
    for (const demand of demands) {
      const list: { tag: string; cost: number }[] = [];
      for (const tag of photographerOrder) {
        if (fixedUsed.has(tag)) continue;
        const cfg = prepared.photoCfg.get(tag)!;
        if (!cfg.eligible || cfg.unavailable.includes(unitKey(unit.date, unit.shift))) continue;
        if (prepared.jumperByDate.get(unit.date)?.has(tag)) continue;
        if (cfg.allowedStations !== null && !cfg.allowedStations.includes(demand.stationIndex)) continue;

        let cost = prepared.rosterIndex.get(tag) || 0; // stable roster-order tie-break only
        if (config.options.balanceWorkload) {
          const count = workload.get(tag) || 0;
          cost += count * 1200 + count * count * 80;
        }
        const estimate = estimateAssignment(unit.date, unit.shift, demand.stationIndex);
        const opportunities = opportunityCount.get(tag) || 1;
        // Fairness is normalized by the photographer's actual eligible units so
        // a part-event photographer is not forced into impossible full-event totals.
        if (config.options.balanceWorkingHours && estimate.minutes > 0) {
          const projectedMinutes = (netMinutesSoFar.get(tag) || 0) + estimate.minutes;
          const normalized = projectedMinutes / opportunities;
          const absoluteHours = projectedMinutes / 60;
          // Event totals and per-opportunity load are deliberately separate:
          // the absolute term prevents hiding imbalance behind availability,
          // while the normalized term avoids forcing part-event photographers
          // toward impossible full-event totals.
          cost += Math.round(normalized * 0.6 + Math.pow(normalized / 60, 2) * 10 + absoluteHours * absoluteHours * 4);
        }
        if (config.options.balanceWeightedWorkload && estimate.minutes > 0) {
          const multiplierCenti = estimate.difficulty !== null ? estimate.multiplierCenti ?? 0 : 0;
          const projectedCenti = (weightedCentiSoFar.get(tag) || 0) + estimate.minutes * multiplierCenti;
          const normalized = (projectedCenti / 100) / opportunities;
          const absoluteHours = projectedCenti / 6000;
          cost += Math.round(normalized * 0.4 + Math.pow(normalized / 60, 2) * 8 + absoluteHours * absoluteHours * 3);
        }
        if (config.options.balanceWorkingHours && estimate.minutes > 0) {
          // Long single days are discouraged independently of event-total
          // fairness. The quadratic shape avoids inventing a universal maximum.
          const projectedDay = ((dailyMinutesSoFar.get(`${tag}|${unit.date}`) || 0) + estimate.minutes) / 60;
          cost += Math.round(projectedDay * projectedDay * 4);
        }
        if (estimate.difficulty !== null && estimate.difficulty >= 4) {
          if (config.options.balanceWeightedWorkload || config.options.avoidHardStationSequences) {
            cost += (hardAssignmentsSoFar.get(tag) || 0) * 180;
          }
          if (config.options.avoidHardStationSequences) {
            const hardFacts = facts.filter((f) => f.tag === tag && isHardStation(f.stationIndex));
            if (hardFacts.some((f) => f.date === unit.date && f.shift === unit.shift - 1)) cost += 600;
            if (hardFacts.some((f) => f.date === prevDate || f.date === nextDate)) cost += 250;
            const pushPullPair = hardFacts.some((f) => {
              const a = stations[f.stationIndex].toLowerCase();
              const b = stations[demand.stationIndex].toLowerCase();
              return (a.includes("sled push") && b.includes("sled pull")) || (a.includes("sled pull") && b.includes("sled push"));
            });
            if (pushPullPair) cost += 300;
          }
        }
        const relevantFacts = facts.filter((f) => f.tag === tag && f.stationIndex === demand.stationIndex);
        // HARD CONSTRAINT — mandatory station rotation: a photographer must
        // never repeat a primary station across different shifts on the same
        // day. This is a candidate exclusion, not a cost; no fairness or
        // repetition objective can ever justify it. Facts include locked,
        // generated and out-of-scope assignments, so the whole day is enforced.
        if (relevantFacts.some((f) => f.date === unit.date && f.shift !== unit.shift)) {
          rotationExcluded.push({ tag, stationIndex: demand.stationIndex });
          continue;
        }
        // Repetition severity ordering is deliberate and matches the TL's
        // operational priorities: calendar-consecutive-day repetition is the
        // most fatiguing and carries the strongest repetition penalty, while
        // non-consecutive separation is the mildest.
        if (config.options.avoidConsecutiveDays && relevantFacts.some((f) => f.date === prevDate || f.date === nextDate)) cost += 1000;
        if (config.options.avoidSeparateRepeats) {
          const separate = relevantFacts.filter((f) => f.date !== prevDate && f.date !== nextDate && f.date !== unit.date).length;
          // Once minute/difficulty fairness is active, its cumulative quadratic
          // terms are numerically much larger than SG-10's count-only costs.
          // Scale the separated-repeat preference within that multi-objective
          // context so fairness does not silently sacrifice rotation quality.
          const workloadObjectives = !!(config.options.balanceWorkingHours || config.options.balanceWeightedWorkload);
          cost += separate * (workloadObjectives ? 300 : 180);
        }
        if (config.options.preferEquipmentFit) {
          const fit = fitForTag(tag, demand.stationIndex);
          if (fit === "red") cost += 350;
          else if (fit === "yellow") cost += 75;
          else if (fit === "green") cost -= 30;
          // unknown equipment is neutral: absence of data is never evidence of a mismatch
        }
        const selectedDayPattern = unit.shift === 0 && patternStates.get(unit.date)?.status === "selected" ? patternStates.get(unit.date) : undefined;
        if (selectedDayPattern && cfg.unavailable.includes(unitKey(unit.date, 1))) {
          // Standard closed patterns require the same primary person to occupy
          // one outgoing and one incoming movement slot. A Shift-2-unavailable
          // person cannot do that; this is a strong constructive penalty rather
          // than a hidden hard exclusion so sparse rosters can still fall back.
          cost += 4000;
        }
        if (selectedDayPattern?.movementCounts) {
          const hasPatternRoute = [...selectedDayPattern.movementCounts.keys()].some((key) => {
            const [fromText, toText] = key.split("->");
            if (Number(fromText) !== demand.stationIndex) return false;
            const destination = Number(toText);
            return cfg.allowedStations === null || cfg.allowedStations.includes(destination);
          });
          if (!hasPatternRoute) cost += 3500;
        }
        if (config.options.preserveExisting && (beforeByStation.get(demand.stationIndex) || []).includes(tag)) cost -= 100;
        list.push({ tag, cost });
      }
      candidates.set(demand.stationIndex, list);
    }

    const requiredFlow = demands.reduce((n, d) => n + d.slots, 0);
    let assigned: FlowAssignment = assignShiftByFlow(demands, candidates, photographerOrder, requiredFlow);
    const dayPattern = patternStates.get(unit.date);
    if (unit.shift === 1 && dayPattern?.status === "selected" && dayPattern.movementCounts && dayPattern.selection) {
      const firstShiftRows = day.tactic.shifts[0] || [];
      const originPeople: { tag: string; stationIndex: number }[] = [];
      const originTagCounts = new Map<string, number>();
      for (const stationIndex of shootingIndexes) {
        const row = stationPlanAt(firstShiftRows, stations, stationIndex);
        for (const tag of row?.photographers || []) {
          const clean = cleanTag(tag);
          if (!clean) continue;
          originPeople.push({ tag: clean, stationIndex });
          originTagCounts.set(clean, (originTagCounts.get(clean) || 0) + 1);
        }
      }
      const duplicateOrigin = [...originTagCounts.entries()].find(([, count]) => count > 1);
      if (duplicateOrigin) {
        dayPattern.status = "fallback";
        dayPattern.fallbackReason = `${duplicateOrigin[0]} appears more than once in the complete Shift 1 context, so pattern movement-slot ownership cannot be proven; flexible optimization is used.`;
      } else {
        // Locked Shift 2 cells remain exact fixed facts inside the constrained
        // flow. A compatible lock can therefore be honored; an incompatible one
        // simply makes the pattern infeasible and produces the disclosed fallback.
        const patternedDemands = shootingIndexes
          .map((stationIndex) => {
            const lock = prepared.locks.get(cellKey(unit.date, unit.shift, stationIndex));
            return { stationIndex, slots: lock ? lock.photographers.length : prepared.slotsFor(unit.date, unit.shift, stationIndex) };
          })
          .filter((demand) => demand.slots > 0);
        const patternedCandidates = new Map<number, { tag: string; cost: number }[]>();
        for (const demand of patternedDemands) {
          const lock = prepared.locks.get(cellKey(unit.date, unit.shift, demand.stationIndex));
          if (lock) patternedCandidates.set(demand.stationIndex, lock.photographers.map((tag) => ({ tag, cost: 0 })));
          else patternedCandidates.set(demand.stationIndex, [...(candidates.get(demand.stationIndex) || [])]);
        }
        type PatternAttempt = {
          selection: NonNullable<DayPatternState["selection"]>;
          movementCounts: Map<string, number>;
          assignment: FlowAssignment;
          cost: number;
          order: number;
        };
        const attempts: PatternAttempt[] = [];
        let firstFailureCounts = dayPattern.movementCounts;
        const candidateSelections = dayPattern.candidateSelections?.length ? dayPattern.candidateSelections : [dayPattern.selection];
        candidateSelections.forEach((candidateSelection, order) => {
          const counts = movementCountsForPattern(candidateSelection.pattern);
          const patterned = assignPatternedShiftByFlow(counts, originPeople, patternedDemands, patternedCandidates);
          if (!patterned.ok) {
            if (order === 0) firstFailureCounts = counts;
            return;
          }
          let assignmentCost = 0;
          for (const [destination, tags] of patterned.byStation) {
            for (const assignedTag of tags) {
              assignmentCost += (patternedCandidates.get(destination) || []).find((candidate) => candidate.tag === assignedTag)?.cost ?? 100000;
            }
          }
          attempts.push({ selection: candidateSelection, movementCounts: counts, assignment: patterned, cost: assignmentCost, order });
        });
        if (attempts.length) {
          // Operational pattern order remains the default. In automatic mode an
          // alternative valid direction/exact-cover pattern may win only by a
          // material person-level cost margin — for example a real qualification
          // or large fairness advantage — not by an arbitrary tiny tie-break.
          const leading = attempts[0];
          let chosen = leading;
          if (patternMode === "auto") {
            const cheapest = [...attempts].sort((a, b) => a.cost - b.cost || a.order - b.order)[0];
            if (cheapest.selection.pattern.id !== leading.selection.pattern.id && cheapest.cost + 500 < leading.cost) chosen = cheapest;
          }
          const originalSelection = dayPattern.selection;
          assigned = chosen.assignment;
          dayPattern.selection = chosen.selection;
          dayPattern.movementCounts = chosen.movementCounts;
          dayPattern.enforcedMovementSlots = true;
          if (chosen.selection.pattern.id !== originalSelection.pattern.id) {
            const originalSucceeded = attempts.some((attempt) => attempt.selection.pattern.id === originalSelection.pattern.id);
            dayPattern.selectionNote = !originalSucceeded
              ? `The leading pattern ${originalSelection.pattern.label} could not accept a complete assignment under the actual qualifications, locks, availability or Shift 1 ownership; compatible alternative ${chosen.selection.pattern.label} is used instead.`
              : `Alternative pattern ${chosen.selection.pattern.label} provides a materially better person-level fairness/qualification assignment than ${originalSelection.pattern.label} while remaining coverage-compatible.`;
          }
        } else {
          const failureCounts = firstFailureCounts;
          const blockedOrigins = originPeople.filter((person) => ![...failureCounts.keys()].some((key) => {
            const [fromText, toText] = key.split("->");
            if (Number(fromText) !== person.stationIndex) return false;
            const destination = Number(toText);
            return (patternedCandidates.get(destination) || []).some((candidate) => candidate.tag === person.tag);
          })).map((person) => `${person.tag} at ${stations[person.stationIndex]}`);
          const lockedCount = shootingIndexes.filter((stationIndex) => prepared.locks.has(cellKey(unit.date, unit.shift, stationIndex))).length;
          const detail = blockedOrigins.length
            ? ` No compatible outgoing movement slot exists for ${blockedOrigins.slice(0, 4).join(", ")}${blockedOrigins.length > 4 ? ` and ${blockedOrigins.length - 4} more` : ""}.`
            : lockedCount
              ? ` ${lockedCount} locked Shift 2 cell${lockedCount === 1 ? "" : "s"} could not be reconciled with the exact slot capacities.`
              : " The exact edge-capacity flow has no complete simultaneous assignment.";
          dayPattern.status = "fallback";
          dayPattern.fallbackReason = `Equipment qualifications, availability, locks or Shift 1 ownership prevent a complete assignment into the eligible movement-slot patterns.${detail} Flexible optimization is used.`;
        }
      }
    }
    if (!assigned.ok) {
      const rotationNote = rotationExcluded.length
        ? ` Mandatory station rotation excluded ${[...new Set(rotationExcluded.map((entry) => `${entry.tag} at ${stations[entry.stationIndex]}`))].slice(0, 6).join(", ")} because ${rotationExcluded.length === 1 ? "that photographer is" : "they are"} already assigned to the same station on another shift of this day. Adjust conflicting locks, qualifications or staffing and regenerate.`
        : "";
      problems.push(problem(
        "simultaneous-assignment-impossible",
        `No simultaneous assignment satisfies the hard constraints (coverage, availability, qualification, one-station-per-photographer, mandatory station rotation between shifts) on ${unit.date}, shift ${unit.shift + 1}.${rotationNote}`,
        { date: unit.date, shift: unit.shift }
      ));
      continue;
    }

    const generatedForUnit = new Map<number, string[]>();
    for (const stationIndex of shootingIndexes) {
      const key = cellKey(unit.date, unit.shift, stationIndex);
      const stationPlan = stationPlanAt(shift, stations, stationIndex) || blankHyroxStation(stations[stationIndex]);
      const lock = prepared.locks.get(key);
      const generated = (assigned.byStation.get(stationIndex) || []).sort((a, b) =>
        (prepared.rosterIndex.get(a) || 0) - (prepared.rosterIndex.get(b) || 0)
      );
      const after = lock ? [...lock.photographers] : generated;
      const before = beforeByStation.get(stationIndex) || [];
      stationPlan.photographers = after;
      const rowIndex = shift.indexOf(stationPlan);
      if (rowIndex >= 0) shift[rowIndex] = stationPlan;
      else shift.push(stationPlan);
      generatedForUnit.set(stationIndex, after);

      for (const tag of lock ? [] : after) {
        addFact({ tag, stationIndex, date: unit.date, shift: unit.shift, generated: true });
      }
      const targetSlots = lock ? lock.photographers.length : prepared.slotsFor(unit.date, unit.shift, stationIndex);
      cells.push({
        date: unit.date,
        shift: unit.shift,
        stationIndex,
        station: stations[stationIndex],
        before,
        after: [...after],
        changed: !sameList(before, after),
        locked: !!lock,
        required: prepared.stationCfg.get(stationIndex)!.required,
        targetSlots,
      });
    }
    generatedTagsByUnit.set(unitKey(unit.date, unit.shift), generatedForUnit);
  }

  if (problems.length) {
    return { ok: false, problems, cells: [], hyrox: [], changedDates: [], summary, resultFingerprint: "" };
  }

  // Shared exact analysis of the initial plan. The refinement phase below uses
  // deterministic bounded local moves, while the exact analyzer remains the
  // authoritative Review/Analysis calculation for the final result.
  const participation = [...prepared.rosterIndex.keys()].map((tag) => ({
    tag,
    eligible: !!prepared.photoCfg.get(tag)?.eligible,
    unavailable: [...(prepared.photoCfg.get(tag)?.unavailable || [])],
    jumperDates: [...new Set([...prepared.jumperByDate.entries()].filter(([, tags]) => tags.has(tag)).map(([date]) => date))].sort(),
  }));
  const analysisScopeUnits = scopeUnits.map((unit) => ({ date: unit.date, shift: unit.shift }));
  const analysisEvent = () => ({ ...event, hyrox: workingDays });
  const exactBeforeRefinement = calculateHyroxWorkload(analysisEvent(), {
    config: config.workload,
    participation,
    scopeUnits: analysisScopeUnits,
  });

  // Refinement now also owns transition efficiency. Even when the legacy
  // workload toggles are all disabled, two-shift days still benefit from the
  // bounded search for shorter, more parallel and better-balanced handovers.
  // Single-shift-only scopes keep the prior behavior: no hidden refinement
  // objective runs when every workload refinement preference is disabled.
  const switchScheduleSupported = !isYoungstarsEventType(event.type);
  const transitionScopePresent = switchScheduleSupported && [...new Set(scopeUnits.map((unit) => unit.date))]
    .some((date) => (workingByDate.get(date)?.tactic.shifts.length || 0) >= 2);
  const refinementEnabled = !!(
    config.options.balanceWorkingHours ||
    config.options.balanceWeightedWorkload ||
    config.options.avoidHardStationSequences ||
    transitionScopePresent
  );
  let refinementEvaluations = 0;
  let refinementChanges = 0;
  let refinementBudgetExhausted = false;
  let refinementImproved = false;
  let refinementTradeoffNote: string | undefined;

  if (refinementEnabled && cells.some((cell) => !cell.locked && cell.after.length)) {
    interface RefinePosition {
      cellIndex: number;
      slot: number;
      date: string;
      shift: number;
      stationIndex: number;
      tag: string;
      minutes: number;
      weightedCentiminutes: number;
      hard: boolean;
    }
    interface RefineFact {
      tag: string;
      date: string;
      shift: number;
      stationIndex: number;
      hard: boolean;
    }

    const exactItems = new Map<string, { netMinutes: number; weightedCentiminutes: number }>();
    for (const row of exactBeforeRefinement.rows) {
      for (const day of row.days) for (const item of day.assignments) {
        exactItems.set(item.id, { netMinutes: item.netMinutes, weightedCentiminutes: item.weightedCentiminutes });
      }
    }
    const positions: RefinePosition[] = [];
    cells.forEach((cell, cellIndex) => {
      if (cell.locked) return;
      cell.after.forEach((tag, slot) => {
        const estimate = estimateAssignment(cell.date, cell.shift, cell.stationIndex);
        const exact = exactItems.get(`primary|${cell.date}|${cell.shift}|${cell.stationIndex}|${tag}`);
        positions.push({
          cellIndex,
          slot,
          date: cell.date,
          shift: cell.shift,
          stationIndex: cell.stationIndex,
          tag,
          // Exact initial net/weighted values include applicable configured
          // breaks. They are then treated as position estimates during ownership
          // refinement; this is deterministic and usually exact for single-owner
          // stations, while inferred multi-owner attribution remains approximate.
          minutes: exact?.netMinutes ?? estimate.minutes,
          weightedCentiminutes: exact?.weightedCentiminutes ?? estimate.minutes * (estimate.multiplierCenti ?? 0),
          hard: estimate.difficulty !== null && estimate.difficulty >= 4,
        });
      });
    });

    // Exact constant context: locked and unselected assignments are already in
    // the shared analysis. Subtracting the initial mutable-position estimates
    // leaves a fixed base to which current position choices are added. Break and
    // cover effects are constant for this bounded pass because it changes only
    // primary ownership, never break/cover structure.
    const initialPositionNet = new Map<string, number>();
    const initialPositionWeighted = new Map<string, number>();
    for (const pos of positions) {
      initialPositionNet.set(pos.tag, (initialPositionNet.get(pos.tag) || 0) + pos.minutes);
      initialPositionWeighted.set(pos.tag, (initialPositionWeighted.get(pos.tag) || 0) + pos.weightedCentiminutes);
    }
    const baseTotals = new Map<string, { net: number; weighted: number; hard: number }>();
    for (const row of exactBeforeRefinement.rows) {
      baseTotals.set(row.tag, {
        net: Math.max(0, row.netMinutes - (initialPositionNet.get(row.tag) || 0)),
        weighted: Math.max(0, row.weightedCentiminutes - (initialPositionWeighted.get(row.tag) || 0)),
        hard: Math.max(0, row.hardAssignments - positions.filter((pos) => pos.tag === row.tag && pos.hard).length),
      });
    }
    for (const tag of prepared.rosterIndex.keys()) {
      if (!baseTotals.has(tag)) baseTotals.set(tag, { net: 0, weighted: 0, hard: 0 });
    }

    const mutableItemIds = new Set(positions.map((pos) => `primary|${pos.date}|${pos.shift}|${pos.stationIndex}|${pos.tag}`));
    const fixedDayBase = new Map<string, number>();
    for (const row of exactBeforeRefinement.rows) {
      for (const day of row.days) for (const item of day.assignments) {
        if (item.role !== "primary" || mutableItemIds.has(item.id)) continue;
        const key = `${row.tag}|${day.date}`;
        fixedDayBase.set(key, (fixedDayBase.get(key) || 0) + item.netMinutes);
      }
    }

    const opportunities = new Map<string, number>();
    for (const tag of prepared.rosterIndex.keys()) {
      const cfg = prepared.photoCfg.get(tag)!;
      let count = 0;
      for (const unit of scopeUnits) {
        if (!cfg.eligible) continue;
        if (cfg.unavailable.includes(unitKey(unit.date, unit.shift))) continue;
        if (prepared.jumperByDate.get(unit.date)?.has(tag)) continue;
        count++;
      }
      opportunities.set(tag, Math.max(1, count));
    }

    const fixedFacts: RefineFact[] = [];
    for (const originalDay of prepared.days) {
      originalDay.tactic.shifts.forEach((shiftRows, shiftIndex) => {
        shiftRows.forEach((stationPlan) => {
          const stationIndex = conceptualStationIndex(stations, stationPlan.station);
          if (!shootingIndexes.includes(stationIndex)) return;
          const key = cellKey(originalDay.date, shiftIndex, stationIndex);
          const lock = prepared.locks.get(key);
          const source = scopeCellSet.has(key) ? (lock ? lock.photographers : []) : (stationPlan.photographers || []);
          for (const tag of source) {
            if (prepared.rosterIndex.has(tag)) {
              fixedFacts.push({ tag, date: originalDay.date, shift: shiftIndex, stationIndex, hard: isHardStation(stationIndex) });
            }
          }
        });
      });
    }

    // SG-21 transition-aware objective. Candidate evaluation uses the same
    // movement-graph/coverage/jumper scheduler as final plan generation, but
    // only its dimensionless stage/complexity proxy — no invented walking time.
    // Results are memoized because local search repeatedly evaluates unchanged
    // neighborhoods. The assignment context includes locked and out-of-scope
    // facts plus the current mutable positions, never the stale initial cells.
    const transitionEvaluationCache = new Map<string, { score: number; blocking: number }>();
    const transitionEfficiencyEvaluation = () => {
      const byDate = new Map<string, Map<number, Map<number, string[]>>>();
      const addAssignment = (tag: string, date: string, shift: number, stationIndex: number) => {
        if (!shootingIndexes.includes(stationIndex)) return;
        if (!byDate.has(date)) byDate.set(date, new Map());
        const byShift = byDate.get(date)!;
        if (!byShift.has(shift)) byShift.set(shift, new Map());
        const byStation = byShift.get(shift)!;
        if (!byStation.has(stationIndex)) byStation.set(stationIndex, []);
        const list = byStation.get(stationIndex)!;
        if (!list.includes(tag)) list.push(tag);
      };
      for (const fact of fixedFacts) addAssignment(fact.tag, fact.date, fact.shift, fact.stationIndex);
      for (const pos of positions) addAssignment(pos.tag, pos.date, pos.shift, pos.stationIndex);
      let score = 0;
      let blocking = 0;
      const dates = [...new Set(scopeUnits.map((unit) => unit.date))].sort();
      for (const date of dates) {
        const day = workingByDate.get(date);
        if (!day || day.tactic.shifts.length < 2) continue;
        const byShift = byDate.get(date) || new Map<number, Map<number, string[]>>();
        const shiftRows = (shift: number) => shootingIndexes.map((stationIndex) => {
          const existingRow = (day.tactic.shifts[shift] || []).find((row) => conceptualStationIndex(stations, row.station) === stationIndex);
          return {
            station: stations[stationIndex],
            photographers: [...(byShift.get(shift)?.get(stationIndex) || [])].sort(),
            ls: [],
            breaks: existingRow?.breaks || [],
            cover: [],
          };
        });
        const timing = { ...(config.workload?.timing || {}), ...((config.workload?.dayOverrides || {})[date] || {}) };
        const jumpers = [...(prepared.jumperByDate.get(date) || [])].sort();
        const first = shiftRows(0);
        const second = shiftRows(1);
        const cacheKey = canon({ date, first, second, jumpers, handoverTime: timing.handoverTime || "" });
        if (!transitionEvaluationCache.has(cacheKey)) {
          const plan = planHyroxTransition({
            date,
            stations,
            shootingIndexes,
            shift1: first,
            shift2: second,
            jumpers,
            breaks: day.tactic.breaks,
            handoverTime: timing.handoverTime,
            preferredPattern: preferredTransitionPatternFor(date, first, second),
          });
          transitionEvaluationCache.set(cacheKey, { score: plan.efficiencyScore, blocking: plan.issues.length });
        }
        const evaluation = transitionEvaluationCache.get(cacheKey)!;
        score += evaluation.score;
        blocking += evaluation.blocking;
        const dayPattern = patternStates.get(date);
        if (dayPattern?.enforcedMovementSlots && dayPattern.movementCounts) {
          const mismatch = movementMismatchForRows(dayPattern.movementCounts, first, second);
          if (mismatch) {
            // Pattern adherence is a strong operational objective, not an
            // absolute excuse for a materially unfair roster. The penalty keeps
            // near-ties inside the selected slots, while a large fairness gain
            // can still move to another valid pattern/flexible arrangement and
            // is then explicitly disclosed as a fallback.
            score += mismatch * 500;
          }
        }
      }
      return { score, blocking };
    };

    const unitUsage = (omitPositions: Set<number>) => {
      const usage = new Map<string, Set<string>>();
      const add = (tag: string, date: string, shift: number) => {
        const key = unitKey(date, shift);
        if (!usage.has(key)) usage.set(key, new Set());
        usage.get(key)!.add(tag);
      };
      for (const fact of fixedFacts) add(fact.tag, fact.date, fact.shift);
      positions.forEach((pos, index) => {
        if (!omitPositions.has(index)) add(pos.tag, pos.date, pos.shift);
      });
      return usage;
    };

    // HARD CONSTRAINT — mandatory station rotation. A candidate ownership is
    // invalid if the photographer already holds the same station on a different
    // shift of the same day anywhere in the event context: fixed locked or
    // out-of-scope facts, or current mutable positions other than the ones
    // being moved. No objective improvement can ever excuse it.
    const violatesSameDayRotation = (tag: string, pos: RefinePosition, omit: Set<number>) => {
      for (const fact of fixedFacts) {
        if (fact.tag === tag && fact.stationIndex === pos.stationIndex && fact.date === pos.date && fact.shift !== pos.shift) return true;
      }
      for (let index = 0; index < positions.length; index++) {
        if (omit.has(index)) continue;
        const other = positions[index];
        if (other.tag === tag && other.stationIndex === pos.stationIndex && other.date === pos.date && other.shift !== pos.shift) return true;
      }
      return false;
    };

    const canAssign = (tag: string, pos: RefinePosition, posIndex: number, usage: Map<string, Set<string>>, extraOmit = -1) => {
      const cfg = prepared.photoCfg.get(tag);
      if (!cfg?.eligible) return false;
      if (cfg.unavailable.includes(unitKey(pos.date, pos.shift))) return false;
      if (prepared.jumperByDate.get(pos.date)?.has(tag)) return false;
      if (cfg.allowedStations !== null && !cfg.allowedStations.includes(pos.stationIndex)) return false;
      const omit = new Set<number>([posIndex]);
      if (extraOmit >= 0) omit.add(extraOmit);
      if (violatesSameDayRotation(tag, pos, omit)) return false;
      return !usage.get(unitKey(pos.date, pos.shift))?.has(tag);
    };

    const evaluateDetailed = () => {
      const totals = new Map<string, { net: number; weighted: number; hard: number }>();
      for (const [tag, base] of baseTotals) totals.set(tag, { ...base });
      for (const pos of positions) {
        const total = totals.get(pos.tag)!;
        total.net += pos.minutes;
        total.weighted += pos.weightedCentiminutes;
        if (pos.hard) total.hard++;
      }

      // Transparent normalized multi-objective scoring. All fairness terms are
      // dimensionless relative deviations from the comparable-team mean, so
      // minutes, workload points and repetition counts are never mixed raw.
      //
      // Exchange rates (documented, deliberate):
      // - A fairness term of 1.0 corresponds to one photographer deviating 10%
      //   from the comparable mean in one dimension (deviation^2 = 0.01, x100).
      // - One consecutive-day repetition costs 240: only worth accepting when it
      //   repairs a very large fairness deviation (~49% max-deviation scale).
      //   This makes zero consecutive repetitions the preferred outcome without
      //   turning repetition avoidance into an unconditional hard constraint.
      // - Same-day repetition is a hard constraint and impossible here; it is
      //   counted for disclosure only. Separated repetition costs 40: strictly
      //   weaker than the consecutive-day penalty, matching TL priority.
      // - Hard-station concentration, long single days and equipment/preservation
      //   remain secondary: small coefficients that break near-ties but cannot
      //   dominate the three primary objectives.
      let minuteTerm = 0;
      let weightedTerm = 0;
      let hardTerm = 0;
      const fullOpportunityTags = new Set([...totals.keys()].filter((tag) => (opportunities.get(tag) || 0) >= scopeUnits.length));
      const fairnessTags = fullOpportunityTags.size ? fullOpportunityTags : new Set(totals.keys());
      const fairnessList = [...fairnessTags].map((tag) => totals.get(tag)!);
      const meanNet = fairnessList.length ? fairnessList.reduce((sum, total) => sum + total.net, 0) / fairnessList.length : 0;
      const meanWeighted = fairnessList.length ? fairnessList.reduce((sum, total) => sum + total.weighted, 0) / fairnessList.length : 0;
      let meanSqNetDev = 0;
      let meanSqWeightedDev = 0;
      let maxNetDev = 0;
      let maxWeightedDev = 0;
      let fairnessCount = 0;
      let minNet = Number.POSITIVE_INFINITY;
      let maxNet = 0;
      let minWeighted = Number.POSITIVE_INFINITY;
      let maxWeighted = 0;
      for (const [tag, total] of totals) {
        const opportunity = opportunities.get(tag) || 1;
        const normalizedHours = (total.net / opportunity) / 60;
        const normalizedWeightedHours = (total.weighted / 100 / opportunity) / 60;
        const absoluteHours = total.net / 60;
        const absoluteWeightedHours = total.weighted / 6000;
        // Per-availability load penalties remain for every photographer so a
        // part-event photographer is never overloaded relative to their own
        // availability; they are small absolute terms, not fairness comparisons.
        minuteTerm += normalizedHours * normalizedHours + absoluteHours * absoluteHours * 0.5;
        weightedTerm += normalizedWeightedHours * normalizedWeightedHours + absoluteWeightedHours * absoluteWeightedHours * 0.5;
        hardTerm += total.hard * total.hard;
        if (fairnessTags.has(tag)) {
          minNet = Math.min(minNet, total.net);
          maxNet = Math.max(maxNet, total.net);
          minWeighted = Math.min(minWeighted, total.weighted);
          maxWeighted = Math.max(maxWeighted, total.weighted);
          if (meanNet > 0) {
            const dev = total.net / meanNet - 1;
            meanSqNetDev += dev * dev;
            maxNetDev = Math.max(maxNetDev, Math.abs(dev));
          }
          if (meanWeighted > 0) {
            const dev = total.weighted / meanWeighted - 1;
            meanSqWeightedDev += dev * dev;
            maxWeightedDev = Math.max(maxWeightedDev, Math.abs(dev));
          }
          fairnessCount++;
        }
      }
      if (fairnessCount > 1) {
        meanSqNetDev /= fairnessCount;
        meanSqWeightedDev /= fairnessCount;
      } else {
        meanSqNetDev = 0;
        meanSqWeightedDev = 0;
      }
      // Mean-squared deviation distributes load across the team; the squared
      // maximum deviation additionally implements minimax fairness so one
      // photographer cannot carry a disproportionate share while averages look
      // balanced. Net minutes and weighted workload stay separate dimensions:
      // difficulty weighting can never conceal excessive hours or vice versa.
      const normalizedNetFairness = (meanSqNetDev + maxNetDev * maxNetDev) * 100;
      const normalizedWeightedFairness = (meanSqWeightedDev + maxWeightedDev * maxWeightedDev) * 100;
      const netSpreadHours = Number.isFinite(minNet) ? (maxNet - minNet) / 60 : 0;
      const weightedSpreadHours = Number.isFinite(minWeighted) ? (maxWeighted - minWeighted) / 6000 : 0;

      const dayTotals = new Map(fixedDayBase);
      for (const pos of positions) {
        const key = `${pos.tag}|${pos.date}`;
        dayTotals.set(key, (dayTotals.get(key) || 0) + pos.minutes);
      }
      let longDayTerm = 0;
      for (const minutes of dayTotals.values()) {
        const hours = minutes / 60;
        longDayTerm += hours * hours;
      }

      const allFacts: RefineFact[] = [
        ...fixedFacts,
        ...positions.map((pos) => ({ tag: pos.tag, date: pos.date, shift: pos.shift, stationIndex: pos.stationIndex, hard: pos.hard })),
      ];
      const byDayStation = new Map<string, Set<number>>();
      const datesByStation = new Map<string, Set<string>>();
      for (const fact of allFacts) {
        const dayKey = JSON.stringify([fact.tag, fact.stationIndex, fact.date]);
        if (!byDayStation.has(dayKey)) byDayStation.set(dayKey, new Set());
        byDayStation.get(dayKey)!.add(fact.shift);
        const stationKey = JSON.stringify([fact.tag, fact.stationIndex]);
        if (!datesByStation.has(stationKey)) datesByStation.set(stationKey, new Set());
        datesByStation.get(stationKey)!.add(fact.date);
      }
      let sameDayRepeats = 0;
      for (const shifts of byDayStation.values()) if (shifts.size > 1) sameDayRepeats += shifts.size - 1;
      let consecutiveRepeats = 0;
      let separateRepeats = 0;
      for (const dates of datesByStation.values()) {
        const sorted = [...dates].sort();
        for (let i = 1; i < sorted.length; i++) {
          if (addDaysYmd(sorted[i - 1], 1) === sorted[i]) consecutiveRepeats++;
          else separateRepeats++;
        }
      }

      let hardShiftSequences = 0;
      let hardDaySequences = 0;
      let pushPullPairs = 0;
      const hardByPersonDateShift = new Map<string, boolean>();
      const hardCountByPersonDate = new Map<string, number>();
      const stationsByPersonDateShift = new Map<string, Set<number>>();
      for (const fact of allFacts) {
        const key = JSON.stringify([fact.tag, fact.date, fact.shift]);
        if (fact.hard) hardByPersonDateShift.set(key, true);
        if (!stationsByPersonDateShift.has(key)) stationsByPersonDateShift.set(key, new Set());
        stationsByPersonDateShift.get(key)!.add(fact.stationIndex);
        if (fact.hard) {
          const dayKey = JSON.stringify([fact.tag, fact.date]);
          hardCountByPersonDate.set(dayKey, (hardCountByPersonDate.get(dayKey) || 0) + 1);
        }
      }
      for (const [key] of hardByPersonDateShift) {
        const [tag, date, shiftText] = JSON.parse(key) as [string, string, string];
        const shift = Number(shiftText);
        if (hardByPersonDateShift.has(JSON.stringify([tag, date, shift + 1]))) hardShiftSequences++;
        if (hardCountByPersonDate.has(JSON.stringify([tag, addDaysYmd(date, 1)]))) hardDaySequences++;
        const here = stationsByPersonDateShift.get(key) || new Set<number>();
        const following = stationsByPersonDateShift.get(JSON.stringify([tag, date, shift + 1])) || new Set<number>();
        for (const a of here) for (const b of following) {
          const aa = stations[a].toLowerCase();
          const bb = stations[b].toLowerCase();
          if ((aa.includes("sled push") && bb.includes("sled pull")) || (aa.includes("sled pull") && bb.includes("sled push"))) pushPullPairs++;
        }
      }

      // Refinement must not quietly sacrifice the existing rotation preferences
      // while chasing fairness. Use the same deterministic equipment and
      // preservation vocabulary as the initial flow costs; these remain soft
      // penalties, never invented hard constraints.
      let equipmentTerm = 0;
      let preservationTerm = 0;
      for (const pos of positions) {
        if (config.options.preferEquipmentFit) {
          const fit = fitForTag(pos.tag, pos.stationIndex);
          if (fit === "red") equipmentTerm += 350;
          else if (fit === "yellow") equipmentTerm += 75;
          else if (fit === "green") equipmentTerm -= 30;
        }
        if (config.options.preserveExisting && !(cells[pos.cellIndex].before || []).includes(pos.tag)) {
          preservationTerm += 100;
        }
      }

      void sameDayRepeats; // hard-constrained to zero within mutable context; counted above for disclosure only
      // Transition efficiency is a major joint objective, not a post-processing
      // afterthought. The coefficient keeps it comparable with the normalized
      // fairness dimensions: meaningful serialization/batching changes matter,
      // while a tiny proxy difference cannot erase a large fairness regression.
      const transitionEvaluation = switchScheduleSupported ? transitionEfficiencyEvaluation() : { score: 0, blocking: 0 };
      const transitionTerm = transitionEvaluation.score * 0.3;
      const nonTransitionTerm = normalizedNetFairness * 12 + normalizedWeightedFairness * 8 + minuteTerm * 2 + weightedTerm * 1.5 + netSpreadHours * 30 + weightedSpreadHours * 25 + hardTerm * 6 + longDayTerm * 4 +
        consecutiveRepeats * 240 + separateRepeats * 40 +
        hardShiftSequences * 350 + hardDaySequences * 180 + pushPullPairs * 150 + equipmentTerm + preservationTerm;
      return { total: nonTransitionTerm + transitionTerm, nonTransitionTerm, transitionTerm, transitionBlocking: transitionEvaluation.blocking };
    };
    const initialObjectiveDetails = evaluateDetailed();

    const burden = () => {
      const totals = new Map<string, number>();
      for (const [tag, base] of baseTotals) totals.set(tag, (base.net / 100) + (base.weighted / 100));
      for (const pos of positions) totals.set(pos.tag, (totals.get(pos.tag) || 0) + pos.minutes / 100 + pos.weightedCentiminutes / 100);
      return totals;
    };

    const MAX_REFINEMENT_EVALUATIONS = 1200;
    const MAX_REFINEMENT_CHANGES = 28;
    while (refinementChanges < MAX_REFINEMENT_CHANGES && refinementEvaluations < MAX_REFINEMENT_EVALUATIONS) {
      const currentDetails = evaluateDetailed();
      const currentObjective = currentDetails.total;
      // Transition infeasibility is a hard constraint once a feasible current
      // candidate exists: fairness can never purchase a coverage-invalid or
      // resource-invalid handover. If the initial bounded assignment is itself
      // invalid, refinement may still move monotonically toward fewer blocking
      // transition issues; final independent validation remains authoritative.
      const transitionCandidateRejected = (details: ReturnType<typeof evaluateDetailed>) =>
        details.transitionBlocking > currentDetails.transitionBlocking ||
        (currentDetails.transitionBlocking === 0 && details.transitionBlocking > 0);
      const totals = burden();
      const ranked = [...prepared.rosterIndex.keys()]
        .filter((tag) => prepared.photoCfg.get(tag)?.eligible)
        .sort((a, b) => ((totals.get(b) || 0) / (opportunities.get(b) || 1)) - ((totals.get(a) || 0) / (opportunities.get(a) || 1)) || a.localeCompare(b));
      const donors = ranked.slice(0, 8);
      const receivers = [...ranked].reverse().slice(0, 12);
      let best: { type: "move" | "swap"; a: number; b: number; tag: string; objective: number } | null = null;

      const considerMove = (positionIndex: number, receiver: string) => {
        if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS) return;
        const pos = positions[positionIndex];
        if (receiver === pos.tag) return;
        const usage = unitUsage(new Set([positionIndex]));
        if (!canAssign(receiver, pos, positionIndex, usage)) return;
        const before = pos.tag;
        pos.tag = receiver;
        refinementEvaluations++;
        const details = evaluateDetailed();
        const objective = details.total;
        pos.tag = before;
        if (!transitionCandidateRejected(details) && objective < currentObjective - 0.000001 && (!best || objective < best.objective)) {
          best = { type: "move", a: positionIndex, b: -1, tag: receiver, objective };
        }
      };
      const considerSwap = (ai: number, bi: number) => {
        if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS || ai === bi) return;
        const a = positions[ai];
        const b = positions[bi];
        if (a.tag === b.tag) return;
        const usage = unitUsage(new Set([ai, bi]));
        if (!canAssign(b.tag, a, ai, usage, bi) || !canAssign(a.tag, b, bi, usage, ai)) return;
        const at = a.tag;
        const bt = b.tag;
        a.tag = bt;
        b.tag = at;
        refinementEvaluations++;
        const details = evaluateDetailed();
        const objective = details.total;
        a.tag = at;
        b.tag = bt;
        if (!transitionCandidateRejected(details) && objective < currentObjective - 0.000001 && (!best || objective < best.objective)) {
          best = { type: "swap", a: ai, b: bi, tag: "", objective };
        }
      };

      const donorPositions = positions
        .map((pos, index) => ({ pos, index }))
        .filter(({ pos }) => donors.includes(pos.tag))
        .sort((a, b) => b.pos.weightedCentiminutes - a.pos.weightedCentiminutes || a.pos.stationIndex - b.pos.stationIndex || a.pos.slot - b.pos.slot)
        .slice(0, 50);
      for (const { index } of donorPositions) {
        for (const receiver of receivers) considerMove(index, receiver);
        if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS) break;
      }

      // A bounded swap pass handles cases where the best lower-load candidate
      // already holds a same-shift assignment, making a direct move impossible.
      const highPositions = positions.map((pos, index) => ({ pos, index }))
        .sort((a, b) => b.pos.weightedCentiminutes - a.pos.weightedCentiminutes || a.index - b.index)
        .slice(0, 30);
      const lowPositions = positions.map((pos, index) => ({ pos, index }))
        .filter(({ pos }) => receivers.includes(pos.tag))
        .sort((a, b) => a.pos.weightedCentiminutes - b.pos.weightedCentiminutes || a.index - b.index)
        .slice(0, 30);
      for (const a of highPositions) {
        for (const b of lowPositions) considerSwap(a.index, b.index);
        if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS) break;
      }

      // Targeted consecutive-day repetition repair. The burden-ranked passes
      // above optimize fairness but only incidentally inspect the assignments
      // that actually create repetitions. Because consecutive-day repetition is
      // a primary objective, positions whose station already occurs on a
      // calendar-adjacent day (in either mutable or fixed/locked context) are
      // explicitly tried against every eligible receiver, plus cross-day swaps
      // with positions on the adjacent days. All candidates flow through the
      // same evaluateDetailed() and canAssign() hard-constraint gate, so a repair is
      // only ever accepted when it improves the complete event objective.
      {
        const occurrenceDates = new Map<string, Set<string>>();
        const noteOccurrence = (tag: string, stationIndex: number, date: string) => {
          const key = `${tag}|${stationIndex}`;
          if (!occurrenceDates.has(key)) occurrenceDates.set(key, new Set());
          occurrenceDates.get(key)!.add(date);
        };
        for (const fact of fixedFacts) noteOccurrence(fact.tag, fact.stationIndex, fact.date);
        for (const pos of positions) noteOccurrence(pos.tag, pos.stationIndex, pos.date);
        const repeatInvolved: number[] = [];
        positions.forEach((pos, index) => {
          const dates = occurrenceDates.get(`${pos.tag}|${pos.stationIndex}`);
          if (!dates) return;
          if (dates.has(addDaysYmd(pos.date, 1)) || dates.has(addDaysYmd(pos.date, -1))) repeatInvolved.push(index);
        });
        if (repeatInvolved.length) {
          const allReceivers = [...prepared.rosterIndex.keys()]
            .filter((tag) => prepared.photoCfg.get(tag)?.eligible)
            .sort((a, b) => a.localeCompare(b));
          for (const index of repeatInvolved) {
            for (const receiver of allReceivers) considerMove(index, receiver);
            if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS) break;
          }
          // Cross-day swaps: exchange the repeat-involved assignment with an
          // assignment on the adjacent day so the photographer rotates off the
          // repeated station entirely instead of merely reshuffling same-day load.
          for (const index of repeatInvolved) {
            if (refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS) break;
            const pos = positions[index];
            const partners = positions
              .map((other, otherIndex) => ({ other, otherIndex }))
              .filter(({ other, otherIndex }) => otherIndex !== index && (other.date === addDaysYmd(pos.date, 1) || other.date === addDaysYmd(pos.date, -1)))
              .sort((a, b) => a.other.date.localeCompare(b.other.date) || a.other.shift - b.other.shift || a.otherIndex - b.otherIndex)
              .slice(0, 12);
            for (const { otherIndex } of partners) considerSwap(index, otherIndex);
          }
        }
      }

      const chosen = best as { type: "move" | "swap"; a: number; b: number; tag: string; objective: number } | null;
      if (!chosen) break;
      if (chosen.type === "move") positions[chosen.a].tag = chosen.tag;
      else {
        const at = positions[chosen.a].tag;
        positions[chosen.a].tag = positions[chosen.b].tag;
        positions[chosen.b].tag = at;
      }
      refinementChanges++;
      refinementImproved = true;
    }
    const finalObjectiveDetails = evaluateDetailed();
    if (refinementImproved) {
      const fairnessDelta = finalObjectiveDetails.nonTransitionTerm - initialObjectiveDetails.nonTransitionTerm;
      const transitionDelta = finalObjectiveDetails.transitionTerm - initialObjectiveDetails.transitionTerm;
      if (fairnessDelta > 0.5 && transitionDelta < -0.5) {
        refinementTradeoffNote = "Trade-off disclosure: the net bounded refinement favored a simpler or more parallel transition at the expense of part of the fairness/preference objective. Compare the fairness comparison with the Switch schedule preview before Apply.";
      } else if (fairnessDelta < -0.5 && transitionDelta > 0.5) {
        refinementTradeoffNote = "Trade-off disclosure: the net bounded refinement favored fairness or another rotation preference at the expense of a more complex transition. Compare the fairness comparison with the Switch schedule preview before Apply.";
      }
    }
    refinementBudgetExhausted = refinementEvaluations >= MAX_REFINEMENT_EVALUATIONS || refinementChanges >= MAX_REFINEMENT_CHANGES;

    if (refinementImproved) {
      for (const pos of positions) {
        cells[pos.cellIndex].after[pos.slot] = pos.tag;
      }
      for (const cell of cells) {
        if (cell.locked) continue;
        cell.changed = !sameList(cell.before, cell.after);
        const shift = workingByDate.get(cell.date)!.tactic.shifts[cell.shift];
        const plan = stationPlanAt(shift, stations, cell.stationIndex);
        if (plan) plan.photographers = [...cell.after];
      }
    }
  }

  const exactAfterRefinement = calculateHyroxWorkload(analysisEvent(), {
    config: config.workload,
    participation,
    scopeUnits: analysisScopeUnits,
  });
  summary.workloadIntelligence = exactAfterRefinement;

  // Current-vs-generated fairness comparison. The pre-generation tactic is the
  // untouched prepared input; both sides use the identical calculation, scope,
  // participation and workload configuration, so only equivalent data is ever
  // compared. A sparse pre-existing tactic is flagged unreliable rather than
  // presented as a deceptively "light" baseline.
  const currentAnalysis = calculateHyroxWorkload({ ...event, hyrox: prepared.days }, {
    config: config.workload,
    participation,
    scopeUnits: analysisScopeUnits,
  });
  const currentMetrics = summarizeFairnessMetrics(currentAnalysis);
  const generatedMetrics = summarizeFairnessMetrics(exactAfterRefinement);
  const currentPrimaryMinutes = currentAnalysis.rows.reduce((sum, row) => sum + row.primaryMinutes, 0);
  const generatedPrimaryMinutes = exactAfterRefinement.rows.reduce((sum, row) => sum + row.primaryMinutes, 0);
  const currentReliable = currentMetrics.comparableCount >= 2 && currentPrimaryMinutes >= generatedPrimaryMinutes * 0.5;
  summary.fairness = {
    current: currentMetrics,
    generated: generatedMetrics,
    currentReliable,
    targets: evaluateFairnessTargets(generatedMetrics),
    note: currentReliable
      ? "Both columns use the identical calculation, scope and assumptions. Generated values describe the proposal only; nothing is applied until the Team Leader applies it."
      : "The existing tactic is too incomplete for a meaningful baseline comparison; its lower numbers reflect missing assignments, not fairness.",
  };

  summary.optimization = {
    strategy: "bounded-deterministic-refinement",
    evaluations: refinementEvaluations,
    acceptedChanges: refinementChanges,
    budgetExhausted: refinementBudgetExhausted,
    beforeNetSpreadMinutes: exactBeforeRefinement.stats.netSpreadMinutes,
    afterNetSpreadMinutes: exactAfterRefinement.stats.netSpreadMinutes,
    beforeWeightedSpreadCentiminutes: exactBeforeRefinement.stats.weightedSpreadCentiminutes,
    afterWeightedSpreadCentiminutes: exactAfterRefinement.stats.weightedSpreadCentiminutes,
    tradeoffNote: refinementTradeoffNote,
    note: refinementEnabled
      ? refinementImproved
        ? "Bounded deterministic local refinement improved the combined fairness/transition multi-objective score while preserving validated hard constraints; inspect the fairness comparison and transition preview because this is not a claimed global optimum."
        : "No valid bounded move improved the joint fairness/transition objective without sacrificing another objective or violating hard constraints; this is not a claimed global optimum."
      : "Workload balancing preferences were disabled and no supported Shift 1 → Shift 2 transition boundary exists, so no refinement pass ran.",
  };

  // Post-generation hard validation. This is deliberately independent of the
  // solver path so invalid output cannot be excused by a solver bookkeeping bug.
  for (const unit of scopeUnits) {
    const used = new Map<string, number>();
    const shift = workingByDate.get(unit.date)!.tactic.shifts[unit.shift];
    for (const stationIndex of shootingIndexes) {
      const key = cellKey(unit.date, unit.shift, stationIndex);
      const lock = prepared.locks.get(key);
      const plan = stationPlanAt(shift, stations, stationIndex);
      const actual = plan?.photographers || [];
      const target = lock ? lock.photographers.length : prepared.slotsFor(unit.date, unit.shift, stationIndex);
      if (actual.length !== target) {
        problems.push(problem("validation-slot-count", `${stations[stationIndex]} has ${actual.length} photographer${actual.length === 1 ? "" : "s"} instead of the required ${target} on ${unit.date}, shift ${unit.shift + 1}.`, { date: unit.date, shift: unit.shift, stationIndex }));
      }
      if (lock && !sameList(actual, lock.photographers)) {
        problems.push(problem("validation-lock-changed", `Locked assignment at ${stations[stationIndex]} would not remain unchanged.`, { date: unit.date, shift: unit.shift, stationIndex }));
      }
      for (const tag of actual) {
        const cfg = prepared.photoCfg.get(tag);
        if (!cfg?.eligible || cfg.unavailable.includes(unitKey(unit.date, unit.shift))) {
          problems.push(problem("validation-hard-constraint", `${tag} violates an eligibility or availability hard constraint.`, { date: unit.date, shift: unit.shift, stationIndex, subject: tag }));
        }
        if (prepared.jumperByDate.get(unit.date)?.has(tag)) {
          problems.push(problem("validation-jumper-primary", `${tag} is in the confirmed jumper pool and cannot hold a primary station on ${unit.date}.`, { date: unit.date, shift: unit.shift, stationIndex, subject: tag }));
        }
        if (cfg?.allowedStations !== null && cfg && !cfg.allowedStations.includes(stationIndex)) {
          problems.push(problem("validation-qualification", `${tag} violates the explicit station qualification restriction.`, { date: unit.date, shift: unit.shift, stationIndex, subject: tag }));
        }
        const prior = used.get(tag);
        if (prior !== undefined && prior !== stationIndex) {
          problems.push(problem("validation-simultaneous", `${tag} is assigned to two primary stations in the same shift.`, { date: unit.date, shift: unit.shift, stationIndex, subject: tag }));
        }
        used.set(tag, stationIndex);
      }
    }
  }
  // HARD CONSTRAINT validation — mandatory station rotation. Validation covers
  // every shift of each scope-touched day, including locked cells and shifts
  // outside the selected scope, so a generated rotation can never inherit or
  // preserve a same-day station repetition on a day it touches. Because the
  // generator itself can never create one, any violation found here originates
  // in conflicting locked or pre-existing assignments and is infeasible: it is
  // reported with the affected photographer, date, station and shifts rather
  // than silently relaxed.
  const scopedDates = [...new Set(scopeUnits.map((unit) => unit.date))].sort();
  for (const date of scopedDates) {
    const day = workingByDate.get(date)!;
    const occurrences = new Map<string, Map<number, Set<number>>>();
    day.tactic.shifts.forEach((shiftRows, shiftIndex) => {
      shiftRows.forEach((stationPlan) => {
        const stationIndex = conceptualStationIndex(stations, stationPlan.station);
        if (!shootingIndexes.includes(stationIndex)) return;
        for (const tag of stationPlan.photographers || []) {
          if (!occurrences.has(tag)) occurrences.set(tag, new Map());
          const byStation = occurrences.get(tag)!;
          if (!byStation.has(stationIndex)) byStation.set(stationIndex, new Set());
          byStation.get(stationIndex)!.add(shiftIndex);
        }
      });
    });
    for (const [tag, byStation] of [...occurrences.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      for (const [stationIndex, shifts] of [...byStation.entries()].sort(([a], [b]) => a - b)) {
        if (shifts.size <= 1) continue;
        const shiftList = [...shifts].sort((a, b) => a - b).map((shift) => `shift ${shift + 1}`).join(" and ");
        problems.push(problem(
          "same-day-station-repetition",
          `${tag} is assigned to ${stations[stationIndex]} in ${shiftList} on ${date}. Same-day station repetition violates the mandatory station-rotation constraint; adjust the conflicting locked or pre-existing assignments, qualifications or staffing and regenerate.`,
          { date, stationIndex, subject: tag }
        ));
      }
    }
  }
  if (problems.length) {
    return { ok: false, problems, cells: [], hyrox: [], changedDates: [], summary, resultFingerprint: "" };
  }

  // Pattern adherence is re-checked after the bounded joint refinement. The
  // refinement objective penalizes mismatch strongly, so this should normally
  // be a no-op; if a materially better fairness interaction nevertheless deviates, disclose flexible use
  // rather than falsely labelling the result as the selected pattern.
  for (const state of patternStates.values()) {
    if (!state.enforcedMovementSlots || !state.movementCounts) continue;
    const day = workingByDate.get(state.date);
    if (!day || day.tactic.shifts.length < 2) continue;
    const mismatch = movementMismatchForRows(state.movementCounts, day.tactic.shifts[0] || [], day.tactic.shifts[1] || []);
    if (mismatch) {
      state.status = "fallback";
      state.enforcedMovementSlots = false;
      state.fallbackReason = `The final bounded assignment deviated from the selected movement slots by ${mismatch} slot unit(s); the validated flexible transition is shown instead.`;
    }
  }

  // SG-21 — independent transition planning and operational validation. The
  // complete day context is used even when only one shift was selected, because
  // the handover depends on both sides. A day with only one shift has no
  // supported transition boundary and its manual Switch schedule is preserved.
  const transitionPlans = new Map<string, ReturnType<typeof planHyroxTransition>>();
  for (const date of scopedDates) {
    const day = workingByDate.get(date)!;
    if (!switchScheduleSupported || day.tactic.shifts.length < 2) continue;
    if (day.tactic.shifts.length > 2) {
      problems.push(problem(
        "transition-unsupported-shift-count",
        `${date}: this legacy day contains ${day.tactic.shifts.length} shift rows. Automatic Switch generation supports only the existing Shift 1 → Shift 2 boundary and cannot safely determine ownership of rows or instructions for later transitions, so nothing was generated for this day.`,
        { date }
      ));
      continue;
    }
    const timing = { ...(config.workload?.timing || {}), ...((config.workload?.dayOverrides || {})[date] || {}) };
    const plan = planHyroxTransition({
      date,
      stations,
      shootingIndexes,
      shift1: day.tactic.shifts[0] || [],
      shift2: day.tactic.shifts[1] || [],
      jumpers: [...(prepared.jumperByDate.get(date) || [])].sort(),
      breaks: day.tactic.breaks,
      handoverTime: timing.handoverTime,
      preferredPattern: preferredTransitionPatternFor(date, day.tactic.shifts[0] || [], day.tactic.shifts[1] || []),
    });
    transitionPlans.set(date, plan);
    // Independent transition-context hard validation. Final operational chains
    // include locked and unselected-shift facts. Generated-scope assignments must
    // remain eligible; fixed out-of-scope facts are not reclassified as eligible,
    // but their roster identity, availability, jumper exclusion and explicit
    // station qualification still cannot be bypassed.
    const transitionHardSeen = new Set<string>();
    const transitionHardProblem = (code: string, message: string, stationIndex: number, subject: string) => {
      const key = `${code}|${stationIndex}|${subject}|${message}`;
      if (transitionHardSeen.has(key)) return;
      transitionHardSeen.add(key);
      problems.push(problem(code, `${date}: ${message}`, { date, stationIndex, subject }));
    };
    const dayJumpers = prepared.jumperByDate.get(date) || new Set<string>();
    for (const shift of [0, 1]) {
      const rows = day.tactic.shifts[shift] || [];
      const seenAt = new Map<string, number>();
      for (const stationIndex of shootingIndexes) {
        const row = rows.find((entry) => conceptualStationIndex(stations, entry.station) === stationIndex);
        const rowTags = (row?.photographers || []).map(cleanTag).filter(Boolean);
        const rowCounts = new Map<string, number>();
        for (const tag of rowTags) rowCounts.set(tag, (rowCounts.get(tag) || 0) + 1);
        for (const tag of [...new Set(rowTags)]) {
          const cfg = prepared.photoCfg.get(tag);
          if ((rowCounts.get(tag) || 0) > 1) {
            transitionHardProblem("transition-duplicate-primary", `${tag} is listed more than once at ${stations[stationIndex]} in Shift ${shift + 1}; duplicate primary coverage cannot be counted safely.`, stationIndex, tag);
          }
          const priorStation = seenAt.get(tag);
          if (priorStation !== undefined && priorStation !== stationIndex) {
            transitionHardProblem("transition-simultaneous-primary", `${tag} is assigned to both ${stations[priorStation]} and ${stations[stationIndex]} in Shift ${shift + 1}; one photographer cannot cover two primary stations.`, stationIndex, tag);
          }
          seenAt.set(tag, stationIndex);
          if (dayJumpers.has(tag)) {
            transitionHardProblem("transition-jumper-primary", `${tag} is in the confirmed Daily Jumper Pool but appears as a primary photographer in the complete Shift 1 → Shift 2 transition context.`, stationIndex, tag);
          }
          if (!cfg) {
            transitionHardProblem("transition-unknown-primary-photographer", `${tag} appears in the complete transition context but is not in the current roster generation configuration, so availability and qualification cannot be proven.`, stationIndex, tag);
          } else if (!cfg.eligible && scopeCellSet.has(cellKey(date, shift, stationIndex))) {
            transitionHardProblem("transition-ineligible-photographer", `${tag} is not eligible for generation but appears in a generated transition-scope assignment.`, stationIndex, tag);
          }
          if (cfg?.unavailable.includes(unitKey(date, shift))) {
            transitionHardProblem("transition-availability", `${tag} appears in Shift ${shift + 1} despite being marked unavailable for that shift.`, stationIndex, tag);
          }
          if (cfg?.allowedStations !== null && cfg && !cfg.allowedStations.includes(stationIndex)) {
            transitionHardProblem("transition-qualification", `${tag} appears at a station outside the explicit qualification restriction in the complete transition context.`, stationIndex, tag);
          }
        }
      }
    }
    for (const issue of plan.issues) {
      problems.push(problem(
        issue.code.startsWith("transition-") ? issue.code : `transition-${issue.code}`,
        `${date}: ${issue.message}`,
        { date, stationIndex: issue.stationIndex, subject: issue.subject }
      ));
    }
  }
  if (problems.length) {
    return { ok: false, problems, cells: [], hyrox: [], changedDates: [], summary, resultFingerprint: "" };
  }

  const patternSummaryFor = (state: DayPatternState | undefined, plan?: ReturnType<typeof planHyroxTransition>): RotationTransitionPatternSummary | undefined => {
    if (!state) return undefined;
    const selection = state.selection;
    const analysis = selection?.analysis;
    return {
      status: state.status,
      staffingProfile: state.profile ? `${patternProfileKey(state.profile)} · ${state.profile.jumpers} jumpers` : undefined,
      patternId: selection?.pattern.id,
      patternLabel: selection?.pattern.label,
      patternSource: selection?.pattern.source,
      patternCodes: selection ? [...selection.pattern.groups]
        .sort((a, b) => a.jumperLane - b.jumperLane || a.laneSequence - b.laneSequence || a.referenceStartStage - b.referenceStartStage || a.code.localeCompare(b.code))
        .map((group) => group.code) : undefined,
      candidateCount: selection?.candidates,
      exactStaffing: analysis?.exactStaffing,
      referenceCoverageValid: analysis?.coverageValid,
      exchangeGroups: analysis?.exchangeGroups,
      initialJumperUtilization: analysis?.initialJumperUtilization,
      availableJumpers: state.profile?.jumpers,
      followUpGroups: analysis?.followUpGroups,
      maxStationsPerGroup: analysis?.maxStationsPerGroup,
      batchedPhotographers: analysis?.batchedPhotographers,
      dependencyStages: analysis?.dependencyStages,
      enforcedMovementSlots: state.enforcedMovementSlots,
      fallbackReason: state.fallbackReason,
      selectionNote: state.selectionNote,
      executionNote: plan?.patternExecutionNote,
      analysisIssues: analysis?.issues.slice(0, 5),
    };
  };

  summary.transitions = [];
  for (const [date, plan] of [...transitionPlans.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const day = workingByDate.get(date)!;
    const beforeGroups = JSON.parse(JSON.stringify(day.tactic.switchGroups || [])) as HyroxSwitchGroup[];
    const beforeNote = day.tactic.switchNote || "";
    const operationalGroups = (groups: HyroxSwitchGroup[]) => groups.map(stripHyroxSwitchSchedulingMetadata);
    const unchangedSchedule = canon(operationalGroups(beforeGroups)) === canon(operationalGroups(plan.switchGroups)) && beforeNote === (plan.switchNote || "");
    day.tactic.switchGroups = JSON.parse(JSON.stringify(plan.switchGroups)) as HyroxSwitchGroup[];
    if (plan.switchNote) day.tactic.switchNote = plan.switchNote;
    else delete day.tactic.switchNote;
    const usedJumpers = [...new Set(plan.cycles.map((cycle) => cycle.jumper).filter((tag): tag is string => !!tag))].sort();
    summary.transitions.push({
      date,
      availableJumpers: [...(prepared.jumperByDate.get(date) || [])].sort(),
      usedJumpers,
      photographersTransitioning: plan.metrics.photographersTransitioning,
      transitionCycles: plan.metrics.cycleCount,
      closedCycles: plan.metrics.closedCycleCount,
      openPaths: plan.metrics.openPathCount,
      parallelStarts: plan.metrics.parallelStartCount,
      maxConcurrentJumpers: plan.metrics.maxConcurrentJumpers,
      initialJumperUtilization: plan.metrics.initialJumperUtilization,
      structuralInitialJumperTarget: plan.metrics.structuralInitialJumperTarget,
      plannedInitialJumperUtilization: plan.metrics.plannedInitialJumperUtilization,
      initialJumperIdleReasons: plan.initialJumperIdleReasons,
      longestChainStages: plan.metrics.longestChainStages,
      longChainCount: plan.metrics.longChainCount,
      makespanStages: plan.metrics.makespanStages,
      maxJumperStages: plan.metrics.maxJumperStages,
      jumperLoadImbalanceStages: plan.metrics.jumperLoadImbalanceStages,
      maxJumperComplexity: plan.metrics.maxJumperComplexity,
      jumperComplexityImbalance: plan.metrics.jumperComplexityImbalance,
      coverageConflicts: plan.metrics.coverageConflictCount,
      completeness: plan.completeness,
      replacesExistingSchedule: !unchangedSchedule && (beforeGroups.length > 0 || !!beforeNote),
      warnings: [...plan.warnings],
      assumptions: plan.assumptions.map((assumption) =>
        `${assumption.station}: Shift 1 ${assumption.assigned} assigned, Shift 2 ${assumption.shift2Assigned} assigned, minimum active ${assumption.minimumActive}, estimated on break ${assumption.estimatedOnBreak}. ${assumption.basis}`
      ),
      groups: JSON.parse(JSON.stringify(plan.switchGroups)) as HyroxSwitchGroup[],
      switchNote: plan.switchNote || undefined,
      existingGroups: beforeGroups,
      existingSwitchNote: beforeNote || undefined,
      pattern: patternSummaryFor(patternStates.get(date), plan),
    });
  }

  // Workload row reasons consume switch-schedule presence as advisory context.
  // Recompute the display analysis after generated Switch rows exist; the numeric
  // fairness metrics are unaffected, row-facing explanations now match
  // the exact proposal document rather than the pre-transition assignment draft.
  summary.workloadIntelligence = calculateHyroxWorkload(analysisEvent(), {
    config: config.workload,
    participation,
    scopeUnits: analysisScopeUnits,
  });

  // Workload and soft-preference summary over the final selected scope.
  const primaryInScope = new Map<string, number>();
  const generatedInScope = new Map<string, number>();
  const supportInScope = new Map<string, number>();
  const repeatFacts: AssignmentFact[] = [];
  let targetSlots = 0;
  let filledSlots = 0;
  let lockedCells = 0;
  let changedCells = 0;
  let unchangedCells = 0;
  const affectedPublished = new Set<string>();
  const equipment = { green: 0, yellow: 0, red: 0, na: 0 };
  const equipmentWarnings: RotationEquipmentWarning[] = [];

  for (const cell of cells) {
    targetSlots += cell.targetSlots;
    filledSlots += cell.after.length;
    if (cell.locked) lockedCells++;
    if (cell.changed) {
      changedCells++;
      if (workingByDate.get(cell.date)?.published) affectedPublished.add(cell.date);
    } else unchangedCells++;
    for (const tag of cell.after) {
      primaryInScope.set(tag, (primaryInScope.get(tag) || 0) + 1);
      repeatFacts.push({ tag, stationIndex: cell.stationIndex, date: cell.date, shift: cell.shift, generated: false });
      const wasGenerated = !(cell.locked) && cell.after.includes(tag);
      if (wasGenerated) generatedInScope.set(tag, (generatedInScope.get(tag) || 0) + 1);
    }
    if (!cell.locked) {
      for (const tag of cell.after) {
        const fit = fitForTag(tag, cell.stationIndex);
        equipment[fit === "na" ? "na" : fit]++;
        if (fit === "yellow" || fit === "red") {
          equipmentWarnings.push({
            date: cell.date,
            shift: cell.shift,
            stationIndex: cell.stationIndex,
            station: cell.station,
            tag,
            fit,
          });
        }
      }
    }
  }

  for (const unit of scopeUnits) {
    const shift = workingByDate.get(unit.date)!.tactic.shifts[unit.shift];
    for (const [stationIndex, stationPlan] of shift.entries()) {
      const externalPrimary = isExternalHyroxStation(stationPlan.station) ? (stationPlan.photographers || []) : [];
      const supportNames = new Set([...(stationPlan.ls || []), ...(stationPlan.cover || []), ...externalPrimary]);
      for (const tag of supportNames) {
        if (prepared.rosterIndex.has(tag)) supportInScope.set(tag, (supportInScope.get(tag) || 0) + 1);
      }
      void stationIndex;
    }
  }

  const sameDayKey = new Map<string, Set<number>>();
  const stationDates = new Map<string, Set<string>>();
  for (const fact of repeatFacts) {
    const dayKey = JSON.stringify([fact.tag, fact.stationIndex, fact.date]);
    const shifts = sameDayKey.get(dayKey) || new Set<number>();
    shifts.add(fact.shift);
    sameDayKey.set(dayKey, shifts);
    const dateKey = JSON.stringify([fact.tag, fact.stationIndex]);
    const dates = stationDates.get(dateKey) || new Set<string>();
    dates.add(fact.date);
    stationDates.set(dateKey, dates);
  }
  let sameDayRepeats = 0;
  for (const shifts of sameDayKey.values()) if (shifts.size > 1) sameDayRepeats += shifts.size - 1;
  let consecutiveRepeats = 0;
  let separateRepeats = 0;
  for (const dates of stationDates.values()) {
    const sorted = [...dates].sort();
    for (let i = 1; i < sorted.length; i++) {
      if (addDaysYmd(sorted[i - 1], 1) === sorted[i]) consecutiveRepeats++;
      else separateRepeats++;
    }
  }

  summary.selectedDays = new Set(scopeUnits.map((u) => u.date)).size;
  summary.selectedUnits = scopeUnits.length;
  summary.targetSlots = targetSlots;
  summary.filledSlots = filledSlots;
  summary.lockedCells = lockedCells;
  summary.changedCells = changedCells;
  summary.unchangedCells = unchangedCells;
  summary.createdShifts = [...prepared.createdShifts].sort((a, b) => a.date.localeCompare(b.date) || a.shift - b.shift);
  // Creating even an empty shift row changes the structure of a published tactic,
  // so the review warning must not depend solely on changed photographer cells.
  for (const created of summary.createdShifts) {
    if (workingByDate.get(created.date)?.published) affectedPublished.add(created.date);
  }
  summary.affectedPublishedDays = [...affectedPublished].sort();
  summary.jumperChanges = workingDays.flatMap((day) => {
    const beforeRaw = prepared.dayByDate.get(day.date)?.jumpers;
    const before = [...new Set((Array.isArray(beforeRaw) ? beforeRaw : []).map(cleanTag).filter(Boolean))].sort();
    const after = [...new Set((Array.isArray(day.jumpers) ? day.jumpers : []).map(cleanTag).filter(Boolean))].sort();
    return canon(before) === canon(after) ? [] : [{ date: day.date, before, after }];
  });
  summary.units = scopeUnits.map((unit) => {
    const unitCells = cells.filter((cell) => cell.date === unit.date && cell.shift === unit.shift);
    const eligiblePool = [...prepared.rosterIndex.keys()].filter((tag) => {
      const cfg = prepared.photoCfg.get(tag);
      return !!cfg?.eligible && !cfg.unavailable.includes(unitKey(unit.date, unit.shift)) && !prepared.jumperByDate.get(unit.date)?.has(tag);
    }).length;
    return {
      date: unit.date,
      shift: unit.shift,
      targetSlots: unitCells.reduce((n, cell) => n + cell.targetSlots, 0),
      eligiblePool,
      jumpers: [...(prepared.jumperByDate.get(unit.date) || [])].sort(),
      created: prepared.createdShifts.some((created) => created.date === unit.date && created.shift === unit.shift),
    };
  });
  summary.soft.sameDayStationRepeats = sameDayRepeats;
  summary.soft.consecutiveDayStationRepeats = consecutiveRepeats;
  summary.soft.separateDayStationRepeats = separateRepeats;
  summary.soft.equipmentGreen = equipment.green;
  summary.soft.equipmentYellow = equipment.yellow;
  summary.soft.equipmentRed = equipment.red;
  summary.soft.equipmentUnknown = equipment.na;
  summary.equipmentWarnings = equipmentWarnings;
  summary.workload = [...prepared.rosterIndex.keys()]
    .map((tag) => ({
      tag,
      name: prepared.rosterName.get(tag) || tag,
      primary: primaryInScope.get(tag) || 0,
      generated: generatedInScope.get(tag) || 0,
      support: supportInScope.get(tag) || 0,
    }))
    .filter((row) => row.primary || row.generated || row.support || prepared.photoCfg.get(row.tag)?.eligible)
    .sort((a, b) => a.tag.localeCompare(b.tag));

  // Scope content comparison is authoritative for write selection: it captures
  // assignment edits, explicitly created blank shift rows and jumper-pool-only
  // changes alike, while unchanged normalized scopes remain untouched by the writer.
  const changedDates = workingDays
    .filter((day) => !hyroxDayContentEqual(prepared.dayByDate.get(day.date)!, day))
    .map((day) => day.date)
    .sort();
  const resultFingerprint = fingerprintText(canon({
    cells: cells.map((c) => ({
      date: c.date,
      shift: c.shift,
      stationIndex: c.stationIndex,
      after: c.after,
    })),
    createdShifts: summary.createdShifts,
    jumpers: [...prepared.jumperByDate.entries()].map(([date, tags]) => [date, [...tags].sort()]).sort(),
    transitions: (summary.transitions || []).map((transition) => ({
      date: transition.date,
      groups: transition.groups,
      switchNote: transition.switchNote || "",
    })),
  }));

  return {
    ok: true,
    problems: [],
    cells,
    hyrox: workingDays,
    changedDates,
    summary,
    resultFingerprint,
  };
}

/** Conservative preview/apply staleness basis. Any roster or HYROX content edit
    changes it, including facts the generator does not alter; rejecting such a
    preview is intentional because the protected writer is scope-CAS strict.
    Workload assumptions enter only through the canonicalized config: when the
    request carries them explicitly (the UI always does), the solver uses those
    exact values, so the persisted event field is not an independent input and
    must not invalidate the preview on its own. When the request omits them,
    canonicalRotationConfig substitutes the persisted event configuration, so
    the fallback path remains fully covered. */
export function rotationBasisFingerprint(event: RotationEvent, config: RotationConfig): string {
  const basis = {
    type: event.type,
    date: event.date,
    endDate: event.endDate,
    photographers: event.photographers || [],
    hyrox: (event.hyrox || []).map((d) => stripTacticScopeMeta(d)),
    config: canonicalRotationConfig(config, event.hyroxWorkload),
  };
  return fingerprintText(canon(basis));
}

/** Compare operational content while ignoring SG-02 private write metadata and
    generated dependency-stage provenance. The provenance is useful to Review and
    validation but is not a photographer-visible schedule change by itself. */
export function hyroxDayContentEqual(a: HyroxDayPlan, b: HyroxDayPlan): boolean {
  const operational = (day: HyroxDayPlan): HyroxDayPlan => ({
    ...day,
    tactic: day.tactic
      ? {
        ...day.tactic,
        switchGroups: (day.tactic.switchGroups || []).map(stripHyroxSwitchSchedulingMetadata),
      }
      : day.tactic,
  });
  return canonScopeContent(operational(a)) === canonScopeContent(operational(b));
}

export const rotationCellKey = cellKey;
export const rotationUnitKey = unitKey;
