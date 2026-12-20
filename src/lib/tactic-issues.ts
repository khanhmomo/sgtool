/**
 * Deterministic tactic validation — SG-07.
 *
 * Pure rules over existing structured event data. No AI, no speculation:
 * - missing timing never proves an overlap (unknown intervals are skipped)
 * - intentional LS / cover / jumper / shared / external assignments are not
 *   treated as conflicts
 * - equipment advisories fire only where verified lens data exists
 * - straight-line distance is never used as a travel-time proxy (no geographic
 *   reasoning at all)
 *
 * Severities: conflict = inconsistent/invalid data, warning = probable
 * operational problem, advisory = non-blocking review hint.
 */
import type { EventDTO, Photographer, TacticRow } from "@/types";
import { fmtDate } from "@/lib/utils";
import { clockMinutes } from "@/lib/operations";
import { hyroxOperationalDays, isHyroxLifecycleEvent } from "@/lib/lifecycle";
import { isExternalHyroxStation } from "@/lib/hyrox-analysis";
import { hyroxStationIndex, normalizeHyroxStation } from "@/lib/hyrox-stations";
import { lensRanges, stationFit, hasFlash, type LensInfo } from "@/lib/hyrox-station-fit";

export type TacticIssueSeverity = "conflict" | "warning" | "advisory";

export type TacticIssueRule =
  | "unassigned-row"
  | "unknown-acronym"
  | "overlap"
  | "invalid-time-range"
  | "lens-mismatch"
  | "unmanned-station"
  | "same-shift-duplicate"
  | "invalid-break-time"
  | "station-kit-mismatch";

export interface TacticIssue {
  /** Stable identity: rule + scope + subject — suitable for keys/dedupe */
  id: string;
  severity: TacticIssueSeverity;
  rule: TacticIssueRule;
  editor: "rows" | "hyrox";
  /** Deep-link day parameter (YYYY-MM-DD, "" when undatable) */
  day: string;
  /** Human day context, e.g. "Dec 19, 2026" or the tab label */
  dayLabel: string;
  /** Deep-link focus target — row id or HYROX cell key ("" when none) */
  focus: string;
  /** Exact location context, e.g. "Race · Bike 1" or "Shift 1 · SkiErg" */
  context: string;
  /** Affected photographer acronym or position/station name */
  subject: string;
  description: string;
}

export interface TacticIssueReport {
  issues: TacticIssue[];
  conflicts: number;
  warnings: number;
  advisories: number;
  /** False when some checks could not run everywhere (e.g. undatable rows) —
      the empty state must never claim complete validity. */
  complete: boolean;
  limitations: string[];
}

/** Event documents come straight from Mongo — TypeScript field types are
    compile-time only, so legacy/imported records can hold non-strings. */
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const acronymsOf = (v: string | undefined): string[] =>
  str(v).split(",").map((s) => s.trim()).filter(Boolean);

const normTag = (s: string) => str(s).trim().toUpperCase();

/** Civil day serial (days from civil epoch algorithm) — pure arithmetic on the
    literal YYYY-MM-DD, immune to viewer/server timezone. */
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

interface RowCtx {
  row: TacticRow;
  dayDate: string;
  dayLabel: string;
  category: string;
}

/** Every tactic row across all days/categories. tacticDays are authoritative
    when present; the legacy flat array is evidence for the first event day
    only — the same canonical reading as lifecycle staffing and Operations. */
function allRowContexts(event: Pick<EventDTO, "date" | "tactic" | "tacticDays">): RowCtx[] {
  const out: RowCtx[] = [];
  const days = event.tacticDays || [];
  if (days.length) {
    for (const day of days) {
      const label = day.label || (day.date ? fmtDate(day.date) : "Unscheduled tactic");
      const push = (row: TacticRow, category: string) =>
        out.push({ row, dayDate: (day.date || "").slice(0, 10), dayLabel: label, category });
      for (const row of day.rows || []) push(row, day.mainName || "Race");
      for (const cat of day.categories || []) {
        for (const row of cat.rows || []) push(row, cat.name || "Category");
      }
    }
    return out;
  }
  const first = (event.date || "").slice(0, 10);
  for (const row of event.tactic || []) {
    out.push({ row, dayDate: first, dayLabel: first ? fmtDate(first) : "Legacy tactic", category: "Race" });
  }
  return out;
}

