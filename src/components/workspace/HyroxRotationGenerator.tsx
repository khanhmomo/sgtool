"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Lock, LockOpen, Plus, RefreshCw, Wand2, X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import Markdown from "@/components/Markdown";
import { cn, dateRangeYmd, fmtDate } from "@/lib/utils";
import type { EventDTO, HyroxDayPlan, HyroxSwitchGroup, HyroxWorkloadConfig, HyroxWorkloadTimingConfig } from "@/types";
import { hyroxStationsForType, isYoungstarsEventType, normalizeHyroxStation } from "@/lib/hyrox-stations";
import { isExternalHyroxStation } from "@/lib/hyrox-analysis";
import {
  canonicalRotationConfig,
  rotationCellKey,
  rotationUnitKey,
  type RotationCellResult,
  type RotationConfig,
  type RotationProblem,
  type RotationSummary,
} from "@/lib/hyrox-rotation";
import { canon } from "@/lib/tactic-meta";
import {
  createHyroxWorkloadResolver,
  formatWorkloadMinutes,
  normalizeHyroxWorkloadConfig,
  stationKeyForIndex,
  HYROX_STATION_LABELS,
  DEFAULT_STATION_DIFFICULTY,
  DEFAULT_DIFFICULTY_MULTIPLIERS,
} from "@/lib/hyrox-workload";
import HyroxWorkloadTable from "./HyroxWorkloadTable";
import { switchPositionMembers } from "@/lib/hyrox-switch";
import {
  HYROX_PATTERN_STATION_INDEX,
  detectStandardPatternProfile,
  patternCandidateScore,
  patternCandidatesFor,
  patternProfileKey,
  type HyroxPatternStationLetter,
} from "@/lib/hyrox-patterns";

const MAX_SHIFT_COUNT = 2;
const MAX_SLOTS = 6;

type ScopeDayState = { shiftCount: number; shifts: number[] };
type ScopeState = Record<string, ScopeDayState>;
type PhotoState = Record<string, {
  eligible: boolean;
  unavailable: Record<string, true>;
  restricted: boolean;
  allowed: Record<number, true>;
}>;
type StationDefaults = Record<number, number>;
/** Sparse per-cell staffing overrides keyed as date|shift|stationIndex. */
type CoverageOverrides = Record<string, number>;
type JumperState = Record<string, string[]>;
type LockState = Record<string, string[]>;

type GenerationDTO = {
  ok: boolean;
  problems: RotationProblem[];
  cells: RotationCellResult[];
  changedDates: string[];
  summary: RotationSummary;
  resultFingerprint: string;
};

type PreviewState = {
  previewKey: string;
  generation: GenerationDTO;
  configFingerprint: string;
};

function tagOf(p: EventDTO["photographers"][number]) {
  return (p.acronym || p.name || "").trim();
}

function stationRowIndex(stations: string[], stationName: string) {
  return stations.indexOf(normalizeHyroxStation(stationName));
}

function stationPlanFor(day: HyroxDayPlan | undefined, shift: number, stations: string[], stationIndex: number) {
  const rows = day?.tactic?.shifts?.[shift] || [];
  const wanted = stations[stationIndex];
  return rows.find((row) => normalizeHyroxStation(row.station) === wanted || stationRowIndex(stations, row.station) === stationIndex);
}

function existingShiftCount(day: HyroxDayPlan | undefined) {
  return Math.max(1, day?.tactic?.shifts?.length || 1);
}

function shiftIndexes(count: number) {
  return Array.from({ length: count }, (_, i) => i);
}

