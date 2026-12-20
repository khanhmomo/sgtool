/**
 * Centralized event lifecycle engine — THE single source of truth for:
 *
 *   1. which readiness requirements apply to an event and whether they pass
 *   2. which lifecycle status an event should have right now
 *   3. the event's timezone and its schedule boundaries
 *
 * Everything in this file is pure — no database, no globals — so the rules
 * are unit-testable and reusable from the reconciliation job, the event
 * PATCH route and the Command Center aggregation alike.
 *
 * Lifecycle:  planning → ready → live → completed   (archived is terminal/protected)
 *
 * Timezone doctrine (per project rules + lifecycle spec):
 * - Boundaries are civil midnights in the EVENT's timezone, never the
 *   server's or viewer's.
 * - The timezone is derived from the event's own coordinates. When no
 *   reliable coordinates exist we do NOT guess: instead we evaluate whether
 *   the classification is invariant across every possible timezone
 *   (UTC-12 … UTC+14). If it is, the answer provably doesn't depend on the
 *   timezone and the transition is safe. If it isn't — the event sits
 *   within the uncertainty window of a boundary — the current status is
 *   preserved and the event is flagged for administrative review.
 */

import tzLookup from "tz-lookup";

export type LifecycleStatus = "planning" | "ready" | "live" | "completed" | "archived";

export interface LifecycleEventShape {
  date?: string;
  endDate?: string;
  type?: string;
  status?: string;
  ownerAcronym?: string;
  positions?: { lat?: number | null; lng?: number | null }[];
  venue?: { lat?: number | null; lng?: number | null; mapLink?: string } | null;
  course?: { legs?: { points?: { lat?: number; lng?: number }[]; coords?: { lat?: number; lng?: number }[] }[] } | null;
  photographers?: { acronym?: string; acronymAuto?: boolean }[];
  tacticPublished?: boolean;
  tactic?: { photographer?: string }[];
  tacticDays?: {
    date?: string;
    rows?: { photographer?: string }[];
    categories?: { rows?: { photographer?: string }[] }[];
    published?: boolean;
  }[];
  hyrox?: { date?: string; note?: string; callTime?: string; published?: boolean; tactic?: { shifts?: { photographers?: string[]; ls?: string[] }[][] } }[] | null;
}

// ── timezone resolution ──

export interface TzResolution {
  tz: string;          // "" when indeterminable
  reliable: boolean;   // false → uncertainty-invariance rules apply
  source: string;      // positions | course | venue | maplink | none
}

/** Extract lat,lng from a Google Maps link when present in the URL itself.
    Short links (maps.app.goo.gl) carry no coordinates — never fabricate. */
