/**
 * SG-19 — shared HYROX workload intelligence.
 *
 * Pure, deterministic estimation used by the rotation generator, rotation
 * review and HYROX Analysis. Times are literal event-local civil times; no
 * host timezone or athlete-performance claim is involved. All timing-model
 * outputs are planning estimates unless an exact TL override is marked manual.
 */
import type {
  EventDTO,
  HyroxDayPlan,
  HyroxStationPlan,
  HyroxWorkloadConfig,
  HyroxWorkloadStationProfileConfig,
  HyroxWorkloadTimingConfig,
  HyroxWorkloadWindowConfig,
} from "@/types";
import { normBreakTables } from "@/lib/hyrox-breaks";
import { HYROX_STATIONS, hyroxStationIndex, hyroxStationsForType, normalizeHyroxStation } from "@/lib/hyrox-stations";
import { switchPositionMembers } from "@/lib/hyrox-switch";

export const HYROX_STATION_KEYS = [
  "skiErg",
  "sledPush",
  "sledPull",
  "burpees",
  "rowing",
  "farmersCarry",
  "sandbagLunges",
  "wallBall",
  "finish",
  "heroWall",
  "lsArch",
] as const;
export type HyroxStationKey = (typeof HYROX_STATION_KEYS)[number];

export const HYROX_STATION_LABELS: Record<HyroxStationKey, string> = {
  skiErg: "SkiErg",
  sledPush: "Sled Push",
  sledPull: "Sled Pull",
  burpees: "Burpees",
  rowing: "Rowing",
  farmersCarry: "Farmers Carry",
  sandbagLunges: "Sandbag Lunges",
  wallBall: "Wall Ball",
  finish: "Finish Line",
  heroWall: "Hero Wall",
  lsArch: "LS Arch",
};

export const DEFAULT_STATION_DIFFICULTY: Record<HyroxStationKey, 1 | 2 | 3 | 4 | 5 | null> = {
  skiErg: 2,
  sledPush: 5,
  sledPull: 5,
  burpees: 3,
  rowing: 3,
  farmersCarry: null,
  sandbagLunges: 1,
  wallBall: 4,
  finish: 2,
  heroWall: 1,
  lsArch: null,
};

export const DEFAULT_DIFFICULTY_MULTIPLIERS: Record<string, number> = {
  "1": 1,
  "2": 1.25,
  "3": 1.5,
  "4": 1.75,
  "5": 2,
};

/** Unvalidated operational progression planning estimates. They are editable
    input assumptions, not measurements of real HYROX athlete timing. */
export const DEFAULT_STATION_PROFILES: Record<HyroxStationKey, Required<HyroxWorkloadStationProfileConfig>> = {
  skiErg: { startRatio: 0.02, endRatio: 0.1 },
  sledPush: { startRatio: 0.12, endRatio: 0.22 },
  sledPull: { startRatio: 0.22, endRatio: 0.32 },
  burpees: { startRatio: 0.32, endRatio: 0.42 },
  rowing: { startRatio: 0.42, endRatio: 0.52 },
  farmersCarry: { startRatio: 0.52, endRatio: 0.62 },
  sandbagLunges: { startRatio: 0.62, endRatio: 0.74 },
  wallBall: { startRatio: 0.78, endRatio: 0.92 },
  finish: { startRatio: 0.9, endRatio: 1 },
  heroWall: { startRatio: 0.92, endRatio: 1 },
  lsArch: { startRatio: 0, endRatio: 1 },
};

const DEFAULT_TIMING: Required<Pick<HyroxWorkloadTimingConfig, "firstWaveStart" | "expectedFinish" | "shortestRaceMinutes" | "longestRaceMinutes">> = {
  firstWaveStart: "08:00",
  expectedFinish: "22:00",
  shortestRaceMinutes: 60,
  longestRaceMinutes: 180,
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WINDOW_MINUTES = 36 * 60;

export function stationKeyForIndex(index: number): HyroxStationKey | null {
  return index >= 0 && index < HYROX_STATION_KEYS.length ? HYROX_STATION_KEYS[index] : null;
}

export function stationIndexForKey(key: string): number {
  return HYROX_STATION_KEYS.indexOf(key as HyroxStationKey);
}

export function canonicalStationKey(stationName: string): HyroxStationKey | null {
  return stationKeyForIndex(hyroxStationIndex(stationName));
}

export function parseTimeMinutes(value: unknown): number | null {
  if (typeof value !== "string" || !HHMM.test(value)) return null;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

function cleanTime(value: unknown): string | undefined {
  return typeof value === "string" && HHMM.test(value) ? value : undefined;
}

function cleanRatio(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 1000) / 1000 : undefined;
}

function cleanMinutes(value: unknown, min: number, max: number): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

function cleanWindow(raw: unknown): HyroxWorkloadWindowConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as HyroxWorkloadWindowConfig;
  const out: HyroxWorkloadWindowConfig = {};
  const start = cleanTime(input.start);
  const end = cleanTime(input.end);
  if (start) out.start = start;
  if (end) out.end = end;
  return Object.keys(out).length ? out : undefined;
}

function cleanProfile(raw: unknown): HyroxWorkloadStationProfileConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as HyroxWorkloadStationProfileConfig;
  const out: HyroxWorkloadStationProfileConfig = {};
  const startRatio = cleanRatio(input.startRatio);
  const endRatio = cleanRatio(input.endRatio);
  if (startRatio !== undefined) out.startRatio = startRatio;
  if (endRatio !== undefined) out.endRatio = endRatio;
  if (out.startRatio !== undefined && out.endRatio !== undefined && out.endRatio < out.startRatio) return undefined;
  return Object.keys(out).length ? out : undefined;
}

function cleanTiming(raw: unknown, withDefaults: boolean): HyroxWorkloadTimingConfig {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as HyroxWorkloadTimingConfig : {};
  const out: HyroxWorkloadTimingConfig = {};
  if (withDefaults) {
    out.firstWaveStart = DEFAULT_TIMING.firstWaveStart;
    out.expectedFinish = DEFAULT_TIMING.expectedFinish;
    out.shortestRaceMinutes = DEFAULT_TIMING.shortestRaceMinutes;
    out.longestRaceMinutes = DEFAULT_TIMING.longestRaceMinutes;
    out.stationProfiles = { ...DEFAULT_STATION_PROFILES };
  }
  for (const key of ["firstWaveStart", "lastWaveStart", "expectedFinish", "handoverTime"] as const) {
    if (input[key] !== undefined) {
      const cleaned = cleanTime(input[key]);
      if (cleaned) out[key] = cleaned;
      else if (input[key] === "") out[key] = "";
    }
  }
  if (input.shortestRaceMinutes !== undefined) {
    const n = cleanMinutes(input.shortestRaceMinutes, 30, 360);
    if (n !== undefined) out.shortestRaceMinutes = n;
  }
  if (input.longestRaceMinutes !== undefined) {
    const n = cleanMinutes(input.longestRaceMinutes, 30, 480);
    if (n !== undefined) out.longestRaceMinutes = n;
  }
  if (out.shortestRaceMinutes !== undefined && out.longestRaceMinutes !== undefined && out.longestRaceMinutes < out.shortestRaceMinutes) {
    out.longestRaceMinutes = out.shortestRaceMinutes;
  }
  if (Array.isArray(input.shiftWindows)) {
    const rows = input.shiftWindows.slice(0, 2).map(cleanWindow);
    if (rows.some(Boolean)) out.shiftWindows = rows.map((row) => row || {});
  }
  if (input.stationCoverage && typeof input.stationCoverage === "object") {
    const coverage: Record<string, HyroxWorkloadWindowConfig> = {};
    for (const key of HYROX_STATION_KEYS) {
      const row = cleanWindow((input.stationCoverage as Record<string, unknown>)[key]);
      if (row) coverage[key] = row;
    }
    if (Object.keys(coverage).length) out.stationCoverage = coverage;
  }
  if (input.stationProfiles && typeof input.stationProfiles === "object") {
    const profiles: Record<string, HyroxWorkloadStationProfileConfig> = withDefaults ? { ...DEFAULT_STATION_PROFILES } : {};
    for (const key of HYROX_STATION_KEYS) {
      const row = cleanProfile((input.stationProfiles as Record<string, unknown>)[key]);
      if (row) profiles[key] = { ...(withDefaults ? DEFAULT_STATION_PROFILES[key] : {}), ...row };
    }
    out.stationProfiles = profiles;
  }
  return out;
}