interface TimedAssignment {
  acronym: string;
  ctx: RowCtx;
  start: number; // absolute minutes on the civil serial timeline
  end: number;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** True when no lens in `lenses` overlaps any of the required bands. Overlap
    must be real (strictly positive width): a 24–70 only touching a 70–200
    requirement at exactly 70mm is not telephoto coverage. */
function noLensOverlap(lenses: LensInfo[], required: LensInfo[]): boolean {
  return !lenses.some((l) =>
    required.some((band) =>
      band.min === band.max
        // Prime requirement (e.g. "35mm"): inclusive containment — a zoom
        // reaching exactly that focal length covers it.
        ? l.min <= band.min && l.max >= band.max
        : l.min < band.max && l.max > band.min
    )
  );
}

function makeIssue(partial: Omit<TacticIssue, "id">): TacticIssue {
  const id = [partial.rule, partial.editor, partial.day, partial.focus, partial.context, partial.subject]
    .join("|")
    .replace(/\s+/g, " ")
    .slice(0, 240);
  return { ...partial, id };
}

/** Workout stations that must be crewed when staffing has begun: the eight
    race stations except optional Burpees (legacy " (optional)" rows) and the
    externally-crewed Farmers Carry. Finish/Hero Wall/LS Arch are shooting or
    light-system positions, not required stations. */
function isRequiredStation(station: string): boolean {
  const idx = hyroxStationIndex(normalizeHyroxStation(station));
  return [0, 1, 2, 4, 6, 7].includes(idx);
}

export function analyzeTacticIssues(
  event: Pick<EventDTO, "date" | "endDate" | "type" | "photographers" | "tactic" | "tacticDays" | "hyrox">
): TacticIssueReport {
  const issues: TacticIssue[] = [];
  const limitations: string[] = [];
  const roster = new Map<string, Photographer>();
  for (const p of event.photographers || []) {
    const tag = normTag(p.acronym || p.name || "");
    if (tag && !roster.has(tag)) roster.set(tag, p);
  }
  const isHyrox = isHyroxLifecycleEvent(event.type);

  // ── Row-based tactics (outdoor + Fitness Indoor) ──────────────────────────
  if (!isHyrox) {
    const contexts = allRowContexts(event);
    let undatable = 0;

    // R1 unassigned rows / R2 unknown roster acronyms / R4 invalid times
    for (const { row, dayDate, dayLabel, category } of contexts) {
      const ctxLabel = `${category} · ${row.spot || "Unnamed spot"}`;
      const base = {
        editor: "rows" as const,
        day: dayDate,
        dayLabel,
        focus: row.id || "",
        context: ctxLabel,
      };
      const primary = acronymsOf(row.photographer);
      if (!primary.length) {
        issues.push(makeIssue({
          ...base,
          severity: "warning",
          rule: "unassigned-row",
          subject: row.spot || "Unnamed spot",
          description: "No photographer is assigned to this position.",
        }));
      }
      for (const field of ["photographer", "ls"] as const) {
        for (const acr of acronymsOf(row[field])) {
          if (!roster.has(normTag(acr))) {
            issues.push(makeIssue({
              ...base,
              severity: "conflict",
              rule: "unknown-acronym",
              subject: acr,
              description: `${acr} is assigned${field === "ls" ? " as LS crew" : ""} but is not in the event roster.`,
            }));
          }
        }
      }
      // Time-range validation — inputs are time-typed in the editor, so
      // unparseable values are legacy/imported data worth surfacing.
      const arrRaw = str(row.arrival).trim();
      const finRaw = str(row.finish).trim();
      const arr = clockMinutes(arrRaw);
      const fin = clockMinutes(finRaw);
      for (const [label, raw, parsed] of [["Arrival", arrRaw, arr], ["Finish", finRaw, fin]] as const) {
        if (raw && parsed === null) {
          issues.push(makeIssue({
            ...base,
            severity: "warning",
            rule: "invalid-time-range",
            subject: row.spot || "Unnamed spot",
            description: `${label} time "${raw}" is not a valid clock time; overlap checks cannot use it.`,
          }));
        }
      }
      if (arr !== null && fin !== null && arr === fin) {
        issues.push(makeIssue({
          ...base,
          severity: "warning",
          rule: "invalid-time-range",
          subject: row.spot || "Unnamed spot",
          description: "Arrival and finish times are identical — the position has a zero-length window.",
        }));
      }
    }

    // R3 overlapping primary assignments — absolute civil-minute timeline so
    // cross-midnight windows and multi-day events compare correctly. Rows
    // missing either endpoint prove nothing and are skipped.
    const timed: TimedAssignment[] = [];
    for (const ctx of contexts) {
      const arr = clockMinutes(ctx.row.arrival);
      const fin = clockMinutes(ctx.row.finish);
      if (arr === null || fin === null || arr === fin) continue;
      const serial = daySerial(ctx.dayDate);
      if (serial === null) {
        if (acronymsOf(ctx.row.photographer).length) undatable++;
        continue;
      }
      const start = serial * 1440 + arr;
      const end = serial * 1440 + (fin < arr ? fin + 1440 : fin);
      for (const acronym of acronymsOf(ctx.row.photographer)) {
        timed.push({ acronym: normTag(acronym), ctx, start, end });
      }
    }
    if (undatable) limitations.push(`${undatable} row${undatable === 1 ? "" : "s"} without a valid event date could not be overlap-checked`);
    const byPhotographer = new Map<string, TimedAssignment[]>();
    for (const t of timed) {
      const list = byPhotographer.get(t.acronym) || [];
      list.push(t);
      byPhotographer.set(t.acronym, list);
    }
    for (const [acronym, list] of [...byPhotographer.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          const a = sorted[i], b = sorted[j];
          if (b.start >= a.end) break; // sorted — no later row can overlap a
          if (!overlaps(a.start, a.end, b.start, b.end)) continue;
          if (a.ctx.row.id === b.ctx.row.id) continue;
          issues.push(makeIssue({
            editor: "rows",
            day: b.ctx.dayDate || a.ctx.dayDate,
            dayLabel: b.ctx.dayLabel,
            focus: b.ctx.row.id || "",
            context: `${b.ctx.category} · ${b.ctx.row.spot || "Unnamed spot"}`,
            severity: "warning",
            rule: "overlap",
            subject: acronym,
            description: `${acronym} is assigned to "${a.ctx.row.spot || "Unnamed spot"}" (${a.ctx.dayLabel}${a.ctx.category !== b.ctx.category ? ` · ${a.ctx.category}` : ""}) and "${b.ctx.row.spot || "Unnamed spot"}" at overlapping times.`,
          }));
        }
      }
    }

    // R5 lens advisories — only when every primary roster assignee has lens
    // data; partial knowledge is not sufficient verified information.
    for (const { row, dayDate, dayLabel, category } of contexts) {
      const spec = str(row.lens).trim();
      if (!spec) continue;
      const required = lensRanges(spec);
      if (!required.length) continue; // free-text requirement can't be verified
      const primary = acronymsOf(row.photographer)
        .map((a) => roster.get(normTag(a)))
        .filter((p): p is Photographer => !!p);
      if (!primary.length) continue;
      const kits = primary.map((p) => ({ p, lenses: lensRanges(p.lenses) }));
      if (kits.some((k) => !k.lenses.length)) continue; // unknown ≠ mismatch
      if (kits.some((k) => !noLensOverlap(k.lenses, required))) continue; // someone covers it
      issues.push(makeIssue({
        editor: "rows",
        day: dayDate,
        dayLabel,
        focus: row.id || "",
        context: `${category} · ${row.spot || "Unnamed spot"}`,
        severity: "advisory",
        rule: "lens-mismatch",
        subject: row.spot || "Unnamed spot",
        description: `No lens in the assigned kit overlaps the requested ${spec} for this position.`,
      }));
    }
  }

