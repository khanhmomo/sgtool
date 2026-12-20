/**
 * Event race-day operations derivation.
 *
 * Everything here is deliberately conservative: roster entries, planned
 * assignments, one-shot GPX reports and TL confirmations are separate facts.
 * This module never upgrades one kind of evidence into another.
 */
import type {
  ChecklistGroup,
  EventStatus,
  LocationLog,
  Photographer,
  Position,
  ScheduleItem,
  TacticDay,
  TacticRow,
} from "@/types";
import { evaluateLifecycle, scheduleWindow } from "./lifecycle";
import { haversineM } from "./geo";
import { addDaysYmd, tzOffsetLabel, ymdInTimeZone } from "./tz";
import { dateRangeYmd, fmtDate } from "./utils";
import { tacticDayKey } from "./tactic-meta";

export type OperationsSeverity = "critical" | "advisory";
export type OperationsNoteKind = "note" | "issue" | "confirmation";
export type OperationsTargetType = "none" | "day" | "schedule" | "position";

export interface OperationsEventInput {
  type?: string;
  date?: string;
  endDate?: string;
  status?: EventStatus | string;
  photographers?: Photographer[];
  positions?: Position[];
  locationLogs?: LocationLog[];
  tactic?: TacticRow[];
  tacticPublished?: boolean;
  tacticDays?: TacticDay[];
  schedule?: ScheduleItem[];
  checklist?: ChecklistGroup[];
  /** Legacy/manual camera-check confirmations, bucketed by event day then photographer id */
  cameraCheck?: Record<string, Record<string, { checked?: boolean }>>;
  venue?: { mapLink?: string; lat?: number | null; lng?: number | null } | null;
  course?: { legs?: { points?: { lat?: number; lng?: number }[]; coords?: { lat?: number; lng?: number }[] }[] } | null;
}

export interface OperationsCameraSubmission {
  photographerId?: string;
  acronym?: string;
  createdAt?: string | Date;
  review?: { status?: "pending" | "accepted" | "denied" | string };
}

export interface OperationsNote {
  id: string;
  mutationId?: string;
  day: string;
  kind: OperationsNoteKind;
  text: string;
  targetType: OperationsTargetType;
  targetId: string;
  targetLabel: string;
  authorId: string;
  authorAcronym: string;
  createdAt: string;
  status: "open" | "resolved" | "closed";
  resolvedBy?: string;
  resolvedByAcronym?: string;
  resolvedAt?: string | null;
}

export interface OperationsDayEntry {
  date: string;
  index: number;
  total: number;
  isActualToday: boolean;
  isSelected: boolean;
  relation: "past" | "today" | "future" | "unknown";
}

export interface OperationsReport {
  id: string;
  spot: string;
  acronym: string;
  photographerName: string;
  type: "camera" | "ls";
  lsIndex: number | null;
  seq: number;
  label: string;
  accuracy: number | null;
  lat: number;
  lng: number;
  /** Straight-line offset to the matched planned position; null means either
      side does not have usable coordinates — never an inferred value. */
  distanceToPlannedM: number | null;
  sentAt: string;
  /** Authoritative assignment day used for coverage. This is intentionally
      distinct from the submission timestamp's calendar day. */
  assignmentDay: string;
  /** stored = server-matched metadata; inferred = conservative legacy fallback;
      timestamp = event-zone timestamp fallback. */
  assignmentDaySource: "stored" | "inferred" | "timestamp";
  sentAtEventTime: string;
  /** Explicit event-zone instant label, including the date when needed. */
  sentAtEventLabel: string;
  ageMinutes: number | null;
  freshness: "fresh" | "recent" | "older" | "unknown";
  matchesAssignment: boolean;
}

export interface OperationsPosition {
  rowId: string;
  spot: string;
  category: string;
  dayKey: string;
  dayLabel: string;
  photographers: string;
  ls: string;
  assignedAcronyms: string[];
  unknownAcronyms: string[];
  arrival: string;
  finish: string;
  note: string;
  positionId: string;
  hasCoordinates: boolean;
  mapLink: string;
  manuallyConfirmed: boolean;
  confirmationCount: number;
  /** Assigned acronyms that can authenticate to the public one-shot submission
      workflow. These are the only hand-camera reports treated as expected. */
  expectedHandAcronyms: string[];
  handReports: OperationsReport[];
  lsReports: OperationsReport[];
}

export interface OperationsScheduleEntry {
  id: string;
  dayText: string;
  time: string;
  title: string;
  detail: string;
  timeMinutes: number | null;
  temporal: "earlier" | "next" | "upcoming" | "past-day" | "future-day" | "unknown";
  manuallyConfirmed: boolean;
  confirmationText: string;
}

export interface OperationsIssue {
  id: string;
  severity: OperationsSeverity;
  kind: string;
  title: string;
  detail: string;
  tab: "team" | "tactic" | "course" | "camera" | "checklist" | "operations";
  dayKey?: string;
  focus?: string;
}