export function defaultHyroxWorkloadConfig(): HyroxWorkloadConfig {
  return {
    version: 1,
    timing: cleanTiming({}, true),
    dayOverrides: {},
    difficultyOverrides: {},
    difficultyMultipliers: { ...DEFAULT_DIFFICULTY_MULTIPLIERS },
    preliminaryBreakMinutesPerShift: null,
  };
}

/** Bounded normalization of private planning configuration. Invalid values are
    dropped rather than silently reinterpreted; canonical key ordering is left
    to the existing `canon` fingerprint helper. */
export function normalizeHyroxWorkloadConfig(raw?: unknown): HyroxWorkloadConfig {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as HyroxWorkloadConfig : {};
  const out = defaultHyroxWorkloadConfig();
  out.timing = cleanTiming(input.timing, true);
  const overrides: Record<string, HyroxWorkloadTimingConfig> = {};
  for (const [date, value] of Object.entries(input.dayOverrides || {})) {
    if (!YMD.test(date)) continue;
    const cleaned = cleanTiming(value, false);
    if (Object.keys(cleaned).length) overrides[date] = cleaned;
  }
  out.dayOverrides = overrides;
  const difficulties: Record<string, number | null> = {};
  for (const key of HYROX_STATION_KEYS) {
    const value = (input.difficultyOverrides || {})[key];
    if (value === null) difficulties[key] = null;
    else if (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 5) difficulties[key] = Number(value);
  }
  out.difficultyOverrides = difficulties;
  const multipliers: Record<string, number> = { ...DEFAULT_DIFFICULTY_MULTIPLIERS };
  for (const [difficulty, value] of Object.entries(input.difficultyMultipliers || {})) {
    if (!/^[1-5]$/.test(difficulty)) continue;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0 && n <= 5) multipliers[difficulty] = Math.round(n * 100) / 100;
  }
  out.difficultyMultipliers = multipliers;
  const preliminary = Number(input.preliminaryBreakMinutesPerShift);
  out.preliminaryBreakMinutesPerShift = input.preliminaryBreakMinutesPerShift === null || input.preliminaryBreakMinutesPerShift === undefined
    ? null
    : Number.isInteger(preliminary) && preliminary >= 0 && preliminary <= 240
      ? preliminary
      : null;
  return out;
}

export function effectiveStationDifficulty(config: HyroxWorkloadConfig, key: HyroxStationKey | null): 1 | 2 | 3 | 4 | 5 | null {
  if (!key) return null;
  const override = (config.difficultyOverrides || {})[key];
  if (override === null) return null;
  if (Number.isInteger(override) && override >= 1 && override <= 5) return override as 1 | 2 | 3 | 4 | 5;
  return DEFAULT_STATION_DIFFICULTY[key];
}

export function difficultyMultiplierCenti(config: HyroxWorkloadConfig, difficulty: number | null): number | null {
  if (!difficulty) return null;
  const raw = Number((config.difficultyMultipliers || {})[String(difficulty)] ?? DEFAULT_DIFFICULTY_MULTIPLIERS[String(difficulty)]);
  return Number.isFinite(raw) ? Math.round(raw * 100) : null;
}

interface Interval { start: number; end: number }

function endAfter(start: number, end: number): number {
  return end <= start ? end + 1440 : end;
}

function intervalFromTimes(startText?: string, endText?: string): Interval | null {
  const start = parseTimeMinutes(startText);
  const endRaw = parseTimeMinutes(endText);
  if (start === null || endRaw === null) return null;
  const end = endAfter(start, endRaw);
  return end - start > 0 && end - start <= MAX_WINDOW_MINUTES ? { start, end } : null;
}

function intersect(a: Interval, b: Interval): Interval | null {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return end > start ? { start, end } : null;
}

function overlapMinutes(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function mergeIntervals(input: Interval[]): Interval[] {
  const sorted = input.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const row of sorted) {
    const last = out[out.length - 1];
    if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
    else out.push({ ...row });
  }
  return out;
}

interface MergedTiming {
  firstWaveStart?: string;
  lastWaveStart?: string;
  expectedFinish?: string;
  handoverTime?: string;
  shiftWindows?: HyroxWorkloadWindowConfig[];
  stationCoverage: Record<string, HyroxWorkloadWindowConfig>;
  stationProfiles: Record<string, HyroxWorkloadStationProfileConfig>;
  shortestRaceMinutes: number;
  longestRaceMinutes: number;
}

export interface ResolvedAssignmentWindow {
  interval: Interval | null;
  shiftWindow: Interval | null;
  stationWindow: Interval | null;
  timingSource: "manual" | "estimated" | "shift-fallback" | "missing";
  assumed: boolean;
  missing: string[];
}

function mergeTimingForDate(config: HyroxWorkloadConfig, date: string): MergedTiming {
  const base = config.timing || {};
  const day = (config.dayOverrides || {})[date] || {};
  const profiles: Record<string, HyroxWorkloadStationProfileConfig> = { ...DEFAULT_STATION_PROFILES, ...(base.stationProfiles || {}) };
  for (const [key, value] of Object.entries(day.stationProfiles || {})) {
    profiles[key] = { ...(profiles[key] || {}), ...value };
  }
  return {
    firstWaveStart: day.firstWaveStart ?? base.firstWaveStart,
    lastWaveStart: day.lastWaveStart ?? base.lastWaveStart,
    expectedFinish: day.expectedFinish ?? base.expectedFinish,
    handoverTime: day.handoverTime ?? base.handoverTime,
    shiftWindows: day.shiftWindows?.length ? day.shiftWindows : base.shiftWindows,
    stationCoverage: { ...(base.stationCoverage || {}), ...(day.stationCoverage || {}) },
    stationProfiles: profiles,
    shortestRaceMinutes: Number(day.shortestRaceMinutes ?? base.shortestRaceMinutes ?? DEFAULT_TIMING.shortestRaceMinutes),
    longestRaceMinutes: Number(day.longestRaceMinutes ?? base.longestRaceMinutes ?? DEFAULT_TIMING.longestRaceMinutes),
  };
}

