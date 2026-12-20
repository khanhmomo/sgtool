/**
 * Server-authoritative one-shot GPX assignment matching.
 *
 * The numeric part of a GPX label is the photographer's own assignment
 * sequence within one event day — never a global position index. Geographic
 * proximity selects among those eligible assignments; it never creates the
 * sequence and never searches unrelated event positions.
 */
import type { Position, TacticRow } from "@/types";
import { haversineM } from "./geo";
import { scheduleWindow } from "./lifecycle";
import { clockMinutes, operationsEventDays } from "./operations";
import { ymdInTimeZone } from "./tz";

export const SUPPORTED_LS_SLOTS = [1, 2] as const;

/** Consumer-phone fixes coarser than this cannot safely distinguish positions.
    Photographers can still retry or use the explicit exceptional fallback. */
export const MAX_AUTO_ACCURACY_M = 50;
/** Minimum/maximum plausible distance from the authoritative planned point. */
export const MIN_MATCH_RADIUS_M = 40;
export const MAX_MATCH_RADIUS_M = 100;
/** Extra planned-position tolerance beyond the reported GPS accuracy. */
export const PLANNED_POINT_TOLERANCE_M = 25;
/** Margin required before two nearby eligible positions can be separated. */
export const MIN_AMBIGUITY_MARGIN_M = 15;
/** Setup/teardown slack around literal tactic windows used only to break a
    repeat-visit tie. Missing/unparseable windows remain unknown, never zero. */
export const SCHEDULE_SLACK_MINUTES = 20;

type TacticDayLite = {
  date?: string;
  endDate?: string;
  label?: string;
  rows?: TacticRow[];
  mainName?: string;
  categories?: { id?: string; name?: string; rows?: TacticRow[] }[];
  published?: boolean;
};

export interface GpxEventShape {
  date?: string;
  endDate?: string;
  positions?: Position[];
  tactic?: TacticRow[];
  tacticPublished?: boolean;
  tacticDays?: TacticDayLite[];
  venue?: { mapLink?: string; lat?: number | null; lng?: number | null } | null;
  course?: { legs?: { points?: { lat?: number; lng?: number }[]; coords?: { lat?: number; lng?: number }[] }[] } | null;
}

export interface GpxAssignment {
  rowId: string;
  spot: string;
  positionId: string;
  positionName: string;
  sequence: number;
  day: string;
  category: string;
  arrival: string;
  finish: string;
  lat: number | null;
  lng: number | null;
  hasCoordinates: boolean;
  coordinateProblem: "" | "missing-position" | "ambiguous-position" | "missing-coordinates" | "missing-row-id";
  primary: boolean;
  lsCrew: boolean;
}

export interface GpxDayResolution {
  ok: boolean;
  day: string;
  timezone: string;
  currentEventDay: boolean;
  reason: "" | "no-event-dates" | "timezone-unreliable";
}

export interface GpxAssignmentContext {
  day: GpxDayResolution;
  assignments: GpxAssignment[];
  /** Unique spot names across all published rows, retained only so older
      already-open photographer pages do not lose the identity-gate response. */
  legacySpots: string[];
}

export interface ScoredGpxAssignment extends GpxAssignment {
  distanceM: number;
}

export type GpxMatchResult =
  | { status: "matched"; assignment: ScoredGpxAssignment; scheduleDisambiguated: boolean }
  | { status: "ambiguous"; candidates: ScoredGpxAssignment[]; reason: string }
  | { status: "no-match"; nearest: ScoredGpxAssignment | null; radiusM: number; reason: string }
  | { status: "insufficient-accuracy"; accuracyM: number; reason: string }
  | { status: "missing-coordinates"; unresolved: GpxAssignment[]; reason: string }
  | { status: "no-assignments"; reason: string };

const acronymsOf = (value: string | undefined): string[] =>
  (value || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);

const validYmd = (s: string | undefined | null): boolean => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

function dayOverlaps(day: { date?: string; endDate?: string }, selected: string): boolean {
  const start = day.date || "";
  if (!validYmd(start)) return false;
  const endRaw = day.endDate || "";
  const end = validYmd(endRaw) && endRaw >= start ? endRaw : start;
  return selected >= start && selected <= end;
}