export function coordsFromMapLink(link: string): { lat: number; lng: number } | null {
  if (!link) return null;
  // …/@lat,lng,zoom… or …?q=lat,lng or …/place/lat,lng or ll=lat,lng
  const m = link.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/)
    || link.match(/[?&](?:q|query|ll)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Resolve the event timezone from its own geographic data, best source first. */
export function resolveEventTimezone(e: LifecycleEventShape): TzResolution {
  const candidates: { source: string; coords: { lat: number; lng: number } | null }[] = [];
  const pos = (e.positions || []).find((p) => p.lat != null && p.lng != null);
  candidates.push({ source: "positions", coords: pos ? { lat: pos.lat!, lng: pos.lng! } : null });
  let courseCoords: { lat: number; lng: number } | null = null;
  for (const leg of e.course?.legs || []) {
    const pts = leg.points || leg.coords || [];
    const hit = pts.find((p) => p.lat != null && p.lng != null);
    if (hit) { courseCoords = { lat: hit.lat!, lng: hit.lng! }; break; }
  }
  candidates.push({ source: "course", coords: courseCoords });
  candidates.push({
    source: "venue",
    coords: e.venue?.lat != null && e.venue?.lng != null ? { lat: e.venue.lat, lng: e.venue.lng } : null,
  });
  candidates.push({ source: "maplink", coords: coordsFromMapLink(e.venue?.mapLink || "") });

  for (const c of candidates) {
    if (!c.coords) continue;
    try {
      return { tz: tzLookup(c.coords.lat, c.coords.lng), reliable: true, source: c.source };
    } catch {
      // tz-lookup throws for ocean/polar coordinates — keep looking
    }
  }
  return { tz: "", reliable: false, source: "none" };
}

// ── civil-timezone boundary math ──

// Canonical implementations live in ./tz — re-exported here so existing
// lifecycle consumers (and the test suite) keep one import surface.
export { tzOffsetMs } from "./tz";
import { localMidnightUtcMs } from "./tz";

/** UTC instant of local midnight (00:00) on `dateStr` (YYYY-MM-DD) in `tz` —
    convergent offset iteration, correct across DST transitions. */
export function zonedMidnightUtcMs(dateStr: string, tz: string): number {
  return localMidnightUtcMs(dateStr, tz);
}

function dayNum(dateStr: string): number {
  return Math.floor(Date.parse(dateStr + "T12:00:00Z") / 86400000);
}
function ymdFromDayNum(n: number): string {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

export interface ScheduleWindow {
  valid: boolean;
  startDate: string;
  endDate: string;
  /** UTC instant the event period begins — 00:00 local on the first day */
  startUtcMs: number | null;
  /** UTC instant the event period ends — 00:00 local on the day AFTER the last day */
  endUtcMs: number | null;
  tz: string;
  reliable: boolean;
}

/**
 * The authoritative schedule window of an event. For date-only schedules:
 *   start boundary = 00:00 local on the first day
 *   end boundary   = 00:00 local on the day following the final day
 */
export function scheduleWindow(e: LifecycleEventShape): ScheduleWindow {
  const date = e.date || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { valid: false, startDate: "", endDate: "", startUtcMs: null, endUtcMs: null, tz: "", reliable: false };
  }
  const end = e.endDate && /^\d{4}-\d{2}-\d{2}$/.test(e.endDate) && e.endDate >= date ? e.endDate : date;
  const tzr = resolveEventTimezone(e);
  if (!tzr.reliable) {
    return { valid: true, startDate: date, endDate: end, startUtcMs: null, endUtcMs: null, tz: "", reliable: false };
  }
  const dayAfterEnd = ymdFromDayNum(dayNum(end) + 1);
  return {
    valid: true,
    startDate: date,
    endDate: end,
    startUtcMs: zonedMidnightUtcMs(date, tzr.tz),
    endUtcMs: zonedMidnightUtcMs(dayAfterEnd, tzr.tz),
    tz: tzr.tz,
    reliable: true,
  };
}

// ── readiness — the single source ──

export type ReqKey = "team_leader" | "roster" | "positions" | "tactic_published" | "course" | "gpx_positions" | "location";
export interface Requirement {
  key: ReqKey;
  label: string;
  applicable: boolean;
  met: boolean;
  blocking: boolean;   // blocking requirements gate the Ready state
  detail: string;
}

const HYROX_SCHEMA_TYPE_RE = /hyrox/i;
const INDOOR_TYPE_RE = /hyrox|fitness\s*indoor/i;

/** Canonical HYROX rotation-schema classification. Fitness Indoor is indoor
    for advisory applicability, but uses the outdoor-style row/day tactic editor. */
export function isHyroxLifecycleEvent(type: string | undefined | null): boolean {
  return HYROX_SCHEMA_TYPE_RE.test(type || "");
}

/** Indoor events never receive outdoor course/GPX advisories. */
export function isIndoorLifecycleEvent(type: string | undefined | null): boolean {
  return INDOOR_TYPE_RE.test(type || "");
}

type HxRow = { photographers?: string[]; ls?: string[] };

/** HYROX operational days — days carrying real content, not auto-generated shells. */
export function hyroxOperationalDays(e: LifecycleEventShape) {
  return (e.hyrox || []).filter((d) => {
    const rows = (d.tactic?.shifts || []).flatMap((g) => g || []);
    return rows.some((r) => (r.photographers || []).some((x) => typeof x === "string" && x.trim()) || (r.ls || []).some((x) => typeof x === "string" && x.trim()))
      || !!(d.note || "").trim() || !!(d.callTime || "").trim();
  });
}

export interface StaffingSummary { totalRows: number; assignedRows: number; opDays: number; publishedDays: number }

export function staffingSummary(e: LifecycleEventShape): StaffingSummary {
  const isHyrox = isHyroxLifecycleEvent(e.type);
  let totalRows = 0, assignedRows = 0, opDays = 0, publishedDays = 0;
  if (isHyrox) {
    const days = hyroxOperationalDays(e);
    opDays = days.length;
    publishedDays = days.filter((d) => !!d.published).length;
    for (const day of days) {
      for (const row of (day.tactic?.shifts || []).flatMap((g) => g || []) as HxRow[]) {
        totalRows++;
        if ((row.photographers || []).some((x) => typeof x === "string" && x.trim()) || (row.ls || []).some((x) => typeof x === "string" && x.trim())) assignedRows++;
      }
    }
  } else {
    const days = e.tacticDays || [];
    opDays = days.length;
    publishedDays = days.filter((d) => !!d.published).length;
    for (const day of days) {
      const rows = [
        ...(day.rows || []),
        ...(day.categories || []).flatMap((c) => c.rows || []),
      ];
      for (const row of rows) {
        totalRows++;
        if (typeof row.photographer === "string" && row.photographer.trim()) assignedRows++;
      }
    }
    // Legacy/single-day outdoor tactics live in the flat `tactic` array rather
    // than tacticDays. They are real assignments and must count toward the same
    // canonical staffing requirement; when tacticDays exist they are authoritative
    // and the flat array is only leftover seed data, so it is not double-counted.
    if (!days.length) {
      const rows = e.tactic || [];
      if (rows.length) opDays = 1;
      if (e.tacticPublished) publishedDays = opDays;
      for (const row of rows) {
        totalRows++;
        if (typeof row.photographer === "string" && row.photographer.trim()) assignedRows++;
      }
    }
  }
  return { totalRows, assignedRows, opDays, publishedDays };
}

export function isTacticPublished(e: LifecycleEventShape, s?: StaffingSummary): boolean {
  const st = s || staffingSummary(e);
  if (isHyroxLifecycleEvent(e.type)) return st.opDays > 0 && st.publishedDays === st.opDays;
  return !!(e.tacticPublished || st.publishedDays > 0);
}

/**
 * The readiness checklist — ONE implementation, reused by the lifecycle
 * engine, the Command Center cards and the migration report.
 *
 * Blocking (gate the Ready state — nothing works without them):
 *   team_leader, roster, positions, tactic_published
 * Advisory (surfaced as warnings, never block):
 *   course / gpx_positions (outdoor only), location
 */
export function readinessChecklist(e: LifecycleEventShape): Requirement[] {
  const outdoor = !isIndoorLifecycleEvent(e.type);
  const isHyrox = isHyroxLifecycleEvent(e.type);
  const st = staffingSummary(e);
  const photogs = (e.photographers || []).filter((p) => !p.acronymAuto).length;
  const published = isTacticPublished(e, st);
  const hasCourse = !!(e.course?.legs?.length);
  const hasPositions = (e.positions || []).length > 0;
  const publicationDetail = !isHyrox
    ? (published ? "Tactic published — photographers can see assignments" : "Tactic not published — photographers would see nothing")
    : published
      ? `All ${st.opDays} operational day${st.opDays === 1 ? "" : "s"} published`
      : st.opDays > 0
        ? `${st.opDays - st.publishedDays} of ${st.opDays} operational days unpublished`
        : "No operational tactic day exists to publish";

  return [
    {
      key: "team_leader", label: "Team Leader assigned", applicable: true, blocking: true,
      met: !!(e.ownerAcronym || "").trim(),
      detail: e.ownerAcronym ? `Team leader: ${e.ownerAcronym}` : "No team leader assigned — someone must own this event",
    },
    {
      key: "roster", label: "Photographer roster ready", applicable: true, blocking: true,
      met: photogs > 0,
      detail: photogs ? `${photogs} photographers on the roster` : "No photographers on the roster yet",
    },
    {
      key: "positions", label: "Shooting positions staffed", applicable: true, blocking: true,
      met: st.totalRows > 0 && st.assignedRows === st.totalRows,
      detail: st.totalRows === 0
        ? "No tactic rows exist yet — nothing can be staffed"
        : st.assignedRows === st.totalRows
          ? `All ${st.totalRows} positions staffed`
          : `${st.totalRows - st.assignedRows} of ${st.totalRows} positions unstaffed`,
    },
    {
      key: "tactic_published", label: "Tactic published", applicable: true, blocking: true,
      met: published,
      detail: publicationDetail,
    },
    {
      key: "course", label: "Course information available", applicable: outdoor, blocking: false,
      met: hasCourse,
      detail: outdoor ? (hasCourse ? "Course file loaded" : "No course file loaded") : "Not applicable — indoor event",
    },
    {
      key: "gpx_positions", label: "GPX positions mapped", applicable: outdoor, blocking: false,
      met: hasPositions,
      detail: outdoor ? (hasPositions ? "Positions mapped for GPX check-in" : "No positions mapped — GPX check-in unavailable") : "Not applicable — indoor event",
    },
  ];
}

export interface ReadinessSummary {
  ready: boolean;             // all applicable BLOCKING requirements met
  blockingUnmet: Requirement[];
  advisoryUnmet: Requirement[];
  requirements: Requirement[];
}

export function readiness(e: LifecycleEventShape): ReadinessSummary {
  const reqs = readinessChecklist(e);
  const blockingUnmet = reqs.filter((r) => r.applicable && r.blocking && !r.met);
  const advisoryUnmet = reqs.filter((r) => r.applicable && !r.blocking && !r.met);
  return { ready: blockingUnmet.length === 0, blockingUnmet, advisoryUnmet, requirements: reqs };
}

/** Display rollup — THE one definition of the readiness bands shown across
    the Command Center (Upcoming panel, timeline, pins). Derivation rules:
      unknown         no usable schedule date
      not_ready       any applicable BLOCKING requirement unmet
      needs_attention blocking all met, but an applicable advisory is unmet
      ready           every applicable requirement met
    Advisory items (course, GPX positions) never produce "not_ready" — they
    degrade operations but don't prevent them. */
export type ReadinessBand = "ready" | "needs_attention" | "not_ready" | "unknown";
export function readinessBand(summary: ReadinessSummary, hasDate: boolean): ReadinessBand {
  if (!hasDate) return "unknown";
  if (summary.blockingUnmet.length > 0) return "not_ready";
  if (summary.advisoryUnmet.length > 0) return "needs_attention";
  return "ready";
}

// ── lifecycle evaluation ──

export type SchedulePhase = "before" | "during" | "after" | "uncertain" | "invalid";

export interface LifecycleEvaluation {
  /** the status the engine would apply (null when no safe determination) */
  targetStatus: LifecycleStatus | null;
  /** machine-readable reason for audit logs */
  reason: string;
  /** human-readable explanation */
  explanation: string;
  phase: SchedulePhase;
  window: ScheduleWindow;
  readiness: ReadinessSummary;
  /** why the engine can't safely evaluate — "" when it can */
  flag: "" | "no-schedule" | "timezone-uncertain";
}

// Largest possible UTC offsets — a transition is timezone-independent only
// when it holds across this whole range.
const TZ_UNCERTAINTY_MS = 14 * 3600000;

function classifyPhase(win: ScheduleWindow, nowMs: number): SchedulePhase {
  if (!win.valid) return "invalid";
  if (win.startUtcMs !== null && win.endUtcMs !== null) {
    if (nowMs < win.startUtcMs) return "before";
    if (nowMs >= win.endUtcMs) return "after";
    return "during";
  }
  // No reliable timezone — prove the phase without one. The true boundary
  // instants lie within ±14h of the UTC-noon-anchored estimate; only when
  // `now` is outside the overlap of all possibilities is the phase certain.
  const utcStartGuess = Date.parse(win.startDate + "T00:00:00Z");
  const endDayAfter = ymdFromDayNum(dayNum(win.endDate) + 1);
  const utcEndGuess = Date.parse(endDayAfter + "T00:00:00Z");
  if (nowMs < utcStartGuess - TZ_UNCERTAINTY_MS) return "before";
  if (nowMs >= utcEndGuess + TZ_UNCERTAINTY_MS) return "after";
  if (nowMs >= utcStartGuess + TZ_UNCERTAINTY_MS && nowMs < utcEndGuess - TZ_UNCERTAINTY_MS) return "during";
  return "uncertain";
}

/**
 * Evaluate the correct lifecycle status of an event at `now`.
 * Priority order (per spec):
 *   1. archived / invalid schedule  → never touched automatically
 *   2. end boundary reached          → completed
 *   3. start reached, not ended      → live
 *   4. not started + readiness pass  → ready
 *   5. otherwise                     → planning
 */
export function evaluateLifecycle(e: LifecycleEventShape, now: Date = new Date()): LifecycleEvaluation {
  const win = scheduleWindow(e);
  const r = readiness(e);
  const nowMs = now.getTime();
  const base = { window: win, readiness: r };

  if (!win.valid) {
    return {
      ...base, targetStatus: null, phase: "invalid", flag: "no-schedule",
      reason: "invalid-schedule",
      explanation: "No valid start date — lifecycle cannot be evaluated safely",
    };
  }

  const phase = classifyPhase(win, nowMs);

  if (phase === "uncertain") {
    return {
      ...base, targetStatus: null, phase, flag: "timezone-uncertain",
      reason: "timezone-uncertain",
      explanation: "Event has no reliable coordinates and its schedule is within the timezone-uncertainty window of a boundary — status preserved until the phase is provable in every timezone",
    };
  }

  if (phase === "after") {
    return {
      ...base, targetStatus: "completed", phase, flag: "",
      reason: "scheduled-end-reached",
      explanation: `Scheduled event period ended (${win.startDate}${win.endDate !== win.startDate ? ` → ${win.endDate}` : ""}) — completed represents the end of the schedule, not confirmation of post-event work`,
    };
  }

  if (phase === "during") {
    return {
      ...base, targetStatus: "live", phase, flag: "",
      reason: "scheduled-start-reached",
      explanation: r.ready
        ? "Scheduled event period has begun"
        : `Scheduled event period has begun with incomplete readiness: ${r.blockingUnmet.map((x) => x.label).join(", ")}`,
    };
  }

  // phase === "before" — readiness decides planning vs ready
  if (r.ready) {
    return {
      ...base, targetStatus: "ready", phase, flag: "",
      reason: "readiness-complete",
      explanation: "All mandatory readiness requirements satisfied",
    };
  }
  return {
    ...base, targetStatus: "planning", phase, flag: "",
    reason: "readiness-incomplete",
    explanation: `Mandatory requirements incomplete: ${r.blockingUnmet.map((x) => x.label).join(", ")}`,
  };
}