function fmtMinuteOfInterval(minute: number | null | undefined) {
  if (minute === null || minute === undefined || !Number.isFinite(minute)) return "—";
  const dayMark = minute >= 1440 ? "+1" : minute < 0 ? "−1" : "";
  const normalized = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}${dayMark}`;
}

function initialScope(event: EventDTO, days: HyroxDayPlan[]): ScopeState {
  const inRange = dateRangeYmd(event.date.slice(0, 10), (event.endDate || "").slice(0, 10), 60);
  const out: ScopeState = {};
  for (const date of inRange) {
    const day = days.find((d) => d.date === date);
    const count = existingShiftCount(day);
    out[date] = { shiftCount: count, shifts: shiftIndexes(count) };
  }
  return out;
}

function scopeUnits(scope: ScopeState) {
  return Object.entries(scope)
    .flatMap(([date, day]) => [...new Set(day.shifts)].sort((a, b) => a - b).map((shift) => ({ date, shift })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.shift - b.shift);
}

function initialPhotographers(event: EventDTO): PhotoState {
  return Object.fromEntries((event.photographers || []).map((p) => [tagOf(p), {
    eligible: true,
    unavailable: {},
    restricted: false,
    allowed: {},
  }]).filter(([tag]) => !!tag));
}

function initialStationDefaults(days: HyroxDayPlan[], stations: string[], shooting: number[]): StationDefaults {
  const out: StationDefaults = {};
  for (const stationIndex of shooting) {
    let maxExisting = 0;
    for (const day of days) {
      day.tactic?.shifts?.forEach((_, shift) => {
        maxExisting = Math.max(maxExisting, stationPlanFor(day, shift, stations, stationIndex)?.photographers?.length || 0);
      });
    }
    // One photographer per primary shooting station is a neutral starting point,
    // not the reference tactic; every count remains explicitly editable.
    out[stationIndex] = Math.min(MAX_SLOTS, Math.max(1, maxExisting));
  }
  return out;
}

function initialJumpers(event: EventDTO, days: HyroxDayPlan[]): JumperState {
  const roster = new Set((event.photographers || []).map(tagOf).filter(Boolean));
  const range = dateRangeYmd(event.date.slice(0, 10), (event.endDate || "").slice(0, 10), 60);
  return Object.fromEntries(range.map((date) => {
    const day = days.find((d) => d.date === date);
    const saved = Array.isArray(day?.jumpers) ? day.jumpers : [];
    return [date, [...new Set(saved.filter((tag) => roster.has(tag)))].sort()];
  }));
}

function configuredCreateShifts(day: HyroxDayPlan | undefined, state: ScopeDayState) {
  const existing = existingShiftCount(day);
  if (state.shiftCount <= existing) return [];
  return Array.from({ length: state.shiftCount - existing }, (_, i) => existing + i);
}

function configFromState(input: {
  scope: ScopeState;
  photos: PhotoState;
  stationDefaults: StationDefaults;
  coverageOverrides: CoverageOverrides;
  jumpers: JumperState;
  locks: LockState;
  options: RotationConfig["options"];
  patternMode: "auto" | "consistent" | "selected" | "flexible";
  selectedPatternId: string;
  workload: HyroxWorkloadConfig;
  event: EventDTO;
  days: HyroxDayPlan[];
  shooting: number[];
}): RotationConfig {
  const { scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, patternMode, selectedPatternId, workload, event, days, shooting } = input;
  const units = scopeUnits(scope);
  const validUnits = new Set(units.map((unit) => rotationUnitKey(unit.date, unit.shift)));
  const scopeConfig = Object.entries(scope)
    .filter(([, day]) => day.shifts.length > 0)
    .map(([date, day]) => {
      return {
        date,
        shifts: [...day.shifts].sort((a, b) => a - b),
        shiftCount: day.shiftCount,
        createShifts: configuredCreateShifts(days.find((d) => d.date === date), day),
      };
    });
  return canonicalRotationConfig({
    scope: scopeConfig,
    photographers: (event.photographers || []).map((p) => {
      const tag = tagOf(p);
      const state = photos[tag];
      return {
        tag,
        eligible: !!state?.eligible,
        unavailable: Object.keys(state?.unavailable || {}).filter((key) => validUnits.has(key)),
        allowedStations: state?.restricted ? Object.keys(state.allowed).map(Number).sort((a, b) => a - b) : null,
      };
    }).filter((p) => !!p.tag),
    stations: shooting.map((stationIndex) => ({
      stationIndex,
      // Exact slot counts are the hard coverage constraint. The legacy required
      // flag is deliberately not coupled to the default count: it would otherwise
      // forbid an intentional zero-slot override on one particular shift.
      required: false,
      slots: Number(stationDefaults[stationIndex] || 0),
    })),
    stationUnits: Object.entries(coverageOverrides)
      .filter(([key]) => {
        const [date, shift] = key.split("|");
        return validUnits.has(rotationUnitKey(date, Number(shift)));
      })
      .map(([key, slots]) => {
        const [date, shift, stationIndex] = key.split("|");
        return { date, shift: Number(shift), stationIndex: Number(stationIndex), slots: Number(slots) };
      }),
    jumpers: Object.entries(jumpers).map(([date, photographers]) => ({ date, photographers: [...photographers].sort() })),
    locks: Object.entries(locks).filter(([key]) => {
      const [date, shift] = key.split("|");
      return validUnits.has(rotationUnitKey(date, Number(shift)));
    }).map(([key, photographers]) => {
      const [date, shift, stationIndex] = key.split("|");
      return { date, shift: Number(shift), stationIndex: Number(stationIndex), photographers };
    }),
    options,
    transitionPattern: {
      mode: patternMode,
      patternId: patternMode === "selected" && selectedPatternId ? selectedPatternId : undefined,
    },
    workload,
  });
}

function findTransitionPatternChoice(
  units: { date: string; shift: number }[],
  effectiveSlots: (date: string, shift: number, stationIndex: number) => number,
  jumpers: JumperState,
  locks: LockState
) {
  const dates = [...new Set(units.map((unit) => unit.date))].sort();
  for (const date of dates) {
    const dayUnits = units.filter((unit) => unit.date === date).map((unit) => unit.shift);
    if (!dayUnits.includes(0) || !dayUnits.includes(1)) continue;
    const countsFor = (shift: number) => Object.fromEntries(
      Object.entries(HYROX_PATTERN_STATION_INDEX).map(([letter, stationIndex]) => [
        letter,
        locks[rotationCellKey(date, shift, stationIndex)]?.length ?? effectiveSlots(date, shift, stationIndex),
      ])
    ) as Record<HyroxPatternStationLetter, number>;
    const first = countsFor(0);
    const second = countsFor(1);
    if (!(Object.keys(first) as HyroxPatternStationLetter[]).every((letter) => first[letter] === second[letter])) continue;
    const profile = detectStandardPatternProfile(first, (jumpers[date] || []).length);
    if (!profile) continue;
    const key = `${patternProfileKey(profile)} · ${profile.jumpers} jumpers`;
    const candidates = patternCandidatesFor(profile)
      .map((pattern) => ({ pattern, ...patternCandidateScore(pattern) }))
      .filter((entry) => entry.analysis.exactStaffing && entry.analysis.coverageValid)
      .sort((a, b) => a.score - b.score || a.pattern.id.localeCompare(b.pattern.id))
      .slice(0, 12);
    return { date, profile, key, candidates };
  }
  return null;
}

function PersonChips({ names, changed }: { names: string[]; changed?: boolean }) {
  if (!names.length) return <span className="text-xs text-slate-400">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {names.map((name, i) => (
        <span key={`${name}-${i}`} className={cn(
          "inline-flex min-h-5 items-center rounded border px-1.5 py-0.5 text-[11px] font-bold leading-tight",
          changed ? "border-blue-200 bg-blue-50 text-blue-800" : "border-slate-200 bg-slate-50 text-slate-700"
        )}>{name}</span>
      ))}
    </span>
  );
}

function Section({ title, hint, action, children, className, sectionRef }: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  sectionRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <section ref={sectionRef} className={cn("rounded-lg border border-slate-200 bg-white", className)}>
      <div className="flex flex-wrap items-start justify-between gap-1.5 border-b border-slate-100 px-3 py-2.5 sm:px-4">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-800">{title}</h3>
          {hint && <p className="mt-0.5 text-xs leading-snug text-slate-500">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function SwitchSchedulePreview({ groups, compact = false }: { groups: HyroxSwitchGroup[]; compact?: boolean }) {
  const rows = groups.filter((group) => !group.separator);
  const maxP = Math.max(1, ...rows.map((group) => group.photographers.length));
  if (!groups.length) return <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500 ring-1 ring-slate-200">No station-changing photographers — Apply writes an empty switch schedule for this transition.</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-slate-200">
      <p className="border-b border-slate-200 bg-white px-2 py-1 text-[10px] leading-snug text-slate-500">
        For moving photographers, station labels are current Shift 1 stations. Each mover goes to the station shown in the next ordered position; a blue cover endpoint is temporary jumper coverage at its labelled release station.
      </p>
      <table className={cn("w-full min-w-[560px] border-collapse text-left", compact ? "text-xs" : "text-sm")}>
        <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
          <tr>
            <th className="w-32 px-2 py-1.5">Group</th>
            {Array.from({ length: maxP }, (_, i) => <th key={i} className="px-1.5 py-1.5">Position {i + 1}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {groups.map((group) => group.separator ? (
            <tr key={group.id} className="bg-slate-800">
              <td colSpan={maxP + 1} className="px-2 py-1 text-[10px] font-black uppercase tracking-widest text-yellow-200">{group.name || "—"}</td>
            </tr>
          ) : (
            <tr key={group.id} className="align-top">
              <th className="px-2 py-1.5 text-xs font-bold leading-snug text-slate-800">
                {group.name}
                {(() => {
                  const releasingGroup = rows.find((candidate) => candidate.id !== group.id && candidate.releaseJumper && candidate.releaseJumper === group.startJumper);
                  const priorJumperUse = rows.slice(0, rows.indexOf(group)).reverse().find((candidate) => candidate.startJumper && candidate.startJumper === group.startJumper);
                  return (
                    <>
                      {releasingGroup ? <span className="mt-0.5 block text-[10px] font-semibold leading-snug text-slate-500">Needs “{releasingGroup.name}” to release {group.startJumper}</span> : null}
                      {priorJumperUse ? <span className="mt-0.5 block text-[10px] font-semibold leading-snug text-slate-500">{group.startJumper} first completes “{priorJumperUse.name}”</span> : null}
                    </>
                  );
                })()}
              </th>
              {Array.from({ length: maxP }, (_, i) => {
                const members = switchPositionMembers(group, i);
                const isTerminalHost = !!group.terminalStation && i === group.photographers.length - 1;
                const isJumperEndpoint = !group.terminalStation && i === group.photographers.length - 1 && !!group.releaseJumper;
                return (
                  <td key={i} className="min-w-28 px-1.5 py-1.5">
                    {members.length ? (
                      <div className="space-y-0.5">
                        {members.map((member, memberIndex) => (
                          <p key={`${member}-${memberIndex}`} className={cn("text-xs font-bold leading-tight", isJumperEndpoint ? "text-blue-800" : "text-slate-900")}>{memberIndex ? "+ " : ""}{member}{isJumperEndpoint ? " · cover" : ""}</p>
                        ))}
                        {group.stations?.[i] && <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{group.stations[i]}</p>}
                        {isTerminalHost && <p className="rounded bg-blue-50 px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide text-blue-700">ends → {group.terminalStation}</p>}
                      </div>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function splitSwitchInstruction(note?: string) {
  const paragraphs = (note || "").split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const coverage = paragraphs.filter((part) => part.startsWith("Coverage basis:"));
  const operational = paragraphs.filter((part) => !part.startsWith("Coverage basis:"));
  return {
    operational: operational.join("\n\n"),
    coverage: coverage.join("\n\n"),
  };
}

type ReviewAttentionItem = {
  key: string;
  label: string;
  detail: string;
  tone: "amber" | "neutral";
};

function transitionCoverageTotals(summary: RotationSummary) {
  const transitions = summary.transitions || [];
  return transitions.reduce((acc, transition) => ({
    covered: acc.covered + (transition.completeness?.coveredCount || 0),
    expected: acc.expected + (transition.completeness?.expectedCount || 0),
    complete: acc.complete && !!transition.completeness?.complete,
    available: acc.available || !!transition.completeness,
  }), { covered: 0, expected: 0, complete: true, available: false });
}

function reviewAttentionItems(summary: RotationSummary): ReviewAttentionItem[] {
  const items: ReviewAttentionItem[] = [];
  const equipmentWarnings = summary.soft.equipmentYellow + summary.soft.equipmentRed;
  if (equipmentWarnings) {
    const affected = (summary.equipmentWarnings || []).map((warning) => `${warning.tag} — ${warning.station}, ${fmtDate(warning.date)} S${warning.shift + 1} (${warning.fit})`);
    items.push({
      key: "equipment",
      label: `${equipmentWarnings} station-fit warning${equipmentWarnings === 1 ? "" : "s"}`,
      detail: `${affected.join(" · ") || "Generated slots include yellow/red station-fit results."} Green ${summary.soft.equipmentGreen}; unknown ${summary.soft.equipmentUnknown}.`,
      tone: "amber",
    });
  }
  const incomplete = summary.workloadIntelligence?.stats.incompleteCount || 0;
  if (incomplete) {
    const affected = (summary.workloadIntelligence?.rows || []).filter((row) => row.status === "incomplete").map((row) => row.tag);
    items.push({
      key: "incomplete-workload",
      label: `${incomplete} incomplete workload estimate${incomplete === 1 ? "" : "s"}`,
      detail: `${affected.join(", ") || "Affected photographers"} — exact incomplete/provisional reasons remain in Photographer workload.`,
      tone: "amber",
    });
  }
  const unmet = (summary.fairness?.targets || []).filter((target) => target.achieved === false);
  if (unmet.length) {
    items.push({
      key: "fairness-targets",
      label: "Fairness targets not fully achieved",
      detail: unmet.map((target) => `${target.label}: ${target.detail}`).join(" · "),
      tone: "amber",
    });
  }
  const transitionWarnings = (summary.transitions || []).reduce((count, transition) => count + transition.warnings.length, 0);
  if (transitionWarnings) {
    const details = (summary.transitions || []).flatMap((transition) => transition.warnings.map((warning) => `${fmtDate(transition.date)}: ${warning}`));
    items.push({
      key: "transition-warnings",
      label: `${transitionWarnings} operational transition warning${transitionWarnings === 1 ? "" : "s"}`,
      detail: details.join(" · "),
      tone: "amber",
    });
  }
  const coverageConflicts = (summary.transitions || []).reduce((count, transition) => count + transition.coverageConflicts, 0);
  if (coverageConflicts) {
    items.push({
      key: "coverage-conflicts",
      label: `${coverageConflicts} transition coverage conflict${coverageConflicts === 1 ? "" : "s"}`,
      detail: "The affected day sections identify the operational warnings and technical coverage evidence.",
      tone: "amber",
    });
  }
  const replacedSchedules = (summary.transitions || []).filter((transition) => transition.replacesExistingSchedule).length;
  if (replacedSchedules) {
    items.push({
      key: "replace-switch",
      label: `${replacedSchedules} existing Switch schedule${replacedSchedules === 1 ? "" : "s"} will be replaced`,
      detail: "The existing rows remain visible in the affected day details before Apply and recoverable through normal tactic history.",
      tone: "neutral",
    });
  }
  if (summary.createdShifts.length) {
    items.push({
      key: "created-shifts",
      label: `${summary.createdShifts.length} blank shift row${summary.createdShifts.length === 1 ? "" : "s"} will be created`,
      detail: summary.createdShifts.map((shift) => `${fmtDate(shift.date)} S${shift.shift + 1}`).join(", "),
      tone: "neutral",
    });
  }
  if (summary.jumperChanges.length) {
    items.push({
      key: "jumper-updates",
      label: `${summary.jumperChanges.length} day${summary.jumperChanges.length === 1 ? "" : "s"} update the confirmed jumper pool`,
      detail: summary.jumperChanges.map((change) => `${fmtDate(change.date)}: ${change.after.join(", ") || "none"}`).join(" · "),
      tone: "neutral",
    });
  }
  return items;
}

function NeedsAttention({ summary }: { summary: RotationSummary }) {
  const items = reviewAttentionItems(summary);
  if (!items.length && !summary.affectedPublishedDays.length) return null;
  const advisoryCount = items.filter((item) => item.tone === "amber").length + (summary.affectedPublishedDays.length ? 1 : 0);
  const itemCount = items.length + (summary.affectedPublishedDays.length ? 1 : 0);
  const transitionWarningCount = (summary.transitions || []).reduce((count, transition) => count + transition.warnings.length, 0);
  const coverageConflictCount = (summary.transitions || []).reduce((count, transition) => count + transition.coverageConflicts, 0);
  const criticalBits = [
    transitionWarningCount ? `${transitionWarningCount} operational transition warning${transitionWarningCount === 1 ? "" : "s"}` : "",
    coverageConflictCount ? `${coverageConflictCount} coverage conflict${coverageConflictCount === 1 ? "" : "s"}` : "",
    summary.soft.equipmentRed ? `${summary.soft.equipmentRed} red station-fit assignment${summary.soft.equipmentRed === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return (
    <section className="rounded-lg border border-amber-200 bg-white">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-800"><AlertTriangle size={14} className="text-amber-600" /> Needs attention</span>
        <span className="text-xs font-semibold text-amber-800">{itemCount} item{itemCount === 1 ? "" : "s"}</span>
        <span className="text-xs text-slate-500">{advisoryCount} advisory · blocking failures remain red above</span>
      </div>
      {summary.affectedPublishedDays.length > 0 && (
        <p className="border-t border-amber-100 bg-amber-50 px-3 py-1.5 text-xs font-semibold leading-snug text-amber-900">
          Published tactic will change on {summary.affectedPublishedDays.map(fmtDate).join(", ")}. Photographer-visible content may change immediately; publication flags remain unchanged and nothing is automatically published.
        </p>
      )}
      {criticalBits.length > 0 && (
        <p className="border-t border-amber-100 px-3 py-1.5 text-xs font-semibold leading-snug text-amber-900">
          Operational review: {criticalBits.join(" · ")}. Exact people, stations, dates and handover consequences remain available below and in Daily rotations.
        </p>
      )}
      {items.length > 0 && (
        <details className="border-t border-slate-100 px-3 py-1.5 text-xs text-slate-700">
          <summary className="cursor-pointer select-none font-bold text-slate-700">
            {items.map((item) => item.label).slice(0, 3).join(" · ")}{items.length > 3 ? ` · +${items.length - 3} more` : ""}
          </summary>
          <ul className="mt-1.5 space-y-1.5">
            {items.map((item) => (
              <li key={item.key} className="rounded-md bg-slate-50 px-2 py-1.5 ring-1 ring-slate-200">
                <b className={item.tone === "amber" ? "text-amber-800" : "text-slate-800"}>{item.label}</b>
                <span className="ml-1.5 text-slate-600">{item.detail}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function KpiCard({ label, value, detail, tone = "neutral" }: {
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
  tone?: "neutral" | "good" | "amber" | "red";
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={cn("mt-1 text-lg font-black leading-none", tone === "good" ? "text-emerald-700" : tone === "amber" ? "text-amber-700" : tone === "red" ? "text-red-700" : "text-slate-900")}>{value}</p>
      {detail && <p className="mt-1 text-[11px] leading-snug text-slate-500">{detail}</p>}
    </div>
  );
}

function reviewStatus(summary: RotationSummary, generationOk: boolean) {
  const incompleteTransition = (summary.transitions || []).some((transition) => !transition.completeness?.complete);
  if (!generationOk || incompleteTransition) return { label: "Invalid rotation", tone: "red" as const };
  const advisory = reviewAttentionItems(summary).some((item) => item.tone === "amber") || !!summary.affectedPublishedDays.length;
  if (advisory) return { label: "Review required", tone: "amber" as const };
  return { label: "Rotation ready", tone: "good" as const };
}

function TargetState({ achieved }: { achieved: boolean | null }) {
  return (
    <span className={cn(
      "rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
      achieved === true ? "bg-emerald-100 text-emerald-800" : achieved === false ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
    )}>{achieved === true ? "Achieved" : achieved === false ? "Unmet" : "No data"}</span>
  );
}

function FairnessOverview({ summary }: { summary: RotationSummary }) {
  const fairness = summary.fairness;
  if (!fairness) return <Notice kind="info" className="text-sm">Fairness comparison is unavailable for this preview. Regenerate with the current application version.</Notice>;
  const generated = fairness.generated;
  const target = (key: string) => fairness.targets.find((item) => item.key === key);
  const spreadTarget = target("net-spread");
  const rangeTarget = target("workload-range");
  const repeatTarget = target("consecutive-repeats");
  const spread = generated.netSpreadMinutes;
  const spreadScale = Math.max(90, spread || 0);
  const spreadWidth = spread === null ? 0 : Math.min(100, (spread / spreadScale) * 100);
  const spreadTargetPos = Math.min(100, (60 / spreadScale) * 100);
  const minRel = generated.minRelativeWorkloadPercent;
  const maxRel = generated.maxRelativeWorkloadPercent;
  const relLower = minRel === null ? 90 : Math.min(90, minRel);
  const relUpper = maxRel === null ? 110 : Math.max(110, maxRel);
  const relPct = (value: number) => Math.max(0, Math.min(100, ((value - relLower) / Math.max(1, relUpper - relLower)) * 100));
  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-100 px-3 py-2">
        <h3 className="text-sm font-bold text-slate-800">Fairness targets</h3>
        <p className="text-xs text-slate-500">Soft targets are advisory; hard constraints are enforced separately.</p>
      </div>
      <div className="grid gap-3 px-3 py-3 lg:grid-cols-3">
        <div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <p className="font-bold text-slate-800">Net working-hour spread</p>
            {spreadTarget && <TargetState achieved={spreadTarget.achieved} />}
          </div>
          <p className="mt-1 text-sm font-black text-slate-900">{spread === null ? "—" : formatWorkloadMinutes(spread)} <span className="text-xs font-semibold text-slate-500">target ≤ 1h 00m</span></p>
          <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className={cn("h-full rounded-full", spreadTarget?.achieved === false ? "bg-amber-400" : spreadTarget?.achieved === true ? "bg-emerald-500" : "bg-slate-300")} style={{ width: `${spreadWidth}%` }} />
            <div className="absolute top-0 h-full w-px bg-slate-700" style={{ left: `${spreadTargetPos}%` }} />
          </div>
          <p className="mt-1 text-[11px] text-slate-500">Comparable photographers: {generated.comparableCount}</p>
        </div>
        <div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <p className="font-bold text-slate-800">Relative workload range</p>
            {rangeTarget && <TargetState achieved={rangeTarget.achieved} />}
          </div>
          <p className="mt-1 text-sm font-black text-slate-900">{minRel === null || maxRel === null ? "—" : `${minRel}–${maxRel}%`} <span className="text-xs font-semibold text-slate-500">target 95–105%</span></p>
          {minRel !== null && maxRel !== null ? (
            <div className="relative mt-2 h-2 rounded-full bg-slate-100">
              <div className="absolute top-0 h-full rounded-full bg-emerald-100" style={{ left: `${relPct(95)}%`, width: `${Math.max(1, relPct(105) - relPct(95))}%` }} />
              <div className={cn("absolute top-0 h-full rounded-full", rangeTarget?.achieved === false ? "bg-amber-500" : rangeTarget?.achieved === true ? "bg-emerald-600" : "bg-slate-400")} style={{ left: `${relPct(minRel)}%`, width: `${Math.max(1, relPct(maxRel) - relPct(minRel))}%` }} />
            </div>
          ) : <div className="mt-2 h-2 rounded-full bg-slate-100" />}
          <p className="mt-1 text-[11px] text-slate-500">Workload score relative to the comparable-team average.</p>
        </div>
        <div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <p className="font-bold text-slate-800">Consecutive-day repetitions</p>
            {repeatTarget && <TargetState achieved={repeatTarget.achieved} />}
          </div>
          <p className={cn("mt-1 text-2xl font-black leading-none", generated.consecutiveDayRepeats ? "text-amber-700" : "text-emerald-700")}>{generated.consecutiveDayRepeats}</p>
          <p className="mt-1 text-[11px] text-slate-500">Target zero. Same-day primary repetitions: {generated.sameDayRepeats}.</p>
        </div>
      </div>
    </section>
  );
}

function CurrentTacticComparison({ summary }: { summary: RotationSummary }) {
  const fairness = summary.fairness;
  if (!fairness) return null;
  if (!fairness.currentReliable) {
    return <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">Current tactic is incomplete — comparison unavailable.</p>;
  }
  const minmax = (min: number | null, max: number | null) => min === null || max === null ? "—" : `${formatWorkloadMinutes(min)} – ${formatWorkloadMinutes(max)}`;
  const rel = (min: number | null, max: number | null) => min === null || max === null ? "—" : `${min}–${max}%`;
  const metric = (label: string, current: string, generated: string) => (
    <tr key={label} className="border-t border-slate-100">
      <td className="px-2 py-1.5 text-slate-600">{label}</td>
      <td className="px-2 py-1.5 text-right text-slate-600">{current}</td>
      <td className="px-2 py-1.5 text-right font-bold text-slate-900">{generated}</td>
    </tr>
  );
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
      <summary className="cursor-pointer select-none font-bold text-slate-800">Current tactic comparison</summary>
      <div className="mt-2 overflow-x-auto rounded-md border border-slate-200">
        <table className="w-full min-w-[420px] text-left">
          <thead className="bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr><th className="px-2 py-1.5">Metric</th><th className="px-2 py-1.5 text-right">Current</th><th className="px-2 py-1.5 text-right">Generated</th></tr>
          </thead>
          <tbody>
            {metric("Average net working hours", fairness.current.averageNetMinutes === null ? "—" : formatWorkloadMinutes(fairness.current.averageNetMinutes), fairness.generated.averageNetMinutes === null ? "—" : formatWorkloadMinutes(fairness.generated.averageNetMinutes))}
            {metric("Net working-hour range", minmax(fairness.current.minimumNetMinutes, fairness.current.maximumNetMinutes), minmax(fairness.generated.minimumNetMinutes, fairness.generated.maximumNetMinutes))}
            {metric("Net working-hour spread", fairness.current.netSpreadMinutes === null ? "—" : formatWorkloadMinutes(fairness.current.netSpreadMinutes), fairness.generated.netSpreadMinutes === null ? "—" : formatWorkloadMinutes(fairness.generated.netSpreadMinutes))}
            {metric("Relative workload range", rel(fairness.current.minRelativeWorkloadPercent, fairness.current.maxRelativeWorkloadPercent), rel(fairness.generated.minRelativeWorkloadPercent, fairness.generated.maxRelativeWorkloadPercent))}
            {metric("Consecutive-day repetitions", String(fairness.current.consecutiveDayRepeats), String(fairness.generated.consecutiveDayRepeats))}
            {metric("Same-day repetitions", String(fairness.current.sameDayRepeats), String(fairness.generated.sameDayRepeats))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 leading-snug text-slate-500">{fairness.note}</p>
    </details>
  );
}

function TechnicalDetails({ summary }: { summary: RotationSummary }) {
  const optimization = summary.optimization;
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
      <summary className="cursor-pointer select-none font-bold text-slate-800">Technical details</summary>
      <div className="mt-2 space-y-2 leading-snug">
        {optimization && (
          <div>
            <p className="font-bold text-slate-800">Bounded optimization</p>
            <p>{optimization.note}</p>
            <p>{optimization.evaluations} bounded evaluations · {optimization.acceptedChanges} accepted refinement moves{optimization.beforeNetSpreadMinutes !== null && optimization.afterNetSpreadMinutes !== null ? ` · net-time spread ${optimization.beforeNetSpreadMinutes}m → ${optimization.afterNetSpreadMinutes}m` : ""}.</p>
            {optimization.budgetExhausted && <p className="font-semibold text-amber-800">Search budget exhausted: this is the best bounded candidate found, not proof that no better rotation exists.</p>}
            {optimization.tradeoffNote && <p className="font-semibold text-amber-800">{optimization.tradeoffNote}</p>}
          </div>
        )}
        <div>
          <p className="font-bold text-slate-800">Apply protection</p>
          <p>Apply authoritatively regenerates from fresh event data, validates the preview/result fingerprint and scoped versions, repeats transition-completeness validation server-side, rejects stale previews and writes through the existing atomic mutation path.</p>
        </div>
        <details className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5">
          <summary className="cursor-pointer font-bold text-slate-700">Legacy assignment-count comparison</summary>
          <div className="mt-2 max-h-40 overflow-y-auto">
            {summary.workload.map((row) => (
              <p key={row.tag} className="flex justify-between gap-3 border-t border-slate-200 py-1 first:border-t-0"><b>{row.tag}</b><span>{row.primary} primary · {row.generated} generated · {row.support} support</span></p>
            ))}
          </div>
        </details>
      </div>
    </details>
  );
}

function OverviewReview({ summary, generationOk }: { summary: RotationSummary; generationOk: boolean }) {
  const status = reviewStatus(summary, generationOk);
  const fairness = summary.fairness?.generated;
  const workloadStats = summary.workloadIntelligence?.stats;
  const averageNet = fairness?.averageNetMinutes ?? workloadStats?.averageNetMinutes ?? null;
  const spread = fairness?.netSpreadMinutes ?? workloadStats?.netSpreadMinutes ?? null;
  const transitions = transitionCoverageTotals(summary);
  const relativeRange = fairness?.minRelativeWorkloadPercent !== null && fairness?.maxRelativeWorkloadPercent !== null && fairness
    ? `${fairness.minRelativeWorkloadPercent}–${fairness.maxRelativeWorkloadPercent}%`
    : "—";
  return (
    <div className="space-y-3">
      <section className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Generation status</p>
            <p className={cn("mt-0.5 text-xl font-black", status.tone === "good" ? "text-emerald-700" : status.tone === "amber" ? "text-amber-700" : "text-red-700")}>{status.label}</p>
          </div>
          <p className="max-w-xl text-xs leading-snug text-slate-500">Review the advisory items before Apply. Soft-target misses do not mean the hard constraints failed.</p>
        </div>
      </section>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Filled assignments" value={`${summary.filledSlots}/${summary.targetSlots}`} detail={`${summary.changedCells} changed · ${summary.lockedCells} locked`} tone={summary.filledSlots === summary.targetSlots ? "good" : "red"} />
        <KpiCard label="Same-day repetitions" value={summary.soft.sameDayStationRepeats} detail="mandatory hard constraint" tone={summary.soft.sameDayStationRepeats ? "red" : "good"} />
        <KpiCard label="Average net working time" value={averageNet === null ? "—" : formatWorkloadMinutes(averageNet)} detail="estimated, excluding breaks" />
        <KpiCard label="Net working-hour spread" value={spread === null ? "—" : formatWorkloadMinutes(spread)} detail="target ≤ 1h 00m" tone={spread !== null && spread > 60 ? "amber" : "neutral"} />
        <KpiCard label="Relative workload range" value={relativeRange} detail="target 95–105%" tone={fairness?.minRelativeWorkloadPercent !== null && fairness?.maxRelativeWorkloadPercent !== null && fairness && (fairness.minRelativeWorkloadPercent < 95 || fairness.maxRelativeWorkloadPercent > 105) ? "amber" : "neutral"} />
        <KpiCard label="Consecutive-day repetitions" value={summary.soft.consecutiveDayStationRepeats} detail="soft target: zero" tone={summary.soft.consecutiveDayStationRepeats ? "amber" : "good"} />
        <KpiCard label="Transition completeness" value={transitions.expected ? `${transitions.covered}/${transitions.expected}` : "—"} detail={transitions.expected ? (transitions.complete ? "all generated days complete" : "incomplete — Apply disabled") : "no supported transition in scope"} tone={transitions.expected ? (transitions.complete ? "good" : "red") : "neutral"} />
      </div>
      <FairnessOverview summary={summary} />
      <CurrentTacticComparison summary={summary} />
      <TechnicalDetails summary={summary} />
    </div>
  );
}

function TransitionReview({ summary, switchScheduleSupported = true, date }: { summary: RotationSummary; switchScheduleSupported?: boolean; date?: string }) {
  const allTransitions = summary.transitions || [];
  const transitions = date ? allTransitions.filter((transition) => transition.date === date) : allTransitions;
  if (!transitions.length) {
    return (
      <Notice kind="info" className="text-sm">{switchScheduleSupported ? "No supported Shift 1 → Shift 2 transition exists for this day in the selected scope. Existing switch schedules on one-shift days are preserved unchanged." : "HYROX Youngstars does not use the adult Switch schedule. Rotation generation still reviews assignments, but no automatic switch rows are generated."}</Notice>
    );
  }
  const sharedGuide = transitions.map((transition) => splitSwitchInstruction(transition.switchNote).operational).find(Boolean);
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-100 px-3 py-2">
        <h3 className="text-sm font-bold text-slate-800">Generated Switch schedule</h3>
        <p className="mt-0.5 text-xs leading-snug text-slate-500">Exact editable rows written by Apply. Technical dependency and simulation detail is collapsed below the operational table.</p>
      </div>
      {sharedGuide && (
        <div className="border-b border-slate-100 bg-slate-50 px-3 py-2">
          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">Shared transition instructions</p>
          <Markdown text={sharedGuide} />
        </div>
      )}
      <div className="divide-y divide-slate-100">
        {transitions.map((transition) => {
          const noteParts = splitSwitchInstruction(transition.switchNote);
          const completeness = transition.completeness;
          const incomplete = !!completeness && !completeness.complete;
          const pattern = transition.pattern;
          const operationalRows = transition.groups.filter((group) => !group.separator);
          const exchangeGroups = operationalRows.length;
          const actualMaxStationsPerGroup = operationalRows.reduce((max, group) => {
            const stations = new Set((group.stations || []).filter(Boolean));
            if (group.terminalStation) stations.add(group.terminalStation);
            return Math.max(max, stations.size);
          }, 0);
          return (
            <article key={transition.date}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-slate-800">{fmtDate(transition.date)} · Shift 1 → Shift 2</h4>
                  {pattern && (
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                      {pattern.status === "selected"
                        ? `${pattern.patternLabel || pattern.patternId}${pattern.patternCodes?.length ? ` (${pattern.patternCodes.join(" + ")})` : ""}`
                        : pattern.status === "disabled"
                          ? "flexible optimization"
                          : "flexible fallback"}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {completeness ? (
                    <span className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-black",
                      completeness.complete ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"
                    )}>
                      Transition coverage: {completeness.coveredCount}/{completeness.expectedCount} photographers{completeness.complete ? "" : " — Incomplete"}
                    </span>
                  ) : (
                    <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-black text-red-800">Coverage unavailable</span>
                  )}
                  {transition.replacesExistingSchedule && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">replaces existing</span>}
                </div>
              </div>

              <div className="grid gap-x-3 gap-y-1 border-t border-slate-100 px-3 py-2 text-xs leading-snug text-slate-700 sm:grid-cols-2 xl:grid-cols-4">
                <p><b>Initial jumpers:</b> <span className={transition.availableJumpers.length > 0 && transition.initialJumperUtilization === transition.availableJumpers.length ? "font-black text-emerald-700" : "font-black text-amber-800"}>{transition.initialJumperUtilization}/{transition.availableJumpers.length}</span></p>
                <p><b>Exchange groups:</b> {exchangeGroups}</p>
                <p><b>Longest chain:</b> <span className={transition.longestChainStages > 4 ? "font-black text-amber-800" : undefined}>{transition.longestChainStages} handover{transition.longestChainStages === 1 ? "" : "s"}</span></p>
                <p><b>Max stations/group:</b> {(pattern?.maxStationsPerGroup ?? actualMaxStationsPerGroup) || "—"}</p>
              </div>

              {incomplete && (
                <div className="border-t border-red-100 bg-red-50 px-3 py-2 text-xs leading-snug text-red-900">
                  <p className="font-bold uppercase tracking-wide">Transition completeness failure — Apply Rotation is disabled</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {completeness.issues.slice(0, 8).map((issue, index) => <li key={`completeness-${index}`}>{issue.message}</li>)}
                  </ul>
                  {completeness.issues.length > 8 && <p className="mt-1 font-semibold">+ {completeness.issues.length - 8} more completeness problems</p>}
                </div>
              )}

              {transition.warnings.length > 0 && (
                <div className="border-t border-amber-100 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-900">
                  <p className="font-bold uppercase tracking-wide">Operational transition warnings</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {transition.warnings.map((warning, index) => <li key={`visible-warning-${index}`}>{warning}</li>)}
                  </ul>
                </div>
              )}

              {transition.replacesExistingSchedule && (
                <div className="border-t border-amber-100 px-3 py-2 text-xs leading-snug text-amber-900">
                  <p>Manual Switch content exists for this day. Apply replaces this transition schedule; the previous version remains recoverable through normal tactic history.</p>
                  {!!((transition.existingGroups && transition.existingGroups.length > 0) || transition.existingSwitchNote) && (
                    <details className="mt-1.5 rounded-md border border-amber-200 bg-white/70 px-2 py-1.5">
                      <summary className="cursor-pointer font-bold">Existing schedule being replaced</summary>
                      {!!(transition.existingGroups && transition.existingGroups.length > 0) && <div className="mt-2"><SwitchSchedulePreview groups={transition.existingGroups || []} compact /></div>}
                      {transition.existingSwitchNote && <div className="mt-2 rounded bg-white px-2 py-1.5 ring-1 ring-amber-100"><Markdown text={transition.existingSwitchNote} /></div>}
                    </details>
                  )}
                </div>
              )}

              <div className="border-t border-slate-100 px-3 py-2">
                <SwitchSchedulePreview groups={transition.groups} compact />
                <details className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700">
                  <summary className="cursor-pointer font-bold text-slate-700">Technical details, dependencies and coverage assumptions</summary>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    <p><b>Transitioning:</b> {transition.photographersTransitioning} photographer{transition.photographersTransitioning === 1 ? "" : "s"}</p>
                    <p><b>Peak concurrent jumpers:</b> {transition.maxConcurrentJumpers}</p>
                    <p><b>Jumpers used:</b> {transition.usedJumpers.join(", ") || "none"} <span className="block text-slate-500">available: {transition.availableJumpers.join(", ") || "none"}</span></p>
                    {pattern?.batchedPhotographers !== undefined && <p><b>In batch-2 slots:</b> {pattern.batchedPhotographers}</p>}
                    {pattern?.followUpGroups !== undefined && <p><b>Follow-up groups:</b> {pattern.followUpGroups}</p>}
                    <p><b>Chains:</b> {transition.transitionCycles} ({transition.closedCycles} closed · {transition.transitionCycles - transition.closedCycles - transition.openPaths} segmented · {transition.openPaths} open)</p>
                    <p><b>Dependency span:</b> {transition.makespanStages} stage{transition.makespanStages === 1 ? "" : "s"}</p>
                    <p className={transition.coverageConflicts ? "font-bold text-red-700" : "text-emerald-700"}><b>Coverage conflicts:</b> {transition.coverageConflicts}</p>
                    <p><b>Max simultaneous groups:</b> {transition.parallelStarts}</p>
                    <p><b>Initial allocation analysis:</b> planned {transition.plannedInitialJumperUtilization} · structural edge maximum {transition.structuralInitialJumperTarget}</p>
                    {pattern?.candidateCount !== undefined && <p><b>Pattern candidates evaluated:</b> {pattern.candidateCount} · source {pattern.patternSource || "none"}</p>}
                    {pattern?.analysisIssues?.length ? <p><b>Pattern fixture diagnostics:</b> {pattern.analysisIssues.join(" ")}</p> : null}
                    <p><b>Jumper workload:</b> max {transition.maxJumperStages} stage{transition.maxJumperStages === 1 ? "" : "s"} · spread {transition.jumperLoadImbalanceStages}</p>
                    <p><b>Jumper complexity:</b> max {transition.maxJumperComplexity.toFixed(1)} · spread {transition.jumperComplexityImbalance.toFixed(1)}</p>
                  </div>
                  {(pattern?.selectionNote || pattern?.executionNote || pattern?.fallbackReason) && (
                    <div className="mt-2 rounded bg-white px-2 py-1.5 ring-1 ring-slate-200">
                      {pattern.selectionNote && <p><b>Pattern selection:</b> {pattern.selectionNote}</p>}
                      {pattern.executionNote && <p className="mt-1"><b>Pattern execution:</b> {pattern.executionNote}</p>}
                      {pattern.fallbackReason && <p className="mt-1"><b>Fallback disclosure:</b> {pattern.fallbackReason}</p>}
                    </div>
                  )}
                  {transition.initialJumperIdleReasons.length > 0 && (
                    <div className="mt-2 rounded bg-white px-2 py-1.5 ring-1 ring-slate-200">
                      <p className="font-bold">Initially idle jumper reasons</p>
                      <ul className="mt-1 list-disc space-y-1 pl-5">
                        {transition.initialJumperIdleReasons.map((reason, index) => <li key={`idle-reason-${index}`}>{reason}</li>)}
                      </ul>
                    </div>
                  )}
                  <p className="mt-2 text-slate-600">Rows sharing a parallel-start separator begin together. Later rows begin only when jumper availability and simulated station coverage permit; there is no measured-minute estimate and no intentional global barrier. In segmented rows, the named starting jumper provides initial coverage and the final ordered jumper is the different person released by the final arrival.</p>
                  {noteParts.coverage && <p className="mt-2 rounded bg-white px-2 py-1.5 font-semibold leading-snug text-slate-700 ring-1 ring-slate-200">{noteParts.coverage}</p>}
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-600">
                    {transition.assumptions.slice(0, 12).map((assumption, index) => <li key={`a-${index}`}>{assumption}</li>)}
                  </ul>
                </details>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

type PreviewUnitGroup = {
  date: string;
  shift: number;
  cells: RotationCellResult[];
};

function ShiftAssignmentsCard({ unit, unitSummary, locks, onToggleLock, showCurrent }: {
  unit: PreviewUnitGroup;
  unitSummary?: RotationSummary["units"][number];
  locks: LockState;
  onToggleLock: (date: string, shift: number, stationIndex: number, people: string[]) => void;
  showCurrent: boolean;
}) {
  const hasCurrent = showCurrent;
  const stationColumn = hasCurrent ? "w-[24%]" : "w-[30%]";
  const generatedColumn = hasCurrent ? "w-[34%]" : "w-[58%]";
  return (
    <article className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
        <div className="text-sm font-bold text-slate-800">
          Shift {unit.shift + 1}
          {unitSummary?.created && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">new row</span>}
        </div>
        <span className="text-xs font-semibold text-slate-600">
          {unitSummary ? `${unitSummary.targetSlots} required / ${unitSummary.eligiblePool} eligible` : ""}
          {unitSummary?.jumpers.length ? ` · jumpers ${unitSummary.jumpers.join(", ")}` : ""}
        </span>
      </div>
      <div className="md:hidden">
        {unit.cells.map((cell) => {
          const key = rotationCellKey(cell.date, cell.shift, cell.stationIndex);
          const locked = !!locks[key];
          return (
            <article key={key} className="border-t border-slate-100 px-3 py-2 first:border-t-0">
              <div className="flex items-start justify-between gap-2">
                <h4 className="min-w-0 text-sm font-semibold leading-snug text-slate-800">{cell.station}<span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-600">{cell.targetSlots}</span></h4>
                <button type="button" title={locked ? "Unlock this exact cell" : "Pin this exact generated cell and regenerate"} onClick={() => onToggleLock(cell.date, cell.shift, cell.stationIndex, cell.after)} className={cn("min-h-8 min-w-8 shrink-0 rounded p-1.5", locked ? "text-slate-800" : "text-slate-500 hover:bg-slate-100")}>
                  {locked ? <Lock size={14} /> : <LockOpen size={14} />}
                </button>
              </div>
              <dl className="mt-1.5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
                {hasCurrent && (
                  <>
                    <dt className="py-0.5 font-semibold uppercase tracking-wide text-slate-500">Current</dt>
                    <dd><PersonChips names={cell.before} /></dd>
                  </>
                )}
                <dt className="py-0.5 font-semibold uppercase tracking-wide text-slate-500">Generated</dt>
                <dd><PersonChips names={cell.after} changed={cell.changed} /></dd>
              </dl>
            </article>
          );
        })}
      </div>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[560px] table-fixed text-left text-sm">
          <thead className="text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className={cn("px-3 py-1.5", stationColumn)}>Station</th>
              {hasCurrent && <th className="w-[34%] px-2 py-1.5">Current</th>}
              <th className={cn("px-2 py-1.5", generatedColumn)}>Generated</th>
              <th className="w-12 px-2 py-1.5 text-center">Lock</th>
            </tr>
          </thead>
          <tbody>
            {unit.cells.map((cell) => {
              const key = rotationCellKey(cell.date, cell.shift, cell.stationIndex);
              const locked = !!locks[key];
              return (
                <tr key={key} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-1.5 font-semibold leading-snug text-slate-800"><span className="block break-words">{cell.station}</span><span className="mt-0.5 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">{cell.targetSlots}</span></td>
                  {hasCurrent && <td className="px-2 py-1.5"><PersonChips names={cell.before} /></td>}
                  <td className="px-2 py-1.5"><PersonChips names={cell.after} changed={cell.changed} /></td>
                  <td className="px-2 py-1.5 text-center">
                    <button type="button" title={locked ? "Unlock this exact cell" : "Pin this exact generated cell and regenerate"} onClick={() => onToggleLock(cell.date, cell.shift, cell.stationIndex, cell.after)} className={cn("inline-flex min-h-8 min-w-8 items-center justify-center rounded p-1.5", locked ? "text-slate-800" : "text-slate-500 hover:bg-slate-100")}>
                      {locked ? <Lock size={14} /> : <LockOpen size={14} />}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function DailyRotationsReview({ summary, groups, locks, onToggleLock, switchScheduleSupported }: {
  summary: RotationSummary;
  groups: PreviewUnitGroup[];
  locks: LockState;
  onToggleLock: (date: string, shift: number, stationIndex: number, people: string[]) => void;
  switchScheduleSupported: boolean;
}) {
  const [selectedDay, setSelectedDay] = useState("");
  const dates = [...new Set(groups.map((unit) => unit.date))].sort();
  const activeDate = dates.includes(selectedDay) ? selectedDay : dates[0];
  const dayUnits = groups.filter((unit) => unit.date === activeDate).sort((a, b) => a.shift - b.shift);
  const dayHasCurrent = dayUnits.some((unit) => unit.cells.some((cell) => cell.before.some(Boolean)));
  if (!activeDate) return <Notice kind="info" className="text-sm">No generated day is available in this preview.</Notice>;
  return (
    <div className="space-y-3">
      <section className="rounded-lg border border-slate-200 bg-white px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-bold uppercase tracking-wide text-slate-500">Day</span>
          {dates.map((date) => (
            <button
              key={date}
              type="button"
              onClick={() => setSelectedDay(date)}
              className={cn(
                "min-h-8 rounded-md border px-2.5 py-1 text-xs font-bold",
                date === activeDate ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              )}
            >{fmtDate(date)}</button>
          ))}
        </div>
      </section>
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-800">{fmtDate(activeDate)} assignments</h3>
          <p className="text-xs text-slate-500">Current and generated assignments use the same station rows in each shift.</p>
        </div>
        <div className={cn("grid items-start gap-3", dayUnits.length > 1 && "xl:grid-cols-2")}>
          {dayUnits.map((unit) => {
            const key = rotationUnitKey(unit.date, unit.shift);
            return (
              <ShiftAssignmentsCard
                key={key}
                unit={unit}
                unitSummary={summary.units.find((item) => item.date === unit.date && item.shift === unit.shift)}
                locks={locks}
                onToggleLock={onToggleLock}
                showCurrent={dayHasCurrent}
              />
            );
          })}
        </div>
      </section>
      <TransitionReview summary={summary} switchScheduleSupported={switchScheduleSupported} date={activeDate} />
    </div>
  );
}

export default function HyroxRotationGenerator({
  event,
  days,
  writeClientId,
  saving,
  onApplied,
  patchEvent,
}: {
  event: EventDTO;
  days: HyroxDayPlan[];
  writeClientId: string;
  saving: boolean;
  onApplied: (event: EventDTO) => void;
  patchEvent: (fields: Partial<EventDTO>) => Promise<boolean>;
}) {
  const stations = useMemo(() => hyroxStationsForType(event.type), [event.type]);
  const switchScheduleSupported = !isYoungstarsEventType(event.type);
  const shooting = useMemo(
    () => stations.map((station, index) => ({ station, index })).filter(({ station }) => !isExternalHyroxStation(station)).map(({ index }) => index),
    [stations]
  );
  const externalStations = useMemo(
    () => stations.map((station, index) => ({ station, index })).filter(({ station }) => isExternalHyroxStation(station)),
    [stations]
  );
  const range = useMemo(() => dateRangeYmd(event.date.slice(0, 10), (event.endDate || "").slice(0, 10), 60), [event.date, event.endDate]);
  const dayByDate = useMemo(() => new Map(days.map((day) => [day.date, day])), [days]);
  const rosterTags = useMemo(() => (event.photographers || []).map(tagOf).filter(Boolean), [event.photographers]);

  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<"configure" | "review">("configure");
  const [reviewSection, setReviewSection] = useState<"overview" | "daily" | "workload">("overview");
  const [scope, setScope] = useState<ScopeState>({});
  const [photos, setPhotos] = useState<PhotoState>({});
  const [stationDefaults, setStationDefaults] = useState<StationDefaults>({});
  const [coverageOverrides, setCoverageOverrides] = useState<CoverageOverrides>({});
  const [jumpers, setJumpers] = useState<JumperState>({});
  const [locks, setLocks] = useState<LockState>({});
  const [options, setOptions] = useState<RotationConfig["options"]>({
    avoidConsecutiveDays: true,
    avoidSameDayRepeats: true,
    avoidSeparateRepeats: true,
    balanceWorkload: true,
    balanceWorkingHours: true,
    balanceWeightedWorkload: true,
    avoidHardStationSequences: true,
    preferEquipmentFit: true,
    preserveExisting: true,
  });
  const [patternMode, setPatternMode] = useState<"auto" | "consistent" | "selected" | "flexible">("auto");
  const [selectedPatternId, setSelectedPatternId] = useState("");
  const [workload, setWorkload] = useState<HyroxWorkloadConfig>(() => normalizeHyroxWorkloadConfig(event.hyroxWorkload));
  const [workloadSaveState, setWorkloadSaveState] = useState<"idle" | "queued">("idle");
  const [expandedPhoto, setExpandedPhoto] = useState("");
  const [jumperEditorDate, setJumperEditorDate] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const photographersRef = useRef<HTMLElement>(null);
  // One mutation identity per generated preview. If the network drops after the
  // server commits but before the response arrives, retrying Apply must reuse
  // this ID so the SG-02 writer can recognize the exact same mutation.
  const applyMutationIdRef = useRef("");
  const workloadSaveSeqRef = useRef(0);

  const initialize = () => {
    setScope(initialScope(event, days));
    setPhotos(initialPhotographers(event));
    setStationDefaults(initialStationDefaults(days, stations, shooting));
    setCoverageOverrides({});
    setJumpers(initialJumpers(event, days));
    setLocks({});
    setOptions({
      avoidConsecutiveDays: true,
      avoidSameDayRepeats: true,
      avoidSeparateRepeats: true,
      balanceWorkload: true,
      balanceWorkingHours: true,
      balanceWeightedWorkload: true,
      avoidHardStationSequences: true,
      preferEquipmentFit: true,
      preserveExisting: true,
    });
    setPatternMode("auto");
    setSelectedPatternId("");
    setWorkload(normalizeHyroxWorkloadConfig(event.hyroxWorkload));
    setWorkloadSaveState("idle");
    setExpandedPhoto("");
    setJumperEditorDate("");
    setStage("configure");
    setPreview(null);
    setError("");
    setApplied(false);
    applyMutationIdRef.current = "";
  };

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [stage]);

  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, busy]);

  const units = useMemo(() => scopeUnits(scope), [scope]);
  const effectiveSlots = useCallback((date: string, shift: number, stationIndex: number) =>
    coverageOverrides[rotationCellKey(date, shift, stationIndex)] ?? Number(stationDefaults[stationIndex] || 0),
  [coverageOverrides, stationDefaults]);
  const persistedWorkload = useMemo(() => normalizeHyroxWorkloadConfig(event.hyroxWorkload), [event.hyroxWorkload]);
  const config = useMemo(
    () => configFromState({ scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, patternMode, selectedPatternId, workload, event, days, shooting }),
    [scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, patternMode, selectedPatternId, workload, event, days, shooting]
  );
  // The server fingerprint commits to the canonicalized generation input, which
  // already carries the explicit workload assumptions the solver uses. Mirroring
  // it here invalidates the preview immediately when any input — including
  // assumption edits — changes, rather than letting Apply discover the stale
  // basis only after a server round trip. Persistence state is deliberately not
  // part of this: saving assumptions does not alter what the solver consumed.
  const patternChoice = useMemo(() => findTransitionPatternChoice(units, effectiveSlots, jumpers, locks), [units, effectiveSlots, jumpers, locks]);

  const configFingerprint = useMemo(() => canon({ config }), [config]);
  const previewCurrent = !!preview && preview.configFingerprint === configFingerprint;

  const workloadDirty = useMemo(() => canon(normalizeHyroxWorkloadConfig(workload)) !== canon(persistedWorkload), [workload, persistedWorkload]);
  const transitionCompletenessFailed = !!preview?.generation.summary.transitions?.some((transition) => !transition.completeness?.complete);
  const canApply = !!preview?.generation.ok && previewCurrent && !applied && !saving && !busy && !transitionCompletenessFailed;
  const workloadTiming = workload.timing || {};
  const updateWorkloadTiming = (key: keyof HyroxWorkloadTimingConfig, value: string | number) => {
    setWorkload((cur) => ({
      ...cur,
      timing: { ...(cur.timing || {}), [key]: value },
    }));
    setWorkloadSaveState("idle");
  };
  const updateWorkload = (patch: Partial<HyroxWorkloadConfig>) => {
    setWorkload((cur) => ({ ...cur, ...patch }));
    setWorkloadSaveState("idle");
  };
  const setDifficultyOverride = (key: string, value: string) => {
    setWorkload((cur) => {
      const next = { ...(cur.difficultyOverrides || {}) };
      if (value === "default") delete next[key];
      else if (value === "unscored") next[key] = null;
      else next[key] = Number(value);
      return { ...cur, difficultyOverrides: next };
    });
    setWorkloadSaveState("idle");
  };
  const updateDayTiming = (date: string, key: keyof HyroxWorkloadTimingConfig, value: string) => {
    setWorkload((cur) => {
      const overrides = { ...(cur.dayOverrides || {}) };
      const current = { ...(overrides[date] || {}), [key]: value };
      const meaningful = Object.values(current).some((entry) => {
        if (entry === undefined || entry === "") return false;
        if (Array.isArray(entry)) return entry.length > 0;
        if (entry && typeof entry === "object") return Object.keys(entry).length > 0;
        return true;
      });
      if (meaningful) overrides[date] = current;
      else delete overrides[date];
      return { ...cur, dayOverrides: overrides };
    });
    setWorkloadSaveState("idle");
  };
  const clearDayTiming = (date: string) => {
    setWorkload((cur) => {
      const overrides = { ...(cur.dayOverrides || {}) };
      delete overrides[date];
      return { ...cur, dayOverrides: overrides };
    });
    setWorkloadSaveState("idle");
  };
  const setDifficultyMultiplier = (difficulty: number, value: number) => {
    if (!Number.isFinite(value) || value < 0.1 || value > 5) return;
    setWorkload((cur) => ({
      ...cur,
      difficultyMultipliers: { ...(cur.difficultyMultipliers || {}), [String(difficulty)]: Math.round(value * 100) / 100 },
    }));
    setWorkloadSaveState("idle");
  };
  const setProfileRatio = (key: string, edge: "startRatio" | "endRatio", percent: number) => {
    setWorkload((cur) => {
      const profiles = { ...(cur.timing?.stationProfiles || {}) };
      profiles[key] = { ...(profiles[key] || {}), [edge]: Math.max(0, Math.min(100, percent)) / 100 };
      return { ...cur, timing: { ...(cur.timing || {}), stationProfiles: profiles } };
    });
    setWorkloadSaveState("idle");
  };
  const setCoverageWindow = (key: string, edge: "start" | "end", value: string) => {
    setWorkload((cur) => {
      const coverage = { ...(cur.timing?.stationCoverage || {}) };
      const current = { ...(coverage[key] || {}), [edge]: value };
      if (!current.start && !current.end) delete coverage[key];
      else coverage[key] = current;
      return { ...cur, timing: { ...(cur.timing || {}), stationCoverage: coverage } };
    });
    setWorkloadSaveState("idle");
  };
  const saveWorkloadToEvent = () => {
    // Reuse the workspace's normal serialized PATCH queue. This keeps the
    // small private planning object inside the established save flow instead
    // of introducing a second independent save protocol or optimistic echo.
    const seq = ++workloadSaveSeqRef.current;
    setWorkloadSaveState("queued");
    const promise = patchEvent({ hyroxWorkload: normalizeHyroxWorkloadConfig(workload) }).finally(() => {
      if (workloadSaveSeqRef.current === seq) setWorkloadSaveState("idle");
    });
    return promise;
  };
  // Assumptions autosave: editing state becomes durable without a manual save
  // step. Debounced so rapid edits coalesce inside the workspace's serialized
  // queue; any further edit resets the timer, so the fired save always carries
  // the latest state.
  const saveWorkloadRef = useRef(saveWorkloadToEvent);
  useEffect(() => {
    saveWorkloadRef.current = saveWorkloadToEvent;
  });
  useEffect(() => {
    if (!workloadDirty) return;
    const timer = setTimeout(() => { void saveWorkloadRef.current(); }, 900);
    return () => clearTimeout(timer);
  }, [workload, workloadDirty]);
  // Flush pending assumption edits when the modal closes or unmounts — the
  // PATCH queue belongs to the workspace and survives the modal, so this
  // fire-and-forget write still lands after the dialog is gone.
  const workloadFlushRef = useRef({ dirty: workloadDirty, workload, patchEvent });
  useEffect(() => {
    workloadFlushRef.current = { dirty: workloadDirty, workload, patchEvent };
  }, [workloadDirty, workload, patchEvent]);
  useEffect(() => () => {
    const cur = workloadFlushRef.current;
    if (cur.dirty) void cur.patchEvent({ hyroxWorkload: normalizeHyroxWorkloadConfig(cur.workload) });
  }, []);
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (prevOpenRef.current && !open && workloadFlushRef.current.dirty) {
      const cur = workloadFlushRef.current;
      void cur.patchEvent({ hyroxWorkload: normalizeHyroxWorkloadConfig(cur.workload) });
    }
    prevOpenRef.current = open;
  }, [open]);
  const breaksConfigured = useMemo(() => days.some((day) => {
    for (const shift of day.tactic?.shifts || []) {
      for (const station of shift) {
        if ((station.breaks || []).some((row) => row.start || row.end)) return true;
      }
    }
    for (const table of day.tactic?.breaks || []) {
      for (const rows of Object.values(table?.rows || {})) {
        if ((rows || []).some((row) => row.start || row.end || row.cover)) return true;
      }
    }
    return false;
  }), [days]);
  const workloadResolver = useMemo(
    () => createHyroxWorkloadResolver({ ...event, hyrox: days }, normalizeHyroxWorkloadConfig(workload)),
    [event, days, workload]
  );

  const updatePhoto = (tag: string, update: (cur: PhotoState[string]) => PhotoState[string]) => {
    setPhotos((cur) => ({ ...cur, [tag]: update(cur[tag]) }));
  };

  const setDayEnabled = (date: string, enabled: boolean) => {
    setScope((cur) => {
      const existing = existingShiftCount(dayByDate.get(date));
      const current = cur[date] || { shiftCount: existing, shifts: shiftIndexes(existing) };
      return {
        ...cur,
        [date]: { ...current, shifts: enabled ? shiftIndexes(current.shiftCount) : [] },
      };
    });
  };

  const setShiftCount = (date: string, rawCount: number) => {
    const minimum = existingShiftCount(dayByDate.get(date));
    const count = Math.max(minimum, Math.min(MAX_SHIFT_COUNT, rawCount));
    setScope((cur) => {
      const current = cur[date] || { shiftCount: minimum, shifts: shiftIndexes(minimum) };
      const wasEnabled = current.shifts.length > 0;
      const retained = current.shifts.filter((shift) => shift < count);
      const added = count > current.shiftCount && wasEnabled
        ? Array.from({ length: count - current.shiftCount }, (_, i) => current.shiftCount + i)
        : [];
      return {
        ...cur,
        [date]: {
          shiftCount: count,
          shifts: [...new Set([...retained, ...added])].sort((a, b) => a - b),
        },
      };
    });
  };

  const setScopeShift = (date: string, shift: number, enabled: boolean) => {
    setScope((cur) => {
      const current = cur[date];
      if (!current || shift >= current.shiftCount) return cur;
      const shifts = enabled ? [...new Set([...current.shifts, shift])] : current.shifts.filter((s) => s !== shift);
      return { ...cur, [date]: { ...current, shifts: shifts.sort((a, b) => a - b) } };
    });
  };

  const setDefaultSlots = (stationIndex: number, slots: number) => {
    setStationDefaults((cur) => ({ ...cur, [stationIndex]: slots }));
    // The first matrix column is the explicit apply-to-all control: changing it
    // removes unit-specific exceptions for that station rather than leaving a
    // hidden override that contradicts the visible action.
    setCoverageOverrides((cur) => Object.fromEntries(
      Object.entries(cur).filter(([key]) => Number(key.split("|")[2]) !== stationIndex)
    ));
  };

  const setUnitSlots = (date: string, shift: number, stationIndex: number, slots: number) => {
    const key = rotationCellKey(date, shift, stationIndex);
    setCoverageOverrides((cur) => {
      const next = { ...cur };
      if (slots === Number(stationDefaults[stationIndex] || 0)) delete next[key];
      else next[key] = slots;
      return next;
    });
  };

  const copyJumpersEverywhere = (date: string) => {
    const source = [...(jumpers[date] || [])];
    setJumpers((cur) => Object.fromEntries(Object.keys(cur).map((d) => [d, [...source]])));
  };

  const toggleJumper = (date: string, tag: string) => {
    setJumpers((cur) => {
      const current = cur[date] || [];
      const next = current.includes(tag) ? current.filter((x) => x !== tag) : [...current, tag].sort();
      return { ...cur, [date]: next };
    });
  };

  const suggestedJumpers = (date: string) => {
    const day = dayByDate.get(date);
    const selected = new Set(jumpers[date] || []);
    const suggestions = new Set<string>();
    for (const shift of day?.tactic?.shifts || []) {
      for (const row of shift) {
        for (const tag of row.cover || []) if (rosterTags.includes(tag) && !selected.has(tag)) suggestions.add(tag);
      }
    }
    for (const table of day?.tactic?.breaks || []) {
      for (const rows of Object.values(table?.rows || {})) {
        for (const row of rows) if (rosterTags.includes(row.cover) && !selected.has(row.cover)) suggestions.add(row.cover);
      }
    }
    return [...suggestions].sort();
  };

  const lockableCells = useMemo(() => {
    const rows: { date: string; shift: number; stationIndex: number; station: string; photographers: string[] }[] = [];
    for (const unit of units) {
      const day = dayByDate.get(unit.date);
      if (!day) continue;
      for (const stationIndex of shooting) {
        const photographers = [...(stationPlanFor(day, unit.shift, stations, stationIndex)?.photographers || [])].filter(Boolean);
        if (!photographers.length) continue;
        rows.push({ date: unit.date, shift: unit.shift, stationIndex, station: stations[stationIndex], photographers });
      }
    }
    return rows;
  }, [units, dayByDate, shooting, stations]);

  const toggleLock = (date: string, shift: number, stationIndex: number, photographers: string[]) => {
    const key = rotationCellKey(date, shift, stationIndex);
    setLocks((cur) => {
      const next = { ...cur };
      if (next[key]) delete next[key];
      else next[key] = [...photographers];
      return next;
    });
  };

  const unitStats = useMemo(() => new Map(units.map((unit) => {
    const required = shooting.reduce((n, stationIndex) => n + effectiveSlots(unit.date, unit.shift, stationIndex), 0);
    const dayJumpers = new Set(jumpers[unit.date] || []);
    const eligiblePool = rosterTags.filter((tag) => {
      const state = photos[tag];
      return !!state?.eligible && !state.unavailable[rotationUnitKey(unit.date, unit.shift)] && !dayJumpers.has(tag);
    }).length;
    return [rotationUnitKey(unit.date, unit.shift), { required, eligiblePool }];
  })), [units, shooting, effectiveSlots, jumpers, rosterTags, photos]);

  async function generatePreview() {
    setBusy("preview");
    setError("");
    setApplied(false);
    try {
      // Flush any debounced assumption autosave first so the persisted planning
      // configuration is current before the preview exists — the reviewer then
      // never looks at a rotation whose inputs are not yet durable.
      if (workloadDirty) await saveWorkloadRef.current();
      const res = await fetch(`/api/events/${event.id}/hyrox-rotation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", config }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Rotation preview failed.");
        setPreview(null);
        return;
      }
      setPreview({
        previewKey: data.previewKey,
        generation: data.generation,
        configFingerprint,
      });
      setReviewSection("overview");
      applyMutationIdRef.current = "";
      setStage("review");
    } catch {
      setError("Rotation preview failed. Check your connection.");
      setPreview(null);
    } finally {
      setBusy(null);
    }
  }

  async function applyPreview() {
    if (!preview || !canApply) return;
    setBusy("apply");
    setError("");
    try {
      if (!applyMutationIdRef.current) {
        applyMutationIdRef.current = globalThis.crypto?.randomUUID?.() || `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      }
      const mutationId = applyMutationIdRef.current;
      const res = await fetch(`/api/events/${event.id}/hyrox-rotation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          config,
          previewKey: preview.previewKey,
          resultKey: preview.generation.resultFingerprint,
          writeClientId,
          writeMutationId: mutationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Applying the generated rotation failed.");
        return;
      }
      if (data.event) onApplied(data.event);
      setApplied(true);
    } catch {
      setError("Applying the generated rotation failed. Check your connection before retrying.");
    } finally {
      setBusy(null);
    }
  }

  const groupedPreview = useMemo(() => {
    if (!preview) return [];
    const visible = preview.generation.cells.filter((c) => c.targetSlots > 0 || c.before.length > 0 || c.after.length > 0 || c.locked);
    const unitsMap = new Map<string, RotationCellResult[]>();
    for (const cell of visible) {
      const key = rotationUnitKey(cell.date, cell.shift);
      const list = unitsMap.get(key) || [];
      list.push(cell);
      unitsMap.set(key, list);
    }
    return [...unitsMap.entries()]
      .map(([key, cells]) => {
        const [date, shift] = key.split("|");
        return { date, shift: Number(shift), cells: cells.sort((a, b) => a.stationIndex - b.stationIndex) };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.shift - b.shift);
  }, [preview]);

  const lockCount = Object.keys(locks).filter((key) => {
    const [date, shift] = key.split("|");
    return units.some((unit) => unit.date === date && unit.shift === Number(shift));
  }).length;
  const selectedDayCount = new Set(units.map((u) => u.date)).size;
  const newShiftCount = Object.entries(scope).reduce((n, [date, day]) =>
    n + (day.shifts.length ? configuredCreateShifts(dayByDate.get(date), day).length : 0), 0);
  const totalJumpers = Object.values(jumpers).reduce((n, list) => n + list.length, 0);

  return (
    <>
      <button
        type="button"
        disabled={saving}
        onClick={() => { initialize(); setOpen(true); }}
        title={saving ? "Wait for the current tactic save before generating rotations" : "Generate deterministic HYROX rotations"}
        className="flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
      >
        <Wand2 size={12} /> Generate rotations
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="hyrox-rotation-title">
          <div className="flex h-[96vh] w-full max-w-7xl flex-col overflow-hidden rounded-t-xl bg-white shadow-xl sm:h-[92vh] sm:rounded-lg">
            <div className="shrink-0 border-b border-slate-200 px-3 py-2.5 sm:px-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="hyrox-rotation-title" className="flex items-center gap-2 text-base font-bold text-slate-900">
                    <Wand2 size={16} className="shrink-0 text-blue-600" /> Generate HYROX rotations
                  </h2>
                  <p className="mt-0.5 text-xs leading-snug text-slate-500">Deterministic preview · nothing is written until Apply</p>
                </div>
                <button type="button" aria-label="Close rotation generator" disabled={!!busy} onClick={() => setOpen(false)} className="min-h-8 min-w-8 rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-40">
                  <X size={17} />
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Rotation generator stage">
                  {(["configure", "review"] as const).map((name) => (
                    <button
                      key={name}
                      type="button"
                      disabled={name === "review" && !preview}
                      onClick={() => setStage(name)}
                      className={cn("min-h-8 rounded-md px-3 text-sm font-semibold capitalize", stage === name ? "bg-white text-blue-700 shadow-sm" : "text-slate-600 hover:text-slate-900 disabled:opacity-40")}
                    >{name}</button>
                  ))}
                </div>
                <span className="text-xs text-slate-500">
                  {selectedDayCount} days · {units.length} shifts · {totalJumpers} jumper selections{newShiftCount ? ` · ${newShiftCount} new shift row${newShiftCount === 1 ? "" : "s"}` : ""}
                </span>
              </div>
            </div>

            <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto bg-slate-50 px-3 py-3 sm:px-5 sm:py-4">
              {error && <Notice kind="error" className="mb-3 text-sm">{error}</Notice>}

              {stage === "configure" && (
                <div className="grid items-start gap-3 xl:grid-cols-[minmax(17.5rem,30%)_minmax(0,1fr)]">
                  <div className="min-w-0 space-y-3">
                    <Section
                      title="Days & shifts"
                      hint="Two shifts are common at HYROX. Missing rows are created only after explicit Apply; existing content is never overwritten."
                    >
                      <div className="divide-y divide-slate-100">
                        {range.map((date) => {
                          const day = dayByDate.get(date);
                          const existing = existingShiftCount(day);
                          const state = scope[date] || { shiftCount: existing, shifts: shiftIndexes(existing) };
                          const selected = state.shifts;
                          return (
                            <div key={date} className="px-3 py-2.5">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                <label className="flex min-h-7 flex-1 items-center gap-2 text-sm font-semibold text-slate-800">
                                  <input type="checkbox" checked={selected.length > 0} onChange={(e) => setDayEnabled(date, e.target.checked)} className="h-4 w-4 shrink-0 accent-blue-600" />
                                  <span className="shrink-0 whitespace-nowrap">{fmtDate(date)}</span>
                                  {day?.published ? <span className="inline-flex shrink-0 items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wide text-emerald-700">published</span> : null}
                                </label>
                                <div className="flex shrink-0 items-center text-xs font-semibold text-slate-600">
                                  <div className="flex overflow-hidden rounded-md border border-slate-300 bg-white" role="group" aria-label={`${fmtDate(date)} shift count`}>
                                    {Array.from({ length: MAX_SHIFT_COUNT }, (_, i) => i + 1).map((count) => (
                                      <button
                                        key={count}
                                        type="button"
                                        disabled={count < existing}
                                        aria-pressed={state.shiftCount === count}
                                        aria-label={`${count} shift${count === 1 ? "" : "s"}`}
                                        title={count < existing ? "Existing Shift 2 content cannot be removed here" : count === 2 ? "Use two shifts (common at HYROX)" : "Use one shift"}
                                        onClick={() => setShiftCount(date, count)}
                                        className={cn(
                                          "min-h-6 whitespace-nowrap px-1.5 text-xs font-bold leading-none disabled:cursor-not-allowed disabled:opacity-40",
                                          count > 1 && "border-l border-slate-300",
                                          state.shiftCount === count ? "bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"
                                        )}
                                      >{count} shift{count === 1 ? "" : "s"}</button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                              <div className="mt-1.5 flex flex-wrap gap-1 pl-6">
                                {shiftIndexes(state.shiftCount).map((shift) => {
                                  const isNew = shift >= existing;
                                  return (
                                    <label key={shift} className={cn("flex min-h-7 items-center gap-1 rounded-md border px-1.5 text-xs font-semibold leading-none", selected.includes(shift) ? "border-blue-200 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-600")}>
                                      <input type="checkbox" checked={selected.includes(shift)} onChange={(e) => setScopeShift(date, shift, e.target.checked)} className="h-3 w-3 shrink-0 accent-blue-600" />
                                      <span className="whitespace-nowrap">Shift {shift + 1}</span>
                                      {isNew && <span className="inline-flex shrink-0 items-center rounded bg-amber-100 px-1 py-0.5 text-[10px] font-bold uppercase leading-none text-amber-800">new</span>}
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 px-3 py-1.5">
                        <p className="text-xs leading-snug text-slate-600">{selectedDayCount} day{selectedDayCount === 1 ? "" : "s"} · {units.length} shift scope{units.length === 1 ? "" : "s"} selected.</p>
                        <button type="button" className="min-h-7 rounded px-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50" onClick={() => photographersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                          Photographers & locks ↓
                        </button>
                      </div>
                    </Section>

                    <Section
                      title="Daily jumper pool"
                      hint={switchScheduleSupported ? "Confirmed jumpers cannot receive generated primary assignments on that day; on two-shift days they are also the only temporary switch-cover people. LS and manually configured cover remain untouched." : "Confirmed jumpers cannot receive generated primary assignments on that day. LS and manually configured cover remain untouched."}
                    >
                      <div className="divide-y divide-slate-100">
                        {range.map((date) => {
                          const selected = jumpers[date] || [];
                          const suggestions = suggestedJumpers(date);
                          const expanded = jumperEditorDate === date;
                          return (
                            <div key={date} className="px-4 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-slate-800">{fmtDate(date)}</p>
                                  <p className="text-xs text-slate-500">{selected.length ? selected.join(", ") : "No confirmed jumpers"}</p>
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  <button type="button" onClick={() => setJumperEditorDate(expanded ? "" : date)} className="flex min-h-8 items-center gap-1 rounded-md border border-slate-200 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                    <Plus size={12} /> {expanded ? "Done" : "Edit"}
                                  </button>
                                  <button type="button" disabled={!selected.length} onClick={() => copyJumpersEverywhere(date)} className="flex min-h-8 items-center gap-1 rounded-md border border-slate-200 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                                    <Copy size={12} /> Copy to all days
                                  </button>
                                </div>
                              </div>
                              {selected.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1">
                                  {selected.map((tag) => (
                                    <button key={tag} type="button" title={`Remove jumper ${tag}`} onClick={() => toggleJumper(date, tag)} className="inline-flex min-h-7 items-center gap-1 rounded bg-blue-600 px-2 text-xs font-bold text-white">
                                      {tag}<X size={11} />
                                    </button>
                                  ))}
                                </div>
                              )}
                              {suggestions.length > 0 && (
                                <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
                                  <span className="font-semibold text-slate-500">Cover suggestions:</span>
                                  {suggestions.map((tag) => (
                                    <button key={tag} type="button" onClick={() => toggleJumper(date, tag)} className="min-h-7 rounded border border-blue-200 bg-blue-50 px-1.5 font-bold text-blue-700 hover:bg-blue-100">+ {tag}</button>
                                  ))}
                                </div>
                              )}
                              {expanded && (
                                <div className="mt-3 grid max-h-44 grid-cols-2 gap-1 overflow-y-auto rounded-lg bg-slate-50 p-2 sm:grid-cols-3" data-scroll-hint={`jumpers-${date}`}>
                                  {rosterTags.map((tag) => {
                                    const on = selected.includes(tag);
                                    return (
                                      <label key={tag} className={cn("flex min-h-8 items-center gap-1.5 rounded px-1.5 text-xs font-semibold", on ? "bg-blue-100 text-blue-800" : "text-slate-600 hover:bg-white")}>
                                        <input type="checkbox" checked={on} onChange={() => toggleJumper(date, tag)} className="h-3.5 w-3.5 accent-blue-600" />
                                        <span className="min-w-0 break-words leading-tight">{tag}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </Section>

                    <Section
                      title="Working Hours & Difficulty"
                      hint="Planning estimates used by the optimizer and workload review. Defaults are editable assumptions, not validated HYROX athlete-timing measurements."
                      action={(
                        <button
                          type="button"
                          disabled={!workloadDirty || saving}
                          onClick={() => void saveWorkloadRef.current()}
                          className="min-h-8 rounded-md border border-blue-200 bg-blue-50 px-2 text-xs font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                          title={workloadDirty ? "Assumptions save automatically — click to save immediately" : workloadSaveState === "queued" ? "Assumptions are in the workspace save queue" : "All assumption changes are saved"}
                        >{workloadDirty ? "Saving…" : workloadSaveState === "queued" ? "Saving…" : "Saved"}</button>
                      )}
                    >
                      <div className="space-y-3 px-4 py-3">
                        <div className="grid grid-cols-2 gap-2">
                          {([
                            ["firstWaveStart", "First wave"],
                            ["lastWaveStart", "Last wave"],
                            ["expectedFinish", "Event finish"],
                            ["handoverTime", "Shift handover"],
                          ] as const).map(([key, label]) => (
                            <label key={key} className="min-w-0 text-xs font-semibold text-slate-600">
                              {label}
                              <input
                                type="time"
                                value={String(workloadTiming[key] || "")}
                                onChange={(e) => updateWorkloadTiming(key, e.target.value)}
                                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                              />
                            </label>
                          ))}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="text-xs font-semibold text-slate-600">
                            Fastest race (min)
                            <input type="number" min={30} max={360} value={workloadTiming.shortestRaceMinutes ?? 60} onChange={(e) => updateWorkloadTiming("shortestRaceMinutes", Number(e.target.value))} className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 outline-none focus:border-blue-500" />
                          </label>
                          <label className="text-xs font-semibold text-slate-600">
                            Slowest race (min)
                            <input type="number" min={30} max={480} value={workloadTiming.longestRaceMinutes ?? 180} onChange={(e) => updateWorkloadTiming("longestRaceMinutes", Number(e.target.value))} className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 outline-none focus:border-blue-500" />
                          </label>
                        </div>
                        <div className={cn("rounded-md px-2.5 py-2 text-xs leading-snug", breaksConfigured ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")}>
                          {breaksConfigured
                            ? "Break rows are configured; net working hours deduct applicable merged break intervals."
                            : "Breaks not configured — net working hours are provisional until actual break rows exist."}
                        </div>
                        <label className="block text-xs font-semibold text-slate-600">
                          Explicit preliminary break allowance per shift (minutes)
                          <input
                            type="number"
                            min={0}
                            max={240}
                            value={workload.preliminaryBreakMinutesPerShift ?? ""}
                            placeholder="No preliminary allowance"
                            onChange={(e) => updateWorkload({ preliminaryBreakMinutesPerShift: e.target.value === "" ? null : Number(e.target.value) })}
                            className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 outline-none focus:border-blue-500"
                          />
                          <span className="mt-1 block font-normal leading-snug text-slate-500">Clearly labelled planning allowance only; actual break rows replace it.</span>
                        </label>
                        <div className="grid gap-2 text-sm leading-snug text-slate-700">
                          {([
                            ["balanceWorkingHours", "Balance net working hours"],
                            ["balanceWeightedWorkload", "Balance weighted workload score"],
                            ["avoidHardStationSequences", "Avoid consecutive difficult stations"],
                          ] as const).map(([key, label]) => (
                            <label key={key} className="flex min-h-8 items-start gap-2">
                              <input type="checkbox" checked={!!options[key]} onChange={(e) => setOptions((cur) => ({ ...cur, [key]: e.target.checked }))} className="mt-1 h-4 w-4 shrink-0 accent-blue-600" />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                        <details className="rounded-lg border border-slate-200 bg-slate-50">
                          <summary className="min-h-10 cursor-pointer px-3 py-2 text-sm font-bold text-slate-800">Advanced station timing & difficulty</summary>
                          <div className="overflow-x-auto border-t border-slate-200 px-2 py-2">
                            <table className="w-full min-w-[820px] text-left text-xs">
                              <thead className="uppercase tracking-wide text-slate-500">
                                <tr><th className="px-2 py-1.5">Station</th><th className="px-2 py-1.5">Difficulty</th><th className="px-2 py-1.5">Coverage start</th><th className="px-2 py-1.5">Coverage end</th><th className="px-2 py-1.5">Progress %</th><th className="px-2 py-1.5">Estimate</th></tr>
                              </thead>
                              <tbody>
                                {stations.map((station, stationIndex) => {
                                  const key = stationKeyForIndex(stationIndex);
                                  if (!key) return null;
                                  const outsidePrimary = isExternalHyroxStation(station);
                                  const override = workload.difficultyOverrides?.[key];
                                  const effective = override === null ? null : override ?? DEFAULT_STATION_DIFFICULTY[key];
                                  const coverage = workload.timing?.stationCoverage?.[key] || {};
                                  const resolved = workloadResolver.assignment(range[0] || event.date, 0, stationIndex, stations[stationIndex]);
                                  return (
                                    <tr key={key} className="border-t border-slate-200">
                                      <th className="px-2 py-1.5 font-bold text-slate-800">
                                        {HYROX_STATION_LABELS[key]}
                                        {outsidePrimary && <span className="ml-1 rounded bg-slate-100 px-1 py-0.5 text-[10px] font-bold uppercase text-slate-600">outside primary rotation</span>}
                                      </th>
                                      <td className="px-2 py-1.5">
                                        <select value={override === null ? "unscored" : override === undefined ? "default" : String(override)} onChange={(e) => setDifficultyOverride(key, e.target.value)} className="h-8 w-28 rounded border border-slate-300 bg-white px-1.5 text-xs text-slate-800" aria-label={`${HYROX_STATION_LABELS[key]} difficulty`}>
                                          <option value="default">Default{DEFAULT_STATION_DIFFICULTY[key] ? ` ${DEFAULT_STATION_DIFFICULTY[key]}` : " unscored"}</option>
                                          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}{n >= 4 ? " hard" : ""}</option>)}
                                          <option value="unscored">Explicitly unscored</option>
                                        </select>
                                        {effective === null && <span className="ml-1 text-[10px] font-bold uppercase text-amber-700">unscored</span>}
                                      </td>
                                      <td className="px-2 py-1.5"><input type="time" value={coverage.start || ""} onChange={(e) => setCoverageWindow(key, "start", e.target.value)} className="h-8 rounded border border-slate-300 bg-white px-1 text-xs text-slate-800" aria-label={`${HYROX_STATION_LABELS[key]} coverage start`} /></td>
                                      <td className="px-2 py-1.5"><input type="time" value={coverage.end || ""} onChange={(e) => setCoverageWindow(key, "end", e.target.value)} className="h-8 rounded border border-slate-300 bg-white px-1 text-xs text-slate-800" aria-label={`${HYROX_STATION_LABELS[key]} coverage end`} /></td>
                                      <td className="px-2 py-1.5 whitespace-nowrap">
                                        {(["startRatio", "endRatio"] as const).map((edge) => {
                                          const ratio = workload.timing?.stationProfiles?.[key]?.[edge];
                                          return (
                                            <input key={edge} type="number" min={0} max={100} value={Math.round(Number(ratio ?? 0) * 100)} onChange={(e) => setProfileRatio(key, edge, Number(e.target.value))} className="mr-1 h-8 w-16 rounded border border-slate-300 bg-white px-1 text-xs text-slate-800" aria-label={`${HYROX_STATION_LABELS[key]} ${edge === "startRatio" ? "arrival start" : "arrival end"} percent`} />
                                          );
                                        })}
                                      </td>
                                      <td className="px-2 py-1.5 whitespace-nowrap text-slate-600">
                                        {resolved.stationWindow ? `${fmtMinuteOfInterval(resolved.stationWindow.start)}–${fmtMinuteOfInterval(resolved.stationWindow.end)}` : "Unknown"}
                                        <span className={cn("ml-1 rounded px-1 py-0.5 text-[10px] font-bold uppercase", resolved.timingSource === "manual" ? "bg-emerald-100 text-emerald-700" : resolved.timingSource === "missing" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-700")}>{resolved.timingSource === "manual" ? "manual" : resolved.timingSource === "missing" ? "missing" : "estimate"}</span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                            <div className="border-t border-slate-200 px-2 py-2">
                              <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">Difficulty workload weights</p>
                              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                                {[1, 2, 3, 4, 5].map((difficulty) => (
                                  <label key={difficulty} className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                    D{difficulty} ×
                                    <input
                                      type="number"
                                      min={0.1}
                                      max={5}
                                      step={0.05}
                                      value={Number(workload.difficultyMultipliers?.[String(difficulty)] ?? DEFAULT_DIFFICULTY_MULTIPLIERS[String(difficulty)])}
                                      onChange={(e) => { if (e.target.value !== "") setDifficultyMultiplier(difficulty, Number(e.target.value)); }}
                                      className="mt-0.5 h-8 w-full rounded border border-slate-300 bg-white px-1 text-xs font-normal text-slate-800"
                                      aria-label={`Difficulty ${difficulty} workload multiplier`}
                                    />
                                  </label>
                                ))}
                              </div>
                              <p className="mt-1 text-[11px] leading-snug text-slate-500">Planning weights only — they are not hours, fatigue measurements or validated scores.</p>
                            </div>
                            <p className="px-2 py-2 text-[11px] leading-snug text-slate-500">Exact coverage entries override the editable progression estimate. Progress percentages are the editable unvalidated athlete-progression planning profile: 0% is race start and 100% is race finish. Blank coverage fields use the disclosed estimate; incomplete inputs are labelled rather than silently invented. Farmers Carry and LS Arch remain outside generated primary rotation even when a manual-work difficulty override is provided.</p>
                          </div>
                        </details>
                        <details className="rounded-lg border border-slate-200 bg-slate-50">
                          <summary className="min-h-10 cursor-pointer px-3 py-2 text-sm font-bold text-slate-800">Day-specific timing overrides</summary>
                          <div className="space-y-2 border-t border-slate-200 px-3 py-3">
                            {range.map((date) => {
                              const override = workload.dayOverrides?.[date] || {};
                              const active = !!workload.dayOverrides?.[date];
                              return (
                                <div key={date} className="rounded-md bg-white p-2 ring-1 ring-slate-200">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-xs font-bold text-slate-800">{fmtDate(date)}{active ? " · override" : " · event defaults"}</p>
                                    {active && <button type="button" onClick={() => clearDayTiming(date)} className="min-h-7 rounded px-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100">Clear</button>}
                                  </div>
                                  <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                    {([
                                      ["firstWaveStart", "First"],
                                      ["lastWaveStart", "Last"],
                                      ["expectedFinish", "Finish"],
                                      ["handoverTime", "Handover"],
                                    ] as const).map(([key, label]) => (
                                      <label key={key} className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                        {label}
                                        <input type="time" value={String(override[key] || "")} onChange={(e) => updateDayTiming(date, key, e.target.value)} className="mt-0.5 h-8 w-full rounded border border-slate-300 bg-white px-1 text-xs font-normal text-slate-800" aria-label={`${fmtDate(date)} ${label} override`} />
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                            <p className="text-[11px] leading-snug text-slate-500">Blank day fields inherit the event timing above. Values are literal event-local civil times; an end before its start intentionally crosses midnight.</p>
                          </div>
                        </details>
                        {workloadDirty && <p className="text-xs font-semibold leading-snug text-amber-700">Assumption changes save automatically and change the optimizer input — regenerate the preview before applying.</p>}
                      </div>
                    </Section>

                    <Section title="Advanced rotation preferences" hint="Advisory goals used after hard constraints are satisfied.">
                      <div className="px-4 py-3">
                        <div className="grid gap-x-4 gap-y-2 text-sm leading-snug text-slate-700 sm:grid-cols-2 xl:grid-cols-1">
                          <div className="flex min-h-8 items-start gap-2 rounded-md bg-emerald-50 px-2 py-1.5 ring-1 ring-emerald-200 sm:col-span-2 xl:col-span-1">
                            <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" />
                            <span><b>Station changes between shifts — Required.</b> A photographer never repeats a primary station across shifts on the same day. This is a hard constraint, not a preference.</span>
                          </div>
                          <div className="rounded-md border border-blue-100 bg-blue-50 px-2 py-2 sm:col-span-2 xl:col-span-1">
                            <label className="block text-xs font-bold uppercase tracking-wide text-blue-900">
                              Transition pattern strategy
                              <select
                                value={patternMode}
                                onChange={(e) => setPatternMode(e.target.value as "auto" | "consistent" | "selected" | "flexible")}
                                className="mt-1 h-9 w-full rounded-md border border-blue-200 bg-white px-2 text-sm font-semibold normal-case tracking-normal text-slate-800 outline-none focus:border-blue-500"
                              >
                                <option value="auto">Automatic best compatible pattern</option>
                                <option value="consistent">Consistent pattern across compatible days</option>
                                <option value="selected">Choose a compatible pattern</option>
                                <option value="flexible">Flexible unrestricted optimization</option>
                              </select>
                            </label>
                            {patternMode === "selected" && (
                              <div className="mt-2">
                                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs font-bold uppercase tracking-wide text-blue-900">
                                  <span>Pattern{patternChoice ? ` · ${patternChoice.key}` : ""}</span>
                                  {selectedPatternId && (
                                    <button type="button" onClick={() => setSelectedPatternId("")} className="min-h-6 rounded px-1 text-[11px] font-bold normal-case tracking-normal text-blue-700 hover:bg-blue-100">Clear</button>
                                  )}
                                </div>
                                <div className="mt-1 max-h-36 space-y-1 overflow-y-auto rounded-md border border-blue-200 bg-white p-1" role="radiogroup" aria-label="Compatible transition pattern">
                                  {(patternChoice?.candidates || []).map(({ pattern, analysis }) => {
                                    const description = `${pattern.groups.map((group) => group.code).join(" + ")} · ${analysis.exchangeGroups} groups · ${analysis.initialJumperUtilization}/${patternChoice?.profile?.jumpers || "?"} initial`;
                                    return (
                                      <label key={pattern.id} className={cn("flex cursor-pointer items-start gap-1.5 rounded px-1.5 py-1 text-xs font-semibold leading-snug", selectedPatternId === pattern.id ? "bg-blue-50 text-blue-900" : "text-slate-700 hover:bg-slate-50")}>
                                        <input
                                          type="radio"
                                          name="hyrox-transition-pattern-choice"
                                          value={pattern.id}
                                          checked={selectedPatternId === pattern.id}
                                          onChange={() => setSelectedPatternId(pattern.id)}
                                          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-blue-600"
                                        />
                                        <span className="min-w-0 break-words">{description}</span>
                                      </label>
                                    );
                                  })}
                                  {!patternChoice?.candidates?.length && <p className="px-1.5 py-1 text-xs font-normal leading-snug text-slate-500">No compatible standard-pattern candidates are available for the current scope.</p>}
                                  {!!patternChoice?.candidates?.length && !selectedPatternId && <p className="px-1.5 py-1 text-[11px] font-normal leading-snug text-slate-500">No pattern selected; flexible optimization will be used and disclosed.</p>}
                                </div>
                              </div>
                            )}
                            <p className="mt-1.5 text-[11px] font-normal leading-snug text-blue-950">
                              {patternChoice
                                ? `Detected standard profile ${patternChoice.key} on ${fmtDate(patternChoice.date)}. Incompatible locks, breaks, availability, qualifications or unequal staffing are disclosed and fall back to flexible optimization.`
                                : "No fully selected two-shift day currently matches the standard 36-profile domain; flexible optimization will be used and disclosed."}
                            </p>
                          </div>
                          {([
                            ["avoidConsecutiveDays", "Avoid consecutive-day repeats"],
                            ["avoidSeparateRepeats", "Avoid separated repeats"],
                            ["balanceWorkload", "Balance assignment counts (legacy)"],
                            ["preferEquipmentFit", "Prefer verified Station fit"],
                            ["preserveExisting", "Prefer unchanged assignments"],
                          ] as const).map(([key, label]) => (
                            <label key={key} className="flex min-h-8 items-start gap-2">
                              <input type="checkbox" checked={options[key]} onChange={(e) => setOptions((cur) => ({ ...cur, [key]: e.target.checked }))} className="mt-1 h-4 w-4 shrink-0 accent-blue-600" />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                        <p className="mt-3 text-xs leading-snug text-slate-500">Soft preferences reduce repetition and imbalance but are not a promise of a mathematically optimal plan.</p>
                      </div>
                    </Section>
                  </div>

                  <div className="min-w-0 space-y-3">
                    <Section
                      title="Primary station coverage"
                      hint="Exact required counts. Use ALL for every selected shift or override individual day/shift cells."
                    >
                      <div className="max-w-full overflow-x-auto px-2 py-2" data-scroll-hint="coverage-matrix">
                        <table className="w-max min-w-full border-separate border-spacing-0 text-left">
                          <thead>
                            <tr className="text-[11px] uppercase tracking-wide text-slate-500">
                              <th className="sticky left-0 z-10 min-w-36 border-b border-r border-slate-200 bg-white px-2 py-1.5">Station</th>
                              <th className="w-14 min-w-14 border-b border-r border-slate-200 bg-blue-50 px-1 py-1.5 text-center font-black text-blue-700">ALL</th>
                              {units.map((unit) => (
                                <th key={rotationUnitKey(unit.date, unit.shift)} className="w-16 min-w-16 border-b border-slate-200 px-1 py-1.5 text-center">
                                  <span className="block whitespace-nowrap">{unit.date.slice(5)}</span>
                                  <span className="block">S{unit.shift + 1}</span>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {shooting.map((stationIndex) => (
                              <tr key={stationIndex}>
                                <th className="sticky left-0 z-10 border-b border-r border-slate-100 bg-white px-2 py-1 text-left text-sm font-semibold leading-tight text-slate-800"><span className="whitespace-nowrap">{stations[stationIndex]}</span></th>
                                <td className="border-b border-r border-slate-100 bg-blue-50/60 px-1 py-1 text-center">
                                  <select
                                    value={Number(stationDefaults[stationIndex] || 0)}
                                    onChange={(e) => setDefaultSlots(stationIndex, Number(e.target.value))}
                                    className="h-7 w-12 rounded-md border border-blue-200 bg-white px-1 text-center text-xs leading-normal text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                    aria-label={`${stations[stationIndex]} photographers in all shifts`}
                                  >
                                    {Array.from({ length: MAX_SLOTS + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
                                  </select>
                                </td>
                                {units.map((unit) => {
                                  const key = rotationCellKey(unit.date, unit.shift, stationIndex);
                                  const overridden = coverageOverrides[key] !== undefined;
                                  return (
                                    <td key={key} className={cn("border-b border-slate-100 px-1 py-1 text-center", overridden && "bg-amber-50")}>
                                      <select
                                        value={effectiveSlots(unit.date, unit.shift, stationIndex)}
                                        onChange={(e) => setUnitSlots(unit.date, unit.shift, stationIndex, Number(e.target.value))}
                                        className={cn("h-7 w-12 rounded-md border bg-white px-1 text-center text-xs leading-normal text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20", overridden ? "border-amber-300" : "border-slate-200")}
                                        aria-label={`${stations[stationIndex]} photographers on ${fmtDate(unit.date)} shift ${unit.shift + 1}`}
                                      >
                                        {Array.from({ length: MAX_SLOTS + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
                                      </select>
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                            <tr>
                              <th className="sticky left-0 z-10 border-r border-slate-100 bg-white px-2 py-1.5 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500"><span className="whitespace-nowrap">Required / eligible</span></th>
                              <td className="border-r border-slate-100 bg-blue-50/60" />
                              {units.map((unit) => {
                                const stat = unitStats.get(rotationUnitKey(unit.date, unit.shift)) || { required: 0, eligiblePool: 0 };
                                const short = stat.required > stat.eligiblePool;
                                return (
                                  <td key={rotationUnitKey(unit.date, unit.shift)} className={cn("whitespace-nowrap px-1 py-1.5 text-center text-[11px] font-bold", short ? "text-red-700" : "text-slate-700")}>
                                    {stat.required}/{stat.eligiblePool}
                                  </td>
                                );
                              })}
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <details className="border-t border-slate-100 px-3 py-2 text-xs text-slate-600">
                        <summary className="cursor-pointer select-none font-bold text-slate-700">Coverage rules</summary>
                        <div className="mt-2 space-y-1.5 leading-snug">
                          <p>Required/eligible compares simultaneous primary demand with eligible photographers after availability and daily jumper exclusions. Counts are exact hard constraints.</p>
                          <p>Preserved outside generation: {externalStations.map((s) => s.station).join(", ") || "external stations"}, LS arrays, cover, breaks, notes and publication flags.</p>
                          <p>{switchScheduleSupported ? "On two-shift days the existing Switch schedule is intentionally regenerated because it belongs to the reviewed transition." : "HYROX Youngstars does not use the adult Switch schedule, so no automatic switch rows are generated."}</p>
                          {switchScheduleSupported && <p>Coverage uses rolling-break minimums at SkiErg/Sled Push/Sled Pull (three-plus-person stations use one fewer active: 3 → 2, 4 → 3); other stations conservatively require all assigned photographers unless their staffing is changed before generation.</p>}
                        </div>
                      </details>
                    </Section>

                    <Section
                      sectionRef={photographersRef}
                      title="Photographer eligibility & availability"
                      hint="Eligibility and explicit constraints only; nothing is inferred. Jumpers are excluded separately by day."
                      action={<span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{Object.values(photos).filter((p) => p.eligible).length}/{event.photographers.length} eligible</span>}
                    >
                      <div className="hidden grid-cols-[28px_minmax(8rem,1fr)_minmax(6.5rem,9rem)_minmax(6.5rem,9rem)] gap-3 border-b border-slate-100 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-500 sm:grid">
                        <span aria-hidden="true"></span><span>Photographer</span><span>Availability</span><span>Qualification</span>
                      </div>
                      <div className="max-h-[52vh] divide-y divide-slate-100 overflow-y-auto" data-scroll-hint="photographer-list">
                        {(event.photographers || []).map((p) => {
                          const tag = tagOf(p);
                          const state = photos[tag];
                          if (!state) return null;
                          const off = Object.keys(state.unavailable).length;
                          const expanded = expandedPhoto === tag;
                          const jumperDays = range.filter((date) => (jumpers[date] || []).includes(tag));
                          return (
                            <div key={tag} className="px-3 sm:px-4">
                              <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 gap-y-2 py-3 sm:grid-cols-[28px_minmax(8rem,1fr)_minmax(6.5rem,9rem)_minmax(6.5rem,9rem)] sm:items-center">
                                <div className="pt-0.5 sm:pt-0"><input type="checkbox" checked={state.eligible} onChange={(e) => updatePhoto(tag, (cur) => ({ ...cur, eligible: e.target.checked }))} className="h-4 w-4 accent-blue-600" aria-label={`${tag} eligible`} /></div>
                                <div className="min-w-0 text-sm leading-snug">
                                  <span className="mr-2 font-bold text-slate-900">{tag}</span>
                                  <span className="break-words text-slate-600">{p.name}</span>
                                  {jumperDays.length > 0 && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-blue-700">jumper {jumperDays.length}d</span>}
                                </div>
                                <div className="col-start-2 sm:col-start-auto">
                                  <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500 sm:hidden">Availability</span>
                                  <button type="button" onClick={() => setExpandedPhoto(expanded ? "" : tag)} className="min-h-8 rounded-md px-2 text-left text-xs font-semibold text-blue-700 hover:bg-blue-50">{off ? `${off} unavailable` : "No restriction"}</button>
                                </div>
                                <div className="col-start-2 sm:col-start-auto">
                                  <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500 sm:hidden">Qualification</span>
                                  <button type="button" onClick={() => setExpandedPhoto(expanded ? "" : tag)} className="min-h-8 rounded-md px-2 text-left text-xs font-semibold text-blue-700 hover:bg-blue-50">{state.restricted ? `${Object.keys(state.allowed).length} station${Object.keys(state.allowed).length === 1 ? "" : "s"}` : "No restriction"}</button>
                                </div>
                                {expanded && (
                                  <div className="col-span-2 rounded-lg bg-slate-50 p-3 sm:col-span-4">
                                    <div className="grid gap-4 lg:grid-cols-2">
                                      <div>
                                        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">Explicitly unavailable in scope units</p>
                                        <div className="flex flex-wrap gap-1.5">
                                          {units.map((unit) => {
                                            const key = rotationUnitKey(unit.date, unit.shift);
                                            const unavailable = !!state.unavailable[key];
                                            return (
                                              <button key={key} type="button" onClick={() => updatePhoto(tag, (cur) => {
                                                const next = { ...cur.unavailable };
                                                if (next[key]) delete next[key];
                                                else next[key] = true;
                                                return { ...cur, unavailable: next };
                                              })} className={cn("min-h-8 rounded-md border px-2 text-xs font-semibold", unavailable ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-600")}>
                                                {fmtDate(unit.date)} · S{unit.shift + 1}
                                              </button>
                                            );
                                          })}
                                          {!units.length && <span className="text-xs text-slate-500">Select a scope first.</span>}
                                        </div>
                                      </div>
                                      <div>
                                        <label className="mb-2 flex min-h-8 items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                                          <input type="checkbox" checked={state.restricted} onChange={(e) => updatePhoto(tag, (cur) => ({ ...cur, restricted: e.target.checked }))} className="h-4 w-4 accent-blue-600" />
                                          Restrict qualified stations
                                        </label>
                                        {state.restricted && (
                                          <div className="flex flex-wrap gap-1.5">
                                            {shooting.map((stationIndex) => {
                                              const on = !!state.allowed[stationIndex];
                                              return (
                                                <button key={stationIndex} type="button" onClick={() => updatePhoto(tag, (cur) => {
                                                  const next = { ...cur.allowed };
                                                  if (next[stationIndex]) delete next[stationIndex];
                                                  else next[stationIndex] = true;
                                                  return { ...cur, allowed: next };
                                                })} className={cn("min-h-8 rounded-md border px-2 text-xs font-semibold", on ? "border-blue-300 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600")}>
                                                  {stations[stationIndex]}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        )}
                                        <p className="mt-2 text-xs leading-snug text-slate-500">No restriction means the existing roster has no explicit station qualification fact; the generator never infers one.</p>
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Scroll within this list to access all {event.photographers.length} photographers. Expanded controls remain inside the scrollable list.</p>
                    </Section>

                    <Section
                      title="Locked assignments"
                      hint="Exact current or pinned generated cells that must remain unchanged. A lock conflicting with a jumper is explained, never removed silently."
                      action={
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{lockCount} locked cell{lockCount === 1 ? "" : "s"}</span>
                          <button type="button" className="min-h-8 rounded px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50" onClick={() => setLocks(Object.fromEntries(lockableCells.map((c) => [rotationCellKey(c.date, c.shift, c.stationIndex), c.photographers])))}>Lock current</button>
                          <button type="button" className="min-h-8 rounded px-2 text-xs font-semibold text-slate-600 hover:bg-slate-50" onClick={() => setLocks({})}>Clear</button>
                        </div>
                      }
                    >
                      <div className="px-4 py-3">
                        {lockableCells.length === 0 && <p className="py-2 text-sm text-slate-500">No non-empty current assignments exist in the selected scope. After generating, cells in the preview can be pinned and the preview regenerated.</p>}
                        <div className="flex flex-wrap gap-2">
                          {lockableCells.map((cell) => {
                            const key = rotationCellKey(cell.date, cell.shift, cell.stationIndex);
                            const locked = !!locks[key];
                            return (
                              <button key={key} type="button" onClick={() => toggleLock(cell.date, cell.shift, cell.stationIndex, cell.photographers)} className={cn("flex min-h-9 max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-left text-xs leading-snug", locked ? "border-slate-700 bg-slate-100 text-slate-800" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50")}>
                                {locked ? <Lock size={12} /> : <LockOpen size={12} />}
                                <span className="font-bold">{cell.station}</span>
                                <span>{fmtDate(cell.date)} S{cell.shift + 1}</span>
                                <span className="min-w-0 flex-1 break-words text-slate-500">{cell.photographers.join(", ")}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </Section>
                  </div>
                </div>
              )}

              {stage === "review" && (
                <div className="space-y-3 pb-2">
                  {!preview && <Notice kind="info" className="text-sm">Generate a preview from the configuration stage first.</Notice>}
                  {preview && (
                    <>
                      {!previewCurrent && <Notice kind="info" className="text-sm">Configuration changed after this preview. Regenerate before applying.</Notice>}
                      {applied && <Notice kind="ok" className="text-sm"><span className="inline-flex items-center gap-1"><CheckCircle2 size={15} /> Rotation and reviewed Switch schedule applied with generation checkpoints. Review the tactic or close this dialog.</span></Notice>}
                      {preview.generation.problems.length > 0 && (() => {
                        const completenessProblems = preview.generation.problems.filter((problem) => problem.code.startsWith("transition-completeness"));
                        const otherProblems = preview.generation.problems.filter((problem) => !problem.code.startsWith("transition-completeness"));
                        const shown = [...completenessProblems, ...otherProblems.slice(0, Math.max(0, 12 - completenessProblems.length))];
                        return (
                          <section className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5">
                            <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-red-800"><AlertTriangle size={15} /> Hard constraints cannot be satisfied — Apply Rotation is disabled</p>
                            <ul className="list-disc space-y-1 pl-5 text-xs leading-snug text-red-800">
                              {shown.map((problem, i) => <li key={`${problem.code}-${i}`}>{problem.message}</li>)}
                            </ul>
                            {preview.generation.problems.length > shown.length && <p className="mt-1.5 text-xs font-semibold text-red-700">+ {preview.generation.problems.length - shown.length} additional constraint problem{preview.generation.problems.length - shown.length === 1 ? "" : "s"}. Use Configure to narrow the selected scope or relax explicit constraints, then regenerate.</p>}
                          </section>
                        );
                      })()}

                      <NeedsAttention summary={preview.generation.summary} />

                      <nav className="rounded-lg border border-slate-200 bg-white p-1" aria-label="Review sections">
                        <div className="grid grid-cols-3 gap-1" role="tablist">
                          {([
                            ["overview", "Overview"],
                            ["daily", "Daily rotations"],
                            ["workload", "Photographer workload"],
                          ] as const).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              role="tab"
                              aria-selected={reviewSection === key}
                              onClick={() => setReviewSection(key)}
                              className={cn(
                                "min-h-9 rounded-md px-2 text-xs font-bold sm:text-sm",
                                reviewSection === key ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                              )}
                            >{label}</button>
                          ))}
                        </div>
                      </nav>

                      {reviewSection === "overview" && (
                        <OverviewReview summary={preview.generation.summary} generationOk={preview.generation.ok} />
                      )}

                      {reviewSection === "daily" && (
                        <DailyRotationsReview
                          summary={preview.generation.summary}
                          groups={groupedPreview}
                          locks={locks}
                          onToggleLock={toggleLock}
                          switchScheduleSupported={switchScheduleSupported}
                        />
                      )}

                      {reviewSection === "workload" && (
                        <section className="space-y-2">
                          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                            <h3 className="text-sm font-bold text-slate-800">Photographer workload</h3>
                            <p className="mt-0.5 text-xs leading-snug text-slate-500">Estimated net working time excludes breaks. Sort columns or expand a photographer for the exact calculation breakdown; incomplete estimates are never presented as precise workload.</p>
                          </div>
                          {preview.generation.summary.workloadIntelligence ? (
                            <HyroxWorkloadTable analysis={preview.generation.summary.workloadIntelligence} compact showSummary={false} />
                          ) : (
                            <Notice kind="info" className="text-sm">Workload intelligence is unavailable for this preview. Regenerate with the current application version.</Notice>
                          )}
                        </section>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-2.5 sm:px-5">
              <p className="max-w-xl text-xs leading-snug text-slate-500">Changes are saved only when you apply.</p>
              <div className="ml-auto flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => setOpen(false)}>{applied ? "Close" : "Cancel"}</Button>
                <Button type="button" variant="outline" size="sm" loading={busy === "preview"} disabled={saving || busy === "apply" || units.length === 0} onClick={generatePreview}>
                  <RefreshCw size={13} /> {preview ? "Regenerate" : "Generate"}<span className="hidden sm:inline"> preview</span>
                </Button>
                <Button type="button" variant="accent" size="sm" loading={busy === "apply"} disabled={!canApply} onClick={applyPreview}>
                  Apply<span className="hidden sm:inline"> rotation</span>
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