function hasRows(day: TacticDayLite): boolean {
  return (day.rows || []).length > 0 || (day.categories || []).some((c) => (c.rows || []).length > 0);
}

/** Choose the operational day from trusted server time in the event zone.
    Before/after the event we use the nearest published boundary day so the
    workflow remains testable, but during the event an unpublished current day
    is never silently replaced by another day. */
export function resolveGpxDay(event: GpxEventShape, nowInput: Date | string | number = new Date()): GpxDayResolution {
  const days = operationsEventDays(event);
  if (!days.length) return { ok: false, day: "", timezone: "", currentEventDay: false, reason: "no-event-dates" };
  const win = scheduleWindow(event);
  const nowMs = nowInput instanceof Date ? nowInput.getTime() : typeof nowInput === "number" ? nowInput : Date.parse(nowInput);
  if (days.length === 1) {
    // A single civil event day has no day-selection ambiguity even when the
    // zone cannot be resolved; schedule tie-breaks still require the zone and
    // an exact same-day server instant.
    const current = win.reliable && win.tz && Number.isFinite(nowMs) ? ymdInTimeZone(nowMs, win.tz) : "";
    return { ok: true, day: days[0], timezone: win.reliable ? win.tz : "", currentEventDay: current === days[0], reason: "" };
  }
  if (!win.reliable || !win.tz) {
    return { ok: false, day: "", timezone: "", currentEventDay: false, reason: "timezone-unreliable" };
  }
  if (!Number.isFinite(nowMs)) return { ok: false, day: "", timezone: win.tz, currentEventDay: false, reason: "timezone-unreliable" };
  const current = ymdInTimeZone(nowMs, win.tz);
  if (days.includes(current)) return { ok: true, day: current, timezone: win.tz, currentEventDay: true, reason: "" };

  const publishedDates = new Set<string>();
  for (const day of event.tacticDays || []) {
    if (!day.published || !hasRows(day)) continue;
    const start = day.date || "";
    if (!validYmd(start)) continue;
    const end = validYmd(day.endDate) && (day.endDate || "") >= start ? day.endDate || start : start;
    for (const d of days) if (d >= start && d <= end) publishedDates.add(d);
  }
  if (!publishedDates.size && event.tacticPublished && (event.tactic || []).length) publishedDates.add(days[0]);
  const published = days.filter((d) => publishedDates.has(d));
  if (current < days[0]) {
    return { ok: true, day: published[0] || days[0], timezone: win.tz, currentEventDay: false, reason: "" };
  }
  return { ok: true, day: published[published.length - 1] || days[days.length - 1], timezone: win.tz, currentEventDay: false, reason: "" };
}

interface RowContext {
  row: TacticRow;
  day: TacticDayLite | { date: string };
  category: string;
}

function publishedRowsForDay(event: GpxEventShape, selected: string): RowContext[] {
  const contexts: RowContext[] = [];
  for (const day of event.tacticDays || []) {
    if (!day.published || !dayOverlaps(day, selected)) continue;
    for (const row of day.rows || []) contexts.push({ row, day, category: day.mainName || "Race" });
    for (const cat of day.categories || []) {
      for (const row of cat.rows || []) contexts.push({ row, day, category: cat.name || "Category" });
    }
  }
  if ((event.tacticDays || []).length) return contexts;
  const first = operationsEventDays(event)[0] || "";
  if (selected === first && event.tacticPublished) {
    for (const row of event.tactic || []) contexts.push({ row, day: { date: selected }, category: "Race" });
  }
  return contexts;
}

function legacyAssignedSpots(event: GpxEventShape, acronym: string): string[] {
  const rows: TacticRow[] = (event.tacticDays || []).length
    ? (event.tacticDays || []).filter((d) => d.published).flatMap((d) => [
        ...(d.rows || []),
        ...(d.categories || []).flatMap((c) => c.rows || []),
      ])
    : event.tacticPublished
      ? event.tactic || []
      : [];
  const spots: string[] = [];
  for (const row of rows) {
    const spot = (row.spot || "").trim();
    if (!spot || !acronymsOf(row.photographer).includes(acronym)) continue;
    if (!spots.includes(spot)) spots.push(spot);
  }
  return spots;
}