export interface OperationsSnapshot {
  generatedAt: string;
  serverNow: string;
  status: EventStatus | string;
  timezone: {
    tz: string;
    reliable: boolean;
    source: string;
    offsetLabel: string;
    localDate: string;
    localTime: string;
    uncertain: boolean;
  };
  days: OperationsDayEntry[];
  selectedDay: string;
  actualDay: string;
  selectedDayIndex: number;
  totalDays: number;
  selectedRelation: "past" | "today" | "future" | "unknown";
  coverage: {
    plannedRows: number;
    assignedRows: number;
    unassignedRows: number;
    percent: number | null;
    unknownRosterAssignments: number;
  };
  camera: {
    eligibleRoster: number;
    accepted: number;
    pending: number;
    denied: number;
    notSubmitted: number;
    manuallyConfirmed: number;
    autoAcronymExcluded: number;
  };
  gpx: {
    expectedHandReports: number;
    observedExpectedHandReports: number;
    uniqueSubmitters: number;
    lsReports: number;
    unattributedByTimezone: number;
    latestAt: string;
  };
  schedule: {
    entries: OperationsScheduleEntry[];
    unallocatedCount: number;
    hasIncompleteTiming: boolean;
  };
  positions: OperationsPosition[];
  actions: OperationsIssue[];
  notes: OperationsNote[];
  checklistOperationalOpen: number;
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};

function validYmd(s: string | undefined | null): boolean {
  if (!s || !YMD_RE.test(s)) return false;
  const [year, month, day] = s.split("-").map(Number);
  // Civil-date validation only: noon local parsing avoids viewer-zone day
  // shifts, while comparing the parts rejects rollover dates such as Feb 30.
  const parsed = new Date(`${s}T12:00:00`);
  return !Number.isNaN(parsed.getTime())
    && parsed.getFullYear() === year
    && parsed.getMonth() + 1 === month
    && parsed.getDate() === day;
}

function isoTime(v: string | Date | undefined): string {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function acronyms(v: string | undefined): string[] {
  return (v || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
}

function zonedClock(utcMs: number, tz: string): { date: string; time: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    minutes: hour * 60 + minute,
  };
}

/** Concise event-zone instant label for operational evidence. Real instants
    must not be reformatted in the server/viewer zone on a race-day surface. */
function eventInstantLabel(value: string | Date | undefined, tz: string, currentYmd: string): string {
  const iso = isoTime(value);
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms) || !tz) return "";
  const clock = zonedClock(ms, tz);
  return clock.date === currentYmd ? `${clock.time} event local` : `${fmtDate(clock.date)}, ${clock.time} event local`;
}

/** Parse one literal clock time. Returns minutes or null when absent/invalid.
    Non-string legacy values are unknown input, never a crash. */
export function clockMinutes(value: string | undefined): number | null {
  const s = (typeof value === "string" ? value : "").trim();
  let m = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m) {
    let h = Number(m[1]);
    const minute = Number(m[2]);
    if (h < 1 || h > 12 || minute > 59) return null;
    h %= 12;
    if (m[3].toUpperCase() === "PM") h += 12;
    return h * 60 + minute;
  }
  m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const minute = Number(m[2]);
  if (h > 23 || minute > 59) return null;
  return h * 60 + minute;
}

function monthDay(ymd: string): { month: number; day: number; year: number } {
  const [year, month, day] = ymd.split("-").map(Number);
  return { year, month, day };
}

/**
 * Associate legacy free-text schedule day labels only when the meaning is
 * explicit. Unsupported labels remain unallocated rather than being guessed.
 */
export function scheduleAppliesToDay(dayText: string, selected: string, eventDays: string[]): boolean {
  const raw = (dayText || "").trim();
  if (!raw || !validYmd(selected)) return false;
  if (validYmd(raw)) return raw === selected;
  const s = raw.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const idx = eventDays.indexOf(selected);

  const ordinal = s.match(/^(?:event|race)?\s*day\s*(\d{1,2})$/);
  if (ordinal) return idx === Number(ordinal[1]) - 1;
  if ((s === "race day" || s === "event day") && eventDays.length === 1) return idx === 0;

  const sel = monthDay(selected);
  const monthFirst = s.match(/^([a-z]+)\s+(\d{1,2})(?:\s+(\d{4}))?$/);
  const dayFirst = s.match(/^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/);
  const parsed = monthFirst
    ? { mon: MONTHS[monthFirst[1]], day: Number(monthFirst[2]), year: monthFirst[3] ? Number(monthFirst[3]) : null }
    : dayFirst
      ? { mon: MONTHS[dayFirst[2]], day: Number(dayFirst[1]), year: dayFirst[3] ? Number(dayFirst[3]) : null }
      : null;
  if (!parsed?.mon) return false;
  if (parsed.year !== null && parsed.year !== sel.year) return false;
  return parsed.mon === sel.month && parsed.day === sel.day;
}

interface RowContext {
  row: TacticRow;
  day: { date?: string; endDate?: string; label?: string; callTime?: string; published?: boolean };
  category: string;
  dayLabel: string;
  legacy: boolean;
}

