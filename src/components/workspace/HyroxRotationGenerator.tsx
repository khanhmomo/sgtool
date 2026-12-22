"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Lock, LockOpen, Plus, RefreshCw, Wand2, X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { cn, dateRangeYmd, fmtDate } from "@/lib/utils";
import type { EventDTO, HyroxDayPlan, HyroxWorkloadConfig, HyroxWorkloadTimingConfig } from "@/types";
import { hyroxStationsForType, normalizeHyroxStation } from "@/lib/hyrox-stations";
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
  workload: HyroxWorkloadConfig;
  event: EventDTO;
  days: HyroxDayPlan[];
  shooting: number[];
}): RotationConfig {
  const { scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, workload, event, days, shooting } = input;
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
    workload,
  });
}

function PersonChips({ names, changed }: { names: string[]; changed?: boolean }) {
  if (!names.length) return <span className="text-xs text-slate-400">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {names.map((name, i) => (
        <span key={`${name}-${i}`} className={cn(
          "inline-flex min-h-6 items-center rounded px-2 py-0.5 text-xs font-bold leading-tight text-white",
          changed ? "bg-blue-600" : "bg-green-600"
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
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-4 py-3">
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

function FairnessComparison({ summary }: { summary: RotationSummary }) {
  const fairness = summary.fairness;
  if (!fairness) return null;
  const metric = (label: string, current: string, generated: string, better: boolean | null) => (
    <tr key={label} className="border-t border-slate-100">
      <td className="px-3 py-2 text-slate-600">{label}</td>
      <td className="px-3 py-2 text-right text-slate-600">{current}</td>
      <td className={cn("px-3 py-2 text-right font-bold", better === true ? "text-emerald-700" : better === false ? "text-amber-700" : "text-slate-900")}>{generated}</td>
    </tr>
  );
  const minmax = (min: number | null, max: number | null) => min === null || max === null ? "—" : `${formatWorkloadMinutes(min)} – ${formatWorkloadMinutes(max)}`;
  const rel = (min: number | null, max: number | null) => min === null || max === null ? "—" : `${min}–${max}%`;
  const cmp = (cur: number | null, gen: number | null, lowerBetter = true): boolean | null => {
    if (cur === null || gen === null || !fairness.currentReliable) return null;
    if (cur === gen) return null;
    return lowerBetter ? gen < cur : gen > cur;
  };
  const spreadBetter = cmp(fairness.current.netSpreadMinutes, fairness.generated.netSpreadMinutes);
  const consecBetter = cmp(fairness.current.consecutiveDayRepeats, fairness.generated.consecutiveDayRepeats);
  const sameBetter = cmp(fairness.current.sameDayRepeats, fairness.generated.sameDayRepeats);
  const relWidth = (m: typeof fairness.current) => m.minRelativeWorkloadPercent === null || m.maxRelativeWorkloadPercent === null ? null : m.maxRelativeWorkloadPercent - m.minRelativeWorkloadPercent;
  const relBetter = cmp(relWidth(fairness.current), relWidth(fairness.generated));
  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-100 px-4 py-3">
        <h3 className="text-sm font-bold text-slate-800">Event fairness — current tactic vs generated proposal</h3>
        <p className="mt-0.5 text-xs leading-snug text-slate-500">{fairness.note}</p>
      </div>
      <div className="grid gap-4 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full min-w-[380px] text-left text-xs">
            <thead className="bg-slate-50 uppercase tracking-wide text-slate-500">
              <tr><th className="px-3 py-2">Metric</th><th className="px-3 py-2 text-right">Current</th><th className="px-3 py-2 text-right">Generated</th></tr>
            </thead>
            <tbody>
              {metric("Average net working hours", fairness.current.averageNetMinutes === null ? "—" : formatWorkloadMinutes(fairness.current.averageNetMinutes), fairness.generated.averageNetMinutes === null ? "—" : formatWorkloadMinutes(fairness.generated.averageNetMinutes), null)}
              {metric("Working-hour range (min–max)", minmax(fairness.current.minimumNetMinutes, fairness.current.maximumNetMinutes), minmax(fairness.generated.minimumNetMinutes, fairness.generated.maximumNetMinutes), null)}
              {metric("Working-hour spread", fairness.current.netSpreadMinutes === null ? "—" : formatWorkloadMinutes(fairness.current.netSpreadMinutes), fairness.generated.netSpreadMinutes === null ? "—" : formatWorkloadMinutes(fairness.generated.netSpreadMinutes), spreadBetter)}
              {metric("Relative workload range", rel(fairness.current.minRelativeWorkloadPercent, fairness.current.maxRelativeWorkloadPercent), rel(fairness.generated.minRelativeWorkloadPercent, fairness.generated.maxRelativeWorkloadPercent), relBetter)}
              {metric("Consecutive-day repetitions", String(fairness.current.consecutiveDayRepeats), String(fairness.generated.consecutiveDayRepeats), consecBetter)}
              {metric("Same-day repetitions", String(fairness.current.sameDayRepeats), String(fairness.generated.sameDayRepeats), sameBetter)}
            </tbody>
          </table>
          {!fairness.currentReliable && (
            <p className="border-t border-slate-100 px-3 py-2 text-[11px] leading-snug text-amber-800">The current column is incomplete because the existing tactic has unfilled assignments — missing work is not low workload.</p>
          )}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Soft fairness targets (generated proposal)</p>
          <ul className="space-y-1.5">
            {fairness.targets.map((target) => (
              <li key={target.key} className="flex items-start gap-2 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs ring-1 ring-slate-200">
                {target.achieved === true ? <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-600" /> : target.achieved === false ? <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-600" /> : <AlertTriangle size={14} className="mt-0.5 shrink-0 text-slate-400" />}
                <span className="min-w-0"><b className="text-slate-800">{target.label}</b><span className="ml-1.5 text-slate-500">{target.detail}</span>
                  {target.achieved === false && <span className="block text-[11px] leading-snug text-slate-500">Not achieved under the current constraints — this is a disclosed soft target, not a failure or guarantee.</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] leading-snug text-slate-500">Comparable photographers: {fairness.generated.comparableCount}. Estimates are planning values, never measured attendance or photographer ability.</p>
        </div>
      </div>
    </section>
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
    () => configFromState({ scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, workload, event, days, shooting }),
    [scope, photos, stationDefaults, coverageOverrides, jumpers, locks, options, workload, event, days, shooting]
  );
  // The server fingerprint commits to the canonicalized generation input, which
  // already carries the explicit workload assumptions the solver uses. Mirroring
  // it here invalidates the preview immediately when any input — including
  // assumption edits — changes, rather than letting Apply discover the stale
  // basis only after a server round trip. Persistence state is deliberately not
  // part of this: saving assumptions does not alter what the solver consumed.
  const configFingerprint = useMemo(() => canon({ config }), [config]);
  const previewCurrent = !!preview && preview.configFingerprint === configFingerprint;

  const workloadDirty = useMemo(() => canon(normalizeHyroxWorkloadConfig(workload)) !== canon(persistedWorkload), [workload, persistedWorkload]);
  const canApply = !!preview?.generation.ok && previewCurrent && !applied && !saving && !busy;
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
          <div className="flex max-h-[96vh] w-full max-w-7xl flex-col overflow-hidden rounded-t-xl bg-white shadow-xl sm:max-h-[92vh] sm:rounded-lg">
            <div className="border-b border-slate-200 px-3 py-3 sm:px-5">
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
              <div className="mt-3 flex flex-wrap items-center gap-2">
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
                <div className="grid items-start gap-4 xl:grid-cols-[370px_minmax(0,1fr)]">
                  <div className="min-w-0 space-y-4">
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
                            <div key={date} className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                <label className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-sm font-semibold text-slate-800">
                                  <input type="checkbox" checked={selected.length > 0} onChange={(e) => setDayEnabled(date, e.target.checked)} className="h-4 w-4 accent-blue-600" />
                                  <span>{fmtDate(date)}</span>
                                  {day?.published ? <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">published</span> : null}
                                </label>
                                <label className="flex w-full items-center gap-1.5 text-xs font-semibold text-slate-600 sm:w-auto">
                                  Shifts
                                  <select
                                    value={state.shiftCount}
                                    onChange={(e) => setShiftCount(date, Number(e.target.value))}
                                    className="h-8 rounded-md border border-slate-300 bg-white px-2 pr-7 text-sm leading-normal text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                    aria-label={`${fmtDate(date)} shift count`}
                                  >
                                    {Array.from({ length: MAX_SHIFT_COUNT }, (_, i) => i + 1).map((count) => (
                                      <option key={count} value={count} disabled={count < existing}>{count}{count === 2 ? " · common" : ""}</option>
                                    ))}
                                  </select>
                                </label>
                                {existing < 2 && state.shiftCount !== 2 && (
                                  <button type="button" onClick={() => setShiftCount(date, 2)} className="min-h-8 rounded-md bg-blue-50 px-2 text-xs font-bold text-blue-700 hover:bg-blue-100">Use 2 shifts</button>
                                )}
                              </div>
                              <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
                                {shiftIndexes(state.shiftCount).map((shift) => {
                                  const isNew = shift >= existing;
                                  return (
                                    <label key={shift} className={cn("flex min-h-8 items-center gap-1.5 rounded-md border px-2 text-sm font-medium", selected.includes(shift) ? "border-blue-200 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-600")}>
                                      <input type="checkbox" checked={selected.includes(shift)} onChange={(e) => setScopeShift(date, shift, e.target.checked)} className="h-3.5 w-3.5 accent-blue-600" />
                                      Shift {shift + 1}
                                      {isNew && <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-bold uppercase text-amber-800">new</span>}
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-2">
                        <p className="text-xs leading-snug text-slate-600">{selectedDayCount} day{selectedDayCount === 1 ? "" : "s"} · {units.length} shift scope{units.length === 1 ? "" : "s"} selected.</p>
                        <button type="button" className="min-h-8 rounded px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50" onClick={() => photographersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                          Photographers & locks ↓
                        </button>
                      </div>
                    </Section>

                    <Section
                      title="Daily jumper pool"
                      hint="Confirmed jumpers cannot receive generated primary assignments on that day. LS and manually configured cover remain untouched."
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
                                        <span className="truncate">{tag}</span>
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

                  <div className="min-w-0 space-y-4">
                    <Section
                      title="Primary station coverage"
                      hint="Use the first column to apply one count to every selected shift, or override individual day/shift cells. Counts are exact hard constraints."
                    >
                      <div className="overflow-x-auto px-2 py-3" data-scroll-hint="coverage-matrix">
                        <table className="w-full min-w-[620px] border-separate border-spacing-0 text-left">
                          <thead>
                            <tr className="text-xs uppercase tracking-wide text-slate-500">
                              <th className="sticky left-0 z-10 min-w-32 border-b border-slate-200 bg-white px-2 py-2">Station</th>
                              <th className="min-w-16 border-b border-slate-200 bg-blue-50 px-1 py-2 text-center font-bold text-blue-700">All</th>
                              {units.map((unit) => (
                                <th key={rotationUnitKey(unit.date, unit.shift)} className="min-w-14 border-b border-slate-200 px-1 py-2 text-center">
                                  <span className="block whitespace-nowrap">{unit.date.slice(5)}</span>
                                  <span className="block">S{unit.shift + 1}</span>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {shooting.map((stationIndex) => (
                              <tr key={stationIndex}>
                                <th className="sticky left-0 z-10 border-b border-slate-100 bg-white px-2 py-1.5 text-left text-sm font-semibold leading-snug text-slate-800">{stations[stationIndex]}</th>
                                <td className="border-b border-slate-100 bg-blue-50/60 px-1 py-1.5 text-center">
                                  <select
                                    value={Number(stationDefaults[stationIndex] || 0)}
                                    onChange={(e) => setDefaultSlots(stationIndex, Number(e.target.value))}
                                    className="h-8 w-14 rounded-md border border-blue-200 bg-white px-1 text-sm leading-normal text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                    aria-label={`${stations[stationIndex]} photographers in all shifts`}
                                  >
                                    {Array.from({ length: MAX_SLOTS + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
                                  </select>
                                </td>
                                {units.map((unit) => {
                                  const key = rotationCellKey(unit.date, unit.shift, stationIndex);
                                  const overridden = coverageOverrides[key] !== undefined;
                                  return (
                                    <td key={key} className={cn("border-b border-slate-100 px-1 py-1.5 text-center", overridden && "bg-amber-50")}>
                                      <select
                                        value={effectiveSlots(unit.date, unit.shift, stationIndex)}
                                        onChange={(e) => setUnitSlots(unit.date, unit.shift, stationIndex, Number(e.target.value))}
                                        className={cn("h-8 w-12 rounded-md border bg-white px-1 text-sm leading-normal text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20", overridden ? "border-amber-300" : "border-slate-200")}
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
                              <th className="sticky left-0 z-10 bg-white px-2 py-2 text-left text-xs font-bold uppercase tracking-wide text-slate-500">Required / eligible</th>
                              <td className="bg-blue-50/60" />
                              {units.map((unit) => {
                                const stat = unitStats.get(rotationUnitKey(unit.date, unit.shift)) || { required: 0, eligiblePool: 0 };
                                const short = stat.required > stat.eligiblePool;
                                return (
                                  <td key={rotationUnitKey(unit.date, unit.shift)} className={cn("px-1 py-2 text-center text-xs font-bold", short ? "text-red-700" : "text-slate-700")}>
                                    {stat.required}/{stat.eligiblePool}
                                  </td>
                                );
                              })}
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      <p className="border-t border-slate-100 px-4 py-2 text-xs leading-snug text-slate-600">
                        Required/eligible compares simultaneous primary demand with eligible photographers after availability and daily jumper exclusions. Preserved outside generation: {externalStations.map((s) => s.station).join(", ") || "external stations"}, LS arrays, cover, breaks, switch groups, notes and publication flags.
                      </p>
                    </Section>

                    <Section
                      sectionRef={photographersRef}
                      title="Photographer eligibility & availability"
                      hint="Eligibility and explicit constraints only; nothing is inferred. Jumpers are excluded separately by day."
                      action={<span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{Object.values(photos).filter((p) => p.eligible).length}/{event.photographers.length} eligible</span>}
                    >
                      <div className="hidden grid-cols-[28px_minmax(0,1fr)_150px_150px] gap-3 border-b border-slate-100 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-500 sm:grid">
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
                              <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 gap-y-2 py-3 sm:grid-cols-[28px_minmax(0,1fr)_150px_150px] sm:items-center">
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
                                <span className="truncate text-slate-500">{cell.photographers.join(", ")}</span>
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
                <div className="space-y-4">
                  {!preview && <Notice kind="info" className="text-sm">Generate a preview from the configuration stage first.</Notice>}
                  {preview && (
                    <>
                      {!previewCurrent && <Notice kind="info" className="text-sm">Configuration changed after this preview. Regenerate before applying.</Notice>}
                      {applied && <Notice kind="ok" className="text-sm"><span className="inline-flex items-center gap-1"><CheckCircle2 size={15} /> Rotation applied with generation checkpoints. Review the tactic or close this dialog.</span></Notice>}
                      {preview.generation.problems.length > 0 && (
                        <section className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
                          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-red-800"><AlertTriangle size={15} /> Hard constraints cannot be satisfied</p>
                          <ul className="list-disc space-y-1 pl-5 text-sm leading-snug text-red-700">
                            {preview.generation.problems.slice(0, 12).map((p, i) => <li key={`${p.code}-${i}`}>{p.message}</li>)}
                          </ul>
                          {preview.generation.problems.length > 12 && <p className="mt-2 text-xs font-semibold text-red-700">+ {preview.generation.problems.length - 12} more constraint problems</p>}
                        </section>
                      )}

                      {preview.generation.ok && (
                        <>
                          {(preview.generation.summary.createdShifts.length > 0 || preview.generation.summary.jumperChanges.length > 0) && (
                            <section className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-snug text-amber-900">
                              {preview.generation.summary.createdShifts.length > 0 && (
                                <p><b>Shift rows created on Apply:</b> {preview.generation.summary.createdShifts.map((s) => `${fmtDate(s.date)} S${s.shift + 1}`).join(", ")}. They use the blank HYROX station template and do not overwrite existing rows.</p>
                              )}
                              {preview.generation.summary.jumperChanges.length > 0 && (
                                <p className="mt-1"><b>Jumper pool updates:</b> {preview.generation.summary.jumperChanges.map((j) => `${fmtDate(j.date)} (${j.after.join(", ") || "none"})`).join(", ")}.</p>
                              )}
                            </section>
                          )}

                          <section className="rounded-lg border border-slate-200 bg-white">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                              <div>
                                <h3 className="text-sm font-bold text-slate-800">Generated rotation preview</h3>
                                <p className="text-xs text-slate-500">Blue cells are changed. Pin exact generated cells before regenerating.</p>
                              </div>
                              <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">{preview.generation.summary.changedCells} changed cells</span>
                            </div>
                            <div className="space-y-4 px-4 py-4">
                              {groupedPreview.map((unit) => {
                                const unitSummary = preview.generation.summary.units.find((u) => u.date === unit.date && u.shift === unit.shift);
                                return (
                                  <div key={`${unit.date}-${unit.shift}`} className="overflow-hidden rounded-lg border border-slate-200">
                                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2">
                                      <div className="text-sm font-bold text-slate-800">
                                        {fmtDate(unit.date)} · Shift {unit.shift + 1}
                                        {unitSummary?.created && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">new row</span>}
                                      </div>
                                      {unitSummary && <span className="text-xs font-semibold text-slate-600">{unitSummary.targetSlots} required / {unitSummary.eligiblePool} eligible{unitSummary.jumpers.length ? ` · jumpers ${unitSummary.jumpers.join(", ")}` : ""}</span>}
                                    </div>
                                    <div className="md:hidden">
                                      {unit.cells.map((cell) => {
                                        const key = rotationCellKey(cell.date, cell.shift, cell.stationIndex);
                                        const locked = !!locks[key];
                                        return (
                                          <article key={key} className={cn("border-t border-slate-100 px-3 py-3", cell.changed && "bg-blue-50/70")}>
                                            <div className="flex items-start justify-between gap-3">
                                              <h4 className="text-sm font-semibold leading-snug text-slate-800">{cell.station}<span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-600">{cell.targetSlots} slot{cell.targetSlots === 1 ? "" : "s"}</span></h4>
                                              <button type="button" title={locked ? "Unlock this exact cell" : "Pin this exact generated cell and regenerate"} onClick={() => toggleLock(cell.date, cell.shift, cell.stationIndex, cell.after)} className={cn("min-h-8 min-w-8 rounded p-1.5", locked ? "text-slate-800" : "text-slate-500 hover:bg-slate-100")}>
                                                {locked ? <Lock size={14} /> : <LockOpen size={14} />}
                                              </button>
                                            </div>
                                            <dl className="mt-2 grid grid-cols-[76px_minmax(0,1fr)] gap-x-2 gap-y-2 text-xs">
                                              <dt className="py-1 font-semibold uppercase tracking-wide text-slate-500">Current</dt>
                                              <dd><PersonChips names={cell.before} /></dd>
                                              <dt className="py-1 font-semibold uppercase tracking-wide text-slate-500">Generated</dt>
                                              <dd><PersonChips names={cell.after} changed={cell.changed} /></dd>
                                            </dl>
                                          </article>
                                        );
                                      })}
                                    </div>
                                    <div className="hidden overflow-x-auto md:block">
                                      <table className="w-full min-w-[680px] text-left text-sm">
                                        <thead className="text-xs uppercase tracking-wide text-slate-500">
                                          <tr><th className="px-3 py-2">Station</th><th className="py-2">Current</th><th className="py-2">Generated</th><th className="w-16 py-2">Lock</th></tr>
                                        </thead>
                                        <tbody>
                                          {unit.cells.map((cell) => {
                                            const key = rotationCellKey(cell.date, cell.shift, cell.stationIndex);
                                            const locked = !!locks[key];
                                            return (
                                              <tr key={key} className={cn("border-t border-slate-100", cell.changed && "bg-blue-50/70")}>
                                                <td className="px-3 py-2.5 font-semibold leading-snug text-slate-800">{cell.station}<span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-600">{cell.targetSlots}</span></td>
                                                <td className="py-2.5 pr-3"><PersonChips names={cell.before} /></td>
                                                <td className="py-2.5 pr-3"><PersonChips names={cell.after} changed={cell.changed} /></td>
                                                <td className="py-2.5 pr-3">
                                                  <button type="button" title={locked ? "Unlock this exact cell" : "Pin this exact generated cell and regenerate"} onClick={() => toggleLock(cell.date, cell.shift, cell.stationIndex, cell.after)} className={cn("min-h-8 min-w-8 rounded p-1.5", locked ? "text-slate-800" : "text-slate-500 hover:bg-slate-100")}>
                                                    {locked ? <Lock size={14} /> : <LockOpen size={14} />}
                                                  </button>
                                                </td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </section>

                          <FairnessComparison summary={preview.generation.summary} />

                          <section className="rounded-lg border border-slate-200 bg-white">
                            <div className="border-b border-slate-100 px-4 py-3">
                              <h3 className="text-sm font-bold text-slate-800">Publication impact, constraints & workload intelligence</h3>
                            </div>
                            <div className="px-4 py-3">
                              {preview.generation.summary.affectedPublishedDays.length > 0 && (
                                <Notice kind="error" className="mb-3 text-sm">
                                  Applying changes {preview.generation.summary.affectedPublishedDays.map(fmtDate).join(", ")} which is already published. Photographer-visible content may change immediately. Publication flags remain unchanged and nothing is automatically published.
                                </Notice>
                              )}
                              <div className="grid gap-4">
                                <div className="space-y-2 text-sm leading-relaxed text-slate-700">
                                  <p><b>{preview.generation.summary.filledSlots}/{preview.generation.summary.targetSlots}</b> target slots filled · <b>{preview.generation.summary.changedCells}</b> changed cells · <b>{preview.generation.summary.lockedCells}</b> locked cells preserved</p>
                                  <p className="flex items-start gap-1.5 rounded-md bg-emerald-50 px-2 py-1.5 text-emerald-900 ring-1 ring-emerald-200">
                                    <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" />
                                    <span><b>Mandatory station rotation satisfied:</b> zero same-day primary station repetitions across every shift of each generated day, including locked and out-of-scope assignments.</span>
                                  </p>
                                  <p>Soft repeats: consecutive-day {preview.generation.summary.soft.consecutiveDayStationRepeats} · separated {preview.generation.summary.soft.separateDayStationRepeats}</p>
                                  <p>Station fit of generated slots: green {preview.generation.summary.soft.equipmentGreen} · yellow {preview.generation.summary.soft.equipmentYellow} · red {preview.generation.summary.soft.equipmentRed} · unknown {preview.generation.summary.soft.equipmentUnknown}</p>
                                  {preview.generation.summary.optimization && (
                                    <p className="rounded-md bg-blue-50 px-2 py-1.5 text-xs leading-snug text-blue-800">
                                      {preview.generation.summary.optimization.note}
                                      {preview.generation.summary.optimization.beforeNetSpreadMinutes !== null && preview.generation.summary.optimization.afterNetSpreadMinutes !== null && (
                                        <> Net-time spread {preview.generation.summary.optimization.beforeNetSpreadMinutes}m → {preview.generation.summary.optimization.afterNetSpreadMinutes}m.</>
                                      )}
                                      {" "}{preview.generation.summary.optimization.evaluations} bounded evaluations · {preview.generation.summary.optimization.acceptedChanges} accepted changes.
                                    </p>
                                  )}
                                  <details className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs">
                                    <summary className="cursor-pointer font-bold text-slate-700">Assignment counts (legacy comparison)</summary>
                                    <div className="mt-2 max-h-40 overflow-y-auto">
                                      {preview.generation.summary.workload.map((row) => (
                                        <p key={row.tag} className="flex justify-between gap-3 border-t border-slate-200 py-1 first:border-t-0"><b>{row.tag}</b><span>{row.primary} primary · {row.generated} generated · {row.support} support</span></p>
                                      ))}
                                    </div>
                                  </details>
                                  <p className="text-xs leading-snug text-slate-500">Hard constraints are enforced exactly, so generated valid previews have no unfilled target positions. If constraints are impossible, the conflict list explains the cause instead of forcing a partial plan.</p>
                                </div>
                                <div className="min-w-0">
                                  {preview.generation.summary.workloadIntelligence ? (
                                    <HyroxWorkloadTable analysis={preview.generation.summary.workloadIntelligence} compact />
                                  ) : (
                                    <Notice kind="info" className="text-sm">Workload intelligence is unavailable for this preview. Regenerate with the current application version.</Notice>
                                  )}
                                </div>
                              </div>
                            </div>
                          </section>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-3 sm:px-5">
              <p className="hidden max-w-xl text-xs leading-snug text-slate-500 md:block">Apply uses server validation, strict scope versions and generation checkpoints. Stale previews are rejected.</p>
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
