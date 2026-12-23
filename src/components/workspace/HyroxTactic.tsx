"use client";

import { useEffect, useRef, useState } from "react";
import { AlarmClock, AlertTriangle, Aperture, BookOpen, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Eye, EyeOff, History, Plus, SeparatorHorizontal, Trash2, Users, X } from "lucide-react";
import { Button, Card, CardHeader, Input, Select, Textarea } from "@/components/ui";
import { cn, fmtDate, uid, dateRangeYmd } from "@/lib/utils";
import { BREAK_TPL_CATEGORY, breakTemplateSummary, normBreakTables, parseBreakTemplate } from "@/lib/hyrox-breaks";
import { isExternalHyroxStation as isExternal } from "@/lib/hyrox-analysis";
import { normalizeJumperPool } from "@/lib/hyrox-jumpers";
import { alignedBatchMembers, autoPopulateHyroxSwitchStationLabels, hyroxPrimaryStationPeople, hyroxSwitchScheduleWarnings, stripHyroxSwitchSchedulingMetadata, switchJumperEndpointLabel, switchPositionMembers } from "@/lib/hyrox-switch";
import {
  blankHyroxStation as blankStation,
  defaultHyroxTactic as defaultTactic,
  HYROX_STATIONS,
  hyroxStationIndex as stationIdx,
  hyroxStationLabel as stationLabel,
  hyroxStationsForType as stationsFor,
  isYoungstarsEventType as isYoungstars,
  normalizeHyroxBreaks as normBreaks,
  normalizeHyroxStation as normStation,
  normalizeHyroxTactic as normTactic,
} from "@/lib/hyrox-stations";
import {
  equipList,
  type Fit,
  fitHint,
  fitLens,
  hasFlash,
  lensLabel,
  lensRanges,
  stationFit,
} from "@/lib/hyrox-station-fit";
import Markdown from "@/components/Markdown";
import TacticIssues from "./TacticIssues";
import HyroxRotationGenerator from "./HyroxRotationGenerator";
import HyroxJumperPool from "./HyroxJumperPool";
import type { TacticIssue } from "@/lib/tactic-issues";
import type { HyroxBreakRange, HyroxBreakRow, HyroxDayPlan, HyroxStationPlan, HyroxSwitchGroup, HyroxTactic, Photographer, TemplateDTO } from "@/types";
import type { TabProps } from "./EventWorkspace";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  canonScopeContent,
  mergeVersionedScopes,
  withTacticScopeMeta,
} from "@/lib/tactic-meta";

export { HYROX_STATIONS, YOUNGSTARS_STATIONS } from "@/lib/hyrox-stations";

/** Station reference image — local photos in /public (station1-8, finish, herowall) */
const stationImg = (name: string) => {
  const n = normStation(name);
  const i = stationIdx(n);
  if (i >= 0 && i < 8) return `/station${i + 1}.jpeg`;
  if (/finish/i.test(n)) return "/finish.jpeg";
  if (/hero\s*wall/i.test(n)) return "/herowall.jpeg";
  if (/ls\s*arch/i.test(n)) return "/arch.jpeg";
  return `https://picsum.photos/seed/${encodeURIComponent(n)}/192/128`;
};

/** Row background per station (public view) — plain white for a clean read */
const STATION_PASTEL: Record<string, string> = Object.fromEntries(
  HYROX_STATIONS.map((s) => [s, "bg-white"])
);

/** Stations shown in the Station-fit table (SkiErg…Hero Wall, minus Farmers Carry/LS Arch) */
const FIT_STATIONS = HYROX_STATIONS.slice(0, 10).filter((s) => !/farmers/i.test(s));

/** Compact header labels for the Station-fit matrix */
const FIT_SHORT: Record<string, string> = {
  "SkiErg": "Ski",
  "Sled Push": "Push",
  "Sled Pull": "Pull",
  "Sandbag Lunges": "Sandbag",
  "Wall Ball": "Wall",
  "Hero Wall": "Hero",
};

const FIT_CELL: Record<Fit, string> = {
  green: "bg-emerald-500",
  yellow: "bg-amber-400",
  red: "bg-red-500",
  na: "bg-slate-200",
};

/** Station-fit matrix — photographers × stations, colored by lens/aperture fit.
    Used in the editor card and on the standalone /station-fit page. */