function resolvePlannedPosition(positions: Position[], spot: string): { position: Position | null; problem: GpxAssignment["coordinateProblem"] } {
  const key = spot.trim();
  const hits = new Map<string, Position>();
  for (const position of positions) {
    if ((position.photographer || "").trim() === key || (position.id || "").trim() === key) {
      hits.set(position.id, position);
    }
  }
  if (!hits.size) return { position: null, problem: "missing-position" };
  if (hits.size > 1) return { position: null, problem: "ambiguous-position" };
  const position = [...hits.values()][0];
  const valid = typeof position.lat === "number" && Number.isFinite(position.lat) && position.lat >= -90 && position.lat <= 90
    && typeof position.lng === "number" && Number.isFinite(position.lng) && position.lng >= -180 && position.lng <= 180;
  if (!valid) return { position, problem: "missing-coordinates" };
  return { position, problem: "" };
}

/** Build the photographer's ordered individual assignments for one published
    day. The sequence increments for each assignment visit involving that
    photographer, including repeat visits; it is independent for each acronym. */
export function buildGpxAssignments(event: GpxEventShape, acronymInput: string, nowInput?: Date | string | number): GpxAssignmentContext {
  const acronym = acronymInput.trim().toUpperCase();
  const day = resolveGpxDay(event, nowInput);
  const legacySpots = legacyAssignedSpots(event, acronym);
  if (!day.ok || !acronym) return { day, assignments: [], legacySpots };

  const positions = event.positions || [];
  const assignments: GpxAssignment[] = [];
  let sequence = 0;
  for (const { row, category } of publishedRowsForDay(event, day.day)) {
    const primary = acronymsOf(row.photographer).includes(acronym);
    const lsCrew = acronymsOf(row.ls).includes(acronym);
    if (!primary && !lsCrew) continue;
    sequence += 1;
    const spot = (row.spot || "").trim();
    const resolved = resolvePlannedPosition(positions, spot);
    const missingRowId = !(row.id || "").trim();
    assignments.push({
      rowId: (row.id || "").trim(),
      spot,
      positionId: resolved.position?.id || "",
      positionName: (resolved.position?.photographer || spot).trim(),
      sequence,
      day: day.day,
      category,
      arrival: row.arrival || "",
      finish: row.finish || "",
      lat: resolved.problem ? null : resolved.position?.lat ?? null,
      lng: resolved.problem ? null : resolved.position?.lng ?? null,
      hasCoordinates: !resolved.problem && !missingRowId,
      coordinateProblem: missingRowId ? "missing-row-id" : resolved.problem,
      primary,
      lsCrew,
    });
  }
  return { day, assignments, legacySpots };
}

export function eligibleAssignments(assignments: GpxAssignment[], type: "camera" | "ls"): GpxAssignment[] {
  // Outdoor tactics do not model per-spot LS capability separately: the
  // existing workflow has always allowed a primary assignee to report LS1/LS2
  // at their assigned position. Explicit LS-crew entries are additionally
  // eligible for LS reports. Hand-camera reports remain primary-only.
  return assignments.filter((a) => type === "camera" ? a.primary : (a.primary || a.lsCrew));
}

function matchRadius(accuracyM: number): number {
  return Math.min(MAX_MATCH_RADIUS_M, Math.max(MIN_MATCH_RADIUS_M, accuracyM + PLANNED_POINT_TOLERANCE_M));
}

function ambiguityMargin(accuracyM: number): number {
  return MIN_AMBIGUITY_MARGIN_M + accuracyM;
}

function zonedMinutes(utcMs: number, tz: string): number | null {
  if (!tz) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(utcMs));
  const hour = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return hour * 60 + minute;
}