function resolveShiftWindow(timing: MergedTiming, shift: number, shiftCount: number): { window: Interval | null; source: "manual" | "estimated" | "missing"; missing: string[] } {
  const exact = timing.shiftWindows?.[shift];
  const exactWindow = exact?.start && exact?.end ? intervalFromTimes(exact.start, exact.end) : null;
  if (exactWindow) return { window: exactWindow, source: "manual", missing: [] };

  const missing: string[] = [];
  const first = parseTimeMinutes(timing.firstWaveStart);
  const finishRaw = parseTimeMinutes(timing.expectedFinish);
  if (first === null) missing.push("first wave start");
  if (finishRaw === null) missing.push("expected finish");
  if (first === null || finishRaw === null) return { window: null, source: "missing", missing };
  const finish = endAfter(first, finishRaw);
  if (shiftCount <= 1) return { window: { start: first, end: finish }, source: "estimated", missing: [] };
  if (shift === 0 || shift === 1) {
    let handover = parseTimeMinutes(timing.handoverTime);
    let handoverEstimated = false;
    if (handover === null) {
      handover = Math.round((first + finish) / 2);
      handoverEstimated = true;
    } else {
      handover = endAfter(first, handover);
      if (handover <= first || handover >= finish) {
        handover = Math.round((first + finish) / 2);
        handoverEstimated = true;
      }
    }
    // A midpoint handover is a disclosed preliminary estimate, not missing data
    // that invalidates the value. Exact TL input upgrades it to manual timing.
    return {
      window: shift === 0 ? { start: first, end: handover } : { start: handover, end: finish },
      source: handoverEstimated ? "estimated" : "manual",
      missing,
    };
  }
  missing.push(`shift ${shift + 1} timing`);
  return { window: { start: first, end: finish }, source: "missing", missing };
}

function resolveStationWindow(timing: MergedTiming, key: HyroxStationKey | null, shiftWindow: Interval | null): { window: Interval | null; source: "manual" | "estimated" | "shift-fallback" | "missing"; missing: string[] } {
  if (key) {
    const exact = timing.stationCoverage?.[key];
    const exactWindow = exact?.start && exact?.end ? intervalFromTimes(exact.start, exact.end) : null;
    if (exactWindow) return { window: exactWindow, source: "manual", missing: [] };
    const first = parseTimeMinutes(timing.firstWaveStart);
    const finishRaw = parseTimeMinutes(timing.expectedFinish);
    let estimated: Interval | null = null;
    if (first !== null && finishRaw !== null) {
      const finish = endAfter(first, finishRaw);
      let last = parseTimeMinutes(timing.lastWaveStart);
      if (last === null) last = finish - timing.longestRaceMinutes;
      else last = endAfter(first, last);
      if (last < first) last = first;
      const profile = {
        ...DEFAULT_STATION_PROFILES[key],
        ...(timing.stationProfiles?.[key] || {}),
      };
      const start = first + Math.round(Number(profile.startRatio ?? 0) * timing.shortestRaceMinutes);
      let end = last + Math.round(Number(profile.endRatio ?? 1) * timing.longestRaceMinutes);
      // Expected finish is the TL-configured outer coverage boundary. The last
      // wave is still extended by the slow race duration before this cap.
      end = Math.min(end, finish);
      if (end > start) estimated = { start, end };
    }
    // A one-sided coverage override is still meaningful: use the entered edge
    // and disclose that the other edge remains a progression estimate. Only a
    // complete two-sided override is reported as manual timing.
    if (estimated && exact && (exact.start || exact.end)) {
      const start = exact.start ? parseTimeMinutes(exact.start) : estimated.start;
      const end = exact.end && start !== null ? endAfter(start, parseTimeMinutes(exact.end)!) : estimated.end;
      if (start !== null && end > start && end - start <= MAX_WINDOW_MINUTES) {
        return { window: { start, end }, source: "estimated", missing: [] };
      }
      return { window: null, source: "missing", missing: ["valid station coverage override"] };
    }
    if (estimated) {
      return {
        window: estimated,
        // Deriving the final wave from finish minus slow-race duration is a
        // disclosed preliminary estimate. The `estimated` source already labels
        // it; treating it as missing would make the default planning mode useless.
        source: "estimated",
        missing: [],
      };
    }
    return { window: null, source: "missing", missing: ["station coverage timing"] };
  }
  // Unknown variants are explicit data-quality cases: use the shift window as
  // a labelled upper-bound duty estimate rather than inventing a station profile.
  return { window: shiftWindow, source: "shift-fallback", missing: ["unknown station timing profile"] };
}

/** Cached resolver used by the optimizer for cheap deterministic marginal
    assignment estimates. It does not inspect photographer identities. */
export function createHyroxWorkloadResolver(
  event: Pick<EventDTO, "type" | "hyrox">,
  rawConfig?: unknown
) {
  const config = normalizeHyroxWorkloadConfig(rawConfig);
  const stations = hyroxStationsForType(event.type);
  const cache = new Map<string, ResolvedAssignmentWindow>();
  const difficultyCache = new Map<string, { key: HyroxStationKey | null; difficulty: 1 | 2 | 3 | 4 | 5 | null; multiplierCenti: number | null }>();

  function difficultyFor(stationName: string, fallbackIndex?: number) {
    const cacheKey = `${normalizeHyroxStation(stationName)}|${fallbackIndex ?? ""}`;
    const existing = difficultyCache.get(cacheKey);
    if (existing) return existing;
    let index = hyroxStationIndex(stationName);
    if (index < 0 && fallbackIndex !== undefined && normalizeHyroxStation(stations[fallbackIndex] || "") === normalizeHyroxStation(stationName)) index = fallbackIndex;
    const key = stationKeyForIndex(index);
    const difficulty = effectiveStationDifficulty(config, key);
    const out = { key, difficulty, multiplierCenti: difficultyMultiplierCenti(config, difficulty) };
    difficultyCache.set(cacheKey, out);
    return out;
  }

  function assignment(date: string, shift: number, stationIndex: number, stationName?: string): ResolvedAssignmentWindow & { key: HyroxStationKey | null; difficulty: 1 | 2 | 3 | 4 | 5 | null; multiplierCenti: number | null; minutes: number } {
    const day = (event.hyrox || []).find((d) => d.date === date);
    const shiftCount = Math.max(1, day?.tactic?.shifts?.length || 1);
    const cacheKey = `${date}|${shift}|${shiftCount}|${stationIndex}|${stationName || ""}`;
    const base = cache.get(cacheKey);
    if (base) return { ...base, ...difficultyFor(stationName || stations[stationIndex] || "", stationIndex), minutes: base.interval ? base.interval.end - base.interval.start : 0 };
    const timing = mergeTimingForDate(config, date);
    const shiftResolved = resolveShiftWindow(timing, shift, shiftCount);
    const name = stationName || stations[stationIndex] || "";
    const difficulty = difficultyFor(name, stationIndex);
    const stationResolved = resolveStationWindow(timing, difficulty.key, shiftResolved.window);
    const missing = [...new Set([...shiftResolved.missing, ...stationResolved.missing])];
    let interval: Interval | null = null;
    if (shiftResolved.window && stationResolved.window) interval = intersect(shiftResolved.window, stationResolved.window);
    const assumed = shiftResolved.source === "estimated" || stationResolved.source === "estimated" || stationResolved.source === "shift-fallback";
    const source: ResolvedAssignmentWindow["timingSource"] = stationResolved.source === "manual" && shiftResolved.source === "manual"
      ? "manual"
      : stationResolved.source === "shift-fallback"
        ? "shift-fallback"
        : !interval && missing.length
          ? "missing"
          : "estimated";
    const resolved: ResolvedAssignmentWindow = {
      interval,
      shiftWindow: shiftResolved.window,
      stationWindow: stationResolved.window,
      timingSource: source,
      assumed,
      missing,
    };
    cache.set(cacheKey, resolved);
    return { ...resolved, ...difficulty, minutes: interval ? interval.end - interval.start : 0 };
  }

  return { config, assignment, difficultyFor };
}

export interface HyroxWorkloadParticipation {
  tag: string;
  eligible: boolean;
  unavailable: string[];
  jumperDates?: string[];
}