function dayOverlaps(day: { date?: string; endDate?: string }, selected: string): boolean {
  const start = day.date || "";
  if (!validYmd(start)) return false;
  const endCandidate = day.endDate || "";
  const end = validYmd(endCandidate) && endCandidate >= start ? endCandidate : start;
  return selected >= start && selected <= end;
}

function reportTypeMatchesRow(row: TacticRow, log: LocationLog): boolean {
  const sender = (log.acronym || "").trim().toUpperCase();
  if (!sender) return false;
  const primary = acronyms(row.photographer);
  if (log.type === "camera") return primary.includes(sender);
  return primary.includes(sender) || acronyms(row.ls).includes(sender);
}

function rowMatchesReportIdentity(
  row: TacticRow,
  log: LocationLog,
  positionsByName: Map<string, Position>
): boolean {
  // New server-matched submissions carry the immutable assignment row. That
  // association remains useful evidence even if the row is later reassigned.
  if (log.tacticRowId) return String(row.id || "") === String(log.tacticRowId);
  const position = positionsByName.get((row.spot || "").trim());
  if (log.positionId && position?.id) {
    // A position id alone identifies the physical spot, not which photographer
    // visited it, so sender eligibility is still required.
    return String(position.id) === String(log.positionId) && reportTypeMatchesRow(row, log);
  }
  return (row.spot || "") === (log.spot || "") && reportTypeMatchesRow(row, log);
}

function reportTargetBaseKey(log: LocationLog): string {
  if (log.tacticRowId) return `row:${log.tacticRowId}`;
  if (log.positionId) return `position:${log.positionId}`;
  return `spot:${log.spot || ""}`;
}

function operationRows(event: OperationsEventInput, selected: string, calendarDays: string[]): RowContext[] {
  const contexts: RowContext[] = [];
  for (const day of event.tacticDays || []) {
    if (!dayOverlaps(day, selected)) continue;
    const label = day.label || (day.date ? fmtDate(day.date) : "Unscheduled tactic");
    for (const row of day.rows || []) contexts.push({ row, day, category: day.mainName || "Race", dayLabel: label, legacy: false });
    for (const cat of day.categories || []) {
      for (const row of cat.rows || []) contexts.push({ row, day, category: cat.name || "Category", dayLabel: label, legacy: false });
    }
  }
  if (contexts.length || (event.tacticDays || []).length) return contexts;

  // Legacy flat outdoor tactics are materialized on the first event day by the
  // existing editor. They are therefore evidence for day 1 only — never copied
  // mentally across a multi-day event.
  const first = calendarDays[0] || (validYmd(event.date) ? event.date! : "");
  if (selected === first) {
    for (const row of event.tactic || []) {
      contexts.push({
        row,
        day: { date: selected },
        category: "Race",
        dayLabel: selected ? fmtDate(selected) : "Legacy tactic",
        legacy: true,
      });
    }
  }
  return contexts;
}

function ageReport(sentAtMs: number, nowMs: number): { ageMinutes: number | null; freshness: OperationsReport["freshness"] } {
  if (!Number.isFinite(sentAtMs) || !Number.isFinite(nowMs)) return { ageMinutes: null, freshness: "unknown" };
  const age = Math.max(0, Math.round((nowMs - sentAtMs) / 60000));
  // Transparent presentation bands only; exact age remains visible in the UI.
  return { ageMinutes: age, freshness: age <= 30 ? "fresh" : age <= 120 ? "recent" : "older" };
}

function normalizeNote(n: Partial<OperationsNote> & { createdAt?: string | Date; resolvedAt?: string | Date | null }): OperationsNote {
  return {
    id: String(n.id || ""),
    mutationId: n.mutationId ? String(n.mutationId) : "",
    day: String(n.day || ""),
    kind: n.kind === "issue" || n.kind === "confirmation" ? n.kind : "note",
    text: String(n.text || ""),
    targetType: ["schedule", "position", "day"].includes(String(n.targetType)) ? n.targetType as OperationsTargetType : "none",
    targetId: String(n.targetId || ""),
    targetLabel: String(n.targetLabel || ""),
    authorId: String(n.authorId || ""),
    authorAcronym: String(n.authorAcronym || ""),
    createdAt: isoTime(n.createdAt),
    status: n.status === "resolved" ? "resolved" : n.status === "closed" ? "closed" : "open",
    resolvedBy: n.resolvedBy || "",
    resolvedByAcronym: n.resolvedByAcronym || "",
    resolvedAt: n.resolvedAt ? isoTime(n.resolvedAt) : null,
  };
}

function relevantChecklistItems(event: OperationsEventInput, selected: string, eventDays: string[]) {
  const idx = eventDays.indexOf(selected);
  const sel = validYmd(selected) ? monthDay(selected) : null;
  const monthName = sel ? Object.keys(MONTHS).find((k) => MONTHS[k] === sel.month && k.length > 3) || "" : "";
  const tokens = [
    selected.toLowerCase(),
    idx >= 0 ? `day ${idx + 1}` : "",
    sel ? `${monthName} ${sel.day}` : "",
  ].filter(Boolean);
  const out: { group: string; item: string; groupId: string; itemId: string }[] = [];
  for (const group of event.checklist || []) {
    const g = (group.title || "").toLowerCase();
    const groupRelevant = /race[-\s]?day|event[-\s]?day|operations?/i.test(g) || tokens.some((t) => t && g.includes(t));
    if (!groupRelevant) continue;
    for (const item of group.items || []) {
      if (!item.done) out.push({ group: group.title || "Checklist", item: item.text || "", groupId: group.id, itemId: item.id });
    }
  }
  return out;
}