function withinAssignmentWindow(assignment: GpxAssignment, minutes: number): boolean | null {
  const arrival = clockMinutes(assignment.arrival);
  const finish = clockMinutes(assignment.finish);
  if (arrival === null || finish === null || arrival === finish) return null;
  const start = arrival - SCHEDULE_SLACK_MINUTES;
  let end = finish + SCHEDULE_SLACK_MINUTES;
  if (finish < arrival) end += 1440;
  return (minutes >= start && minutes <= end) || (minutes + 1440 >= start && minutes + 1440 <= end);
}

/** Automatic proximity matching. Every eligible assignment must resolve to
    exactly one authoritative planned position before any automatic result is
    claimed; otherwise a missing point could be the photographer's real spot. */
export function matchGpxAssignment(
  assignments: GpxAssignment[],
  fix: { lat: number; lng: number; accuracy: number },
  context: { nowMs: number; timezone: string; currentEventDay: boolean }
): GpxMatchResult {
  if (!assignments.length) {
    return { status: "no-assignments", reason: "No published assignment for this photographer and camera type on the relevant event day." };
  }
  const accuracyM = Number(fix.accuracy);
  if (!Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > MAX_AUTO_ACCURACY_M) {
    return {
      status: "insufficient-accuracy",
      accuracyM,
      reason: `Reported GPS accuracy is insufficient for automatic matching (required ±${MAX_AUTO_ACCURACY_M}m or better).`,
    };
  }
  const unresolved = assignments.filter((a) => !a.hasCoordinates);
  if (unresolved.length) {
    return {
      status: "missing-coordinates",
      unresolved,
      reason: "At least one eligible assignment has missing or ambiguous authoritative planned coordinates.",
    };
  }
  const scored = assignments
    .map((a) => ({ ...a, distanceM: haversineM(a.lat!, a.lng!, fix.lat, fix.lng) }))
    .sort((a, b) => a.distanceM - b.distanceM || a.sequence - b.sequence);
  const radiusM = matchRadius(accuracyM);
  const plausible = scored.filter((a) => a.distanceM <= radiusM);
  if (!plausible.length) {
    return {
      status: "no-match",
      nearest: scored[0] || null,
      radiusM,
      reason: `GPS is outside the reliable matching radius of every eligible assigned position (±${Math.round(radiusM)}m for this fix).`,
    };
  }
  if (plausible.length === 1) {
    return { status: "matched", assignment: plausible[0], scheduleDisambiguated: false };
  }

  const marginM = ambiguityMargin(accuracyM);
  const best = plausible[0];
  const competitors = plausible.filter((a) => a.distanceM - best.distanceM <= marginM);
  if (competitors.length === 1) {
    return { status: "matched", assignment: best, scheduleDisambiguated: false };
  }

  // Repeat visits to the same physical point produce equal distances. Use
  // literal planned arrival/finish windows only when server time is inside the
  // relevant event day; unknown windows never become proof.
  if (context.currentEventDay && context.timezone) {
    const minutes = zonedMinutes(context.nowMs, context.timezone);
    if (minutes !== null) {
      const windowStates = competitors.map((a) => ({ assignment: a, active: withinAssignmentWindow(a, minutes) }));
      const active = windowStates.filter((x) => x.active === true);
      const unknown = windowStates.some((x) => x.active === null);
      if (active.length === 1 && !unknown) {
        return { status: "matched", assignment: active[0].assignment, scheduleDisambiguated: true };
      }
    }
  }

  return {
    status: "ambiguous",
    candidates: competitors.slice(0, 6),
    reason: "GPS accuracy and distance cannot reliably distinguish multiple eligible assigned positions.",
  };
}

export function publicAssignmentShape(a: GpxAssignment) {
  return {
    rowId: a.rowId,
    positionId: a.positionId,
    spot: a.spot,
    positionName: a.positionName,
    sequence: a.sequence,
    day: a.day,
    category: a.category,
    arrival: a.arrival,
    finish: a.finish,
    primary: a.primary,
    lsCrew: a.lsCrew,
    hasCoordinates: a.hasCoordinates,
  };
}

export function publicCandidateShape(a: ScoredGpxAssignment) {
  return { ...publicAssignmentShape(a), distanceM: Math.round(a.distanceM) };
}