export interface HyroxWorkloadAssignmentBreakdown {
  id: string;
  role: "primary" | "cover" | "ls";
  date: string;
  shift: number;
  stationIndex: number;
  stationKey: HyroxStationKey | null;
  station: string;
  startMinute: number;
  endMinute: number;
  grossMinutes: number;
  breakMinutes: number;
  estimatedBreakMinutes: number;
  netMinutes: number;
  difficulty: 1 | 2 | 3 | 4 | 5 | null;
  multiplierCenti: number | null;
  weightedCentiminutes: number;
  unscoredMinutes: number;
  estimatedTiming: boolean;
  inferredBreakAttribution: boolean;
  timingSource: ResolvedAssignmentWindow["timingSource"];
}

export interface HyroxWorkloadDaySummary {
  date: string;
  assignments: HyroxWorkloadAssignmentBreakdown[];
  grossDutyMinutes: number;
  primaryMinutes: number;
  coverMinutes: number;
  lsMinutes: number;
  workMinutes: number;
  breakMinutes: number;
  estimatedBreakMinutes: number;
  netMinutes: number;
  weightedCentiminutes: number;
  jumper: boolean;
  unscheduled: boolean;
  incompleteReasons: string[];
  provisionalReasons: string[];
}

export interface HyroxWorkloadPersonSummary {
  tag: string;
  name: string;
  activeDays: number;
  availabilityLimited: boolean;
  comparable: boolean;
  status: "complete" | "provisional" | "incomplete";
  incompleteReasons: string[];
  provisionalReasons: string[];
  jumperDays: string[];
  grossDutyMinutes: number;
  primaryMinutes: number;
  coverMinutes: number;
  lsMinutes: number;
  workMinutes: number;
  breakMinutes: number;
  estimatedBreakMinutes: number;
  netMinutes: number;
  netMinutesPerActiveDay: number | null;
  weightedCentiminutes: number;
  weightedCentiminutesPerActiveDay: number | null;
  unscoredMinutes: number;
  hardAssignments: number;
  sameDayRepeats: number;
  consecutiveDayRepeats: number;
  separateDayRepeats: number;
  repeatCount: number;
  repeatDetails: HyroxWorkloadRepeatDetail[];
  days: HyroxWorkloadDaySummary[];
}

export interface HyroxWorkloadRepeatOccurrence {
  date: string;
  shift: number;
}

/** One explained repetition instance: which station repeated, what kind of
    repetition it is, and the exact day/shift occurrences a TL can inspect.
    consecutive-day is calendar-adjacent regardless of shift indices. */
export interface HyroxWorkloadRepeatDetail {
  stationIndex: number;
  station: string;
  kind: "same-day" | "consecutive-day" | "separated";
  occurrences: HyroxWorkloadRepeatOccurrence[];
}

export interface HyroxWorkloadSummaryStats {
  comparableCount: number;
  incompleteCount: number;
  provisionalCount: number;
  averageNetMinutes: number | null;
  minimumNetMinutes: number | null;
  maximumNetMinutes: number | null;
  netSpreadMinutes: number | null;
  averageWeightedCentiminutes: number | null;
  minimumWeightedCentiminutes: number | null;
  maximumWeightedCentiminutes: number | null;
  weightedSpreadCentiminutes: number | null;
}

export interface HyroxWorkloadAnalysisResult {
  rows: HyroxWorkloadPersonSummary[];
  stats: HyroxWorkloadSummaryStats;
  assumptions: string[];
  warnings: string[];
  config: HyroxWorkloadConfig;
}

interface Activity extends Interval {
  id: string;
  owner: string;
  role: "primary" | "cover" | "ls";
  date: string;
  shift: number;
  stationIndex: number;
  stationKey: HyroxStationKey | null;
  station: string;
  difficulty: 1 | 2 | 3 | 4 | 5 | null;
  multiplierCenti: number | null;
  estimatedTiming: boolean;
  timingSource: ResolvedAssignmentWindow["timingSource"];
  timingMissing: string[];
}

interface BreakFact extends Interval {
  owner: string;
  date: string;
  shift: number;
  stationIndex: number;
  inferred: boolean;
}

interface Extraction {
  activities: Activity[];
  breaks: BreakFact[];
  invalidBreakCount: number;
  inferredBreaks: boolean;
  unscheduledCovers: string[];
}

const cleanTag = (value: unknown) => String(value || "").trim();

function rowExtra(row: unknown, key: string): string {
  if (!row || typeof row !== "object") return "";
  return cleanTag((row as Record<string, unknown>)[key]);
}

function extractBreakFacts(input: {
  day: HyroxDayPlan;
  shift: number;
  stationIndex: number;
  stationPlan: HyroxStationPlan;
  roster: Set<string>;
  resolver: ReturnType<typeof createHyroxWorkloadResolver>;
}): Extraction {
  const { day, shift, stationIndex, stationPlan, roster, resolver } = input;
  const out: Extraction = { activities: [], breaks: [], invalidBreakCount: 0, inferredBreaks: false, unscheduledCovers: [] };
  const canonicalIndex = hyroxStationIndex(stationPlan.station) >= 0 ? hyroxStationIndex(stationPlan.station) : stationIndex;
  const matrixName = canonicalIndex >= 0 && canonicalIndex <= 2 ? HYROX_STATIONS[canonicalIndex] : "";
  const matrixRows = matrixName ? normBreakTables(day.tactic?.breaks)[shift]?.rows?.[matrixName] || [] : [];
  const rows: { start?: string; end?: string; cover?: string; photographer?: string }[] = matrixRows.length
    ? matrixRows.map((row) => ({ start: row.start, end: row.end, cover: row.cover, photographer: rowExtra(row, "photographer") || rowExtra(row, "person") || rowExtra(row, "owner") }))
    : (Array.isArray(stationPlan.breaks) ? stationPlan.breaks : []).map((row) => ({ start: row.start, end: row.end, cover: rowExtra(row, "cover"), photographer: rowExtra(row, "photographer") || rowExtra(row, "person") || rowExtra(row, "owner") }));

  const primaries = [...new Set((stationPlan.photographers || []).map(cleanTag).filter((tag) => roster.has(tag)))];
  const stationCovers = matrixRows.length ? [] : [...new Set((stationPlan.cover || []).map(cleanTag).filter((tag) => roster.has(tag)))];
  const usedCovers = new Set<string>();
  const difficulty = resolver.difficultyFor(stationPlan.station, stationIndex);
  const timing = resolver.assignment(day.date, shift, stationIndex, stationPlan.station);
  const validRows: { row: (typeof rows)[number]; interval: Interval }[] = [];

  rows.forEach((row) => {
    const raw = intervalFromTimes(row.start, row.end);
    if (!raw) {
      if (row.start || row.end || row.cover || row.photographer) out.invalidBreakCount++;
      return;
    }
    const clipped = timing.stationWindow ? intersect(raw, timing.stationWindow) : raw;
    if (!clipped) return;
    validRows.push({ row, interval: clipped });
  });

  validRows.forEach(({ row, interval }, index) => {
    let owner = cleanTag(row.photographer);
    let inferredOwner = false;
    if (!owner && primaries.length === 1) owner = primaries[0];
    else if (!owner && primaries.length > 1) {
      owner = primaries[index % primaries.length];
      inferredOwner = true;
    }
    if (owner && roster.has(owner)) {
      out.breaks.push({
        owner,
        date: day.date,
        shift,
        stationIndex,
        start: interval.start,
        end: interval.end,
        inferred: inferredOwner,
      });
      if (inferredOwner) out.inferredBreaks = true;
    }

    let cover = cleanTag(row.cover);
    let inferredCover = false;
    if (!cover && stationCovers.length === 1) cover = stationCovers[0];
    else if (!cover && stationCovers.length > 1) {
      cover = stationCovers[index % stationCovers.length];
      inferredCover = true;
    }
    if (cover && roster.has(cover)) {
      usedCovers.add(cover);
      out.activities.push({
        id: `cover|${day.date}|${shift}|${stationIndex}|${index}|${cover}`,
        owner: cover,
        role: "cover",
        date: day.date,
        shift,
        stationIndex,
        stationKey: difficulty.key,
        station: stationPlan.station,
        start: interval.start,
        end: interval.end,
        difficulty: difficulty.difficulty,
        multiplierCenti: difficulty.multiplierCenti,
        estimatedTiming: timing.assumed,
        timingSource: timing.timingSource,
        timingMissing: timing.missing,
      });
      if (inferredCover) out.inferredBreaks = true;
    }
  });

  for (const cover of stationCovers) {
    if (!usedCovers.has(cover)) out.unscheduledCovers.push(cover);
  }
  // Matrix rows carry their own cover names. A station-level cover cell without
  // any valid break row cannot be converted into minutes honestly.
  if (!validRows.length) {
    for (const cover of stationCovers) if (!out.unscheduledCovers.includes(cover)) out.unscheduledCovers.push(cover);
  }
  // Preserve an explicit zero-duration marker so the covering photographer is
  // surfaced as incomplete instead of disappearing with a misleading zero total.
  for (const cover of [...new Set(out.unscheduledCovers)]) {
    out.activities.push({
      id: `cover-unscheduled|${day.date}|${shift}|${stationIndex}|${cover}`,
      owner: cover,
      role: "cover",
      date: day.date,
      shift,
      stationIndex,
      stationKey: difficulty.key,
      station: stationPlan.station,
      start: 0,
      end: 0,
      difficulty: difficulty.difficulty,
      multiplierCenti: difficulty.multiplierCenti,
      estimatedTiming: false,
      timingSource: "missing",
      timingMissing: [],
    });
  }
  return out;
}