export function StationFitTable({ photographers, withEquipment, fillCells }: { photographers: Photographer[]; withEquipment?: boolean; fillCells?: boolean }) {
  const [viewP, setViewP] = useState<Photographer | null>(null);
  return (
    <>
      <table className="w-full border-collapse text-left text-[11px]">
        <thead>
          <tr className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <th className="border border-slate-200 px-1.5 py-1">Photographer</th>
            {FIT_STATIONS.map((st) => (
              <th key={st} className={cn("border border-slate-200 px-1.5 py-1 whitespace-nowrap", fillCells && "w-24")}>
                {fillCells ? normStation(st) : FIT_SHORT[st] || normStation(st)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {photographers.map((p) => {
            const lenses = lensRanges(p.lenses);
            const flash = hasFlash(p);
            // No lens carries a confirmed f/2.8-or-faster aperture — ratings are tentative
            const apUncertain = lenses.length > 0 && !lenses.some((l) => l.apKnown && l.fast);
            return (
              <tr key={p.id}>
                <td className="border border-slate-200 px-1.5 py-1 whitespace-nowrap font-bold text-slate-900">
                  <span className="inline-flex items-center gap-1">
                    {(p.acronymAuto ? "" : p.acronym) || p.name}
                    {withEquipment && (
                      <button
                        type="button"
                        onClick={() => setViewP(p)}
                        title="View equipment"
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-blue-600"
                      >
                        <Aperture size={13} />
                      </button>
                    )}
                  </span>
                </td>
                {FIT_STATIONS.map((st) => {
                  const fit: Fit = lenses.length === 0 ? "na" : stationFit(st, lenses, flash);
                  const fitLensUsed = fit !== "red" && fit !== "na" ? fitLens(st, lenses) : null;
                  const tip = `${p.acronym || p.name} · ${st} (${fitHint(st)}): ${fitLensUsed ? lensLabel(fitLensUsed) : fit === "red" || fit === "na" ? "no lens" : lenses.length ? p.lenses : "no lens data"}${/finish|hero\s*wall/i.test(st) ? ` · flash: ${flash ? "yes" : "no"}` : ""}${apUncertain ? " — aperture unknown, f/2.8 not confirmed" : ""}`;
                  return (
                    <td
                      key={st}
                      className={cn("border border-slate-200 px-1.5 py-1 text-center", fillCells && `h-7 w-24 ${FIT_CELL[fit]}`)}
                      title={tip}
                    >
                      {fillCells ? (
                        apUncertain && fit !== "na" && fit !== "red" && (
                          <span className="text-[10px] font-black leading-none text-white/90" title="Aperture unknown — f/2.8 not confirmed">!</span>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-0.5">
                          <span
                            className={cn("inline-block h-3 w-3 rounded-sm", FIT_CELL[fit])}
                            title={tip}
                          />
                          {apUncertain && fit !== "na" && fit !== "red" && (
                            <span className="text-[10px] font-black leading-none text-amber-500" title="Aperture unknown — f/2.8 not confirmed">!</span>
                          )}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {viewP && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setViewP(null)}>
          <div
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between">
              <div>
                <p className="text-sm font-bold text-slate-900">{viewP.name || viewP.acronym}</p>
                <p className="text-xs text-slate-500">{[(viewP.acronymAuto ? "" : viewP.acronym), viewP.role].filter(Boolean).join(" · ")}</p>
              </div>
              <button type="button" onClick={() => setViewP(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100">
                <X size={16} />
              </button>
            </div>
            <dl className="space-y-2.5 text-xs">
              {[
                ["Cameras", viewP.cameras],
                ["Lenses", viewP.lenses],
                ["Flashes", viewP.flashes],
                ["Remote camera", viewP.remoteCamera],
              ].map(([label, val]) => (
                <div key={label as string}>
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
                  <dd className="mt-0.5 flex flex-wrap gap-1">
                    {equipList(val as string).length ? (
                      equipList(val as string).map((item, i) => (
                        <span key={i} className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">{item}</span>
                      ))
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </>
  );
}

/** Break-schedule matrix stations — the first 3 race stations (SkiErg, Sled Push,
    Sled Pull). They self-manage breaks (no jumper cover), so their breaks live in
    the break-schedule matrix below the tactic, not in the per-station cells.
    Other stations' breaks are edited in-tactic (st.breaks) and covered by jumpers. */
const BREAK_STATIONS = HYROX_STATIONS.slice(0, 3);
const isMatrixStation = (s: string) => BREAK_STATIONS.includes(normStation(s));

type BreakRange = HyroxBreakRange;

/** Chip list + drop target used in Photographers / Cover cells */
function NameCell({
  values,
  onDropName,
  onRemove,
  chipClass,
  droppable = true,
  onDragChip,
  tap,
}: {
  values: string[];
  onDropName: (name: string) => void;
  onRemove: (name: string) => void;
  chipClass: (v: string) => string;
  droppable?: boolean;
  /** Called when a chip inside this cell starts being dragged (move, not copy) */
  onDragChip?: (name: string) => void;
  /** Tap-to-assign plumbing — pick chips up / drop into this cell (touch UIs) */
  tap?: {
    src: { si: number; sti: number; key: "photographers" | "cover" | "ls" };
    picked: { name: string; src: { si: number; sti: number; key: "photographers" | "cover" | "ls" } | null } | null;
    pick: (name: string, src: { si: number; sti: number; key: "photographers" | "cover" | "ls" } | null) => void;
    drop: () => void;
    /** This cell is the selected target — pool taps land here */
    selected?: boolean;
  };
}) {
  const [over, setOver] = useState(false);
  const isPickedChip = (v: string) =>
    !!tap?.picked && tap.picked.name === v &&
    tap.picked.src?.si === tap.src.si && tap.picked.src?.sti === tap.src.sti && tap.picked.src?.key === tap.src.key;
  return (
    <div
      onDragOver={droppable ? (e) => {
        e.preventDefault();
        setOver(true);
      } : undefined}
      onDragLeave={droppable ? () => setOver(false) : undefined}
      onDrop={droppable ? (e) => {
        e.preventDefault();
        setOver(false);
        const name = e.dataTransfer.getData("text/plain").trim();
        if (name) onDropName(name);
      } : undefined}
      onClick={droppable && tap ? tap.drop : undefined}
      className={cn(
        "flex h-full min-h-7 w-full flex-wrap items-center gap-1 rounded px-1 py-0.5",
        over && "bg-blue-50 ring-1 ring-blue-300",
        droppable && tap?.picked && "ring-1 ring-blue-200 cursor-pointer",
        droppable && tap?.selected && "ring-2 ring-blue-500 cursor-pointer bg-blue-50/60"
      )}
    >
      {values.map((v, i) => (
        <span
          key={`${v}-${i}`}
          draggable={!!onDragChip}
          onDragStart={onDragChip ? (e) => {
            e.stopPropagation();
            e.dataTransfer.setData("text/plain", v);
            e.dataTransfer.effectAllowed = "move";
            onDragChip(v);
          } : undefined}
          onClick={tap ? (e) => { e.stopPropagation(); tap.pick(v, tap.src); } : undefined}
          className={cn("group inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[11px] font-bold text-white", chipClass(v), (onDragChip || tap) && "cursor-grab active:cursor-grabbing", isPickedChip(v) && "ring-2 ring-white/80")}
        >
          {v}
          <button
            onClick={(e) => { e.stopPropagation(); onRemove(v); }}
            className="inline px-0.5 text-white/70 hover:text-white sm:hidden sm:group-hover:inline"
            title="Remove"
          >
            ×
          </button>
        </span>
      ))}
      {values.length === 0 && droppable && (
        <span className="text-[11px] text-slate-300">
          {tap?.selected ? "selected — tap names in Team" : tap?.picked ? "tap to assign" : "drop here"}
        </span>
      )}
    </div>
  );
}

/** Add/Edit button that opens a briefing-style note editor with Bookshelf import */
function NoteEditor({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [templates, setTemplates] = useState<TemplateDTO[] | null>(null);

  useEffect(() => {
    if (!importOpen || templates !== null) return;
    fetch("/api/templates")
      .then((r) => r.json())
      .then((d) => setTemplates(d.templates || []))
      .catch(() => setTemplates([]));
  }, [importOpen, templates]);

  return (
    <>
      <button
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        className={cn(
          "mt-0.5 block rounded px-1.5 py-0.5 text-[10px] font-medium",
          value.trim() ? "bg-blue-50 text-blue-600 hover:bg-blue-100" : "text-slate-400 hover:bg-slate-100 hover:text-slate-600"
        )}
      >
        {value.trim() ? `Edit ${label}` : `+ Add ${label}`}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setOpen(false)}>
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <p className="text-sm font-bold text-slate-700">{label}</p>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setImportOpen((v) => !v)}>
                  <BookOpen size={13} /> Import from Bookshelf
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  <X size={15} />
                </Button>
              </div>
            </div>
            {importOpen && (
              <div className="max-h-56 overflow-y-auto border-b border-slate-100 px-4 py-3">
                {templates === null ? (
                  <p className="text-xs text-slate-400">Loading templates…</p>
                ) : templates.length === 0 ? (
                  <p className="text-xs text-slate-400">No templates yet — create some in your Bookshelf first.</p>
                ) : (
                  <div className="grid gap-1.5">
                    {templates.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => { onChange(t.body); setImportOpen(false); }}
                        className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-left text-sm hover:border-blue-300 hover:bg-blue-50/50"
                      >
                        <Download size={13} className="shrink-0 text-slate-400" />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-slate-800">{t.title}</span>
                          <span className="block truncate text-xs text-slate-400">
                            {t.body.replace(/[#*\-[\]]/g, "").trim().slice(0, 80)}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="flex-1 overflow-auto p-4">
              <Textarea
                rows={12}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={"# Note\n\n- Details…"}
                className="font-mono text-xs"
                autoFocus
              />
              <p className="mt-1.5 text-xs text-slate-400">
                Supports # headings, - bullets, **bold**, [links](url).
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const fmtT = (t: string) => {
  const m = t.match(/^(\d{2}):(\d{2})$/);
  if (!m) return t;
  const h = +m[1];
  return `${h % 12 || 12}:${m[2]} ${h >= 12 ? "PM" : "AM"}`;
};

/** Read-only tactic view for the photographer site */
/** A break row that carries real content — skip fully-empty placeholder rows */
const nonEmptyBreak = (b: HyroxBreakRow) => !!(b.cover || b.start || b.end);

/** Burpees is only shown when it carries real content (crew or note) */
const showStation = (st: HyroxStationPlan) =>
  !/burpee/i.test(st.station) ||
  st.photographers.length > 0 || (st.ls || []).length > 0 || st.cover.length > 0 || !!st.note?.trim();

export function HyroxPublicView({ hyrox, team, callTime, dayNote }: { hyrox: HyroxTactic; team?: string[]; callTime?: string; dayNote?: string }) {
  const shifts = (hyrox.shifts || []).map((sh) => {
    const seen = new Set<string>();
    return sh
      .map((st) => ({ ...st, station: normStation(st.station) }))
      .filter((st) => !seen.has(st.station) && seen.add(st.station));
  });
  const groups = hyrox.switchGroups || [];
  const breaks = normBreakTables(hyrox.breaks);
  // Per-shift station filter — key = shift index, value = station name ("ALL" = no filter)
  const [stationFilter, setStationFilter] = useState<Record<number, string>>({});
  // Mobile shift scroller — which shift card is currently snapped into view
  const shiftScrollRef = useRef<HTMLDivElement>(null);
  const [activeShift, setActiveShift] = useState(0);
  // Print (Save PDF): reset station filters so the printout contains the
  // complete tactic, not just the visible slice. (Notes are always shown.)
  useEffect(() => {
    const open = () => setStationFilter({});
    window.addEventListener("beforeprint", open);
    return () => window.removeEventListener("beforeprint", open);
  });
  const onShiftScroll = () => {
    const el = shiftScrollRef.current;
    if (!el || !el.firstElementChild) return;
    const w = (el.firstElementChild as HTMLElement).offsetWidth + 12; // card + gap
    if (w > 12) setActiveShift(Math.round(el.scrollLeft / w));
  };
  // Break tables are indexed by shift — only show those whose shift still exists
  const breakHas = (si: number) =>
    si < shifts.length && Object.values(breaks[si]?.rows || {}).some((list) => list.some(nonEmptyBreak));
  // Station's breaks live in the break-schedule matrix below — the station
  // table points there instead of listing times (avoids double display).
  const matrixCovered = (si: number, station: string) =>
    (breaks[si]?.rows?.[normStation(station)] || []).some(nonEmptyBreak);
  const maxP = Math.max(0, ...groups.map((g) => g.photographers.length));
  const teamSet = new Set(team || []);
  const chip = (v: string, cls: string) =>
    teamSet.has(v) ? `text-white ${cls}` : "bg-amber-400 text-slate-900";
  return (
    <div className="space-y-4">
      {callTime && (
        <div className="inline-flex items-center gap-2 rounded-md bg-black px-3 py-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#FFED00]">Call time</span>
          <span className="text-sm font-black text-[#FFED00]">{fmtT(callTime)}</span>
        </div>
      )}
      {dayNote?.trim() && (
        <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
          <Markdown text={dayNote} />
        </div>
      )}
      {/* Mobile: shifts scroll side-by-side; desktop (sm+) stacks as before */}
      {shifts.length > 1 && (
        <p className="mb-2 rounded-md bg-[#FFED00] px-3 py-2 text-center text-sm font-black uppercase tracking-wider text-slate-900 sm:hidden print:hidden">
          {activeShift === 0
            ? `⇠ Swipe to view Shift ${shifts.length > 2 ? "2" : shifts.length} ⇢`
            : activeShift === shifts.length - 1
              ? `⇠ Swipe to view Shift ${activeShift} ⇢`
              : "⇠ Swipe to view another shift ⇢"}
        </p>
      )}
      <div
        ref={shiftScrollRef}
        onScroll={onShiftScroll}
        className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-1 sm:mx-0 sm:block sm:snap-none sm:space-y-4 sm:overflow-visible sm:px-0 sm:pb-0 print:block print:snap-none print:space-y-4 print:overflow-visible print:px-0 print:pb-0"
      >
      {shifts.map((allStations, si) => {
        const stations = allStations.filter(showStation);
        const active = stationFilter[si] || "ALL";
        const visible = active === "ALL" ? stations : stations.filter((s) => s.station === active);
        return (
        <div key={si} className={cn(shifts.length > 1 && "w-[86vw] shrink-0 snap-start", "sm:w-auto print:w-full print:snap-align-none")}>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            {shifts.length > 1 && (
              <p className="text-sm font-black uppercase tracking-wider text-slate-900">
                Shift {si + 1}
              </p>
            )}
          </div>
          {/* Station filter — compact dropdown per shift */}
          <div className="mb-2 flex items-center gap-1.5 print:hidden">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Station
            </span>
            <select
              value={active}
              onChange={(e) =>
                setStationFilter((f) => ({ ...f, [si]: e.target.value }))
              }
              className="h-8 flex-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 outline-none focus:border-slate-400 sm:h-7 sm:max-w-56"
            >
              <option value="ALL">All stations</option>
              {stations.map((s) => (
                <option key={s.station} value={s.station}>
                  {stationLabel(s.station)}
                </option>
              ))}
            </select>
          </div>
          <div className="hidden overflow-x-auto rounded-md border border-slate-900 sm:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-[#FFED00] text-[10px] uppercase tracking-wider text-slate-900">
                  <th className="border border-slate-900 px-3 py-2">Station</th>
                  <th className="border border-slate-900 px-3 py-2">Photographers</th>
                  <th className="border border-slate-900 px-3 py-2">Breaks</th>
                  <th className="border border-slate-900 px-3 py-2">Cover</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((st) => (
                  <tr
                    key={st.station}
                    className={cn("align-top text-slate-900", STATION_PASTEL[st.station] || "bg-white")}
                  >
                    <td className="border border-slate-900 px-3 py-2 font-bold whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <img src={stationImg(st.station)} alt="" className="h-14 w-24 rounded-md object-cover" />
                        {stationLabel(st.station)}
                      </span>
                      {st.note && (
                        <div className="mt-0.5 whitespace-normal text-[10px] font-normal text-slate-600"><Markdown text={st.note} /></div>
                      )}
                    </td>
                    <td className="border border-slate-900 px-3 py-2">
                      {st.photographers.length || (st.ls || []).length ? (
                        <div className="flex flex-wrap gap-1">
                          {st.photographers.map((p, i) => (
                            <span key={i} className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-bold", isExternal(st.station) ? "bg-amber-400 text-slate-900" : chip(p, "bg-green-600"))}>{isExternal(st.station) || !teamSet.has(p) ? `${p} LS` : p}</span>
                          ))}
                          {(st.ls || []).map((p, i) => (
                            <span key={`ls-${i}`} className="inline-flex h-5 items-center rounded bg-amber-400 px-1.5 text-[11px] font-bold text-slate-900">{p} LS</span>
                          ))}
                        </div>
                      ) : <span className="opacity-40">—</span>}
                    </td>
                    <td className="border border-slate-900 px-3 py-2 font-bold whitespace-nowrap">
                      {matrixCovered(si, st.station)
                        ? <span className="text-[10px] font-semibold text-slate-500 whitespace-normal">See break schedule below</span>
                        : (st.breaks || []).length
                          ? (st.breaks as HyroxBreakRange[]).map((b, i) => (
                              <div key={i}>{fmtT(b.start)} – {fmtT(b.end)}</div>
                            ))
                          : <span className="font-normal opacity-40">—</span>}
                    </td>
                    <td className="border border-slate-900 px-3 py-2">
                      {st.cover.length ? (
                        <div className="flex flex-wrap gap-1">
                          {st.cover.map((c, i) => (
                            <span key={i} className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-bold", chip(c, "bg-blue-600"))}>{c}</span>
                          ))}
                        </div>
                      ) : <span className="opacity-40">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile: labeled-row station cards */}
          <div className="space-y-2 sm:hidden">
            {visible.map((st) => {
              const hasPeople = st.photographers.length > 0 || (st.ls || []).length > 0;
              const breakList = (st.breaks || []) as HyroxBreakRange[];
              return (
                <div
                  key={st.station}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
                >
                  {/* Station header */}
                  <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-3 py-2">
                    <img src={stationImg(st.station)} alt="" className="h-12 w-20 rounded-md object-cover" />
                    <span className="rounded bg-[#FFED00] px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-slate-900">
                      {stationLabel(st.station)}
                    </span>
                  </div>
                  {st.note && (
                    <div className="border-b border-slate-100 px-3 py-1.5 text-[11px] text-slate-600">
                      <Markdown text={st.note} />
                    </div>
                  )}
                  <div className="divide-y divide-slate-100">
                    {/* Photo team row */}
                    <div className="flex items-start gap-2.5 px-3 py-2">
                      <span className="w-11 shrink-0 pt-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                        Photo
                      </span>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                        {hasPeople ? (
                          <>
                            {st.photographers.map((p, i) => (
                              <span
                                key={i}
                                className={cn(
                                  "inline-flex h-5 items-center rounded px-1.5 text-[11px] font-bold",
                                  isExternal(st.station) ? "bg-amber-400 text-slate-900" : chip(p, "bg-green-600")
                                )}
                              >
                                {isExternal(st.station) || !teamSet.has(p) ? `${p} LS` : p}
                              </span>
                            ))}
                            {(st.ls || []).map((p, i) => (
                              <span
                                key={`ls-${i}`}
                                className="inline-flex h-5 items-center rounded bg-amber-400 px-1.5 text-[11px] font-bold text-slate-900"
                              >
                                {p} LS
                              </span>
                            ))}
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-300">—</span>
                        )}
                      </div>
                    </div>
                    {/* Cover row — full width, chips wrap cleanly */}
                    {st.cover.length > 0 && (
                      <div className="flex items-start gap-2.5 px-3 py-2">
                        <span className="w-11 shrink-0 pt-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                          Cover
                        </span>
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                          {st.cover.map((c, i) => (
                            <span
                              key={i}
                              className={cn(
                                "inline-flex h-5 items-center rounded px-1.5 text-[11px] font-bold",
                                chip(c, "bg-blue-600")
                              )}
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {/* Break row — one line per break, aligned times; matrix-covered stations point below */}
                    {matrixCovered(si, st.station) ? (
                      <div className="flex items-start gap-2.5 px-3 py-2">
                        <span className="w-11 shrink-0 pt-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                          Break
                        </span>
                        <span className="pt-0.5 text-[11px] font-semibold text-slate-500">See break schedule below</span>
                      </div>
                    ) : breakList.length > 0 && (
                      <div className="flex items-start gap-2.5 px-3 py-2">
                        <span className="w-11 shrink-0 pt-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                          Break
                        </span>
                        <div className="min-w-0 flex-1 space-y-1">
                          {breakList.map((b, bi) => (
                            <div
                              key={bi}
                              className="flex items-baseline gap-1.5 text-[11px] font-bold text-slate-700"
                            >
                              <span className="w-3 text-center text-[9px] font-semibold text-slate-400">
                                {bi + 1}
                              </span>
                              <span className="w-16 tabular-nums">{fmtT(b.start)}</span>
                              <span className="w-3 text-center text-slate-300">→</span>
                              <span className="tabular-nums">{fmtT(b.end)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        );
      })}
      </div>

      {groups.length > 0 && (
        <div>
          <p className="mb-1.5 flex items-baseline justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Switch schedule
            <span className="text-[10px] font-medium normal-case tracking-normal text-slate-400 sm:hidden">swipe to view more →</span>
          </p>
          <div className="overflow-x-auto rounded-md border border-slate-900">
            <table className="w-full border-collapse text-left text-xs">
              <tbody>
                {groups.map((g) =>
                  g.separator ? (
                    <tr key={g.id}>
                      <td
                        colSpan={maxP * 2 - 1}
                        className="bg-slate-900 px-3 py-1.5 text-left text-[10px] font-black uppercase tracking-widest text-[#FFED00]"
                      >
                        {g.name || "—"}
                      </td>
                    </tr>
                  ) : (
                  <tr key={g.id} className="bg-white text-slate-900">
                    {Array.from({ length: maxP }).flatMap((_, i) => [
                      <td key={`p${i}`} className="px-3 py-2 font-bold whitespace-nowrap">
                        {g.photographers[i] ? (
                          <>
                            {i === 0 && switchJumperEndpointLabel(g) && (
                              <span className="mb-0.5 block rounded bg-blue-50 px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide text-blue-800">{switchJumperEndpointLabel(g, true)}</span>
                            )}
                            {switchPositionMembers(g, i).map((member, memberIndex) => (
                              <span key={`${member}-${memberIndex}`} className={memberIndex ? "block text-[10px] font-bold" : undefined}>{memberIndex ? "+ " : ""}{member}</span>
                            ))}
                            {g.stations?.[i] && (
                              <span className="block text-[9px] font-semibold uppercase tracking-wide text-slate-500">{g.stations[i]}</span>
                            )}
                            {g.terminalStation && i === g.photographers.length - 1 && (
                              <span className="block text-[9px] font-bold uppercase tracking-wide text-blue-700">ends → {g.terminalStation}</span>
                            )}
                          </>
                        ) : null}
                      </td>,
                      // narrow arrow column between photos — shows the rotation direction
                      // arrow only when the next slot actually has someone — cell stays
                      // (empty) otherwise so columns keep aligning across rows
                      ...(i < maxP - 1
                        ? [<td key={`a${i}`} className="px-1 py-2 text-center font-bold text-slate-400">{g.photographers[i + 1] ? "→" : ""}</td>]
                        : []),
                    ])}
                  </tr>
                  )
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">Photo 1 moves to Photo 2&apos;s station, 2 → 3, and so on.</p>
          {hyrox.switchNote && (
            <div className="mt-2 rounded-md border border-slate-900 bg-amber-50 p-2.5 text-xs text-slate-900">
              <Markdown text={hyrox.switchNote} />
            </div>
          )}
        </div>
      )}

      {breaks.some((_, si) => breakHas(si)) && (
        <div className="space-y-4">
          {breaks.map((t, si) =>
            breakHas(si) ? (
              <div key={si}>
                <p className="mb-1.5 flex items-baseline justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Break schedule{shifts.length > 1 ? ` (Shift ${si + 1})` : ""}
                  <span className="text-[10px] font-medium normal-case tracking-normal text-slate-400 sm:hidden">swipe to view more →</span>
                </p>
                {(() => {
                  // Matrix layout like the PDF: one column per break window,
                  // one row per station, cell = who covers that window.
                  const windows: string[] = [];
                  const table = BREAK_STATIONS.map((station) => {
                    const m: Record<string, string> = {};
                    (t.rows?.[station] || []).forEach((b) => {
                      if (b.start && b.end) {
                        const k = `${b.start}–${b.end}`;
                        if (!windows.includes(k)) windows.push(k);
                        m[k] = b.cover || "";
                      } else if (b.cover) {
                        m.__self = b.cover;
                      }
                    });
                    return { station, m };
                  }).filter(({ m }) => Object.keys(m).length > 0);
                  if (!table.length) return null;
                  windows.sort(); // HH:MM zero-padded → lexicographic = chronological
                  const hasSelf = table.some(({ m }) => m.__self);
                  return (
                    <div className="overflow-x-auto rounded-md border border-slate-900">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="bg-[#FFED00] text-[10px] uppercase tracking-wider text-slate-900">
                            <th className="border border-slate-900 px-3 py-2">Station</th>
                            {windows.map((w) => (
                              <th key={w} className="border border-slate-900 px-3 py-2 whitespace-nowrap">
                                {fmtT(w.split("–")[0])}–{fmtT(w.split("–")[1])}
                              </th>
                            ))}
                            {hasSelf && (
                              <th className="border border-slate-900 px-3 py-2">Self manage</th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {table.map(({ station, m }) => (
                            <tr key={station} className="text-slate-900">
                              <td
                                className={cn(
                                  "border border-slate-900 px-3 py-2 font-bold whitespace-nowrap",
                                  STATION_PASTEL[station] || "bg-slate-50"
                                )}
                              >
                                {station}
                              </td>
                              {windows.map((w) => (
                                <td key={w} className="border border-slate-900 px-3 py-2 font-bold">
                                  {m[w] || "—"}
                                </td>
                              ))}
                              {hasSelf && (
                                <td className="border border-slate-900 px-3 py-2 font-bold">
                                  {m.__self || "—"}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>
            ) : null
          )}
          {hyrox.breakNote && (
            <div className="rounded-md border border-slate-900 bg-amber-50 p-2.5 text-xs text-slate-900">
              <Markdown text={hyrox.breakNote} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const dateRange = (start: string, end: string) => dateRangeYmd(start, end, 60);

// Days cover the event's start→end range PLUS any saved hyrox dates — saved
// days outside the range are kept (marked "outside event") so data is never
// silently hidden when the event dates change after a tactic was saved.
const buildHyroxDays = (event: TabProps["event"]): HyroxDayPlan[] => {
  const stations = stationsFor(event.type);
  const range = dateRange(event.date.slice(0, 10), (event.endDate || "").slice(0, 10));
  const inRange = new Set(range);
  // A "skeleton" day was never touched — no assignments/notes/callTime and the
  // tactic is byte-identical to the default template. Skeletons OUTSIDE the
  // event range are hidden: they only exist because the event dates were once
  // wrong and a save persisted the whole generated range. Days with real
  // content always stay visible (starred as outside-range), so nothing is lost.
  const freshJSON = JSON.stringify(normTactic(defaultTactic(stations), stations));
  const isSkeleton = (sd: HyroxDayPlan) =>
    !sd.published &&
    !(sd.note || "").trim() &&
    !(sd.callTime || "").trim() &&
    JSON.stringify(normTactic(sd.tactic || defaultTactic(stations), stations)) === freshJSON;
  const saved = (event.hyrox || [])
    .filter((d) => d.date && (inRange.has(d.date) || !isSkeleton(d as HyroxDayPlan)))
    .map((d) => d.date);
  const dates = [...range, ...saved];
  const unique = [...new Set(dates)].sort();
  // Undated event: still provide one working day (date "") so drops/edits
  // aren't silently written into an empty day list.
  if (!unique.length) unique.push("");
  return unique.map((date) => {
    const sd = event.hyrox?.find((x) => x.date === date);
    const day = {
      ...sd, // keep note and any other persisted fields
      date,
      callTime: sd?.callTime || "",
      published: !!sd?.published,
      tactic: normTactic(sd?.tactic || defaultTactic(stations), stations),
    };
    return withTacticScopeMeta(event.id, "hyrox-day", date, day);
  });
};

export default function HyroxTactic({ event, patch, setEvent, saving, writeClientId, openTacticHistory, tacticDraftCopyRef, openWorkspaceTab, focusDay, focusTarget, focusNonce }: TabProps) {
  const requestedDay = focusDay || "";
  // Youngstars: same tactic editor minus switch schedule + break matrix;
  // breaks are edited in-tactic on every non-external station.
  const ystar = isYoungstars(event.type);
  const STATIONS = stationsFor(event.type);
  const [days, setDays] = useState<HyroxDayPlan[]>(() => buildHyroxDays(event));
  // Live per-day merge with scoped version lineage. Own save echoes advance
  // versions even when typing continued in-flight; dirty scopes keep the old
  // base when a remote write arrives, producing a real 409 instead of overwrite.
  // The merge must NOT run inside a setDays updater: it mutates syncBaseRef as
  // a side effect, and React may invoke updaters more than once (StrictMode and
  // concurrent retries). A second invocation would see the already-advanced
  // base, misclassify the echo as a conflict and permanently preserve stale
  // local content — exactly the failure this ref-mirror arrangement avoids.
  const syncBaseRef = useRef(new Map<string, { fp: string; version: number }>());
  const daysRef = useRef(days);
  useEffect(() => {
    daysRef.current = days;
  }, [days]);
  useEffect(() => {
    const incoming = buildHyroxDays(event);
    const merged = mergeVersionedScopes(daysRef.current, incoming, syncBaseRef.current, writeClientId);
    syncBaseRef.current = merged.base;
    if (merged.changed) setDays(merged.days);
  }, [event, writeClientId]);
  const [activeDate, setActiveDate] = useState(() =>
    days.some((d) => d.date === requestedDay) ? requestedDay : days[0]?.date || ""
  );
  const [highlightedCell, setHighlightedCell] = useState("");
  useEffect(() => {
    if (!focusTarget) return;
    let clearFlash: number | undefined;
    let locate = 0;
    let attempts = 0;
    const tryLocate = () => {
      const el = [...document.querySelectorAll<HTMLElement>("[data-hyrox-cell]")]
        .find((x) => x.dataset.hyroxCell === focusTarget && x.getClientRects().length > 0);
      if (!el) {
        if (++attempts < 12) locate = window.setTimeout(tryLocate, 100);
        return;
      }
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      setHighlightedCell(focusTarget);
      clearFlash = window.setTimeout(() => setHighlightedCell(""), 3500);
    };
    locate = window.setTimeout(tryLocate, 80);
    return () => {
      window.clearTimeout(locate);
      if (clearFlash) window.clearTimeout(clearFlash);
    };
  }, [focusTarget, focusNonce, activeDate]);
  // Post-mount deep-link navigation for issue/readiness links triggered while
  // the editor is already open — select the target HYROX day. focusNonce
  // retriggers repeat clicks on the same target after manual day navigation.
  // Render-time adjustment is the documented React pattern for prop-derived
  // state (no effect cascade).
  const focusSig = `${focusNonce}|${focusDay}|${focusTarget}`;
  const [appliedFocusSig, setAppliedFocusSig] = useState(focusSig);
  if (focusSig !== appliedFocusSig) {
    setAppliedFocusSig(focusSig);
    if (focusDay && days.some((d) => d.date === focusDay) && focusDay !== activeDate) {
      setActiveDate(focusDay);
    }
  }

  // Issues analyze the live editor state — not the lagging server mirror.
  const issueEvent = { ...event, hyrox: days };
  const navigateToIssue = (issue: TacticIssue) => {
    openWorkspaceTab?.("tactic", { day: issue.day, focus: issue.focus });
  };

  /** Shift index whose break schedule is open in the fullscreen editor, or null */
  const [breakEdit, setBreakEdit] = useState<number | null>(null);
  /** Station currently selected inside the break editor */
  const [breakStation, setBreakStation] = useState<string>(BREAK_STATIONS[0]);
  /** Fast-generate panel state inside the break editor */
  const [fastGen, setFastGen] = useState(false);
  const [fgStart, setFgStart] = useState("09:00");
  const [fgDur, setFgDur] = useState("30");
  const [fgCount, setFgCount] = useState("3");
  /** "From Bookshelf" break-template picker inside the break editor */
  const [tplOpen, setTplOpen] = useState(false);
  const [tplList, setTplList] = useState<TemplateDTO[] | null>(null);

  const day = days.find((d) => d.date === activeDate);
  const tactic = day?.tactic || defaultTactic(STATIONS);
  const [dirtyScopeIds, setDirtyScopeIds] = useState<Set<string>>(() => new Set());
  const markScopesDirty = (sids: string[]) => {
    const wanted = sids.filter(Boolean);
    if (!wanted.length) return;
    setDirtyScopeIds((cur) => {
      const next = new Set(cur);
      for (const sid of wanted) next.add(sid);
      return next.size === cur.size ? cur : next;
    });
  };
  const markActiveDirty = () => {
    markScopesDirty([String(day?._sid || "")]);
  };

  // Conflict recovery escape hatch: preserve the complete local HYROX day set
  // before a TL decides whether to reconcile or discard unsaved divergent work.
  useEffect(() => {
    if (!tacticDraftCopyRef) return;
    const copy = async () => copyTextToClipboard(JSON.stringify({
      kind: "hyrox-tactic-draft",
      eventId: event.id,
      eventName: event.name,
      copiedAt: new Date().toISOString(),
      note: "Private unsaved editor draft copied after a save conflict. Use for manual recovery; do not paste into public channels.",
      activeDate,
      days,
    }, null, 2));
    tacticDraftCopyRef.current = copy;
    return () => {
      if (tacticDraftCopyRef.current === copy) tacticDraftCopyRef.current = null;
    };
  }, [tacticDraftCopyRef, event.id, event.name, activeDate, days]);

  // Saves write only days inside the event date range — out-of-range saved days
  // stay visible (amber pill) for recovery but can't be re-persisted.
  const saveDays = (nextDays: HyroxDayPlan[], touchedSids: string | string[] = "", revisionReason = "") => {
    const start = event.date.slice(0, 10);
    const end = (event.endDate || "").slice(0, 10);
    const persisted = start
      ? nextDays.filter((d) => d.date === "" || (d.date >= start && (!end || d.date <= end)))
      : nextDays;
    // Send the complete local array for merge context, but mark only scopes
    // this workspace intentionally dirtied. Empty generated skeletons therefore
    // do not become accidental writes or conflict with another TL's new day.
    const server = event.hyrox || [];
    const dirtyIds = new Set(dirtyScopeIds);
    for (const sid of Array.isArray(touchedSids) ? touchedSids : [touchedSids]) {
      if (sid) dirtyIds.add(sid);
    }
    return patch({
      hyrox: persisted,
      hyroxChanged: persisted
        .filter((d) => dirtyIds.has(String(d._sid)))
        .filter((d) => !server.some((sd) => sd._sid === d._sid && canonScopeContent(sd) === canonScopeContent(d)))
        .map((d) => String(d._sid || "")),
      hyroxBaseKeys: server.map((d) => d.date),
      ...(revisionReason ? { tacticRevisionReason: revisionReason } : {}),
    });
  };

  const setCallTime = (v: string) => {
    markActiveDirty();
    const nextDays = days.map((d) => (d.date === activeDate ? { ...d, callTime: v } : d));
    setDays(nextDays);
    saveDays(nextDays, String(day?._sid || ""));
  };

  const setDayNote = (v: string) => {
    markActiveDirty();
    const nextDays = days.map((d) => (d.date === activeDate ? { ...d, note: v } : d));
    setDays(nextDays);
    saveDays(nextDays, String(day?._sid || ""));
  };

  // Photographers only see a day's tactic once it's published. Publication is
  // optimistic inside the editor data (so later autosaves cannot accidentally
  // revert it), but the control itself reports only pending/confirmed state.
  const published = !!day?.published;
  const [publishPending, setPublishPending] = useState<{ target: boolean } | null>(null);
  const confirmedPublished = publishPending ? !publishPending.target : published;
  const togglePublished = () => {
    if (publishPending) return;
    const target = !published;
    const publishDate = activeDate;
    const nextDays = days.map((d) => (d.date === publishDate ? { ...d, published: target } : d));
    setPublishPending({ target });
    markActiveDirty();
    setDays(nextDays);
    void saveDays(nextDays, String(day?._sid || ""))
      .then((ok) => {
        if (!ok) {
          setDays((cur) => cur.map((d) => (d.date === publishDate ? { ...d, published: !target } : d)));
        }
      })
      .finally(() => setPublishPending(null));
  };

  // Every change auto-saves — no explicit save button
  const touch = (next: HyroxTactic, revisionReason = "") => {
    markActiveDirty();
    const nextDays = days.map((d) => (d.date === activeDate ? { ...d, tactic: next } : d));
    setDays(nextDays);
    saveDays(nextDays, String(day?._sid || ""), revisionReason);
  };

  /** Persist the authoritative day-level jumper pool. Empty pools are omitted
      from storage; copies can intentionally touch several independent day
      scopes in one protected write batch. */
  const applyJumperUpdates = (updates: Map<string, string[]>) => {
    const rosterTags = event.photographers.map((p) => (p.acronym || p.name || "").trim()).filter(Boolean);
    const changedSids: string[] = [];
    const nextDays = days.map((d) => {
      const requested = updates.get(d.date);
      if (requested === undefined) return d;
      const nextJumpers = normalizeJumperPool(requested, rosterTags);
      const currentJumpers = normalizeJumperPool(d.jumpers, rosterTags);
      if (nextJumpers.join("\u0000") === currentJumpers.join("\u0000") && (nextJumpers.length ? Array.isArray(d.jumpers) : d.jumpers === undefined)) return d;
      const copy = { ...d };
      if (nextJumpers.length) copy.jumpers = nextJumpers;
      else delete copy.jumpers;
      changedSids.push(String(copy._sid || ""));
      return copy;
    });
    if (!changedSids.length) return;
    markScopesDirty(changedSids);
    setDays(nextDays);
    saveDays(nextDays, changedSids);
  };

  const setDayJumpers = (date: string, jumpers: string[]) => {
    applyJumperUpdates(new Map([[date, jumpers]]));
  };

  const copyDayJumpers = (sourceDate: string, targetDates: string[]) => {
    const rosterTags = event.photographers.map((p) => (p.acronym || p.name || "").trim()).filter(Boolean);
    const source = normalizeJumperPool(days.find((d) => d.date === sourceDate)?.jumpers, rosterTags);
    applyJumperUpdates(new Map(targetDates.filter((date) => date !== sourceDate).map((date) => [date, source])));
  };

  /** Clone another day's tactic into the active day — shifts, switch groups, breaks */
  const cloneDay = (fromDate: string) => {
    const src = days.find((d) => d.date === fromDate);
    if (!src || fromDate === activeDate) return;
    const cloned: HyroxTactic = JSON.parse(JSON.stringify(src.tactic));
    // Fresh ids so edits to cloned switch groups never touch the source day
    cloned.switchGroups = cloned.switchGroups.map((g) => stripHyroxSwitchSchedulingMetadata({ ...g, id: uid() }));
    touch(cloned, "bulk");
  };

  /** Clone one shift's station plan + its break table into another shift */
  const cloneShift = (toIdx: number, fromIdx: number) => {
    const shifts = tactic.shifts.map((sh, i) =>
      i === toIdx ? JSON.parse(JSON.stringify(tactic.shifts[fromIdx])) : sh
    );
    const breaks = [...tactic.breaks];
    if (tactic.breaks[fromIdx]) breaks[toIdx] = JSON.parse(JSON.stringify(tactic.breaks[fromIdx]));
    touch({ ...tactic, shifts, breaks }, "bulk");
  };

  const setShiftStation = (shiftIdx: number, stationIdx: number, patch2: Partial<HyroxStationPlan>) =>
    touch({
      ...tactic,
      shifts: tactic.shifts.map((sh, i) =>
        i === shiftIdx ? sh.map((st, j) => (j === stationIdx ? { ...st, ...patch2 } : st)) : sh
      ),
    });

  const addShift = () => touch({ ...tactic, shifts: [...tactic.shifts, STATIONS.map(blankStation)] });
  const removeShift = (i: number) =>
    touch({
      ...tactic,
      shifts: tactic.shifts.filter((_, x) => x !== i),
      breaks: tactic.breaks.filter((_, x) => x !== i), // break tables follow their shift
    });

  const addGroup = () =>
    touch({ ...tactic, switchGroups: [...tactic.switchGroups.map(stripHyroxSwitchSchedulingMetadata), { id: uid(), name: `Group ${tactic.switchGroups.length + 1}`, photographers: [""] }] });
  /** Insert a named separator row (e.g. "Round 2") above the row with id `beforeId` — or at the end when omitted */
  const addSeparator = (beforeId?: string) => {
    const sep: HyroxSwitchGroup = { id: uid(), name: "", photographers: [], separator: true };
    const list = [...tactic.switchGroups];
    const at = beforeId ? list.findIndex((g) => g.id === beforeId) : list.length;
    list.splice(at < 0 ? list.length : at, 0, sep);
    touch({ ...tactic, switchGroups: list.map(stripHyroxSwitchSchedulingMetadata) });
  };
  const updateGroup = (id: string, p: Partial<HyroxSwitchGroup>) => {
    const structuralKeys: (keyof HyroxSwitchGroup)[] = ["photographers", "stations", "batchMembers", "terminalStation", "startJumper", "releaseJumper", "separator"];
    const structural = structuralKeys.some((key) => Object.prototype.hasOwnProperty.call(p, key));
    const nextGroups = tactic.switchGroups.map((g) => (g.id === id ? { ...g, ...p } : g));
    touch({ ...tactic, switchGroups: structural ? nextGroups.map(stripHyroxSwitchSchedulingMetadata) : nextGroups });
  };
  const removeGroup = (id: string) =>
    touch({ ...tactic, switchGroups: tactic.switchGroups.filter((g) => g.id !== id).map(stripHyroxSwitchSchedulingMetadata) });

  // Break schedules indexed by shift — each station owns its break rows
  const breakRows = (si: number, station: string): HyroxBreakRow[] =>
    tactic.breaks[si]?.rows?.[station] || [];
  const setBreakRows = (si: number, station: string, list: HyroxBreakRow[], revisionReason = "") => {
    const breaks = [...tactic.breaks];
    breaks[si] = { rows: { ...(breaks[si]?.rows || {}), [station]: list } };
    touch({ ...tactic, breaks }, revisionReason);
  };
  const addBreakRow = (si: number, station: string) =>
    setBreakRows(si, station, [...breakRows(si, station), { start: "", end: "", cover: "" }]);
  const setBreakRow = (si: number, station: string, bi: number, p: Partial<HyroxBreakRow>) =>
    setBreakRows(si, station, breakRows(si, station).map((r, x) => (x === bi ? { ...r, ...p } : r)));
  const removeBreakRow = (si: number, station: string, bi: number) =>
    setBreakRows(si, station, breakRows(si, station).filter((_, x) => x !== bi));

  /** Fast-generate break windows: `count` breaks per crew member of `dur`
      minutes starting at `fgStart`; "Covered by" is left blank for manual fill. */
  const fastGenerate = (si: number, station: string) => {
    const st = (tactic.shifts[si] || []).find((x) => normStation(x.station) === station || x.station === station);
    const crew = st?.photographers || [];
    const mins = parseInt(fgDur, 10);
    const per = parseInt(fgCount, 10);
    if (!fgStart || !mins || !per || crew.length === 0) return;
    const [h, m] = fgStart.split(":").map(Number);
    const t0 = h * 60 + m;
    const hm = (t: number) => `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
    const rows: HyroxBreakRow[] = [];
    for (let i = 0; i < crew.length * per; i++) {
      rows.push({ start: hm(t0 + i * mins), end: hm(t0 + (i + 1) * mins), cover: "" });
    }
    setBreakRows(si, station, rows, "generate");
    setFastGen(false);
  };

  const loadTpl = () => {
    if (tplList !== null) return;
    fetch("/api/templates")
      .then((r) => r.json())
      .then((d) =>
        setTplList((d.templates || []).filter((t: TemplateDTO) => t.category === BREAK_TPL_CATEGORY))
      )
      .catch(() => setTplList([]));
  };

  // Load break templates the first time the picker opens
  useEffect(() => {
    if (tplOpen) loadTpl();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tplOpen]);

  /** Apply a Bookshelf break template to this shift — fills every station the
      template defines at once, "Covered by" left blank for manual fill. */
  const applyBreakTemplate = (si: number, body: string) => {
    const data = parseBreakTemplate(body);
    const stations = BREAK_STATIONS.filter((s) => (data[s] || []).length > 0);
    if (!stations.length) return;
    const dirty = stations.some((s) => breakRows(si, s).some(nonEmptyBreak));
    if (dirty && !confirm("Replace existing break rows for these stations?")) return;
    const breaks = [...tactic.breaks];
    const rows = { ...(breaks[si]?.rows || {}) };
    for (const s of stations) {
      rows[s] = data[s].map((w) => ({ start: w.start, end: w.end, cover: "" }));
    }
    breaks[si] = { rows };
    touch({ ...tactic, breaks }, "bulk");
    setTplOpen(false);
  };

  /** Apply a Bookshelf break template to every station in a shift — fills each
      station's "Breaks" windows (st.breaks) from the matching template section. */
  const applyShiftBreakTemplate = (si: number, body: string) => {
    const data = parseBreakTemplate(body);
    const targets = (tactic.shifts[si] || [])
      .map((st, sti) => ({ sti, station: st.station, win: data[normStation(st.station)] || [] }))
      .filter((t) => t.win.length > 0 && !isMatrixStation(t.station));
    if (!targets.length) return;
    const dirty = targets.some(({ sti }) => normBreaks(tactic.shifts[si][sti].breaks).length > 0);
    if (dirty && !confirm("Replace existing break windows for those stations?")) return;
    const shifts = tactic.shifts.map((sh, i) =>
      i !== si
        ? sh
        : sh.map((st) => {
            const win = data[normStation(st.station)];
            return win?.length ? { ...st, breaks: win.map((w) => ({ ...w })) } : st;
          })
    );
    touch({ ...tactic, shifts }, "bulk");
  };

  const removeName = (si: number, sti: number, key: "photographers" | "cover" | "ls", name: string) =>
    setShiftStation(si, sti, { [key]: tactic.shifts[si][sti][key].filter((n) => n !== name) });

  /** Source cell of a chip currently being dragged — null when dragging from the Team pool */
  const dragSrcRef = useRef<{ si: number; sti: number; key: "photographers" | "cover" | "ls" } | null>(null);

  const dropTagIntoJumperPool = (tag: string) => {
    // Dropping into the pool designates the person only. It deliberately does
    // not remove a source station assignment; the conflict list offers that
    // as a separate explicit TL action.
    dragSrcRef.current = null;
    const current = normalizeJumperPool(day?.jumpers, event.photographers.map((p) => (p.acronym || p.name || "").trim()).filter(Boolean));
    if (!current.includes(tag)) setDayJumpers(activeDate, [...current, tag]);
  };

  // Tap-to-assign (touch devices can't drag): tap a chip to pick it up,
  // tap a cell to drop it. Reuses dragSrcRef + dropName for move/dedupe.
  type CellSrc = { si: number; sti: number; key: "photographers" | "cover" | "ls" };
  const [picked, setPicked] = useState<{ name: string; src: CellSrc | null } | null>(null);
  const [fitOpen, setFitOpen] = useState(false);
  const sameSrc = (a: CellSrc | null, b: CellSrc | null) =>
    a?.si === b?.si && a?.sti === b?.sti && a?.key === b?.key;
  const tapPick = (name: string, src: CellSrc | null) =>
    setPicked((p) => (p && p.name === name && sameSrc(p.src, src) ? null : { name, src }));
  const tapDrop = (si: number, sti: number, key: CellSrc["key"]) => {
    if (!picked) return;
    dragSrcRef.current = picked.src;
    dropName(si, sti, key, picked.name);
    setPicked(null);
  };

  // Target-first assign (phone-friendly): tap a cell's empty space to select it
  // (blue ring), then tap names in the Team pool — each tap drops into the
  // selected cell. Tapping the same cell again deselects.
  const [target, setTarget] = useState<CellSrc | null>(null);
  const cellTap = (si: number, sti: number, key: CellSrc["key"]) => {
    if (picked) { tapDrop(si, sti, key); return; }
    setTarget((t) => (t && sameSrc(t, { si, sti, key }) ? null : { si, sti, key }));
  };
  const isTarget = (si: number, sti: number, key: CellSrc["key"]) =>
    !!target && sameSrc(target, { si, sti, key });
  const poolTap = (tag: string) => {
    if (target) {
      dragSrcRef.current = null; // pool assign, not a move
      dropName(target.si, target.sti, target.key, tag);
    } else {
      tapPick(tag, null);
    }
  };

  /**
   * Drop a name into a cell. If it was dragged out of another cell, it is MOVED —
   * removed from the source and added to the target in a single update so dedupe
   * checks see the post-removal state (e.g. moving within one shift).
   */
  const dropName = (si: number, sti: number, key: "photographers" | "cover" | "ls", name: string) => {
    const src = dragSrcRef.current;
    dragSrcRef.current = null;
    if (src && src.si === si && src.sti === sti && src.key === key) return; // dropped back where it was
    const shifts = tactic.shifts.map((sh) =>
      sh.map((st) => ({ ...st, photographers: [...st.photographers], cover: [...st.cover], ls: [...(st.ls || [])] }))
    );
    if (src) {
      const arr = shifts[src.si][src.sti][src.key];
      const i = arr.indexOf(name);
      if (i >= 0) arr.splice(i, 1);
    }
    const shift = shifts[si];
    // Same dedupe rules as addName — on failure the move is rejected (source keeps the chip)
    if (key === "photographers") {
      const hit = isExternal(shift[sti].station)
        ? shift[sti].photographers.includes(name)
        : shift.some((s) => !isExternal(s.station) && s.photographers.includes(name));
      if (hit) return;
    } else if (key === "ls") {
      if (shift.some((s) => (s.ls || []).includes(name))) return;
    } else if (shift[sti].cover.includes(name)) {
      return;
    }
    shift[sti][key].push(name);
    touch({ ...tactic, shifts });
  };

  const maxP = Math.max(1, ...tactic.switchGroups.map((g) => g.photographers.length));
  const jumperTags = new Set((day?.jumpers || []).map((tag) => String(tag || "").trim()).filter(Boolean));
  const shift1PrimaryStations = hyroxPrimaryStationPeople(tactic.shifts[0]);

  /** Fill blank Switch station labels from Shift 1 and refresh them when the
      occupying photographer changes. Subsequent manual station edits remain
      possible and are surfaced through the advisory warnings. */
  const autoPopulatedSwitchStations = (
    group: HyroxSwitchGroup,
    photographers: string[],
    currentStations: string[] | undefined,
    changedIndex = -1,
    previousTag = "",
  ): string[] => autoPopulateHyroxSwitchStationLabels({
    group,
    photographers,
    currentStations,
    shift1Stations: shift1PrimaryStations,
    jumperTags,
    changedIndex,
    previousTag,
  });

  // Pool status: assigned to a station → green, covering → blue, free → grey
  // Green = shooting a station. LS-crew spots (external stations + ls arrays) don't
  // count — those people are still free to be assigned as photographers.
  // Tracked per shift so the pool chip can show a split color: left = shift 1, right = shift 2.
  const shiftAssigned = tactic.shifts.map(
    (shift) => new Set(shift.flatMap((s) => (isExternal(s.station) ? [] : s.photographers)))
  );
  const assignedSet = new Set(shiftAssigned.flatMap((s) => [...s]));
  const coveringSet = new Set(tactic.shifts.flat().flatMap((s) => s.cover));
  /** Team acronym/name tags — anything else in a cell is an external (LS) */
  const teamTags = new Set(event.photographers.map((p) => p.acronym || p.name));

  // Shared cell renderers — used by both the desktop table and the mobile station cards
  const photoCell = (si: number, sti: number, st: HyroxStationPlan) =>
    isExternal(st.station) ? (
      /* External crew — whole cell is an LS drop zone; assigned members allowed */
      <NameCell
        values={st.photographers}
        onDropName={(n) => dropName(si, sti, "photographers", n)}
        onRemove={(n) => removeName(si, sti, "photographers", n)}
        onDragChip={() => { dragSrcRef.current = { si, sti, key: "photographers" }; }}
        tap={{ src: { si, sti, key: "photographers" }, picked, pick: tapPick, drop: () => cellTap(si, sti, "photographers"), selected: isTarget(si, sti, "photographers") }}
        chipClass={() => "bg-amber-400 !text-[#0f172a]"}
      />
    ) : st.station === "Finish" ? (
      /* Split cell: photographers zone | LS zone */
      <div className="grid grid-cols-2 divide-x divide-slate-200">
        <div className="pr-2">
          <NameCell
            values={st.photographers}
            onDropName={(n) => dropName(si, sti, "photographers", n)}
            onRemove={(n) => removeName(si, sti, "photographers", n)}
            onDragChip={() => { dragSrcRef.current = { si, sti, key: "photographers" }; }}
            tap={{ src: { si, sti, key: "photographers" }, picked, pick: tapPick, drop: () => cellTap(si, sti, "photographers"), selected: isTarget(si, sti, "photographers") }}
            chipClass={(v) => (teamTags.has(v) ? "bg-green-600" : "bg-amber-400 !text-[#0f172a]")}
          />
        </div>
        <div className="pl-2">
          <p className="mb-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-600">LS</p>
          <NameCell
            values={st.ls || []}
            onDropName={(n) => dropName(si, sti, "ls", n)}
            onRemove={(n) => removeName(si, sti, "ls", n)}
            onDragChip={() => { dragSrcRef.current = { si, sti, key: "ls" }; }}
            tap={{ src: { si, sti, key: "ls" }, picked, pick: tapPick, drop: () => cellTap(si, sti, "ls"), selected: isTarget(si, sti, "ls") }}
            chipClass={() => "bg-amber-400 !text-[#0f172a]"}
          />
        </div>
      </div>
    ) : (
      <div className="flex flex-wrap items-center gap-1">
        <NameCell
          values={st.photographers}
          onDropName={(n) => dropName(si, sti, "photographers", n)}
          onRemove={(n) => removeName(si, sti, "photographers", n)}
          onDragChip={() => { dragSrcRef.current = { si, sti, key: "photographers" }; }}
          tap={{ src: { si, sti, key: "photographers" }, picked, pick: tapPick, drop: () => cellTap(si, sti, "photographers"), selected: isTarget(si, sti, "photographers") }}
          chipClass={(v) => (teamTags.has(v) ? "bg-green-600" : "bg-amber-400 !text-[#0f172a]")}
        />
      </div>
    );

  const breaksCell = (si: number, sti: number, st: HyroxStationPlan) =>
    isExternal(st.station) ? (
      <span className="text-xs text-slate-300">—</span>
    ) : !ystar && isMatrixStation(st.station) ? (
      <span className="text-[10px] text-slate-400">Break schedule ↓</span>
    ) : (
      <div className="space-y-1">
        {normBreaks(st.breaks as unknown as string | BreakRange[]).map((br, bi) => (
          <div key={bi} className="flex items-center gap-1">
            <Input
              type="time"
              value={br.start}
              className="w-24"
              onChange={(e) => {
                const breaks = normBreaks(st.breaks as unknown as string | BreakRange[]).map((x, i) =>
                  i === bi ? { ...x, start: e.target.value } : x
                );
                setShiftStation(si, sti, { breaks });
              }}
            />
            <span className="text-xs text-slate-400">–</span>
            <Input
              type="time"
              value={br.end}
              className="w-24"
              onChange={(e) => {
                const breaks = normBreaks(st.breaks as unknown as string | BreakRange[]).map((x, i) =>
                  i === bi ? { ...x, end: e.target.value } : x
                );
                setShiftStation(si, sti, { breaks });
              }}
            />
            <button
              title="Remove break"
              onClick={() =>
                setShiftStation(si, sti, {
                  breaks: normBreaks(st.breaks as unknown as string | BreakRange[]).filter((_, i) => i !== bi),
                })
              }
              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button
          title="Add break"
          onClick={() =>
            setShiftStation(si, sti, {
              breaks: [...normBreaks(st.breaks as unknown as string | BreakRange[]), { start: "", end: "" }],
            })
          }
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-600"
        >
          <Plus size={12} /> break
        </button>
      </div>
    );

  const coverCell = (si: number, sti: number, st: HyroxStationPlan) =>
    isExternal(st.station) ? (
      <span className="text-xs text-slate-300">—</span>
    ) : (
      <NameCell
        values={st.cover}
        onDropName={(n) => dropName(si, sti, "cover", n)}
        onRemove={(n) => removeName(si, sti, "cover", n)}
        onDragChip={() => { dragSrcRef.current = { si, sti, key: "cover" }; }}
        tap={{ src: { si, sti, key: "cover" }, picked, pick: tapPick, drop: () => cellTap(si, sti, "cover"), selected: isTarget(si, sti, "cover") }}
        chipClass={(v) => (teamTags.has(v) ? "bg-blue-600" : "bg-amber-400 !text-[#0f172a]")}
      />
    );

  // In-range event dates, sorted — shared by the day dropdown and the PDF picker
  // so "DAY n" numbering matches the downloaded filenames
  const inRangeDates = days
    .map((d) => d.date)
    .filter(
      (dt) =>
        dt >= event.date.slice(0, 10) &&
        (!event.endDate || dt <= event.endDate.slice(0, 10))
    )
    .sort();

  return (
    <div className="mx-auto max-w-[1600px] space-y-4">
      {/* Day selector — each HYROX day has its own tactic */}
      {days.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-slate-500">Day:</span>
          <Select
            value={activeDate}
            onChange={(e) => setActiveDate(e.target.value)}
            className="h-10 min-w-0 flex-1 px-2 pr-7 text-sm sm:h-9 sm:w-56 sm:flex-none sm:text-xs"
          >
            {days.map((d) => {
              const n = inRangeDates.indexOf(d.date);
              return (
                <option key={d.date} value={d.date}>
                  {d.date ? `${n >= 0 ? `DAY ${n + 1} · ` : ""}${fmtDate(d.date)}${n < 0 ? " *" : ""}` : "No date set"}
                </option>
              );
            })}
          </Select>
          <button
            type="button"
            onClick={togglePublished}
            disabled={!!publishPending}
            aria-busy={!!publishPending}
            title={published ? "Visible on the photographer link — click to hide" : "Hidden from photographers — click to publish"}
            className={`relative ml-auto flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${confirmedPublished ? "bg-emerald-500" : "bg-slate-300"}`}
          >
            <span
              className={`absolute flex h-5 w-5 items-center justify-center rounded-full bg-white shadow transition-transform ${confirmedPublished ? "translate-x-[22px]" : "translate-x-0.5"}`}
            >
              {confirmedPublished ? <Eye size={11} className="text-emerald-600" /> : <EyeOff size={11} className="text-slate-400" />}
            </span>
          </button>
          <span aria-live="polite" className={`text-xs font-semibold ${publishPending ? "text-blue-600" : published ? "text-emerald-600" : "text-slate-400"}`}>
            {publishPending ? (publishPending.target ? "Publishing…" : "Unpublishing…") : published ? "Published" : "Hidden"}
          </span>
          <HyroxRotationGenerator
            event={event}
            days={days}
            writeClientId={writeClientId}
            saving={saving}
            onApplied={(next) => setEvent(next)}
            patchEvent={patch}
          />
          <TacticIssues event={issueEvent} onNavigate={navigateToIssue} size="xs" />
          <button
            type="button"
            onClick={() => openTacticHistory?.({
              scopeType: "hyrox-day",
              scopeKey: String(day?._sid || ""),
              label: day?.date ? fmtDate(day.date) : "HYROX day",
            })}
            title="Open private revision history for this HYROX day"
            className="flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <History size={12} /> History
          </button>
          <label
            title="Pick a day, then download that day's tactic as a styled PDF"
            className="flex items-center gap-1 rounded-md bg-slate-700 px-2 py-1 text-xs font-semibold text-white hover:bg-slate-600"
          >
            <Download size={12} />
            <select
              value=""
              onChange={(e) => {
                const d = e.target.value;
                if (!d) return;
                const a = document.createElement("a");
                a.href = `/api/events/${event.id}/tactic-pdf?date=${d}`;
                a.click();
              }}
              className="cursor-pointer bg-transparent text-xs font-semibold outline-none [&>option]:text-slate-900"
            >
              <option value="">PDF — pick day…</option>
              {inRangeDates.map((dt, i) => (
                <option key={dt} value={dt}>
                  DAY {i + 1} · {fmtDate(dt)}
                </option>
              ))}
            </select>
          </label>
          <span className="flex items-center gap-1 text-xs font-medium text-slate-500">
            Call time
            <Input
              type="time"
              value={day?.callTime || ""}
              onChange={(e) => setCallTime(e.target.value)}
              className="h-7 w-24 px-1.5 text-xs"
            />
          </span>
          {days.length > 1 && (
            <label className="flex items-center gap-1.5 rounded-md bg-white px-2 py-1 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
              <Copy size={12} className="text-blue-500" />
              <select
                value=""
                onChange={(e) => e.target.value && cloneDay(e.target.value)}
                className="bg-transparent text-xs font-semibold text-slate-700 outline-none"
              >
                <option value="">Copy day from…</option>
                {days
                  .filter((d) => d.date !== activeDate)
                  .map((d) => (
                    <option key={d.date} value={d.date}>
                      {fmtDate(d.date)}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <button
            onClick={() => touch(defaultTactic(STATIONS))}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-400 hover:bg-red-50 hover:text-red-600"
            title="Clear this day's tactic"
          >
            <Trash2 size={13} /> Clear day
          </button>
        </div>
      )}
      {/* Day note — same editor style as the briefing */}
      <Card>
        <CardHeader
          title={`Day note — ${fmtDate(activeDate)}`}
          icon={<AlarmClock size={15} className="text-blue-600" />}
        />
        <div className="px-4 pb-4">
          <Textarea
            rows={4}
            value={day?.note || ""}
            onChange={(e) => setDayNote(e.target.value)}
            placeholder={"# Day note\n\n- Meet 08:00 at the east gate…\n- Lunch 12:00–13:00…"}
            className="font-mono text-xs"
          />
          <p className="mt-1.5 text-xs text-slate-400">
            Supports # headings, - bullets, **bold**, [links](url). Shown on the photographer page for this day.
          </p>
          {day?.note?.trim() && (
            <div className="mt-3 rounded-md border border-slate-100 bg-slate-50 p-3">
              <Markdown text={day.note} />
            </div>
          )}
        </div>
      </Card>

      {/* Station fit — is each photographer's kit right for each station? */}
      <Card>
        <CardHeader
          title="Station fit"
          icon={<AlertTriangle size={15} className="text-blue-600" />}
          action={
            <div className="flex items-center gap-1">
              <a
                href={`/events/${event.id}/station-fit`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50"
              >
                <ExternalLink size={13} /> View in new tab
              </a>
              <button
                type="button"
                onClick={() => setFitOpen((v) => !v)}
                title={fitOpen ? "Collapse" : "Expand"}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                {fitOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            </div>
          }
        />
        {fitOpen && (
          <>
            <p className="border-b border-slate-100 px-4 py-1.5 text-[10px] text-slate-400">
              Green = covers the station at f/2.8 · yellow = partial fit · red = not covered or slower than f/2.8 · grey = no requirement or no lens data · ! = aperture unknown (f/2.8 unconfirmed)
            </p>
            <div className="overflow-x-auto">
              <StationFitTable photographers={event.photographers} />
            </div>
          </>
        )}
      </Card>
      <div className="flex flex-col gap-4 md:flex-row md:items-start">
      <div key={activeDate} className="min-w-0 flex-1 space-y-4">
      {tactic.shifts.map((stations, si) => (
        <Card key={si}>
          <CardHeader
            title={`Shift ${si + 1}`}
            icon={<Users size={15} className="text-blue-600" />}
            action={
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 rounded-md bg-slate-50 px-2 py-1 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
                  <AlarmClock size={11} className="text-blue-500" />
                  <select
                    value=""
                    onFocus={loadTpl}
                    onChange={(e) => {
                      const t = (tplList || []).find((x) => x.id === e.target.value);
                      if (t) applyShiftBreakTemplate(si, t.body);
                    }}
                    className="bg-transparent text-xs font-semibold text-slate-700 outline-none"
                  >
                    <option value="">{tplList === null ? "Break template…" : "Break template…"}</option>
                    {(tplList || []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                    {tplList !== null && tplList.length === 0 && (
                      <option value="" disabled>
                        No break templates — create one in Bookshelf
                      </option>
                    )}
                  </select>
                </label>
                {si > 0 && (
                  <label className="flex items-center gap-1 rounded-md bg-slate-50 px-2 py-1 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
                    <Copy size={11} className="text-blue-500" />
                    <select
                      value=""
                      onChange={(e) => e.target.value !== "" && cloneShift(si, Number(e.target.value))}
                      className="bg-transparent text-xs font-semibold text-slate-700 outline-none"
                    >
                      <option value="">Copy from…</option>
                      {tactic.shifts.map((_, other) =>
                        other !== si ? (
                          <option key={other} value={other}>
                            Shift {other + 1}
                          </option>
                        ) : null
                      )}
                    </select>
                  </label>
                )}
                {tactic.shifts.length < 2 && si === tactic.shifts.length - 1 && (
                  <Button size="sm" variant="outline" onClick={addShift}>
                    <Plus size={14} /> Shift 2
                  </Button>
                )}
                {si === 1 && (
                  <Button size="sm" variant="ghost" onClick={() => removeShift(si)}>
                    <Trash2 size={14} />
                  </Button>
                )}
              </div>
            }
          />
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="px-4 py-2 w-44">Station</th>
                  <th className="px-2 py-2">Photographers</th>
                  <th className="px-2 py-2">Breaks</th>
                  <th className="px-2 py-2 w-40">Cover</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stations.map((st, sti) => (
                  <tr
                    key={st.station}
                    data-hyrox-cell={`s${si + 1}r${sti + 1}`}
                    className={highlightedCell === `s${si + 1}r${sti + 1}` ? "bg-blue-50/70 shadow-[inset_0_0_0_2px_#2563eb]" : ""}
                  >
                    <td className="px-4 py-1.5 font-medium text-slate-700">
                      {st.station}
                      <NoteEditor
                        label="Note"
                        value={st.note || ""}
                        onChange={(v) => setShiftStation(si, sti, { note: v })}
                      />
                    </td>
                    <td className="px-2 py-1.5">{photoCell(si, sti, st)}</td>
                    <td className="px-2 py-1.5">{breaksCell(si, sti, st)}</td>
                    <td className="px-2 py-1.5">{coverCell(si, sti, st)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile: stacked station cards instead of the wide table */}
          <div className="space-y-2 px-3 pb-3 sm:hidden">
            {stations.map((st, sti) => (
              <div
                key={st.station}
                data-hyrox-cell={`s${si + 1}r${sti + 1}`}
                className={`rounded-lg border border-slate-200 ${highlightedCell === `s${si + 1}r${sti + 1}` ? "bg-blue-50/70 shadow-[inset_0_0_0_2px_#2563eb]" : ""}`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                  <span className="text-sm font-bold text-slate-800">{st.station}</span>
                  <NoteEditor
                    label="Note"
                    value={st.note || ""}
                    onChange={(v) => setShiftStation(si, sti, { note: v })}
                  />
                </div>
                <div className="space-y-2.5 px-3 py-2.5">
                  <div>
                    {!isExternal(st.station) && (
                      <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Photographers</p>
                    )}
                    {photoCell(si, sti, st)}
                  </div>
                  {!isExternal(st.station) && (
                    <>
                      <div>
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Breaks</p>
                        {breaksCell(si, sti, st)}
                      </div>
                      <div>
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Cover</p>
                        {coverCell(si, sti, st)}
                      </div>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ))}

      {!ystar && (
      <Card>
        <CardHeader
          title="Switch schedule"
          icon={<Users size={15} className="text-blue-600" />}
          action={
            <div className="flex gap-1.5">
              <Button size="sm" variant="outline" onClick={() => addSeparator()}><SeparatorHorizontal size={14} /> Separator</Button>
              <Button size="sm" variant="outline" onClick={addGroup}><Plus size={14} /> Group</Button>
            </div>
          }
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="px-4 py-2 w-32">Group</th>
                {Array.from({ length: maxP }).map((_, i) => (
                  <th key={i} className="px-2 py-2">Photographer {i + 1}</th>
                ))}
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tactic.switchGroups.map((g) => (
                g.separator ? (
                  <tr key={g.id} className="bg-slate-100">
                    <td colSpan={maxP + 1} className="px-4 py-1.5">
                      <Input
                        value={g.name}
                        placeholder='Separator label — e.g. "Round 2"'
                        onChange={(e) => updateGroup(g.id, { name: e.target.value })}
                        className="border-dashed bg-white/70 font-semibold"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <div className="flex items-center gap-1">
                        <button
                          title="Insert separator above"
                          onClick={() => addSeparator(g.id)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100"
                        >
                          <SeparatorHorizontal size={14} />
                        </button>
                        <button title="Remove separator" onClick={() => removeGroup(g.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                <tr key={g.id}>
                  <td className="px-4 py-1.5">
                    <Input value={g.name} onChange={(e) => updateGroup(g.id, { name: e.target.value })} />
                    <details className="mt-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-1">
                      <summary className="cursor-pointer text-[10px] font-bold uppercase tracking-wide text-slate-500">Jumper endpoints</summary>
                      <div className="mt-1 space-y-1">
                        <Input
                          value={g.startJumper || ""}
                          aria-label="Starting jumper"
                          placeholder="start jumper"
                          title="Optional jumper who provides initial temporary coverage"
                          onChange={(e) => updateGroup(g.id, { startJumper: e.target.value.trim() || undefined })}
                          className="px-1.5 py-1 text-[10px]"
                        />
                        <Input
                          value={g.releaseJumper || ""}
                          aria-label="Released jumper"
                          placeholder="released jumper"
                          title="Optional jumper released by the final arrival; normally the final ordered endpoint"
                          onChange={(e) => updateGroup(g.id, { releaseJumper: e.target.value.trim() || undefined })}
                          className="px-1.5 py-1 text-[10px]"
                        />
                      </div>
                    </details>
                    {switchJumperEndpointLabel(g) && <p className="mt-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold leading-snug text-blue-800">{switchJumperEndpointLabel(g, true)}</p>}
                  </td>
                  {Array.from({ length: maxP }).map((_, i) => (
                    <td key={i} className="px-2 py-1.5">
                      <Input
                        key={`${g.id}-primary-${i}-${g.photographers[i] || ""}`}
                        defaultValue={g.photographers[i] || ""}
                        onBlur={(e) => {
                          const previousTag = String(g.photographers[i] || "").trim();
                          const photographers = [...g.photographers];
                          photographers[i] = e.target.value.trim();
                          // keep array dense but allow trailing blanks
                          while (photographers.length > 1 && !photographers[photographers.length - 1]) photographers.pop();
                          const nextPhotographers = photographers.length ? photographers : [""];
                          const stations = autoPopulatedSwitchStations(g, nextPhotographers, (g.stations || []).slice(0, nextPhotographers.length), i, previousTag);
                          const batchMembers = alignedBatchMembers(g).slice(0, nextPhotographers.length);
                          updateGroup(g.id, { photographers: nextPhotographers, stations, batchMembers });
                        }}
                      />
                      {(g.batchMembers?.[i] || []).map((member, batchIndex) => (
                        <div key={`${g.id}-${i}-batch-${batchIndex}`} className="mt-1 flex items-center gap-1">
                          <span className="text-[10px] font-bold text-slate-400">+</span>
                          <Input
                            key={`${g.id}-batch-${i}-${batchIndex}-${member}`}
                            defaultValue={member}
                            aria-label={`Additional simultaneous photographer ${batchIndex + 1} at position ${i + 1}`}
                            className="py-1 text-xs"
                            onBlur={(e) => {
                              const batches = alignedBatchMembers(g);
                              while (batches.length < g.photographers.length) batches.push([]);
                              batches[i] = [...(batches[i] || [])];
                              batches[i][batchIndex] = e.target.value.trim();
                              batches[i] = batches[i].filter(Boolean);
                              updateGroup(g.id, { batchMembers: batches });
                            }}
                          />
                        </div>
                      ))}
                      {!!g.photographers[i] && (
                        <button
                          type="button"
                          title="Add a simultaneous photographer moving in the same batch"
                          onClick={() => {
                            const batches = Array.from({ length: Math.max(g.photographers.length, i + 1) }, (_, x) => [...(g.batchMembers?.[x] || [])]);
                            batches[i] = [...(batches[i] || []), ""];
                            updateGroup(g.id, { batchMembers: batches });
                          }}
                          className="mt-1 rounded px-1 py-0.5 text-[10px] font-bold text-blue-600 hover:bg-blue-50"
                        >
                          + batch
                        </button>
                      )}
                      <span className="mt-1 block text-[9px] font-bold uppercase tracking-wide text-slate-400">
                        {!g.terminalStation && i === g.photographers.length - 1 ? "Coverage station" : "Shift 1 station"}
                      </span>
                      <Select
                        value={g.stations?.[i] || ""}
                        aria-label={!g.terminalStation && i === g.photographers.length - 1 ? `Temporary coverage station at position ${i + 1}` : `Shift 1 station at position ${i + 1}`}
                        title={!g.terminalStation && i === g.photographers.length - 1 ? "Station where the final jumper endpoint is covering and must be released" : "Current Shift 1 station shared by the photographer batch at this position"}
                        onChange={(e) => {
                          const stations = Array.from({ length: Math.max(g.photographers.length, i + 1) }, (_, x) => g.stations?.[x] || "");
                          stations[i] = e.target.value;
                          updateGroup(g.id, { stations });
                        }}
                        className="mt-0.5 px-1 py-1 text-[11px] leading-tight"
                      >
                        <option value=""></option>
                        {HYROX_STATIONS.filter((st) => !isExternal(st)).map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </Select>
                      {!!g.photographers[i] && i === g.photographers.length - 1 && g.photographers.length > 1 && (!!g.terminalStation || !jumperTags.has(String(g.photographers[i] || "").trim())) && (
                        <Select
                          value={g.terminalStation || ""}
                          aria-label="Open handover terminal station"
                          onChange={(e) => {
                            const value = e.target.value;
                            const patch: Partial<HyroxSwitchGroup> = value ? { terminalStation: value } : { terminalStation: undefined };
                            const nextGroup = { ...g, ...patch };
                            patch.stations = autoPopulatedSwitchStations(nextGroup, g.photographers, g.stations || []);
                            updateGroup(g.id, patch);
                          }}
                          className="mt-1 border-blue-200 px-1 py-1 text-[11px] leading-tight text-blue-700"
                        >
                          <option value="">Closed chain — no open end</option>
                          {HYROX_STATIONS.filter((st) => !isExternal(st)).map((st) => (
                            <option key={st} value={st}>Open end → {st}</option>
                          ))}
                        </Select>
                      )}
                    </td>
                  ))}
                  <td className="px-2 py-1.5 text-right">
                    <div className="flex items-center gap-1">
                      <button
                        title="Add photographer column"
                        onClick={() => {
                          const photographers = [...g.photographers, ""];
                          updateGroup(g.id, {
                            photographers,
                            stations: autoPopulatedSwitchStations(g, photographers, g.stations || []),
                          });
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100"
                      >
                        <Plus size={14} />
                      </button>
                      <button
                        title="Insert separator above"
                        onClick={() => addSeparator(g.id)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100"
                      >
                        <SeparatorHorizontal size={14} />
                      </button>
                      <button title="Remove group" onClick={() => removeGroup(g.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
                )
              ))}
            </tbody>
          </table>
        </div>
        {(() => {
          const switchWarnings = hyroxSwitchScheduleWarnings({ tactic, jumpers: day?.jumpers });
          return switchWarnings.length > 0 && (
            <div className="mx-4 mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-900">
              <b>Switch schedule may no longer match the current assignments.</b>
              <ul className="mt-1 list-disc pl-4">
                {switchWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
              Manual edits are preserved — review the transition before publishing or relying on it.
            </div>
          );
        })()}
        {tactic.switchGroups.length > 0 && (
          <p className="px-4 pb-3 text-xs text-slate-400">
            The station under a moving photographer is that photographer&apos;s current Shift 1 station. Position 1 moves to the station shown at Position 2, 2 → 3, and so on. People shown with + in one position move together as one batch and must share that Shift 1 station. In a closed row the final position is reserved for the jumper endpoint: its label is the temporary coverage/release station, not a primary Shift 1 assignment. Use an open-end select when the final photographer is genuinely a mover in an unequal-staffing chain that does not close.
          </p>
        )}
        <div className="px-4 pb-4">
          <NoteEditor
            label="Instruction"
            value={tactic.switchNote || ""}
            onChange={(v) => touch({ ...tactic, switchNote: v })}
          />
        </div>
      </Card>
      )}

      {!ystar && (
      <Card>
        <CardHeader
          title="Break schedule — Station 1 - 3 (no jumper cover)"
          icon={<Users size={15} className="text-blue-600" />}
        />
        <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
          <Button variant="outline" size="sm" onClick={() => setBreakEdit(0)}>
            Edit breaks
          </Button>
          <NoteEditor
            label="Instruction"
            value={tactic.breakNote || ""}
            onChange={(v) => touch({ ...tactic, breakNote: v })}
          />
        </div>
      </Card>
      )}

      {/* Fullscreen break-schedule editor — station picker + line-per-break list */}
      {breakEdit !== null && (() => {
        const si = breakEdit;
        const station = BREAK_STATIONS.includes(breakStation) ? breakStation : BREAK_STATIONS[0];
        const list = breakRows(si, station);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <p className="text-sm font-bold text-slate-700">
                  Break schedule{tactic.shifts.length > 1 ? ` (Shift ${si + 1})` : ""}
                </p>
                <Button variant="ghost" size="sm" onClick={() => setBreakEdit(null)}>
                  <X size={15} />
                </Button>
              </div>
              <div className="flex flex-1 flex-col gap-3 overflow-hidden p-4">
                {/* Shift + station pickers, then line-per-break rows */}
                <div className="flex items-center gap-2">
                  {tactic.shifts.length > 1 && (
                    <Select
                      value={si}
                      onChange={(e) => setBreakEdit(Number(e.target.value))}
                      className="w-28"
                    >
                      {tactic.shifts.map((_, i) => (
                        <option key={i} value={i}>Shift {i + 1}</option>
                      ))}
                    </Select>
                  )}
                  <Select value={station} onChange={(e) => setBreakStation(e.target.value)} className="w-48">
                    {BREAK_STATIONS.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </Select>
                  <Button variant="outline" size="sm" onClick={() => setFastGen((v) => !v)}>
                    <AlarmClock size={12} className="mr-1" /> Fast generate
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setTplOpen((v) => !v)}>
                    <BookOpen size={12} className="mr-1" /> From Bookshelf
                  </Button>
                  <Button variant="outline" size="sm" className="ml-auto" onClick={() => addBreakRow(si, station)}>
                    <Plus size={12} className="mr-1" /> break
                  </Button>
                </div>
                {tplOpen && (
                  <div className="rounded-md border border-blue-200 bg-blue-50/60 p-2.5">
                    {tplList === null ? (
                      <p className="text-xs text-slate-400">Loading templates…</p>
                    ) : tplList.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No break templates yet — create one in your{" "}
                        <a href="/bookshelf" className="font-medium text-blue-600 underline">Bookshelf</a>{" "}
                        with the &quot;HYROX breaks&quot; category.
                      </p>
                    ) : (
                      <div className="grid gap-1.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Applies to every station the template defines (Shift {si + 1})
                        </p>
                        {tplList.map((t) => (
                          <button
                            key={t.id}
                            onClick={() => applyBreakTemplate(si, t.body)}
                            className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-left text-sm hover:border-blue-300 hover:bg-blue-50/50"
                          >
                            <Download size={13} className="shrink-0 text-slate-400" />
                            <span className="min-w-0">
                              <span className="block truncate font-medium text-slate-800">{t.title}</span>
                              <span className="block truncate text-xs text-slate-400">
                                {breakTemplateSummary(parseBreakTemplate(t.body))}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {fastGen && (() => {
                  const st = (tactic.shifts[si] || []).find((x) => normStation(x.station) === station || x.station === station);
                  const crewN = (st?.photographers || []).length;
                  const total = crewN * (parseInt(fgCount, 10) || 0);
                  return (
                    <div className="flex flex-wrap items-end gap-2 rounded-md border border-blue-200 bg-blue-50/60 p-2.5">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Start
                        <Input type="time" value={fgStart} onChange={(e) => setFgStart(e.target.value)} className="mt-0.5 w-24" />
                      </label>
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Duration (min)
                        <Input type="number" min={1} value={fgDur} onChange={(e) => setFgDur(e.target.value)} className="mt-0.5 w-20" />
                      </label>
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Breaks / person
                        <Input type="number" min={1} value={fgCount} onChange={(e) => setFgCount(e.target.value)} className="mt-0.5 w-20" />
                      </label>
                      <span className="pb-2 text-[11px] text-slate-500">
                        {crewN} on {station} → <b>{total}</b> windows
                      </span>
                      <Button
                        size="sm"
                        className="ml-auto"
                        disabled={!fgStart || !crewN || !(parseInt(fgDur, 10) > 0) || !(parseInt(fgCount, 10) > 0)}
                        onClick={() => fastGenerate(si, station)}
                      >
                        Generate
                      </Button>
                    </div>
                  );
                })()}
                <div className="min-h-0 flex-1 overflow-auto">
                {list.length > 0 ? (
                  <div className="overflow-x-auto rounded-md border border-slate-200">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                          <th className="w-10 px-3 py-2">#</th>
                          <th className="px-3 py-2">Break window</th>
                          <th className="px-3 py-2">Covered by</th>
                          <th className="w-10" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {list.map((b, bi) => (
                          <tr key={bi}>
                            <td className="px-3 py-1.5 text-xs text-slate-400">{bi + 1}</td>
                            <td className="px-3 py-1.5">
                              <div className="flex items-center gap-1.5">
                                <Input
                                  type="time"
                                  value={b.start}
                                  className="w-24"
                                  onChange={(e) => setBreakRow(si, station, bi, { start: e.target.value })}
                                />
                                <span className="text-xs text-slate-400">–</span>
                                <Input
                                  type="time"
                                  value={b.end}
                                  className="w-24"
                                  onChange={(e) => setBreakRow(si, station, bi, { end: e.target.value })}
                                />
                              </div>
                            </td>
                            <td
                              className="px-3 py-1.5"
                              onClick={() => {
                                if (picked?.name) {
                                  setBreakRow(si, station, bi, { cover: picked.name });
                                  setPicked(null);
                                }
                              }}
                            >
                              <Input
                                value={b.cover}
                                placeholder="Name or tap a member here"
                                className={cn("max-w-56", picked?.name && "ring-1 ring-blue-300")}
                                onDragOver={(e) => e.preventDefault()}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  const n = e.dataTransfer.getData("text/plain");
                                  if (n) setBreakRow(si, station, bi, { cover: n });
                                }}
                                onChange={(e) => setBreakRow(si, station, bi, { cover: e.target.value })}
                              />
                            </td>
                            <td className="px-2 py-1.5 text-right">
                              <button
                                title="Remove break"
                                onClick={() => removeBreakRow(si, station, bi)}
                                className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              >
                                <Trash2 size={13} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-sm text-slate-400">
                    No breaks for {station} yet — click &quot;+ break&quot; to add one.
                  </p>
                )}
                </div>
                {/* Break pool — members of break stations in the shift being edited
                    who are not covering anyone (they cover each other) */}
                {(() => {
                  const stationSet = new Set(BREAK_STATIONS);
                  const stationMembers = new Set(
                    (tactic.shifts[si] || []).filter((s) => stationSet.has(s.station)).flatMap((s) => s.photographers)
                  );
                  const pool = event.photographers.filter((p) => {
                    const tag = p.acronym || p.name;
                    return stationMembers.has(tag) && !coveringSet.has(tag);
                  });
                  return pool.length > 0 ? (
                    <aside className="shrink-0 rounded-md border border-slate-200 p-1.5">
                      <p className="mb-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
                        Break stations{tactic.shifts.length > 1 ? ` — Shift ${si + 1}` : ""}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {pool.map((p) => {
                          const tag = p.acronym || p.name;
                          return (
                            <span
                              key={p.id}
                              draggable
                              onDragStart={(e) => e.dataTransfer.setData("text/plain", tag)}
                              onClick={() => tapPick(tag, null)}
                              className={cn(
                                "cursor-grab truncate rounded bg-green-600 px-1.5 py-0.5 text-left text-[10px] font-bold text-white active:cursor-grabbing",
                                picked?.name === tag && !picked.src && "ring-2 ring-blue-300"
                              )}
                            >
                              {tag}
                              {p.name && p.name !== tag && (
                                <span className="block truncate text-[8px] font-medium text-white/80">{p.name}</span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </aside>
                  ) : null;
                })()}
              </div>
            </div>
          </div>
        );
      })()}

      </div>
      {/* Photographer pool — docked bottom panel on mobile, sticky right column on desktop */}
      {event.photographers.length > 0 && (
        <aside className="sticky bottom-[calc(3.25rem+env(safe-area-inset-bottom))] z-20 w-full shrink-0 space-y-2 md:bottom-auto md:top-28 md:w-60 md:self-start">
        <div className="rounded-lg border border-slate-200 bg-white p-2 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] md:shadow-none">
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Team{picked?.name
              ? ` — ${picked.name} picked`
              : target
                ? ` — tap names → ${tactic.shifts[target.si]?.[target.sti]?.station || "selected box"}`
                : ""}
          </p>
          <div className="grid max-h-28 grid-cols-3 gap-1 overflow-y-auto md:max-h-[calc(100vh-160px)] md:grid-cols-2">
            {event.photographers.map((p) => {
              const tag = p.acronym || p.name;
              const covering = coveringSet.has(tag);
              const inS1 = !!shiftAssigned[0]?.has(tag);
              const inS2 = !!shiftAssigned[1]?.has(tag);
              const assigned = inS1 || inS2 || assignedSet.has(tag);
              // Split color: left half = shift 1, right half = shift 2 — but only when the
              // day genuinely runs two shifts (both have station assignments); a single-shift
              // day is always full green.
              const activeShifts = shiftAssigned.filter((s) => s.size > 0).length;
              const GREEN = "#16a34a", GREY = "#94a3b8";
              const bg = covering
                ? "#2563eb"
                : activeShifts > 1 && assigned && (inS1 || inS2) && !(inS1 && inS2)
                  ? `linear-gradient(to right, ${inS1 ? GREEN : GREY} 50%, ${inS2 ? GREEN : GREY} 50%)`
                  : assigned
                    ? GREEN
                    : GREY;
              return (
                <span
                  key={p.id}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", tag)}
                  onClick={() => poolTap(tag)}
                  title={
                    covering
                      ? "Covering (jumper)"
                      : inS1 && inS2
                        ? "Shooting in both shifts"
                        : inS1
                          ? "Shooting in Shift 1"
                          : inS2
                            ? "Shooting in Shift 2"
                            : "Drag or tap to assign"
                  }
                  style={{ background: bg }}
                  className={cn(
                    "cursor-grab truncate rounded px-2 py-1 text-left text-[11px] font-bold text-white active:cursor-grabbing",
                    picked?.name === tag && !picked.src && "ring-2 ring-blue-300"
                  )}
                >
                  {tag}
                  {p.name && p.name !== tag && (
                    <span className="block truncate text-[9px] font-medium text-white/80">{p.name}</span>
                  )}
                </span>
              );
            })}
          </div>
        </div>
        <HyroxJumperPool
          photographers={event.photographers}
          days={days}
          activeDate={activeDate}
          inRangeDates={inRangeDates}
          pickedTag={picked && !picked.src ? picked.name : ""}
          onAssignTag={poolTap}
          onDropTag={dropTagIntoJumperPool}
          onChange={setDayJumpers}
          onCopy={copyDayJumpers}
          onResolvePrimary={(conflict) => removeName(conflict.shift, conflict.stationIndex, "photographers", conflict.tag)}
        />
        </aside>
      )}
      </div>
      {saving && <p className="text-right text-xs text-slate-400">Saving…</p>}
    </div>
  );
}