export interface NormalizedOperationsReport {
  log: LocationLog;
  sentAt: string;
  sentMs: number;
  localDay: string;
  assignmentDay: string;
  assignmentDaySource: "stored" | "inferred" | "timestamp";
  targetRowId: string;
  targetKey: string;
}

/** Normalize append-only one-shot location logs into assignment-day evidence.
    This read-side projection is the shared source for Operations, Course map
    markers, position counters and audit-table filtering. It never rewrites the
    stored historical log or guesses when repeated assignments are ambiguous. */
export function normalizeOperationsReports(event: OperationsEventInput): NormalizedOperationsReport[] {
  const days = operationsEventDays(event);
  const win = scheduleWindow(event);
  const positionsByName = new Map<string, Position>();
  for (const p of event.positions || []) {
    positionsByName.set((p.photographer || "").trim(), p);
    positionsByName.set((p.id || "").trim(), p);
  }
  const rowsByDay = new Map(days.map((d) => [d, operationRows(event, d, days)]));

  return (event.locationLogs || []).map((log) => {
    const sentAt = isoTime(log.sentAt);
    const sentMs = sentAt ? Date.parse(sentAt) : NaN;
    const localDay = win.reliable && win.tz && Number.isFinite(sentMs) ? ymdInTimeZone(sentMs, win.tz) : "";
    const logDay = typeof log.day === "string" ? log.day : "";
    const storedDay = validYmd(logDay) && days.includes(logDay) ? logDay : "";
    let assignmentDay = storedDay;
    let assignmentDaySource: NormalizedOperationsReport["assignmentDaySource"] = storedDay ? "stored" : "timestamp";

    if (!assignmentDay && win.reliable) {
      const matchingDays: string[] = [];
      for (const d of days) {
        const matched = (rowsByDay.get(d) || []).some(({ row }) => rowMatchesReportIdentity(row, log, positionsByName));
        if (matched) matchingDays.push(d);
      }
      if (matchingDays.length === 1) {
        // A unique assignment is safe read-side attribution for legacy data.
        // It does not rewrite the stored log label, spot, timestamp or sender.
        assignmentDay = matchingDays[0];
        assignmentDaySource = "inferred";
      } else if (matchingDays.length > 1 && !matchingDays.includes(localDay)) {
        const futureMatches = localDay ? matchingDays.filter((d) => d >= localDay) : [];
        if (futureMatches.length === 1) {
          assignmentDay = futureMatches[0];
          assignmentDaySource = "inferred";
        }
      }
    }
    if (!assignmentDay) assignmentDay = localDay;

    // Resolve the stable row where possible so old spot-keyed logs and new
    // identifier-keyed logs collapse into one logical latest report target.
    let targetRowId = "";
    if (assignmentDay) {
      const matches = (rowsByDay.get(assignmentDay) || [])
        .filter(({ row }) => rowMatchesReportIdentity(row, log, positionsByName));
      if (matches.length === 1) targetRowId = String(matches[0].row.id || "");
    }
    const targetKey = targetRowId ? `row:${targetRowId}` : reportTargetBaseKey(log);
    return { log, sentAt, sentMs, localDay, assignmentDay, assignmentDaySource, targetRowId, targetKey };
  });
}