  // ── HYROX station tactics ─────────────────────────────────────────────────
  if (isHyrox) {
    const operational = new Set((hyroxOperationalDays(event) || []).map((d) => d.date));
    let kitChecked = 0;
    let kitUnknown = 0;
    for (const day of event.hyrox || []) {
      if (!operational.has(day.date)) continue;
      const dayLabel = fmtDate(day.date);
      (day.tactic?.shifts || []).forEach((shift, si) => {
        const cell = (sti: number) => `s${si + 1}r${sti + 1}`;
        const started = shift.some((st) => !isExternalHyroxStation(st.station) && st.photographers.some((n) => str(n).trim()));

        shift.forEach((st, sti) => {
          const station = normalizeHyroxStation(st.station);
          const external = isExternalHyroxStation(station);
          const ctxLabel = `Shift ${si + 1} · ${station}`;
          const base = {
            editor: "hyrox" as const,
            day: day.date,
            dayLabel,
            focus: cell(sti),
            context: ctxLabel,
          };

          // R6 unmanned required stations — only once staffing has begun in
          // this shift, and never for optional/external stations. Cover-only
          // or LS-only rows are intentional support, not empty rows.
          if (
            started &&
            isRequiredStation(station) &&
            !st.photographers.some((n) => str(n).trim()) &&
            !(st.ls || []).some((n) => str(n).trim()) &&
            !(st.cover || []).some((n) => str(n).trim())
          ) {
            issues.push(makeIssue({
              ...base,
              severity: "warning",
              rule: "unmanned-station",
              subject: station,
              description: `${station} has no photographer, LS crew or cover in shift ${si + 1}.`,
            }));
          }

          if (external) return;

          // R8 roster links — regular stations expect team members. LS arrays
          // and external stations legitimately carry external crew and are exempt.
          for (const name of st.photographers) {
            if (!str(name).trim()) continue;
            if (!roster.has(normTag(name))) {
              issues.push(makeIssue({
                ...base,
                severity: "conflict",
                rule: "unknown-acronym",
                subject: name,
                description: `${name} is assigned to ${station} but is not in the event roster.`,
              }));
            }
          }

          // R10 kit advisories — individual fit, only with verified lens data.
          for (const name of st.photographers) {
            const p = roster.get(normTag(name));
            if (!p) continue;
            const lenses = lensRanges(p.lenses);
            if (!lenses.length) {
              kitUnknown++;
              continue;
            }
            kitChecked++;
            if (stationFit(station, lenses, hasFlash(p)) === "red") {
              issues.push(makeIssue({
                ...base,
                severity: "advisory",
                rule: "station-kit-mismatch",
                subject: name,
                description: `${name}'s lens kit does not cover the ${station} requirements (red in Station fit).`,
              }));
            }
          }
        });

        // R7 same-shift duplicates — one person cannot shoot two stations in
        // the same shift. Cover/jumper and LS arrays are intentional parallel
        // roles and never produce this conflict.
        const seen = new Map<string, { station: string; sti: number }>();
        shift.forEach((st, sti) => {
          const station = normalizeHyroxStation(st.station);
          if (isExternalHyroxStation(station)) return;
          for (const name of st.photographers) {
            const key = normTag(name);
            if (!key) continue;
            const prior = seen.get(key);
            if (prior && prior.sti !== sti) {
              issues.push(makeIssue({
                editor: "hyrox",
                day: day.date,
                dayLabel,
                focus: cell(sti),
                context: `Shift ${si + 1} · ${station}`,
                severity: "conflict",
                rule: "same-shift-duplicate",
                subject: name,
                description: `${name} is assigned to both ${prior.station} and ${station} in shift ${si + 1} — one person cannot shoot two stations at the same time.`,
              }));
            } else if (!prior) {
              seen.set(key, { station, sti });
            }
          }
        });

        // R9 break timing — matrix rows (stations 1–3) for this shift.
        const table = day.tactic?.breaks?.[si];
        for (const [station, rows] of Object.entries(table?.rows || {})) {
          (rows || []).forEach((br, bi) => {
            const start = clockMinutes(br.start);
            const end = clockMinutes(br.end);
            const hasStart = str(br.start).trim() !== "";
            const hasEnd = str(br.end).trim() !== "";
            const incomplete = hasStart !== hasEnd;
            const invalid = (hasStart && start === null) || (hasEnd && end === null);
            const inverted = start !== null && end !== null && end <= start;
            if (!incomplete && !invalid && !inverted) return;
            const sti = shift.findIndex((s) => normalizeHyroxStation(s.station) === normalizeHyroxStation(station));
            issues.push(makeIssue({
              editor: "hyrox",
              day: day.date,
              dayLabel,
              focus: sti >= 0 ? cell(sti) : `s${si + 1}r1`,
              context: `Shift ${si + 1} · ${station} break ${bi + 1}`,
              severity: "warning",
              rule: "invalid-break-time",
              subject: station,
              description: inverted
                ? `Break ${bi + 1} ends at or before its start (${br.start}–${br.end}).`
                : incomplete
                  ? `Break ${bi + 1} is missing ${hasStart ? "an end" : "a start"} time.`
                  : `Break ${bi + 1} has an invalid time (${br.start || "—"}–${br.end || "—"}).`,
            }));
          });
        }
      });

      // R9b per-station break windows (non-matrix stations).
      (day.tactic?.shifts || []).forEach((shift, si) => {
        shift.forEach((st, sti) => {
          const station = normalizeHyroxStation(st.station);
          (Array.isArray(st.breaks) ? st.breaks : []).forEach((br, bi) => {
            const start = clockMinutes(br.start);
            const end = clockMinutes(br.end);
            const hasStart = str(br.start).trim() !== "";
            const hasEnd = str(br.end).trim() !== "";
            const incomplete = hasStart !== hasEnd;
            const invalid = (hasStart && start === null) || (hasEnd && end === null);
            const inverted = start !== null && end !== null && end <= start;
            if (!incomplete && !invalid && !inverted) return;
            issues.push(makeIssue({
              editor: "hyrox",
              day: day.date,
              dayLabel,
              focus: `s${si + 1}r${sti + 1}`,
              context: `Shift ${si + 1} · ${station} break ${bi + 1}`,
              severity: "warning",
              rule: "invalid-break-time",
              subject: station,
              description: inverted
                ? `Break window ${bi + 1} ends at or before its start (${br.start}–${br.end}).`
                : incomplete
                  ? `Break window ${bi + 1} is missing ${hasStart ? "an end" : "a start"} time.`
                  : `Break window ${bi + 1} has an invalid time.`,
            }));
          });
        });
      });
    }
    if (!kitChecked && kitUnknown > 0) limitations.push("No lens data on the roster — equipment fit could not be verified");
  }

  const order: Record<TacticIssueSeverity, number> = { conflict: 0, warning: 1, advisory: 2 };
  issues.sort((a, b) =>
    order[a.severity] - order[b.severity] ||
    a.day.localeCompare(b.day) ||
    a.context.localeCompare(b.context) ||
    a.subject.localeCompare(b.subject)
  );

  return {
    issues,
    conflicts: issues.filter((i) => i.severity === "conflict").length,
    warnings: issues.filter((i) => i.severity === "warning").length,
    advisories: issues.filter((i) => i.severity === "advisory").length,
    complete: limitations.length === 0,
    limitations,
  };
}