function addDayReason(day: HyroxWorkloadDaySummary, list: "incompleteReasons" | "provisionalReasons", reason: string) {
  if (!day[list].includes(reason)) day[list].push(reason);
}

function ymdSerial(ymd: string): number {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 0;
  const y0 = +m[1], mo = +m[2], d = +m[3];
  const y = mo <= 2 ? y0 - 1 : y0;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const mp = (mo + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function summarizeRepeats(facts: { date: string; shift: number; stationIndex: number; station: string }[]): Pick<HyroxWorkloadPersonSummary, "sameDayRepeats" | "consecutiveDayRepeats" | "separateDayRepeats" | "repeatCount" | "repeatDetails"> {
  const byDay = new Map<string, { shifts: Set<number>; stationIndex: number; station: string; date: string }>();
  const datesByStation = new Map<number, { station: string; byDate: Map<string, Set<number>> }>();
  for (const fact of facts) {
    const dayKey = `${fact.date}|${fact.stationIndex}`;
    const dayEntry = byDay.get(dayKey) || { shifts: new Set<number>(), stationIndex: fact.stationIndex, station: fact.station, date: fact.date };
    dayEntry.shifts.add(fact.shift);
    byDay.set(dayKey, dayEntry);
    const stationEntry = datesByStation.get(fact.stationIndex) || { station: fact.station, byDate: new Map<string, Set<number>>() };
    const shifts = stationEntry.byDate.get(fact.date) || new Set<number>();
    shifts.add(fact.shift);
    stationEntry.byDate.set(fact.date, shifts);
    datesByStation.set(fact.stationIndex, stationEntry);
  }
  let sameDayRepeats = 0;
  const repeatDetails: HyroxWorkloadRepeatDetail[] = [];
  for (const entry of byDay.values()) {
    if (entry.shifts.size <= 1) continue;
    sameDayRepeats += entry.shifts.size - 1;
    repeatDetails.push({
      stationIndex: entry.stationIndex,
      station: entry.station,
      kind: "same-day",
      occurrences: [...entry.shifts].sort((a, b) => a - b).map((shift) => ({ date: entry.date, shift })),
    });
  }
  let consecutiveDayRepeats = 0;
  let separateDayRepeats = 0;
  for (const [stationIndex, entry] of datesByStation) {
    const sorted = [...entry.byDate.keys()].sort();
    for (let i = 1; i < sorted.length; i++) {
      const consecutive = ymdSerial(sorted[i]) - ymdSerial(sorted[i - 1]) === 1;
      if (consecutive) consecutiveDayRepeats++;
      else separateDayRepeats++;
      const firstShift = Math.min(...(entry.byDate.get(sorted[i - 1]) || new Set([0])));
      const secondShift = Math.min(...(entry.byDate.get(sorted[i]) || new Set([0])));
      repeatDetails.push({
        stationIndex,
        station: entry.station,
        kind: consecutive ? "consecutive-day" : "separated",
        occurrences: [
          { date: sorted[i - 1], shift: firstShift },
          { date: sorted[i], shift: secondShift },
        ],
      });
    }
  }
  repeatDetails.sort((a, b) => {
    const rank = (kind: HyroxWorkloadRepeatDetail["kind"]) => kind === "consecutive-day" ? 0 : kind === "same-day" ? 1 : 2;
    return rank(a.kind) - rank(b.kind) || a.occurrences[0].date.localeCompare(b.occurrences[0].date) || a.stationIndex - b.stationIndex;
  });
  return { sameDayRepeats, consecutiveDayRepeats, separateDayRepeats, repeatCount: sameDayRepeats + consecutiveDayRepeats + separateDayRepeats, repeatDetails };
}

/** Event-level fairness metrics derived from one workload analysis. This is
    the single shared derivation used for the generator's current-vs-generated
    comparison and the review target display, so both always agree. */
export interface HyroxFairnessMetrics {
  comparableCount: number;
  incompleteCount: number;
  provisionalCount: number;
  averageNetMinutes: number | null;
  minimumNetMinutes: number | null;
  maximumNetMinutes: number | null;
  netSpreadMinutes: number | null;
  averageWeightedCentiminutes: number | null;
  minRelativeWorkloadPercent: number | null;
  maxRelativeWorkloadPercent: number | null;
  consecutiveDayRepeats: number;
  sameDayRepeats: number;
  separatedRepeats: number;
}

export function summarizeFairnessMetrics(analysis: HyroxWorkloadAnalysisResult): HyroxFairnessMetrics {
  const comparable = analysis.rows.filter((row) => row.comparable);
  const averageWeighted = analysis.stats.averageWeightedCentiminutes;
  let minRelative: number | null = null;
  let maxRelative: number | null = null;
  if (averageWeighted !== null && averageWeighted > 0) {
    const percents = comparable.map((row) => (row.weightedCentiminutes / averageWeighted) * 100);
    if (percents.length) {
      minRelative = Math.round(Math.min(...percents));
      maxRelative = Math.round(Math.max(...percents));
    }
  }
  return {
    comparableCount: comparable.length,
    incompleteCount: analysis.stats.incompleteCount,
    provisionalCount: analysis.stats.provisionalCount,
    averageNetMinutes: analysis.stats.averageNetMinutes,
    minimumNetMinutes: analysis.stats.minimumNetMinutes,
    maximumNetMinutes: analysis.stats.maximumNetMinutes,
    netSpreadMinutes: analysis.stats.netSpreadMinutes,
    averageWeightedCentiminutes: analysis.stats.averageWeightedCentiminutes,
    minRelativeWorkloadPercent: minRelative,
    maxRelativeWorkloadPercent: maxRelative,
    consecutiveDayRepeats: analysis.rows.reduce((sum, row) => sum + row.consecutiveDayRepeats, 0),
    sameDayRepeats: analysis.rows.reduce((sum, row) => sum + row.sameDayRepeats, 0),
    separatedRepeats: analysis.rows.reduce((sum, row) => sum + row.separateDayRepeats, 0),
  };
}

/** Soft fairness targets from the SG-19 specification. They are disclosure
    thresholds, never hard constraints or guarantees. */
export interface HyroxFairnessTargetResult {
  key: "net-spread" | "workload-range" | "consecutive-repeats";
  label: string;
  achieved: boolean | null;
  detail: string;
}

export function evaluateFairnessTargets(metrics: HyroxFairnessMetrics): HyroxFairnessTargetResult[] {
  return [
    {
      key: "net-spread",
      label: "Working-hour spread within 60 minutes",
      achieved: metrics.netSpreadMinutes === null || metrics.comparableCount < 2 ? null : metrics.netSpreadMinutes <= 60,
      detail: metrics.netSpreadMinutes === null ? "insufficient comparable data" : `spread ${formatWorkloadMinutes(metrics.netSpreadMinutes)}`,
    },
    {
      key: "workload-range",
      label: "Relative workload within 95–105%",
      achieved: metrics.minRelativeWorkloadPercent === null || metrics.maxRelativeWorkloadPercent === null ? null
        : metrics.minRelativeWorkloadPercent >= 95 && metrics.maxRelativeWorkloadPercent <= 105,
      detail: metrics.minRelativeWorkloadPercent === null ? "insufficient comparable data" : `range ${metrics.minRelativeWorkloadPercent}–${metrics.maxRelativeWorkloadPercent}%`,
    },
    {
      key: "consecutive-repeats",
      label: "Zero consecutive-day station repetitions",
      achieved: metrics.consecutiveDayRepeats === 0,
      detail: metrics.consecutiveDayRepeats === 0 ? "none" : `${metrics.consecutiveDayRepeats} remaining`,
    },
  ];
}

/** Calculate deterministic workload estimates for the complete current HYROX
    tactic. The function never mutates the event or tactic. */
export function calculateHyroxWorkload(
  event: Pick<EventDTO, "type" | "date" | "endDate" | "photographers" | "hyrox" | "hyroxWorkload">,
  options: {
    config?: unknown;
    participation?: HyroxWorkloadParticipation[];
    scopeUnits?: { date: string; shift: number }[];
  } = {}
): HyroxWorkloadAnalysisResult {
  const config = normalizeHyroxWorkloadConfig(options.config === undefined ? event.hyroxWorkload : options.config);
  const resolver = createHyroxWorkloadResolver(event, config);
  const stations = hyroxStationsForType(event.type);
  const roster = event.photographers || [];
  const rosterTags = new Set(roster.map((p) => cleanTag(p.acronym || p.name)).filter(Boolean));
  const nameByTag = new Map(roster.map((p) => [cleanTag(p.acronym || p.name), p.name || cleanTag(p.acronym || p.name)]));
  const participation = new Map((options.participation || []).map((p) => [p.tag, p]));
  const scopeDates = [...new Set((options.scopeUnits || []).map((u) => u.date))].sort();
  const scoped = scopeDates.length > 0;

  const activityMap = new Map<string, Activity[]>();
  const breakMap = new Map<string, BreakFact[]>();
  const extractionNotes = new Map<string, { invalidBreaks: number; inferred: boolean; unscheduledCovers: string[] }>();
  const jumpersByDate = new Map<string, Set<string>>();
  const switchTagsByDate = new Map<string, Set<string>>();
  const pushActivity = (activity: Activity) => {
    const key = `${activity.date}|${activity.owner}`;
    const list = activityMap.get(key) || [];
    list.push(activity);
    activityMap.set(key, list);
  };
  const pushBreak = (fact: BreakFact) => {
    const key = `${fact.date}|${fact.owner}`;
    const list = breakMap.get(key) || [];
    list.push(fact);
    breakMap.set(key, list);
  };

  const days = [...(event.hyrox || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const day of days) {
    const jumpers = new Set((Array.isArray(day.jumpers) ? day.jumpers : []).map(cleanTag).filter((tag) => rosterTags.has(tag)));
    if (jumpers.size) jumpersByDate.set(day.date, jumpers);
    const switchTags = new Set<string>();
    for (const group of day.tactic?.switchGroups || []) {
      if (group.separator) continue;
      for (let index = 0; index < (group.photographers || []).length; index++) {
        for (const tag of switchPositionMembers(group, index)) {
          const cleaned = cleanTag(tag);
          if (rosterTags.has(cleaned)) switchTags.add(cleaned);
        }
      }
    }
    if (switchTags.size) switchTagsByDate.set(day.date, switchTags);
    (day.tactic?.shifts || []).forEach((shiftRows, shift) => {
      for (const [rowIndex, stationPlan] of (shiftRows || []).entries()) {
        const canonicalIndex = hyroxStationIndex(stationPlan.station);
        const stationIndex = canonicalIndex >= 0 ? canonicalIndex : rowIndex;
        const stationName = stationPlan.station || stations[stationIndex] || `Unknown station ${rowIndex + 1}`;
        const extraction = extractBreakFacts({
          day,
          shift,
          stationIndex,
          stationPlan,
          roster: rosterTags,
          resolver,
        });
        const noteKey = `${day.date}|${shift}|${stationIndex}`;
        extractionNotes.set(noteKey, {
          invalidBreaks: extraction.invalidBreakCount,
          inferred: extraction.inferredBreaks,
          unscheduledCovers: extraction.unscheduledCovers,
        });
        for (const activity of extraction.activities) pushActivity(activity);
        for (const fact of extraction.breaks) pushBreak(fact);

        const timing = resolver.assignment(day.date, shift, stationIndex, stationName);
        const difficulty = resolver.difficultyFor(stationName, stationIndex);
        for (const owner of [...new Set((stationPlan.photographers || []).map(cleanTag).filter((tag) => rosterTags.has(tag)))]) {
          pushActivity({
            id: `primary|${day.date}|${shift}|${stationIndex}|${owner}`,
            owner,
            role: "primary",
            date: day.date,
            shift,
            stationIndex,
            stationKey: difficulty.key,
            station: stationName,
            start: timing.interval?.start ?? 0,
            end: timing.interval?.end ?? 0,
            difficulty: difficulty.difficulty,
            multiplierCenti: difficulty.multiplierCenti,
            estimatedTiming: timing.assumed,
            timingSource: timing.timingSource,
            timingMissing: timing.missing,
          });
        }
        // Rostered LS crew are working too, even though LS is not a generated
        // primary photography role. Count net time honestly but leave it
        // unscored: SG-19 difficulty ratings describe photography workload,
        // not lighting-system operation. External non-roster LS names are ignored.
        for (const owner of [...new Set((stationPlan.ls || []).map(cleanTag).filter((tag) => rosterTags.has(tag)))]) {
          pushActivity({
            id: `ls|${day.date}|${shift}|${stationIndex}|${owner}`,
            owner,
            role: "ls",
            date: day.date,
            shift,
            stationIndex,
            stationKey: difficulty.key,
            station: stationName,
            start: timing.interval?.start ?? 0,
            end: timing.interval?.end ?? 0,
            difficulty: null,
            multiplierCenti: null,
            estimatedTiming: timing.assumed,
            timingSource: timing.timingSource,
            timingMissing: timing.missing,
          });
        }
      }
    });
  }

  const personRows: HyroxWorkloadPersonSummary[] = [];
  const preliminaryAllowance = Number(config.preliminaryBreakMinutesPerShift || 0);
  const allDates = [...new Set([...days.map((d) => d.date), ...(scoped ? scopeDates : [])])].sort();

  for (const photographer of roster) {
    const tag = cleanTag(photographer.acronym || photographer.name);
    if (!tag) continue;
    const dayRows: HyroxWorkloadDaySummary[] = [];
    const primaryFacts: { date: string; shift: number; stationIndex: number; station: string }[] = [];
    const personIncomplete = new Set<string>();
    const personProvisional = new Set<string>();

    for (const date of allDates) {
      const activities = activityMap.get(`${date}|${tag}`) || [];
      const breaks = breakMap.get(`${date}|${tag}`) || [];
      const jumper = !!jumpersByDate.get(date)?.has(tag);
      if (!activities.length && !jumper) continue;
      const daySummary: HyroxWorkloadDaySummary = {
        date,
        assignments: [],
        grossDutyMinutes: 0,
        primaryMinutes: 0,
        coverMinutes: 0,
        lsMinutes: 0,
        workMinutes: 0,
        breakMinutes: 0,
        estimatedBreakMinutes: 0,
        netMinutes: 0,
        weightedCentiminutes: 0,
        jumper,
        unscheduled: false,
        incompleteReasons: [],
        provisionalReasons: [],
      };

      const items = new Map<string, HyroxWorkloadAssignmentBreakdown>();
      const activityById = new Map<string, Activity>();
      for (const activity of activities) {
        activityById.set(activity.id, activity);
        items.set(activity.id, {
          id: activity.id,
          role: activity.role,
          date,
          shift: activity.shift,
          stationIndex: activity.stationIndex,
          stationKey: activity.stationKey,
          station: activity.station,
          startMinute: activity.start,
          endMinute: activity.end,
          grossMinutes: 0,
          breakMinutes: 0,
          estimatedBreakMinutes: 0,
          netMinutes: 0,
          difficulty: activity.difficulty,
          multiplierCenti: activity.multiplierCenti,
          weightedCentiminutes: 0,
          unscoredMinutes: 0,
          estimatedTiming: activity.estimatedTiming,
          inferredBreakAttribution: false,
          timingSource: activity.timingSource,
        });
        if (activity.estimatedTiming) addDayReason(daySummary, "provisionalReasons", "station or shift timing is estimated");
        if (activity.timingMissing.length) addDayReason(daySummary, "incompleteReasons", `missing ${activity.timingMissing.join(", ")}`);
      }

      const mergedBreaks = new Map<string, Interval[]>();
      for (const fact of breaks) {
        const key = `${fact.shift}|${fact.stationIndex}`;
        const list = mergedBreaks.get(key) || [];
        list.push({ start: fact.start, end: fact.end });
        mergedBreaks.set(key, list);
        if (fact.inferred) addDayReason(daySummary, "provisionalReasons", "break owner attribution is inferred from station crew order");
      }
      for (const [key, list] of mergedBreaks) mergedBreaks.set(key, mergeIntervals(list));

      const boundaries = [...new Set(activities.flatMap((a) => [a.start, a.end]))].sort((a, b) => a - b);
      let firstStart = Number.POSITIVE_INFINITY;
      let lastEnd = 0;
      let overlapConflict = false;
      for (let i = 0; i < boundaries.length - 1; i++) {
        const segment: Interval = { start: boundaries[i], end: boundaries[i + 1] };
        if (segment.end <= segment.start) continue;
        const active = activities.filter((a) => a.start < segment.end && a.end > segment.start);
        if (!active.length) continue;
        const roleRank = (role: Activity["role"]) => role === "cover" ? 0 : role === "primary" ? 1 : 2;
        active.sort((a, b) =>
          roleRank(a.role) - roleRank(b.role) ||
          a.shift - b.shift || a.stationIndex - b.stationIndex || a.start - b.start || a.id.localeCompare(b.id)
        );
        if (active.length > 1) overlapConflict = true;
        const chosen = active[0];
        const duration = segment.end - segment.start;
        const item = items.get(chosen.id)!;
        item.grossMinutes += duration;
        daySummary.workMinutes += duration;
        if (chosen.role === "primary" || chosen.role === "ls") {
          if (chosen.role === "primary") daySummary.primaryMinutes += duration;
          else daySummary.lsMinutes += duration;
          const applicable = mergedBreaks.get(`${chosen.shift}|${chosen.stationIndex}`) || [];
          const deduction = applicable.reduce((n, br) => n + overlapMinutes(segment, br), 0);
          item.breakMinutes += deduction;
          daySummary.breakMinutes += deduction;
        } else {
          daySummary.coverMinutes += duration;
        }
        firstStart = Math.min(firstStart, segment.start);
        lastEnd = Math.max(lastEnd, segment.end);
      }
      if (overlapConflict) addDayReason(daySummary, "incompleteReasons", "overlapping working assignments exist; overlapping time was counted once");
      daySummary.grossDutyMinutes = firstStart < lastEnd ? lastEnd - firstStart : 0;

      // A preliminary planning allowance is a flat explicit assumption, never
      // silently mixed with actual break rows. Once any real deduction exists
      // in that shift, the allowance for that shift is replaced by actual data.
      if (preliminaryAllowance > 0) {
        const byShift = new Map<number, HyroxWorkloadAssignmentBreakdown[]>();
        for (const item of items.values()) {
          if (item.role !== "primary" || item.grossMinutes <= item.breakMinutes) continue;
          const list = byShift.get(item.shift) || [];
          list.push(item);
          byShift.set(item.shift, list);
        }
        for (const list of byShift.values()) {
          if (list.some((item) => item.breakMinutes > 0)) continue;
          const totalNet = list.reduce((n, item) => n + item.grossMinutes - item.breakMinutes, 0);
          if (!totalNet) continue;
          let remaining = Math.min(preliminaryAllowance, totalNet);
          const ordered = [...list].sort((a, b) => a.shift - b.shift || a.stationIndex - b.stationIndex || a.id.localeCompare(b.id));
          for (const item of ordered) {
            const available = item.grossMinutes - item.breakMinutes;
            const take = Math.min(available, remaining);
            item.breakMinutes += take;
            item.estimatedBreakMinutes += take;
            daySummary.breakMinutes += take;
            daySummary.estimatedBreakMinutes += take;
            remaining -= take;
            if (!remaining) break;
          }
        }
        addDayReason(daySummary, "provisionalReasons", "preliminary estimated break allowance used");
      }

      let unscoredMinutes = 0;
      let unscoredLsMinutes = 0;
      for (const item of [...items.values()].sort((a, b) => a.shift - b.shift || a.stationIndex - b.stationIndex || a.role.localeCompare(b.role))) {
        if (!item.grossMinutes) continue;
        item.netMinutes = Math.max(0, item.grossMinutes - item.breakMinutes);
        item.weightedCentiminutes = item.multiplierCenti === null ? 0 : item.netMinutes * item.multiplierCenti;
        item.unscoredMinutes = item.multiplierCenti === null ? item.netMinutes : 0;
        if (item.unscoredMinutes) {
          unscoredMinutes += item.unscoredMinutes;
          if (item.role === "ls") {
            unscoredLsMinutes += item.unscoredMinutes;
            addDayReason(daySummary, "incompleteReasons", "LS work has no difficulty-weighted score");
          } else {
            addDayReason(daySummary, "incompleteReasons", "station has no difficulty rating");
          }
        }
        if (item.estimatedBreakMinutes) addDayReason(daySummary, "provisionalReasons", "break deduction is an explicit preliminary estimate");
        if (item.role === "primary") primaryFacts.push({ date, shift: item.shift, stationIndex: item.stationIndex, station: item.station });
        daySummary.netMinutes += item.netMinutes;
        daySummary.weightedCentiminutes += item.weightedCentiminutes;
        daySummary.assignments.push(item);
      }
      if (unscoredMinutes - unscoredLsMinutes > 0) personIncomplete.add("one or more stations have no difficulty rating");
      if (unscoredLsMinutes) personIncomplete.add("LS work is included in net time but has no difficulty-weighted score");
      if (!breaks.length && daySummary.primaryMinutes > 0) {
        addDayReason(daySummary, "provisionalReasons", preliminaryAllowance > 0 ? "breaks are estimated rather than scheduled" : "Breaks not configured — net working hours are provisional");
      }
      if (jumper && !daySummary.workMinutes) {
        daySummary.unscheduled = true;
        addDayReason(daySummary, "incompleteReasons", "jumper cover or standby schedule not yet assigned");
      }
      if (daySummary.workMinutes > 0 && switchTagsByDate.get(date)?.has(tag)) {
        addDayReason(daySummary, "provisionalReasons", "untimed switch schedule present; station difficulty allocation uses the primary assignment only");
      }

      const noteKeys = new Set(activities.map((a) => `${date}|${a.shift}|${a.stationIndex}`));
      for (const key of noteKeys) {
        const notes = extractionNotes.get(key);
        if (!notes) continue;
        if (notes.invalidBreaks) addDayReason(daySummary, "incompleteReasons", "some break rows have missing or invalid times");
        if (notes.inferred) addDayReason(daySummary, "provisionalReasons", "some break or cover attribution is inferred");
        if (notes.unscheduledCovers.includes(tag)) addDayReason(daySummary, "incompleteReasons", "cover assignment has no scheduled interval");
      }
      for (const reason of daySummary.incompleteReasons) personIncomplete.add(reason);
      for (const reason of daySummary.provisionalReasons) personProvisional.add(reason);
      dayRows.push(daySummary);
    }

    const totals = dayRows.reduce((acc, day) => ({
      grossDutyMinutes: acc.grossDutyMinutes + day.grossDutyMinutes,
      primaryMinutes: acc.primaryMinutes + day.primaryMinutes,
      coverMinutes: acc.coverMinutes + day.coverMinutes,
      lsMinutes: acc.lsMinutes + day.lsMinutes,
      workMinutes: acc.workMinutes + day.workMinutes,
      breakMinutes: acc.breakMinutes + day.breakMinutes,
      estimatedBreakMinutes: acc.estimatedBreakMinutes + day.estimatedBreakMinutes,
      netMinutes: acc.netMinutes + day.netMinutes,
      weightedCentiminutes: acc.weightedCentiminutes + day.weightedCentiminutes,
      unscoredMinutes: acc.unscoredMinutes + day.assignments.reduce((n, item) => n + item.unscoredMinutes, 0),
      hardAssignments: acc.hardAssignments + day.assignments.filter((item) => (item.difficulty || 0) >= 4 && item.grossMinutes > 0).length,
    }), {
      grossDutyMinutes: 0,
      primaryMinutes: 0,
      coverMinutes: 0,
      lsMinutes: 0,
      workMinutes: 0,
      breakMinutes: 0,
      estimatedBreakMinutes: 0,
      netMinutes: 0,
      weightedCentiminutes: 0,
      unscoredMinutes: 0,
      hardAssignments: 0,
    });

    const part = participation.get(tag);
    let activeDays = new Set(dayRows.filter((d) => d.workMinutes > 0).map((d) => d.date)).size;
    let availabilityLimited = false;
    if (part && scoped) {
      const active = new Set<string>();
      let activeUnits = 0;
      let possibleUnits = 0;
      const jumperDates = new Set(part.jumperDates || []);
      for (const unit of options.scopeUnits || []) {
        possibleUnits++;
        if (!part.eligible) continue;
        if (part.unavailable.includes(`${unit.date}|${unit.shift}`)) continue;
        if (jumperDates.has(unit.date)) continue;
        activeUnits++;
        active.add(unit.date);
      }
      activeDays = active.size;
      availabilityLimited = activeUnits < possibleUnits || !part.eligible;
    }

    const repeats = summarizeRepeats(primaryFacts);
    const jumperDays = [...(jumpersByDate.entries())].filter(([, tags]) => tags.has(tag)).map(([date]) => date).sort();
    const incompleteReasons = [...personIncomplete].sort();
    const provisionalReasons = [...personProvisional].sort();
    const status: HyroxWorkloadPersonSummary["status"] = incompleteReasons.length ? "incomplete" : provisionalReasons.length ? "provisional" : "complete";
    const comparable = status !== "incomplete" && !availabilityLimited && (totals.netMinutes > 0 || activeDays > 0);
    personRows.push({
      tag,
      name: nameByTag.get(tag) || tag,
      activeDays,
      availabilityLimited,
      comparable,
      status,
      incompleteReasons,
      provisionalReasons,
      jumperDays,
      ...totals,
      netMinutesPerActiveDay: activeDays ? Math.round(totals.netMinutes / activeDays) : null,
      weightedCentiminutesPerActiveDay: activeDays ? Math.round(totals.weightedCentiminutes / activeDays) : null,
      ...repeats,
      days: dayRows,
    });
  }

  personRows.sort((a, b) => a.tag.localeCompare(b.tag));
  const comparableRows = personRows.filter((row) => row.comparable);
  const values = comparableRows.map((row) => row.netMinutes);
  const weighted = comparableRows.map((row) => row.weightedCentiminutes);
  const avg = (list: number[]) => list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null;
  const stats: HyroxWorkloadSummaryStats = {
    comparableCount: comparableRows.length,
    incompleteCount: personRows.filter((row) => row.status === "incomplete").length,
    provisionalCount: personRows.filter((row) => row.status === "provisional").length,
    averageNetMinutes: avg(values),
    minimumNetMinutes: values.length ? Math.min(...values) : null,
    maximumNetMinutes: values.length ? Math.max(...values) : null,
    netSpreadMinutes: values.length ? Math.max(...values) - Math.min(...values) : null,
    averageWeightedCentiminutes: avg(weighted),
    minimumWeightedCentiminutes: weighted.length ? Math.min(...weighted) : null,
    maximumWeightedCentiminutes: weighted.length ? Math.max(...weighted) : null,
    weightedSpreadCentiminutes: weighted.length ? Math.max(...weighted) - Math.min(...weighted) : null,
  };

  return {
    rows: personRows,
    stats,
    assumptions: [
      "Working hours are deterministic planning estimates, not measured attendance or physiological fatigue.",
      "Station coverage windows use exact TL overrides when present; otherwise they use the disclosed unvalidated athlete-progression planning profile.",
      "When break rows do not identify an individual owner, multi-person stations use deterministic crew-order attribution and label the result as inferred.",
      "Standby time is not inferred; jumper or cover workload without explicit intervals is labelled incomplete rather than reported as zero.",
      "Rostered LS assignments count toward net working time using the station coverage estimate, but they are unscored because photography difficulty ratings do not describe lighting-system work.",
      "Switch groups do not carry times in the current tactic model, so they are disclosed as provisional context instead of being invented as additional station intervals.",
    ],
    warnings: [],
    config,
  };
}

export function formatWorkloadMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "—";
  const sign = minutes < 0 ? "−" : "";
  const abs = Math.abs(Math.round(minutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${h}h ${String(m).padStart(2, "0")}m`;
}

/** Workload points are difficulty-weighted hours-equivalents, displayed only
    at one decimal place. Internal calculation remains integer centiminutes. */
export function formatWorkloadScore(centiminutes: number | null | undefined): string {
  if (centiminutes === null || centiminutes === undefined) return "—";
  return (centiminutes / 6000).toFixed(1);
}