/** Build the complete outdoor operations snapshot for one selected event day. */
export function buildOperationsSnapshot(
  event: OperationsEventInput,
  cameraSubmissions: OperationsCameraSubmission[],
  rawNotes: (Partial<OperationsNote> & { createdAt?: string | Date; resolvedAt?: string | Date | null })[],
  requestedDay = "",
  nowInput: Date | string = new Date()
): OperationsSnapshot {
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const nowMs = now.getTime();
  const generatedAt = Number.isNaN(nowMs) ? new Date().toISOString() : now.toISOString();
  const safeNowMs = Number.isNaN(nowMs) ? Date.parse(generatedAt) : nowMs;
  const days = operationsEventDays(event);
  const win = scheduleWindow(event);
  const evaluation = evaluateLifecycle(event, now);
  const clock = win.reliable && win.tz ? zonedClock(safeNowMs, win.tz) : { date: "", time: "", minutes: -1 };
  const actualDay = days.includes(clock.date) ? clock.date : "";
  let selected = validYmd(requestedDay) && days.includes(requestedDay) ? requestedDay : "";
  if (!selected) {
    if (actualDay) selected = actualDay;
    else if (evaluation.phase === "after") selected = days[days.length - 1] || "";
    else selected = days[0] || "";
  }
  const selectedIndex = days.indexOf(selected);
  const relation: OperationsSnapshot["selectedRelation"] = !clock.date || selectedIndex < 0
    ? "unknown"
    : selected === clock.date
      ? "today"
      : selected < clock.date
        ? "past"
        : "future";

  const dayEntries: OperationsDayEntry[] = days.map((date, index) => ({
    date,
    index,
    total: days.length,
    isActualToday: date === actualDay,
    isSelected: date === selected,
    relation: !clock.date ? "unknown" : date === clock.date ? "today" : date < clock.date ? "past" : "future",
  }));

  const notes = rawNotes
    .map(normalizeNote)
    .filter((n) => n.id && n.day === selected)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
  const confirmations = notes.filter((n) => n.kind === "confirmation");

  const rows = operationRows(event, selected, days);
  const rosterByAcronym = new Map<string, Photographer>();
  const publicRoster = new Set<string>();
  for (const p of event.photographers || []) {
    const a = (p.acronym || "").trim().toUpperCase();
    if (!a) continue;
    rosterByAcronym.set(a, p);
    if (!p.acronymAuto) publicRoster.add(a);
  }

  const positionsByName = new Map<string, Position>();
  for (const p of event.positions || []) {
    positionsByName.set((p.photographer || "").trim(), p);
    positionsByName.set((p.id || "").trim(), p);
  }

  const reportCandidates = normalizeOperationsReports(event);
  const unattributedByTimezone = reportCandidates.filter((r) => !r.assignmentDay).length;
  const dayReportsRaw = reportCandidates.filter((r) => r.assignmentDay === selected);
  // Logical targets are stable assignment/position/spot + sender + camera/LS
  // number. Embedded locationLogs are append-only, but array order is not
  // treated as proof: the newest trusted server timestamp wins.
  const latestReports = new Map<string, (typeof dayReportsRaw)[number]>();
  for (const hit of dayReportsRaw) {
    const key = [hit.targetKey, hit.log.acronym, hit.log.type, hit.log.lsIndex ?? "x"].join("|");
    const prior = latestReports.get(key);
    if (!prior || hit.sentMs >= prior.sentMs) latestReports.set(key, hit);
  }

  function reportMatchesRow(hit: (typeof dayReportsRaw)[number], row: TacticRow, planned?: Position): boolean {
    if (hit.log.tacticRowId) return String(hit.log.tacticRowId) === String(row.id || "");
    if (hit.targetRowId) return hit.targetRowId === String(row.id || "");
    if (hit.log.positionId && planned?.id) return String(hit.log.positionId) === String(planned.id);
    return hit.log.spot === row.spot;
  }

  function makeReport(hit: (typeof dayReportsRaw)[number], assigned: Set<string>, planned?: Position): OperationsReport | null {
    if (!hit) return null;
    const age = ageReport(hit.sentMs, safeNowMs);
    const lat = typeof hit.log.lat === "number" && Number.isFinite(hit.log.lat) ? hit.log.lat : NaN;
    const lng = typeof hit.log.lng === "number" && Number.isFinite(hit.log.lng) ? hit.log.lng : NaN;
    const plannedLat = typeof planned?.lat === "number" && Number.isFinite(planned.lat) ? planned.lat : null;
    const plannedLng = typeof planned?.lng === "number" && Number.isFinite(planned.lng) ? planned.lng : null;
    return {
      id: hit.log.id,
      spot: hit.log.spot,
      acronym: hit.log.acronym,
      photographerName: hit.log.photographerName,
      type: hit.log.type,
      lsIndex: hit.log.lsIndex,
      seq: hit.log.seq,
      label: hit.log.label,
      accuracy: typeof hit.log.accuracy === "number" && Number.isFinite(hit.log.accuracy) ? hit.log.accuracy : null,
      lat,
      lng,
      distanceToPlannedM:
        plannedLat !== null && plannedLng !== null && Number.isFinite(lat) && Number.isFinite(lng)
          ? haversineM(plannedLat, plannedLng, lat, lng)
          : null,
      sentAt: hit.sentAt,
      assignmentDay: hit.assignmentDay,
      assignmentDaySource: hit.assignmentDaySource,
      sentAtEventTime: win.reliable && win.tz && Number.isFinite(hit.sentMs) ? zonedClock(hit.sentMs, win.tz).time : "",
      sentAtEventLabel: win.reliable && win.tz ? eventInstantLabel(hit.sentAt, win.tz, selected) : "",
      ageMinutes: age.ageMinutes,
      freshness: age.freshness,
      matchesAssignment: assigned.has((hit.log.acronym || "").toUpperCase()),
    };
  }

  let assignedRows = 0;
  let unknownRosterAssignments = 0;
  const positions: OperationsPosition[] = rows.map(({ row, day, category, dayLabel }) => {
    const assigned = acronyms(row.photographer);
    const assignedSet = new Set(assigned);
    const unknown = assigned.filter((a) => !rosterByAcronym.has(a));
    unknownRosterAssignments += unknown.length;
    if (assigned.length) assignedRows++;
    const position = positionsByName.get((row.spot || "").trim());
    const confirmHits = confirmations.filter((n) => n.targetType === "position" && n.targetId === row.id);
    // All hand-camera reports for this planned spot remain visible, even when a
    // later assignment edit means the sender is no longer the current assignee.
    // The mismatch is explicit; hiding the report would misrepresent the only
    // one-shot evidence that exists.
    const handReports: OperationsReport[] = [...latestReports.values()]
      .filter((r) => r.log.type === "camera" && reportMatchesRow(r, row, position))
      .map((r) => makeReport(r, assignedSet, position))
      .filter((x): x is OperationsReport => !!x)
      .sort((a, b) => a.acronym.localeCompare(b.acronym));
    const lsReports: OperationsReport[] = [...latestReports.values()]
      .filter((r) => r.log.type === "ls" && reportMatchesRow(r, row, position))
      .map((r) => makeReport(r, assignedSet, position))
      .filter((x): x is OperationsReport => !!x)
      .sort((a, b) => a.acronym.localeCompare(b.acronym) || (a.lsIndex || 0) - (b.lsIndex || 0));
    return {
      rowId: row.id || "",
      spot: row.spot || "Unnamed spot",
      category,
      dayKey: tacticDayKey(day),
      dayLabel,
      photographers: row.photographer || "",
      ls: row.ls || "",
      assignedAcronyms: assigned,
      unknownAcronyms: unknown,
      arrival: row.arrival || "",
      finish: row.finish || "",
      note: row.note || "",
      positionId: position?.id || "",
      hasCoordinates: position?.lat != null && position?.lng != null,
      mapLink: row.mapLink || position?.mapLink || "",
      manuallyConfirmed: confirmHits.length > 0,
      confirmationCount: confirmHits.length,
      expectedHandAcronyms: assigned.filter((a) => publicRoster.has(a)),
      handReports,
      lsReports,
    };
  });

  const plannedRows = rows.length;
  const coveredRows = assignedRows;
  const unassignedRows = plannedRows - coveredRows;
  const expectedPairs = new Map<string, { row: OperationsPosition; acronym: string }>();
  for (const row of positions) {
    for (const acronym of row.assignedAcronyms) {
      // Auto-derived acronyms cannot authenticate to the public submission
      // workflow, so they are not treated as an expected GPX denominator.
      if (!publicRoster.has(acronym)) continue;
      expectedPairs.set(`${row.rowId}|${acronym}`, { row, acronym });
    }
  }
  let observedExpected = 0;
  for (const [key, pair] of expectedPairs) {
    void key;
    if (pair.row.handReports.some((r) => r.acronym === pair.acronym)) observedExpected++;
  }
  const uniqueSubmitters = new Set(dayReportsRaw.map((r) => r.log.acronym)).size;
  // Match the position evidence: count latest logical LS targets, not every
  // retransmission and not duplicate rows that happen to share a spot name.
  const lsReportCount = [...latestReports.values()].filter((r) => r.log.type === "ls").length;
  const latestReportMs = Math.max(0, ...dayReportsRaw.map((r) => r.sentMs).filter(Number.isFinite));

  // Camera-check state: system submissions and legacy/manual day checkboxes
  // remain distinct evidence. Latest submission per roster member wins.
  const sortedSubs = [...cameraSubmissions].sort((a, b) => isoTime(b.createdAt).localeCompare(isoTime(a.createdAt)));
  const latestSub = new Map<string, OperationsCameraSubmission>();
  for (const sub of sortedSubs) {
    const pid = String(sub.photographerId || "");
    if (pid && !latestSub.has(pid)) latestSub.set(pid, sub);
  }
  const eligiblePhotographers = (event.photographers || []).filter((p) => (p.acronym || "").trim() && !p.acronymAuto);
  const manualChecks = (event.cameraCheck || {})[selected] || {};
  let accepted = 0, pending = 0, denied = 0, notSubmitted = 0, manuallyConfirmed = 0;
  const cameraRows = eligiblePhotographers.map((p) => {
    const sub = latestSub.get(p.id);
    const state = sub?.review?.status || "none";
    if (state === "accepted") accepted++;
    else if (state === "pending") pending++;
    else if (state === "denied") denied++;
    else notSubmitted++;
    const manual = !!manualChecks[p.id]?.checked;
    if (manual) manuallyConfirmed++;
    return { photographer: p, sub, state, manual };
  });

  // Schedule: only confidently allocated entries appear on the selected day.
  const scheduleEntriesBase = (event.schedule || []).filter((item) => scheduleAppliesToDay(item.day, selected, days));
  // Entries allocated to another valid event day are not "unallocated"; only a
  // label that matches no day in the event calendar is unsafe/ambiguous.
  const unallocatedCount = (event.schedule || []).filter((item) =>
    !days.some((d) => scheduleAppliesToDay(item.day, d, days))
  ).length;
  const nowMinutes = relation === "today" ? clock.minutes : -1;
  const preliminary = scheduleEntriesBase.map((item) => ({
    item,
    minutes: clockMinutes(item.time),
    confirmed: confirmations.find((n) => n.targetType === "schedule" && n.targetId === item.id),
  }));
  const firstUpcoming = relation === "today"
    ? preliminary.filter((x) => x.minutes !== null && x.minutes >= nowMinutes && !x.confirmed).sort((a, b) => a.minutes! - b.minutes!)[0]?.item.id
    : "";
  const scheduleEntries: OperationsScheduleEntry[] = preliminary
    .sort((a, b) => {
      if (a.minutes === null && b.minutes === null) return (a.item.title || "").localeCompare(b.item.title || "");
      if (a.minutes === null) return 1;
      if (b.minutes === null) return -1;
      return a.minutes - b.minutes;
    })
    .map(({ item, minutes, confirmed }) => ({
      id: item.id || "",
      dayText: item.day || "",
      time: item.time || "",
      title: item.title || "Scheduled activity",
      detail: item.detail || "",
      timeMinutes: minutes,
      temporal: relation === "past"
        ? "past-day"
        : relation === "future"
          ? "future-day"
          : minutes === null
            ? "unknown"
            : item.id === firstUpcoming
              ? "next"
              : minutes < nowMinutes
                ? "earlier"
                : "upcoming",
      manuallyConfirmed: !!confirmed,
      confirmationText: confirmed?.text || "",
    }));

  const actions: OperationsIssue[] = [];
  const pushAction = (issue: OperationsIssue) => actions.push(issue);
  const raceDayActive = relation === "today" && event.status === "live";

  for (const row of positions) {
    if (!row.assignedAcronyms.length) {
      pushAction({
        id: `unassigned:${row.rowId}`,
        severity: raceDayActive || relation === "today" ? "critical" : "advisory",
        kind: "assignment",
        title: `Position unassigned: ${row.spot}`,
        detail: `${row.category} · planned assignment is incomplete. A plan does not prove deployment.`,
        tab: "tactic",
        dayKey: row.dayKey,
        focus: row.rowId,
      });
    }
    for (const acronym of row.unknownAcronyms) {
      pushAction({
        id: `unknown-roster:${row.rowId}:${acronym}`,
        severity: "critical",
        kind: "assignment",
        title: `${acronym} is assigned but not on the roster`,
        detail: `${row.spot} cannot be operated or verified against the authoritative team list.`,
        tab: "tactic",
        dayKey: row.dayKey,
        focus: row.rowId,
      });
    }
  }

  for (const { photographer, sub, state, manual } of cameraRows) {
    const label = photographer.acronym || photographer.name || "Photographer";
    if (state === "denied") {
      pushAction({
        id: `camera-denied:${photographer.id}`,
        severity: "critical",
        kind: "camera",
        title: `Camera check denied: ${label}`,
        detail: "Latest submission requires correction or manual review before race-day reliance.",
        tab: "camera",
      });
    } else if (state === "pending") {
      const submitted = eventInstantLabel(sub?.createdAt, win.reliable ? win.tz : "", clock.date);
      pushAction({
        id: `camera-pending:${photographer.id}`,
        severity: raceDayActive ? "critical" : "advisory",
        kind: "camera",
        title: `Camera check needs review: ${label}`,
        detail: `${submitted ? `Submitted ${submitted}` : isoTime(sub?.createdAt) ? "Submitted; event-local time is uncertain" : "Submitted recently"}; acceptance is not automatic while review is pending.`,
        tab: "camera",
      });
    } else if (state === "none" && !manual && (relation === "today" || relation === "past")) {
      pushAction({
        id: `camera-missing:${photographer.id}`,
        severity: "advisory",
        kind: "camera",
        title: `No camera-check submission: ${label}`,
        detail: "No system submission or manual day confirmation is recorded. This is absence of evidence, not proof of absence.",
        tab: "camera",
      });
    }
  }

  if (relation === "today" || relation === "past") {
    for (const pair of expectedPairs.values()) {
      const hasReport = pair.row.handReports.some((r) => r.acronym === pair.acronym);
      if (hasReport) continue;
      const finishMin = clockMinutes(pair.row.finish);
      const arrivalMin = clockMinutes(pair.row.arrival);
      const finishPassed = relation === "past" || (relation === "today" && finishMin !== null && finishMin < nowMinutes);
      const arrivalPassed = relation === "past" || (relation === "today" && arrivalMin !== null && arrivalMin <= nowMinutes);
      // Without a configured time we cannot prove that the report was already
      // expected today. Historical days can still truthfully report non-receipt.
      if (relation === "today" && !finishPassed && !arrivalPassed) continue;
      if (relation === "today" && finishMin === null && arrivalMin === null) continue;
      pushAction({
        id: `gpx-missing:${pair.row.rowId}:${pair.acronym}`,
        severity: finishPassed && relation === "today" ? "critical" : "advisory",
        kind: "gpx",
        title: `No hand-camera GPX report: ${pair.acronym} · ${pair.row.spot}`,
        detail: finishPassed
          ? "Planned finish time has passed and no one-shot report for this assignment is recorded."
          : "Planned arrival time has passed; no one-shot report is recorded yet.",
        tab: "course",
        focus: pair.row.positionId,
      });
    }
  }

  for (const item of relevantChecklistItems(event, selected, days).slice(0, 8)) {
    pushAction({
      id: `checklist:${item.itemId}`,
      severity: "advisory",
      kind: "checklist",
      title: item.item || "Open operational checklist item",
      detail: `${item.group} · existing checklist item applicable to race-day operations.`,
      tab: "checklist",
    });
  }

  for (const note of notes.filter((n) => n.kind === "issue" && n.status === "open")) {
    pushAction({
      id: `manual-issue:${note.id}`,
      severity: "critical",
      kind: "manual-issue",
      title: note.text,
      detail: `Manual issue recorded by ${note.authorAcronym || "TL"}${note.targetLabel ? ` · ${note.targetLabel}` : ""}.`,
      tab: "operations",
    });
  }

  const severityRank = { critical: 0, advisory: 1 } as const;
  const sortedActions = actions.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  return {
    generatedAt,
    serverNow: generatedAt,
    status: event.status || "planning",
    timezone: {
      tz: win.tz,
      reliable: win.reliable,
      source: win.reliable ? "event-geography" : "unknown",
      offsetLabel: win.reliable && win.tz ? tzOffsetLabel(win.tz, safeNowMs) : "",
      localDate: clock.date,
      localTime: clock.time,
      uncertain: !win.reliable,
    },
    days: dayEntries,
    selectedDay: selected,
    actualDay,
    selectedDayIndex: selectedIndex,
    totalDays: days.length,
    selectedRelation: relation,
    coverage: {
      plannedRows,
      assignedRows: coveredRows,
      unassignedRows,
      percent: plannedRows ? Math.round((coveredRows / plannedRows) * 100) : null,
      unknownRosterAssignments,
    },
    camera: {
      eligibleRoster: eligiblePhotographers.length,
      accepted,
      pending,
      denied,
      notSubmitted,
      manuallyConfirmed,
      autoAcronymExcluded: Math.max(0, (event.photographers || []).length - eligiblePhotographers.length),
    },
    gpx: {
      expectedHandReports: expectedPairs.size,
      observedExpectedHandReports: observedExpected,
      uniqueSubmitters,
      lsReports: lsReportCount,
      unattributedByTimezone,
      latestAt: latestReportMs ? new Date(latestReportMs).toISOString() : "",
    },
    schedule: {
      entries: scheduleEntries,
      unallocatedCount,
      hasIncompleteTiming: scheduleEntries.some((s) => s.timeMinutes === null),
    },
    positions,
    actions: sortedActions,
    notes,
    checklistOperationalOpen: relevantChecklistItems(event, selected, days).length,
  };
}

/** Validate and normalize a note creation payload. Returns an error string or
    a clean bounded object. The event-day check is performed by the caller. */
export function validateOperationsNoteInput(body: unknown):
  | { ok: true; value: { day: string; kind: OperationsNoteKind; text: string; targetType: OperationsTargetType; targetId: string; targetLabel: string; mutationId: string } }
  | { ok: false; error: string } {
  const b = (body || {}) as Record<string, unknown>;
  const day = String(b.day || "");
  if (!validYmd(day)) return { ok: false, error: "A valid event day is required" };
  const kind = b.kind === "issue" || b.kind === "confirmation" ? b.kind : b.kind === "note" ? "note" : null;
  if (!kind) return { ok: false, error: "Invalid note type" };
  const text = String(b.text || "").trim().replace(/\s+/g, " ");
  if (!text) return { ok: false, error: "Note text is required" };
  if (text.length > 500) return { ok: false, error: "Notes are limited to 500 characters" };
  const rawTargetType = String(b.targetType || "none");
  if (!["none", "schedule", "position", "day"].includes(rawTargetType)) {
    return { ok: false, error: "Unsupported confirmation target type" };
  }
  const targetType = rawTargetType as OperationsTargetType;
  const targetId = String(b.targetId || "").trim().slice(0, 120);
  const targetLabel = String(b.targetLabel || "").trim().slice(0, 160);
  if ((targetType === "schedule" || targetType === "position") && !targetId) {
    return { ok: false, error: "Confirmation target is missing" };
  }
  const mutationId = String(b.mutationId || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9:_-]{7,79}$/.test(mutationId)) {
    return { ok: false, error: "A valid mutation id is required" };
  }
  return { ok: true, value: { day, kind, text, targetType, targetId, targetLabel, mutationId } };
}

/** Inclusive event calendar dates used by operations day selection. */
export function operationsEventDays(event: Pick<OperationsEventInput, "date" | "endDate">): string[] {
  const rawStart = (event.date || "").slice(0, 10);
  const start = validYmd(rawStart) ? rawStart : "";
  const rawEnd = (event.endDate || "").slice(0, 10) || rawStart;
  const end = start && validYmd(rawEnd) && rawEnd >= start ? rawEnd : start;
  return start ? dateRangeYmd(start, end, 31).filter(validYmd) : [];
}

/** Next calendar day helper exposed for tests and route validation. */
export function operationsAddDays(ymd: string, days: number): string {
  return addDaysYmd(ymd, days);
}
