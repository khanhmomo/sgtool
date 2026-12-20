"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { unzipSync, strFromU8 } from "fflate";
import dynamic from "next/dynamic";
import {
  Route,
  Upload,
  MapPin,
  Copy,
  Check,
  Trash2,
  Pencil,
  Plus,
  X,
  ExternalLink,
  Crosshair,
  ListChecks,
  CircleAlert,
  ImagePlus,
  ChevronDown,
  ChevronRight,
  Layers,
  Download,
} from "lucide-react";
import {
  AnchoredPopover,
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Field,
  Input,
  Notice,
  Select,
} from "@/components/ui";
import { SPORT_META } from "@/lib/design";
import { cn, fmtDistances, spotMapUrl, uid } from "@/lib/utils";
import { analyzePosition, haversineM } from "@/lib/geo";
import { buildLeg } from "@/lib/gpx";
import ElevationChart from "@/components/ElevationChart";
import { extractCoords, parseLatLngText } from "@/lib/coords";
import type { CourseLeg, Position, PositionAnalysis, PreSpot } from "@/types";
import { normalizeOperationsReports } from "@/lib/operations";
import type { OperationsPosition, OperationsReport, OperationsSnapshot } from "@/lib/operations";
import { buildEntryPositionLookup, formatOffsetMeters, matchEntryPosition, submissionStateLabel, summarizePosition, type PositionOperationsSummary, type SubmissionState } from "@/lib/course-position-review";
import type { TabProps } from "./EventWorkspace";
import { useLiveState } from "./useLiveState";

const CourseMap = dynamic(() => import("@/components/CourseMap"), { ssr: false });
type CourseMapFix = import("@/components/CourseMap").CourseMapFix;

/** Same 7 bold colors used for tactic rows */
const SPOT_COLORS = [
  "#64748b", // slate (visible on map instead of white)
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#3b82f6", // blue
  "#a855f7", // violet
];

/** Course leg path color picker — portal-anchored so it is never clipped by
    surrounding containers. */
function LegColorPicker({ color, onPick }: { color: string; onPick: (c: string) => void }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        title="Path color"
        onClick={() => setOpen((o) => !o)}
        className="h-6 w-8 shrink-0 rounded border border-slate-300"
        style={{ background: color }}
      />
      <AnchoredPopover open={open} anchor={btnRef} onClose={() => setOpen(false)} className="p-1.5">
        <div className="flex gap-1">
          {SPOT_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              title={c}
              onClick={() => {
                onPick(c);
                setOpen(false);
              }}
              className="h-5 w-5 rounded border border-slate-200 hover:scale-110"
              style={{ background: c }}
            />
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}

type EditingPosition = Position & { __isNew?: boolean; latText?: string; lngText?: string };

/** Per-leg km marks for a coordinate — deduped, sorted, grouped by leg name.
    Shared by the position rows and the photographer GPX log table. */
function kmByLeg(legs: Parameters<typeof analyzePosition>[0], lat: number, lng: number): [string, number[]][] {
  const an = analyzePosition(legs, lat, lng);
  if (!an?.candidates?.length) return [];
  const byLeg = new Map<string, number[]>();
  for (const c of an.candidates) {
    const arr = byLeg.get(c.legName) || [];
    arr.push(c.km);
    byLeg.set(c.legName, arr);
  }
  return [...byLeg.entries()].map(([n, ks]) => [
    n,
    [...new Set(ks.map((k) => +k.toFixed(1)))].sort((a, b) => a - b),
  ]);
}

function tableInstantLabel(sentAt: string | Date, tz: string, reliable: boolean): string {
  const ms = sentAt instanceof Date ? sentAt.getTime() : Date.parse(sentAt);
  if (!Number.isFinite(ms)) return "time unknown";
  if (reliable && tz) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(new Date(ms));
    const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
    return `${get("month")} ${get("day")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")} event local`;
  }
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function finiteCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}


function submissionTone(state: SubmissionState): string {
  if (state === "submitted") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (state === "partially-submitted") return "border-amber-200 bg-amber-50 text-amber-700";
  if (state === "not-submitted") return "border-red-200 bg-red-50 text-red-700";
  return "border-slate-200 bg-slate-50 text-slate-500";
}

function accuracyText(report: OperationsReport): string {
  return typeof report.accuracy === "number" ? `±${report.accuracy} m` : "unknown";
}

function offsetText(report: OperationsReport, position: Position): string {
  if (typeof report.distanceToPlannedM === "number") return formatOffsetMeters(report.distanceToPlannedM);
  if (position.lat === null || position.lng === null) return "unavailable — planned coordinates missing";
  if (!Number.isFinite(report.lat) || !Number.isFinite(report.lng)) return "unavailable — submitted coordinates invalid";
  return "unavailable";
}

function ReportEvidence({
  report,
  position,
  expectedAcronym,
  onDelete,
}: {
  report?: OperationsReport;
  position: Position;
  expectedAcronym: string;
  onDelete: (id: string) => void;
}) {
  if (!report) {
    return (
      <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-500">
        <span className="font-bold text-slate-700">{expectedAcronym}</span> — no hand-camera one-shot report for the selected day.
      </div>
    );
  }
  return (
    <div className="rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono font-bold text-slate-900">{report.acronym}</span>
        {report.photographerName && report.photographerName !== report.acronym && <span className="text-slate-500">{report.photographerName}</span>}
        <Badge className={report.type === "ls" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-blue-200 bg-blue-50 text-blue-700"}>
          {report.type === "ls" ? `LS ${report.lsIndex || 1}` : "hand camera"}
        </Badge>
        {report.seq > 1 && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">latest · #{report.seq}</span>}
        <button title="Delete this one-shot report" onClick={() => onDelete(report.id)} className="ml-auto rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
          <Trash2 size={12} />
        </button>
      </div>
      <dl className="mt-1.5 grid gap-x-4 gap-y-1 text-[11px] text-slate-600 sm:grid-cols-2">
        <div><dt className="inline font-semibold text-slate-500">Sent: </dt><dd className="inline">{report.sentAtEventLabel || "event-local time unknown"}</dd></div>
        <div><dt className="inline font-semibold text-slate-500">Accuracy: </dt><dd className="inline">{accuracyText(report)}</dd></div>
        <div><dt className="inline font-semibold text-slate-500">Straight-line offset: </dt><dd className="inline">{offsetText(report, position)}</dd></div>
        <div><dt className="inline font-semibold text-slate-500">Coordinates: </dt><dd className="inline font-mono">{Number.isFinite(report.lat) && Number.isFinite(report.lng) ? `${report.lat.toFixed(5)}, ${report.lng.toFixed(5)}` : "invalid or missing"}</dd></div>
      </dl>
      {!report.matchesAssignment && (
        <p className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800">
          Sender is not the current planned assignment. The one-shot report remains visible as evidence.
        </p>
      )}
    </div>
  );
}

function PositionComparisonDetails({
  position,
  summary,
  dayLabel,
  onDelete,
}: {
  position: Position;
  summary: PositionOperationsSummary;
  dayLabel: string;
  onDelete: (id: string) => void;
}) {
  const expected = summary.expectedHandAcronyms;
  const extraHand = summary.handReports.filter((r) => !expected.includes(r.acronym.trim().toUpperCase()));
  const row = summary.rows[0];
  return (
    <div className="basis-full rounded-lg border border-blue-100 bg-blue-50/40 p-3" data-position-comparison={position.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs font-bold text-slate-900">{position.photographer || position.id}</span>
        {row?.category && <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">{row.category}</span>}
        <span className="text-[11px] text-slate-500">{dayLabel || "Selected event day"}</span>
        <Badge className={submissionTone(summary.state)}>{submissionStateLabel(summary.state)}</Badge>
      </div>
      <p className="mt-1 text-[11px] leading-4 text-slate-500">
        Selected-day assignment: <b className="text-slate-700">{summary.rows.length ? summary.assignedAcronyms.join(", ") || "unassigned" : "not in selected day"}</b>. Sender evidence is shown separately below.
      </p>
      <p className="mt-1 text-[11px] leading-4 text-slate-500">
        Latest one-shot submissions only. They do not show continuous location, verify physical attendance, or provide road distance/travel time.
      </p>
      {position.lat === null || position.lng === null ? (
        <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-800">
          Planned coordinates are missing, so planned-to-submission offsets are unavailable.
        </p>
      ) : null}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <section>
          <h4 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">Hand-camera reports</h4>
          <div className="space-y-1.5">
            {expected.length ? expected.map((acronym) => (
              <ReportEvidence
                key={acronym}
                expectedAcronym={acronym}
                position={position}
                report={summary.handReports.find((r) => r.acronym.trim().toUpperCase() === acronym)}
                onDelete={onDelete}
              />
            )) : (
              <div className="rounded-md border border-dashed border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-500">
                No expected hand-camera submission is supported by the selected day&apos;s assignment data.
              </div>
            )}
            {extraHand.map((report) => <ReportEvidence key={report.id} expectedAcronym={report.acronym} position={position} report={report} onDelete={onDelete} />)}
          </div>
        </section>
        <section>
          <h4 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">LS reports</h4>
          <div className="space-y-1.5">
            {summary.lsReports.length ? summary.lsReports.map((report) => (
              <ReportEvidence key={report.id} expectedAcronym={report.acronym} position={position} report={report} onDelete={onDelete} />
            )) : (
              <div className="rounded-md border border-dashed border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-500">
                No LS one-shot report for this position on the selected day.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default function CourseTab({ event, patch, setEvent, saving, focusDay, focusTarget, focusNonce }: TabProps) {
  const [positions, setPositions] = useLiveState<Position[]>(event.positions);
  const [preSpots, setPreSpots] = useLiveState<PreSpot[]>(event.preSpots || []);
  const [chartOpen, setChartOpen] = useState(false);
  // Log ids deleted in this session — hidden instantly, the next poll
  // confirms server-side a moment later
  const [deletedLogs, setDeletedLogs] = useState<Set<string>>(new Set());

  // Photographer GPX table sorting — one setting shared by every position's
  // table. Default newest first, as during the pre-SG-12 table.
  const [logSort, setLogSort] = useState<{ key: "log" | "who" | "sent"; dir: 1 | -1 }>({ key: "sent", dir: -1 });

  function toggleLogSort(key: "log" | "who" | "sent") {
    setLogSort((cur) => (cur.key === key ? { key, dir: (cur.dir * -1) as 1 | -1 } : { key, dir: 1 }));
  }

  // Live GPX logs — photographer sends are external writes that don't flow
  // through the workspace PATCH machinery, so they get their own lightweight
  // poll (small payload, every 4s) instead of relying on full-event sync.
  const [liveLogs, setLiveLogs] = useState(event.locationLogs || []);
  const [operations, setOperations] = useState<OperationsSnapshot | null>(null);
  const [operationsError, setOperationsError] = useState("");
  const [operationsLoading, setOperationsLoading] = useState(true);
  const [selectedDay, setSelectedDay] = useState(focusDay || "");
  const operationsSeq = useRef(0);

  const loadOperations = useCallback(async (requestedDay: string) => {
    const seq = ++operationsSeq.current;
    try {
      const params = requestedDay ? `?day=${encodeURIComponent(requestedDay)}` : "";
      const res = await fetch(`/api/events/${event.id}/operations${params}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (operationsSeq.current !== seq) return;
      if (!res.ok || !data.operations) {
        setOperationsError(data.error || "Position review is temporarily unavailable.");
        return;
      }
      setOperations(data.operations);
      setOperationsError("");
      if (!requestedDay && data.operations.selectedDay) setSelectedDay(data.operations.selectedDay);
    } catch {
      if (operationsSeq.current === seq) setOperationsError("Position review is temporarily unavailable.");
    } finally {
      if (operationsSeq.current === seq) setOperationsLoading(false);
    }
  }, [event.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadOperations(selectedDay), 0);
    return () => window.clearTimeout(timer);
  }, [loadOperations, selectedDay, event.updatedAt]);

  const firstLogSync = useRef(true);
  useEffect(() => {
    if (firstLogSync.current) {
      firstLogSync.current = false;
      return;
    }
    void loadOperations(selectedDay || operations?.selectedDay || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveLogs]);

  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/events/${event.id}/spot-log`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.logs)) {
          setLiveLogs((cur) => {
            const sig = (logs: typeof cur) => logs.map((l) => `${l.id}:${l.seq}:${l.sentAt}`).sort().join("|");
            return sig(cur) === sig(data.logs) ? cur : data.logs;
          });
        }
      } catch {
        // network blip — next tick retries
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [event.id]);

  async function deleteLog(logId: string) {
    setDeletedLogs((prev) => new Set(prev).add(logId));
    try {
      const res = await fetch(`/api/events/${event.id}/spot-log`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logId }),
      });
      if (res.ok) await loadOperations(selectedDay || operations?.selectedDay || "");
    } catch {
      // the next lightweight poll reconciles the server state
    }
  }
  const [course, setCourse] = useLiveState(event.course);
  const [courseLoadError, setCourseLoadError] = useState(false);
  const [editing, setEditing] = useState<EditingPosition | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedGpxLogId, setSelectedGpxLogId] = useState<string | null>(null);
  const [showCourse, setShowCourse] = useState(true);
  /** Point under the elevation-chart cursor — mirrored as a dot on the map */
  const [hoverPt, setHoverPt] = useState<{ lat: number; lng: number } | null>(null);
  const [showPositions, setShowPositions] = useState(true);
  const [showGpxLogs, setShowGpxLogs] = useState(true);
  const [showHandLogs, setShowHandLogs] = useState(true);
  const [showLsLogs, setShowLsLogs] = useState(true);
  const [hiddenLegIndexes, setHiddenLegIndexes] = useState<Set<number>>(new Set());
  const [submissionFilter, setSubmissionFilter] = useState<"all" | SubmissionState>("all");
  const [layersOpen, setLayersOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportCourse, setExportCourse] = useState(true);
  const [exportPositions, setExportPositions] = useState(true);
  const [exportReports, setExportReports] = useState(false);
  const [exportSelectedOnly, setExportSelectedOnly] = useState(false);
  const layersButtonRef = useRef<HTMLElement>(null);
  const exportButtonRef = useRef<HTMLElement>(null);
  const [showPreSpots, setShowPreSpots] = useState(true);
  const [showAddedSpots, setShowAddedSpots] = useState(true);
  const [addMode, setAddMode] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [gpxError, setGpxError] = useState("");
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importingKmz, setImportingKmz] = useState(false);
  const [kmzError, setKmzError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const kmzInput = useRef<HTMLInputElement>(null);

  // Lazy course geometry: the workspace shell and routine PATCH/poll responses
  // intentionally omit this large embedded object. Fetch it only when this tab
  // is actually opened, and preserve the server revision metadata so background
  // event sync can tell an unchanged cache from a real remote course edit.
  // loading is derived: a course that is still omitted and has not failed is
  // by definition still being fetched — no state write is needed for it.
  const courseLoadState: "idle" | "loading" | "error" = !event.courseOmitted ? "idle" : courseLoadError ? "error" : "loading";
  useEffect(() => {
    if (!event.courseOmitted) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/events/${event.id}/course`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Course could not be loaded");
        if (cancelled) return;
        if (data.course) {
          setEvent((cur) => {
            if ((cur.courseUpdatedAt || "") !== (data.courseUpdatedAt || "")) return cur;
            return {
              ...cur,
              course: data.course,
              courseOmitted: false,
              courseUpdatedAt: data.courseUpdatedAt || "",
              courseFileName: data.courseFileName || "",
            };
          });
        }
      } catch {
        if (!cancelled) setCourseLoadError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [event.id, event.courseOmitted, event.courseUpdatedAt, setEvent]);

  // Operational deep links focus a position without opening its editor or
  // changing data. The row is selected on the map and scrolled into view once.
  useEffect(() => {
    if (!focusTarget || !positions.some((p) => p.id === focusTarget)) return;
    const locate = window.setTimeout(() => {
      setSelectedId(focusTarget);
      const el = document.querySelector<HTMLElement>(`[data-course-position="${CSS.escape(focusTarget)}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 100);
    return () => window.clearTimeout(locate);
  }, [focusTarget, focusNonce, positions]);

  const legs = useMemo(() => course?.legs || [], [course]);
  // Bike Race = obstacle-style course but no KMZ import / pre-spots
  const noKmz = /bike\s*race/i.test(event.type);
  const showPreSpotUI = !noKmz && preSpots.length > 0;
  // Bike Race + Obstacle Race: new spots auto-add to the tactic list
  const autoTacticSpot = /bike\s*race|obstacle/i.test(event.type);
  const visibleLegs = useMemo(() => legs.filter((_, i) => !hiddenLegIndexes.has(i)), [legs, hiddenLegIndexes]);
  const operationsRows = useMemo(() => operations?.positions || [], [operations]);
  const positionSummaries = useMemo(() => {
    const map = new Map<string, ReturnType<typeof summarizePosition>>();
    for (const position of positions) map.set(position.id, summarizePosition(position, operationsRows));
    return map;
  }, [positions, operationsRows]);
  const effectiveDay = selectedDay || operations?.selectedDay || "";
  const normalizedLogEntries = useMemo(
    // The lightweight spot-log poll can be newer than the full event mirror, so
    // run the same authoritative normalization over that newest append-only set.
    () => normalizeOperationsReports({ ...event, locationLogs: liveLogs }),
    [event, liveLogs]
  );
  // One shared log→position matcher for the map markers AND the audit table.
  // Deriving markers from a different (operations-row-only) path let the two
  // surfaces disagree whenever a report matched loosely by position id/spot
  // but not through the selected day's tactic rows.
  const entryPositionLookup = useMemo(() => {
    const rowsByPosition = new Map<string, OperationsPosition[]>();
    for (const [posId, summary] of positionSummaries) rowsByPosition.set(posId, summary.rows);
    return buildEntryPositionLookup(positions, rowsByPosition);
  }, [positions, positionSummaries]);
  const mapReports = useMemo((): CourseMapFix[] => {
    if (!showGpxLogs) return [];
    const tz = operations?.timezone.tz || "";
    const reliableTz = operations?.timezone.reliable === true;
    const out: CourseMapFix[] = [];
    for (const entry of normalizedLogEntries) {
      if (entry.assignmentDay !== effectiveDay || deletedLogs.has(entry.log.id)) continue;
      const l = entry.log;
      if (!finiteCoord(l.lat) || !finiteCoord(l.lng)) continue;
      if (l.type === "ls" ? !showLsLogs : !showHandLogs) continue;
      const pos = matchEntryPosition(entry, entryPositionLookup);
      out.push({
        id: l.id,
        spot: l.spot,
        acronym: l.acronym,
        photographerName: l.photographerName,
        type: l.type,
        lsIndex: l.lsIndex ?? null,
        seq: l.seq,
        label: l.label,
        lat: l.lat as number,
        lng: l.lng as number,
        accuracy: typeof l.accuracy === "number" && Number.isFinite(l.accuracy) ? l.accuracy : null,
        sentAt: entry.sentAt,
        distanceToPlannedM: pos && pos.lat !== null && pos.lng !== null ? haversineM(pos.lat, pos.lng, l.lat as number, l.lng as number) : null,
        sentAtEventLabel: tableInstantLabel(l.sentAt, tz, reliableTz),
      });
    }
    return out;
  }, [normalizedLogEntries, effectiveDay, deletedLogs, showGpxLogs, showHandLogs, showLsLogs, entryPositionLookup, operations]);
  const filteredPositions = useMemo(
    () => positions.filter((p) => submissionFilter === "all" || positionSummaries.get(p.id)?.state === submissionFilter),
    [positions, positionSummaries, submissionFilter]
  );

  function downloadCourseExport(format: "gpx" | "kml") {
    const params = new URLSearchParams({
      format,
      course: exportCourse ? "1" : "0",
      positions: exportPositions ? "1" : "0",
      reports: exportReports ? "1" : "0",
    });
    if (effectiveDay) params.set("day", effectiveDay);
    if (exportPositions && exportSelectedOnly && selectedId) params.set("positionIds", selectedId);
    const a = document.createElement("a");
    a.href = `/api/events/${event.id}/course-export?${params.toString()}`;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setExportOpen(false);
  }

  function selectPosition(id: string, scrollRow = false) {
    setSelectedId(id);
    if (scrollRow) {
      window.setTimeout(() => {
        document.querySelector<HTMLElement>(`[data-course-position="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 30);
    }
  }

  function selectGpxLog(id: string) {
    setSelectedGpxLogId(id);
    window.setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-gpx-log-entry="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 30);
  }

  // ── persistence ──────────────────────────────────────────────────────────
  async function savePositions(next: Position[]) {
    setPositions(next);
    await patch({ positions: next });
  }

  // ── Pre-spots (imported from KMZ) ────────────────────────────────────────
  async function savePreSpots(next: PreSpot[]) {
    setPreSpots(next);
    await patch({ preSpots: next });
  }

  /** Unzip a .kmz in the browser and pull every Point placemark into preSpots */
  async function importKmz(file: File) {
    setKmzError("");
    setImportingKmz(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = unzipSync(bytes);
      const kmlName = Object.keys(entries).find((n) => n.toLowerCase().endsWith(".kml"));
      if (!kmlName) throw new Error();
      const kmlText = strFromU8(entries[kmlName]);
      const doc = new DOMParser().parseFromString(kmlText, "application/xml");
      if (doc.querySelector("parsererror")) throw new Error();
      const found: PreSpot[] = [];
      const foundLegs: CourseLeg[] = [];
      doc.querySelectorAll("Placemark").forEach((pm) => {
        const name = pm.querySelector("name")?.textContent?.trim() || "";
        const pt = pm.querySelector("Point coordinates")?.textContent?.trim();
        if (pt) {
          const [lng, lat] = pt.split(",").map(Number);
          if (!isFinite(lat) || !isFinite(lng)) return;
          found.push({ id: `${Date.now()}-${found.length}`, name: name || `Spot ${found.length + 1}`, lat, lng });
          return;
        }
        // LineString / MultiGeometry path → course leg
        const line = pm.querySelector("LineString coordinates, MultiGeometry coordinates")?.textContent?.trim();
        if (!line) return;
        const raw = line
          .split(/\s+/)
          .map((c) => {
            const [ln, la, el] = c.split(",").map(Number);
            if (!isFinite(la) || !isFinite(ln)) return null;
            return { lat: la, lng: ln, ele: isFinite(el) ? el : undefined };
          })
          .filter((c): c is { lat: number; lng: number; ele: number | undefined } => !!c);
        const leg = buildLeg(name || `Path ${foundLegs.length + 1}`, raw);
        if (leg) foundLegs.push({ ...leg, source: "kmz" });
      });
      if (!found.length && !foundLegs.length) {
        setKmzError("No pin spots or paths found in this KMZ file.");
        return;
      }
      const keptLegs = (course?.legs || []).filter((l) => l.source !== "kmz");
      if (foundLegs.length || keptLegs.length !== (course?.legs || []).length) {
        // Re-import replaces prior KMZ legs; legs from GPX uploads stay
        const nextCourse = {
          fileName: file.name,
          updatedAt: new Date().toISOString(),
          legs: [...keptLegs, ...foundLegs],
        };
        setCourse(nextCourse);
        await patch({ course: nextCourse });
      }
      // Re-import replaces the whole pre-spot list
      await savePreSpots(found);
    } catch {
      setKmzError("Couldn't read that file — make sure it's a valid .kmz export.");
    } finally {
      setImportingKmz(false);
      if (kmzInput.current) kmzInput.current.value = "";
    }
  }

  /** Promote a pre-spot into the position list and flag it as added */
  async function addPreSpot(ps: PreSpot) {
    const p = newPosition(ps.lat, ps.lng);
    p.photographer = ps.name; // spot name
    p.mapLink = spotMapUrl(ps.lat, ps.lng);
    let newId = ps.name.trim() || p.id;
    for (let n = 2; positions.some((x) => x.id === newId); n++) newId = `${ps.name} (${n})`;
    p.id = newId;
    const { __isNew, ...clean } = p;
    void __isNew;
    const nextPositions = [...positions, clean];
    const nextPre = preSpots.map((s) => (s.id === ps.id ? { ...s, added: true } : s));
    setPositions(nextPositions);
    setPreSpots(nextPre);
    if (autoTacticSpot) {
      const tactic = [
        ...(event.tactic || []),
        {
          id: uid(),
          spot: clean.photographer || clean.id,
          photographer: "",
          lens: "",
          arrival: "",
          mapLink: clean.mapLink || "",
          note: "",
          color: "",
          ls: "",
        },
      ];
      await patch({ positions: nextPositions, preSpots: nextPre, tactic });
    } else {
      await patch({ positions: nextPositions, preSpots: nextPre });
    }
  }

  async function removePreSpot(id: string) {
    await savePreSpots(preSpots.filter((s) => s.id !== id));
  }

  // ── GPX upload ───────────────────────────────────────────────────────────
  async function uploadGpx(files: File[]) {
    setGpxError("");
    setUploading(true);
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        // merge=1 appends the file's legs to any existing course
        fd.append("merge", "1");
        const res = await fetch(`/api/events/${event.id}/gpx`, { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          setGpxError(data.error || `Unable to parse ${file.name}. Check that it is a valid GPX file.`);
          continue;
        }
        setCourse(data.event.course);
        setPositions(data.event.positions);
      }
    } catch {
      setGpxError("Upload failed. Please try again.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function updateLeg(i: number, patchLeg: { color?: string; name?: string }) {
    if (!course) return;
    const next = {
      ...course,
      legs: course.legs.map((l, j) => (j === i ? { ...l, ...patchLeg } : l)),
    };
    setCourse(next);
    await patch({ course: next });
  }

  async function removeLeg(i: number) {
    if (!course) return;
    const next = { ...course, legs: course.legs.filter((_, j) => j !== i) };
    setCourse(next);
    setHiddenLegIndexes(new Set());
    await patch({ course: next });
  }

  const round1 = (n: number) => Math.round(n * 10) / 10;

  // ── editing ──────────────────────────────────────────────────────────────
  function nextSpotId(existing: Position[]): string {
    let n = existing.length + 1;
    while (existing.some((p) => p.id === `S${n}`)) n++;
    return `S${n}`;
  }

  /** Distances + sport derived from the course for given coords (empty if none). */
  function deriveFromCourse(lat: number | null, lng: number | null): { distances: number[]; sport: Position["sport"] } {
    const analysis =
      legs.length && lat !== null && lng !== null ? analyzePosition(legs, lat, lng) : null;
    return {
      distances: analysis?.candidates?.length
        ? analysis.candidates.map((c) => round1(c.km))
        : analysis
          ? [round1(analysis.nearestKm)]
          : [],
      sport:
        analysis?.candidates?.[0]?.sport ||
        legs[analysis?.nearestLeg ?? 0]?.sport ||
        "other",
    };
  }

  function newPosition(lat?: number, lng?: number): EditingPosition {
    // Auto-derive distances/sport from the course when coords are known
    const { distances, sport } = deriveFromCourse(lat ?? null, lng ?? null);
    return {
      id: nextSpotId(positions),
      photographer: "", // repurposed as the free-text spot name
      sport,
      section: "",
      distances,
      lat: lat ?? null,
      lng: lng ?? null,
      mapLink: lat !== undefined && lng !== undefined ? spotMapUrl(lat, lng) : "",
      notes: "",
      status: "draft",
      images: [],
      __isNew: true,
    };
  }

  const [uploadingImgs, setUploadingImgs] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  /** Upload scouting photos → hidden event files; URLs stored on the position */
  async function uploadSpotImages(files: FileList | null) {
    if (!files?.length || !editing) return;
    setUploadingImgs(true);
    setResolveError("");
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", f);
        fd.append("eventId", event.id);
        fd.append("category", "scouting");
        fd.append("hidden", "1");
        fd.append("description", editing.photographer || editing.id);
        const res = await fetch("/api/files", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          setResolveError(data.error || "Image upload failed.");
          continue;
        }
        setEditing((cur) =>
          cur ? { ...cur, images: [...(cur.images || []), data.file.url] } : cur
        );
      }
    } finally {
      setUploadingImgs(false);
      if (imgInputRef.current) imgInputRef.current.value = "";
    }
  }

  /** Paste a maps link → try local extraction, else ask the server to resolve it */
  async function resolveMapLink(url: string, base: EditingPosition) {
    setResolveError("");
    const direct = extractCoords(url) || parseLatLngText(url);
    if (direct) {
      const { distances, sport } = deriveFromCourse(direct.lat, direct.lng);
      setEditing({ ...base, mapLink: url, lat: direct.lat, lng: direct.lng, distances, sport });
      return;
    }
    if (!url.trim()) {
      setEditing({ ...base, mapLink: url });
      return;
    }
    setResolving(true);
    try {
      const res = await fetch("/api/parse-location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: [{ url }] }),
      });
      const data = await res.json();
      const r = data.results?.[0];
      if (r?.ok && r.lat !== null && r.lat !== undefined) {
        const { distances, sport } = deriveFromCourse(r.lat, r.lng);
        setEditing({ ...base, mapLink: url, lat: r.lat, lng: r.lng, distances, sport });
      } else {
        setEditing({ ...base, mapLink: url });
        setResolveError("Couldn't get coordinates from this link — enter lat/lng manually.");
      }
    } catch {
      setEditing({ ...base, mapLink: url });
      setResolveError("Couldn't resolve link — enter lat/lng manually.");
    } finally {
      setResolving(false);
    }
  }

  async function saveEditing() {
    if (!editing) return;
    const { __isNew, latText, lngText, ...clean } = editing;
    void __isNew;
    if (latText !== undefined) {
      const v = latText.trim() === "" ? NaN : parseFloat(latText);
      clean.lat = isFinite(v) ? v : null;
    }
    if (lngText !== undefined) {
      const v = lngText.trim() === "" ? NaN : parseFloat(lngText);
      clean.lng = isFinite(v) ? v : null;
    }
    const derived = deriveFromCourse(clean.lat, clean.lng);
    if (derived.distances.length) {
      clean.distances = derived.distances;
      clean.sport = derived.sport;
    }
    // Spot ID mirrors the spot name; append a counter if another spot has it
    const base = clean.photographer.trim() || clean.id;
    let newId = base;
    for (let n = 2; positions.some((p) => p.id === newId && p.id !== editing.id); n++) {
      newId = `${base} (${n})`;
    }
    clean.id = newId;
    // Store a canonical exact-pin link — a pasted /place/ URL makes Google Maps
    // re-resolve to a nearby named place instead of the intended coordinates.
    const linkCoords = extractCoords(clean.mapLink || "");
    if (linkCoords) clean.mapLink = spotMapUrl(linkCoords.lat, linkCoords.lng);
    const next = editing.__isNew
      ? [...positions, clean]
      : positions.map((p) => (p.id === editing.id ? clean : p));
    // Bike Race / Obstacle Race: new spots go straight into the tactic list
    if (editing.__isNew && autoTacticSpot) {
      const tactic = [
        ...(event.tactic || []),
        {
          id: uid(),
          spot: clean.photographer || clean.id,
          photographer: "",
          lens: "",
          arrival: "",
          mapLink: clean.mapLink || (clean.lat != null && clean.lng != null ? spotMapUrl(clean.lat, clean.lng) : ""),
          note: "",
          color: "",
          ls: "",
        },
      ];
      setPositions(next);
      await patch({ positions: next, tactic });
    } else {
      await savePositions(next);
    }
    setEditing(null);
  }

  function removePosition(id: string) {
    const removed = positions.find((p) => p.id === id);
    const nextPositions = positions.filter((p) => p.id !== id);
    setPositions(nextPositions);
    if (selectedId === id) setSelectedId(null);
    const fields: Record<string, unknown> = { positions: nextPositions };
    // Bike/Obstacle: removing a spot also drops it from the tactic list
    if (autoTacticSpot && removed) {
      const spotName = removed.photographer || removed.id;
      fields.tactic = (event.tactic || []).filter(
        (r) => r.spot !== spotName && r.spot !== removed.id
      );
    }
    // If the spot came from a pre-spot, mark it available again
    const ps = removed
      ? preSpots.find(
          (s) => s.added && s.lat === removed.lat && s.lng === removed.lng && (s.name === removed.photographer || s.name === removed.id.replace(/ \(\d+\)$/, ""))
        )
      : undefined;
    if (ps) {
      const nextPre = preSpots.map((s) => (s.id === ps.id ? { ...s, added: false } : s));
      setPreSpots(nextPre);
      fields.preSpots = nextPre;
    }
    patch(fields);
  }

  // ── copy helpers ─────────────────────────────────────────────────────────
  const lineFor = (p: Position) =>
    `${p.photographer || p.id} — ${fmtDistances(p.distances)}`;

  async function copyAll() {
    const text = positions.map(lineFor).join("\n");
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  }

  async function exportTxt() {
    const text = `${event.name} — Position list\nGenerated ${new Date().toLocaleString()}\n\n${positions.map(lineFor).join("\n")}\n`;
    const blob = new Blob([text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${event.name.replace(/[^a-z0-9]+/gi, "-")}-positions.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function exportCsv() {
    const rows = [
      ["id", "photographer", "sport", "section", "distances_km", "lat", "lng", "map_link", "notes", "status"],
      ...positions.map((p) => [
        p.id, p.photographer, p.sport, p.section,
        [...new Set(p.distances.map((d) => +d.toFixed(1)))].sort((a, b) => a - b).join(" / "), p.lat ?? "", p.lng ?? "", p.mapLink, p.notes, p.status,
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${event.name.replace(/[^a-z0-9]+/gi, "-")}-positions.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const analysis: PositionAnalysis | null =
    editing && legs.length && editing.lat !== null && editing.lng !== null
      ? analyzePosition(legs, editing.lat, editing.lng)
      : null;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* ── GPX / Course ── */}
      <Card>
        <CardHeader
          title="GPX course"
          icon={<Route size={15} className="text-blue-600" />}
          action={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <input
                ref={fileInput}
                type="file"
                accept=".gpx,.xml"
                multiple
                className="hidden"
                onChange={(e) => e.target.files?.length && uploadGpx(Array.from(e.target.files))}
              />
              <span ref={layersButtonRef} className="inline-flex">
                <Button size="sm" variant="outline" onClick={() => setLayersOpen((o) => !o)}>
                  <Layers size={14} /> Layers
                </Button>
              </span>
              <AnchoredPopover open={layersOpen} anchor={layersButtonRef} onClose={() => setLayersOpen(false)} className="w-72 p-3">
                <div className="text-xs font-bold text-slate-900">Map layers</div>
                <div className="mt-2 space-y-2 text-sm text-slate-700">
                  <label className="flex min-h-8 items-center gap-2">
                    <input type="checkbox" checked={showCourse} onChange={(e) => setShowCourse(e.target.checked)} className="h-4 w-4 accent-blue-600" />
                    <span>Course route</span>
                  </label>
                  {legs.length > 0 && (
                    <div className="ml-6 space-y-1.5 border-l border-slate-200 pl-3">
                      {legs.map((leg, i) => (
                        <label key={`${i}:${leg.name}`} className="flex min-h-7 items-center gap-2 text-xs">
                          <input
                            type="checkbox"
                            checked={!hiddenLegIndexes.has(i)}
                            onChange={(e) => setHiddenLegIndexes((cur) => {
                              const next = new Set(cur);
                              if (e.target.checked) next.delete(i); else next.add(i);
                              return next;
                            })}
                            className="h-4 w-4 accent-blue-600"
                          />
                          <span className="h-2 w-5 rounded-full" style={{ background: leg.color || SPORT_META[leg.sport]?.line || SPORT_META.other.line }} />
                          <span className="truncate">{leg.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                  <label className="flex min-h-8 items-center gap-2">
                    <input type="checkbox" checked={showPositions} onChange={(e) => setShowPositions(e.target.checked)} className="h-4 w-4 accent-blue-600" />
                    <span>Planned positions</span>
                  </label>
                  <label className="flex min-h-8 items-center gap-2">
                    <input type="checkbox" checked={showGpxLogs} onChange={(e) => setShowGpxLogs(e.target.checked)} className="h-4 w-4 accent-blue-600" />
                    <span>One-shot submissions</span>
                  </label>
                  <div className="ml-6 space-y-1.5 border-l border-slate-200 pl-3">
                    <label className="flex min-h-7 items-center gap-2 text-xs">
                      <input type="checkbox" checked={showHandLogs} onChange={(e) => setShowHandLogs(e.target.checked)} className="h-4 w-4 accent-blue-600" />
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-[8px] font-bold text-white">HC</span>
                      Hand-camera fixes
                    </label>
                    <label className="flex min-h-7 items-center gap-2 text-xs">
                      <input type="checkbox" checked={showLsLogs} onChange={(e) => setShowLsLogs(e.target.checked)} className="h-4 w-4 accent-amber-600" />
                      <span className="flex h-4 w-4 items-center justify-center rounded bg-amber-600 text-[8px] font-bold text-white">LS</span>
                      LS fixes
                    </label>
                  </div>
                  {showPreSpotUI && (
                    <>
                      <label className="flex min-h-8 items-center gap-2">
                        <input type="checkbox" checked={showPreSpots} onChange={(e) => setShowPreSpots(e.target.checked)} className="h-4 w-4 accent-slate-500" />
                        <span>Pre-spots</span>
                      </label>
                      <label className="flex min-h-8 items-center gap-2">
                        <input type="checkbox" checked={showAddedSpots} onChange={(e) => setShowAddedSpots(e.target.checked)} className="h-4 w-4 accent-green-600" />
                        <span>Added pre-spots</span>
                      </label>
                    </>
                  )}
                </div>
              </AnchoredPopover>
              <span ref={exportButtonRef} className="inline-flex">
                <Button size="sm" variant="outline" onClick={() => setExportOpen((o) => !o)}>
                  <Download size={14} /> Export
                </Button>
              </span>
              <AnchoredPopover open={exportOpen} anchor={exportButtonRef} onClose={() => setExportOpen(false)} className="w-80 p-3">
                <div className="text-xs font-bold text-slate-900">Authorized map export</div>
                <p className="mt-1 text-[11px] leading-4 text-slate-500">
                  Exports use the selected event day. Private one-shot submissions are included only when explicitly checked and are never public.
                </p>
                <div className="mt-2 space-y-2 text-sm text-slate-700">
                  <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={exportCourse} onChange={(e) => setExportCourse(e.target.checked)} className="h-4 w-4 accent-blue-600" />Course geometry</label>
                  <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={exportPositions} onChange={(e) => setExportPositions(e.target.checked)} className="h-4 w-4 accent-blue-600" />Planned positions</label>
                  <label className="ml-6 flex min-h-8 items-start gap-2 text-xs">
                    <input type="checkbox" checked={exportSelectedOnly} disabled={!exportPositions || !selectedId} onChange={(e) => setExportSelectedOnly(e.target.checked)} className="mt-0.5 h-4 w-4 accent-blue-600" />
                    <span className={cn(!exportPositions || !selectedId ? "text-slate-400" : "text-slate-700")}>Only the selected position{selectedId ? `: ${positions.find((p) => p.id === selectedId)?.photographer || selectedId}` : " (none selected)"}</span>
                  </label>
                  <label className="flex min-h-8 items-start gap-2"><input type="checkbox" checked={exportReports} onChange={(e) => setExportReports(e.target.checked)} className="mt-1 h-4 w-4 accent-blue-600" /><span>One-shot submissions <span className="block text-[11px] text-slate-500">TL/admin private location data</span></span></label>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="accent" onClick={() => downloadCourseExport("gpx")}>GPX</Button>
                  <Button size="sm" variant="outline" onClick={() => downloadCourseExport("kml")}>KML</Button>
                </div>
              </AnchoredPopover>
              <Button
                size="sm"
                variant="accent"
                loading={uploading}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={14} /> {course ? "Add GPX" : "Upload GPX"}
              </Button>
              {!noKmz && (
                <>
                  <input
                    ref={kmzInput}
                    type="file"
                    accept=".kmz"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && importKmz(e.target.files[0])}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    loading={importingKmz}
                    onClick={() => kmzInput.current?.click()}
                    title="Import pinned spots from a Google Earth .kmz file"
                  >
                    <MapPin size={14} /> Import KMZ
                  </Button>
                </>
              )}
            </div>
          }
        />
        <div className="p-4">
          {gpxError && <Notice kind="error" className="mb-3">{gpxError}</Notice>}
          {kmzError && <Notice kind="error" className="mb-3">{kmzError}</Notice>}
          {course || positions.length > 0 || preSpots.length > 0 ? (
            <>
              {course && (
                <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{course.fileName}</span>
                </div>
              )}
              <div className="mb-3 space-y-1.5">
                {legs.map((l, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <LegColorPicker
                      color={l.color || SPORT_META[l.sport]?.line || SPORT_META.other.line}
                      onPick={(c) => updateLeg(i, { color: c })}
                    />
                    <div className="w-40 shrink-0">
                      <Input
                        value={l.name}
                        onChange={(e) => {
                          const next = { ...course!, legs: course!.legs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) };
                          setCourse(next);
                        }}
                        onBlur={(e) => updateLeg(i, { name: e.target.value })}
                        className="h-7 w-full text-xs"
                      />
                    </div>
                    <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {SPORT_META[l.sport]?.label || l.sport}
                    </span>
                    <span className="whitespace-nowrap text-xs text-slate-500">{l.distanceKm.toFixed(1)} km</span>
                    <button
                      onClick={() => removeLeg(i)}
                      title="Remove this GPX track"
                      className="ml-auto rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
              {operationsError && <Notice kind="error" className="mb-3">{operationsError} Map geometry and planned positions remain available.</Notice>}
              <CourseMap
                legs={visibleLegs}
                positions={positions}
                hoverPoint={hoverPt}
                gpxLogs={mapReports}
                preSpots={noKmz ? [] : preSpots.filter(
                  (s) => (s.added && showAddedSpots) || (!s.added && showPreSpots)
                )}
                showCourse={showCourse}
                showPositions={showPositions}
                selectedId={selectedId}
                selectedGpxLogId={selectedGpxLogId}
                onSelectPosition={(id) => selectPosition(id, true)}
                onSelectGpxLog={selectGpxLog}
                onMapClick={(lat, lng) => {
                  if (addMode) {
                    setEditing(newPosition(lat, lng));
                    setAddMode(false);
                  }
                }}
              />
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600" data-testid="course-map-legend">
                <span className="inline-flex items-center gap-1.5"><span className="h-1 w-6 rounded-full bg-blue-600 ring-2 ring-white" />Course leg</span>
                <span className="inline-flex items-center gap-1.5"><span className="rounded bg-slate-600 px-1.5 py-0.5 text-[9px] font-bold text-white">spot</span>Planned position</span>
                <span className="inline-flex items-center gap-1.5"><span className="flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-[8px] font-bold text-white ring-1 ring-white">HC</span>Latest hand-camera fix</span>
                <span className="inline-flex items-center gap-1.5"><span className="flex h-4 w-4 items-center justify-center rounded bg-amber-600 text-[8px] font-bold text-white ring-1 ring-white">LS</span>Latest LS fix</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-3 w-5 rounded-sm border-2 border-amber-400" />Selected</span>
                <span className="text-slate-400">One-shot reports only — not live tracking.</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {addMode
                  ? "Click anywhere on the map to place a new spot."
                  : "Click a planned marker to select its details; use Edit in the list to change it."}
              </p>
              {/* Elevation profile per course — only for legs whose GPX had <ele> */}
              {legs.some((l) => l.points.some((p) => p.ele !== undefined)) && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setChartOpen((o) => !o)}
                    className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800"
                  >
                    {chartOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    Elevation charts {chartOpen ? "" : "(collapsed)"}
                  </button>
                  {chartOpen && (
                    <div className="space-y-2">
                      {legs.map((l, i) => (
                        <ElevationChart
                          key={i}
                          name={l.name}
                          color={l.color || SPOT_COLORS[i % SPOT_COLORS.length]}
                          points={l.points}
                          onHover={setHoverPt}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <Empty
              icon={<Route size={26} />}
              title={courseLoadState === "loading" ? "Loading course…" : courseLoadState === "error" ? "Course could not be loaded" : "No course uploaded"}
              hint={courseLoadState === "loading" ? "Large GPX geometry is loaded only when this tab is opened." : courseLoadState === "error" ? "Check your connection, then leave and reopen this tab to retry." : "Upload the .gpx course files (swim, bike, run…) — they combine into one map, and you can recolor each track."}
              action={
                <Button size="sm" variant="accent" loading={uploading} onClick={() => fileInput.current?.click()}>
                  <Upload size={14} /> Upload GPX
                </Button>
              }
            />
          )}
        </div>
      </Card>

      {/* ── Position list ── */}
      <Card>
        <CardHeader
          title={`Position list (${positions.length})`}
          icon={<ListChecks size={15} className="text-blue-600" />}
          action={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                Day
                <Select
                  value={effectiveDay}
                  onChange={(e) => setSelectedDay(e.target.value)}
                  disabled={!operations?.days?.length}
                  className="h-8 w-40 text-xs"
                  aria-label="Event day for submission review"
                >
                  {(operations?.days || []).map((d) => (
                    <option key={d.date} value={d.date}>Day {d.index + 1} · {d.date}</option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                Status
                <Select
                  value={submissionFilter}
                  onChange={(e) => setSubmissionFilter(e.target.value as "all" | SubmissionState)}
                  className="h-8 w-44 text-xs"
                  aria-label="Filter positions by submission state"
                >
                  <option value="all">All positions</option>
                  <option value="submitted">Submitted</option>
                  <option value="partially-submitted">Partially submitted</option>
                  <option value="not-submitted">Not submitted</option>
                  <option value="unassigned">No expected hand report</option>
                  <option value="not-in-day-plan">Not in selected day</option>
                </Select>
              </label>
              <Button size="sm" variant={addMode ? "accent" : "outline"} onClick={() => setAddMode((m) => !m)}>
                <Crosshair size={14} /> {addMode ? "Click map…" : "Place on map"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(newPosition())}>
                <Plus size={14} /> Add
              </Button>
              <Button size="sm" variant="outline" onClick={exportTxt} disabled={!positions.length}>
                TXT
              </Button>
              <Button size="sm" variant="outline" onClick={exportCsv} disabled={!positions.length}>
                CSV
              </Button>
              <Button size="sm" variant="primary" onClick={copyAll} disabled={!positions.length}>
                {copiedAll ? <Check size={14} /> : <Copy size={14} />}
                {copiedAll ? "Copied!" : "Copy all"}
              </Button>
            </div>
          }
        />
        <div className="divide-y divide-slate-100">
          {positions.length === 0 && (
            <div className="p-4">
              <Empty
                icon={<MapPin size={26} />}
                title="No spots yet"
                hint="Add a spot or place one directly on the course map."
              />
            </div>
          )}
          {positions.length > 0 && filteredPositions.length === 0 && (
            <div className="p-4">
              <Empty
                icon={<MapPin size={26} />}
                title="No positions match this filter"
                hint="Choose another submission status or event day."
              />
            </div>
          )}
          {filteredPositions.map((p) => {
            const meta = SPORT_META[p.sport] || SPORT_META.other;
            const summary = positionSummaries.get(p.id);
            const state = summary?.state || "not-in-day-plan";
            return (
              <div
                key={p.id}
                data-course-position={p.id}
                className={cn(
                  "flex flex-wrap items-center gap-2 px-4 py-2.5",
                  selectedId === p.id && "bg-blue-50/60"
                )}
              >
                <button
                  type="button"
                  onClick={() => selectPosition(p.id)}
                  className="flex min-h-6 max-w-full items-center rounded px-2 text-left text-[11px] font-bold leading-4 whitespace-normal text-white [overflow-wrap:anywhere] outline-offset-2 hover:ring-2 hover:ring-blue-300 focus-visible:ring-2 focus-visible:ring-blue-500"
                  style={{ background: meta.hex }}
                  title={`Select ${p.photographer || p.id} on the map`}
                >
                  {p.photographer || p.id}
                </button>
                <span className="font-mono text-xs text-slate-500">{fmtDistances(p.distances)}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400">
                  {p.lat !== null && p.lng !== null ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : "planned coordinates missing"}
                </span>
                {(p.images?.length ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                    <ImagePlus size={10} /> {p.images!.length}
                  </span>
                )}
                {p.status === "confirmed" ? (
                  <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700">confirmed</Badge>
                ) : (
                  <Badge className="border-slate-200 bg-slate-50 text-slate-500">draft</Badge>
                )}
                <Badge className={submissionTone(state)}>{operationsLoading && !operations ? "loading" : submissionStateLabel(state)}</Badge>
                {summary && summary.expectedHandAcronyms.length > 0 && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                    HC {summary.submittedExpectedAcronyms.length}/{summary.expectedHandAcronyms.length}
                  </span>
                )}
                {summary && summary.lsReports.length > 0 && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                    LS {summary.lsReports.length}
                  </span>
                )}
                {p.lat !== null && p.lng !== null && legs.length > 0 && (() => {
                  const perLeg = kmByLeg(legs, p.lat, p.lng);
                  if (!perLeg.length) return null;
                  return (
                    <div className="basis-full pl-1 text-[11px] leading-4 text-slate-400">
                      {perLeg.map(([n, ks]) => (
                        <div key={n}>
                          <span className="font-semibold text-slate-500">{n} map:</span>{" "}
                          {ks.map((k) => `${k} km`).join(" / ")}
                        </div>
                      ))}
                    </div>
                  );
                })()}
                <div className="flex items-center gap-1">
                  {p.distances.length > 0 && (
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(fmtDistances(p.distances)).catch(() => {});
                        setCopiedId(p.id);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {copiedId === p.id ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                      {copiedId === p.id ? "Copied" : "Copy KM info"}
                    </button>
                  )}
                  {p.lat !== null && p.lng !== null && (
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(`${p.lat}, ${p.lng}`).catch(() => {});
                        setCopiedId(`g:${p.id}`);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {copiedId === `g:${p.id}` ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                      {copiedId === `g:${p.id}` ? "Copied" : "Copy coordinates"}
                    </button>
                  )}
                  {p.lat !== null && p.lng !== null && (
                    <a
                      title="Open in Maps"
                      href={spotMapUrl(p.lat, p.lng)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <ExternalLink size={14} />
                    </a>
                  )}
                  <button title="Edit" onClick={() => setEditing({ ...p })} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <Pencil size={14} />
                  </button>
                  <button title="Delete" onClick={() => removePosition(p.id)} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600">
                    <Trash2 size={14} />
                  </button>
                </div>
                {selectedId === p.id && summary && (
                  <PositionComparisonDetails
                    position={p}
                    summary={summary}
                    dayLabel={operations?.days.find((d) => d.date === effectiveDay)?.date || effectiveDay}
                    onDelete={(id) => void deleteLog(id)}
                  />
                )}
                {/* Photographer location log — every one-shot fix retained for
                    this spot, not just the latest operational projection. This
                    restores the pre-SG-12 audit table and adds the measured
                    straight-line offset from the planned position. */}
                {(() => {
                  const seenLogIds = new Set<string>();
                  const logs = normalizedLogEntries
                    .filter((entry) => {
                      if (entry.assignmentDay !== effectiveDay || deletedLogs.has(entry.log.id) || seenLogIds.has(entry.log.id)) return false;
                      const matches = matchEntryPosition(entry, entryPositionLookup)?.id === p.id;
                      if (matches) seenLogIds.add(entry.log.id);
                      return matches;
                    })
                    .map((entry) => entry.log);
                  if (!logs.length) return null;
                  const tz = operations?.timezone.tz || "";
                  const reliableTz = operations?.timezone.reliable === true;
                  return (
                    <div className="basis-full min-w-0" data-gpx-log-table={p.id}>
                      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        <span className="flex items-center gap-1.5"><MapPin size={10} className="text-blue-500" /> Photographer GPX log</span>
                        <span className="normal-case tracking-normal text-slate-400">selected-day one-shot submissions · not live tracking · straight-line offsets<span className="md:hidden"> · swipe sideways for full table</span></span>
                      </div>
                      <div className="overflow-x-auto rounded-md border border-slate-200">
                        <table className="w-full min-w-[760px] text-left text-[11px]">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              {([
                                ["log", "Log"],
                                ["who", "Photographer"],
                              ] as const).map(([k, label]) => (
                                <th key={k} className="px-2 py-1.5">
                                  <button type="button" onClick={() => toggleLogSort(k)} className="flex items-center gap-0.5 uppercase tracking-wide hover:text-slate-800">
                                    {label}
                                    <span className={logSort.key === k ? "text-blue-600" : "text-slate-300"}>
                                      {logSort.key === k && logSort.dir === -1 ? "▼" : "▲"}
                                    </span>
                                  </button>
                                </th>
                              ))}
                              <th className="px-2 py-1.5">Coordinates</th>
                              {legs.length > 0 && <th className="px-2 py-1.5">On course</th>}
                              <th className="px-2 py-1.5">Straight-line offset</th>
                              <th className="px-2 py-1.5">Accuracy</th>
                              <th className="px-2 py-1.5">
                                <button type="button" onClick={() => toggleLogSort("sent")} className="flex items-center gap-0.5 uppercase tracking-wide hover:text-slate-800">
                                  Sent
                                  <span className={logSort.key === "sent" ? "text-blue-600" : "text-slate-300"}>
                                    {logSort.key === "sent" && logSort.dir === -1 ? "▼" : "▲"}
                                  </span>
                                </button>
                              </th>
                              <th className="px-2 py-1.5" />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {[...logs].sort((a, b) => {
                              let cmp = 0;
                              if (logSort.key === "log") cmp = a.label.split(" - ")[0].localeCompare(b.label.split(" - ")[0]) || a.seq - b.seq;
                              else if (logSort.key === "who") cmp = (a.acronym + a.photographerName).localeCompare(b.acronym + b.photographerName);
                              else cmp = new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime();
                              return cmp * logSort.dir;
                            }).map((l) => {
                              const hasCoords = finiteCoord(l.lat) && finiteCoord(l.lng);
                              const perLeg = legs.length > 0 && hasCoords ? kmByLeg(legs, l.lat, l.lng) : [];
                              const offCourse = legs.length > 0 && hasCoords && perLeg.length === 0;
                              const hasAccuracy = typeof l.accuracy === "number" && Number.isFinite(l.accuracy);
                              const offsetM = hasCoords && p.lat !== null && p.lng !== null ? haversineM(p.lat, p.lng, l.lat, l.lng) : null;
                              return (
                                <tr
                                  key={l.id}
                                  data-gpx-log-entry={l.id}
                                  className={`${offCourse ? "bg-red-50/80 hover:bg-red-100/60" : "hover:bg-slate-50/60"} ${selectedGpxLogId === l.id ? "bg-blue-50 outline outline-1 outline-blue-300" : ""}`}
                                >
                                  <td className="whitespace-nowrap px-2 py-1.5 font-mono font-bold text-slate-800">
                                    <button type="button" onClick={() => selectGpxLog(l.id)} title="Show this one-shot report on the map" className="rounded-sm outline-none ring-blue-500/30 hover:text-blue-700 focus:ring-2">
                                      {l.label.split(" - ")[0]}{l.seq > 1 ? ` (#${l.seq})` : ""}
                                    </button>
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5 font-semibold text-slate-600">
                                    {l.acronym}{l.photographerName && l.photographerName !== l.acronym ? ` · ${l.photographerName}` : ""}
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5">
                                    {hasCoords ? (
                                      <a
                                        href={spotMapUrl(l.lat, l.lng)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-mono text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-500"
                                      >
                                        {l.lat.toFixed(5)}, {l.lng.toFixed(5)}
                                      </a>
                                    ) : (
                                      <span className="text-slate-400">unavailable</span>
                                    )}
                                  </td>
                                  {legs.length > 0 && (
                                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">
                                      {!hasCoords ? <span className="text-slate-400">unavailable</span> : perLeg.length
                                        ? perLeg.map(([n, ks]) => (
                                            <div key={n} className="leading-4">
                                              <span className="font-semibold text-slate-600">{n}:</span>{" "}
                                              {ks.map((k) => `${k} km`).join(" / ")}
                                            </div>
                                          ))
                                        : <span className="font-bold text-red-600">off course</span>}
                                    </td>
                                  )}
                                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">
                                    {offsetM !== null ? formatOffsetMeters(offsetM) : <span className="text-slate-400">unavailable</span>}
                                  </td>
                                  <td className={`whitespace-nowrap px-2 py-1.5 font-medium ${hasAccuracy ? (l.accuracy <= 10 ? "text-emerald-600" : "text-amber-600") : "text-slate-400"}`}>
                                    {hasAccuracy ? `±${l.accuracy} m` : "unknown"}
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">
                                    {tableInstantLabel(l.sentAt, tz, reliableTz)}
                                  </td>
                                  <td className="px-2 py-1.5 text-right">
                                    <button
                                      type="button"
                                      title="Delete this log"
                                      onClick={() => void deleteLog(l.id)}
                                      className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                    >
                                      <Trash2 size={12} />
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
                })()}
              </div>
            );
          })}
        </div>
      </Card>

      {/* ── Pre-spot list (imported from KMZ) ── */}
      {showPreSpotUI && (
        <Card>
          <CardHeader
            title={`Pre-spot list (${preSpots.length})`}
            icon={<MapPin size={15} className="text-slate-500" />}
          />
          <div className="divide-y divide-slate-100">
            {preSpots.map((ps) => (
              <div key={ps.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span
                  className="flex h-6 max-w-52 items-center truncate rounded px-2 text-[11px] font-bold text-white"
                  style={{ background: ps.added ? "#22c55e" : "#94a3b8" }}
                  title={ps.name}
                >
                  {ps.name}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400">
                  {ps.lat.toFixed(5)}, {ps.lng.toFixed(5)}
                </span>
                {ps.added ? (
                  <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700">added</Badge>
                ) : (
                  <Button size="sm" variant="accent" onClick={() => addPreSpot(ps)}>
                    <Plus size={13} /> Add to positions
                  </Button>
                )}
                <a
                  title="Open in Maps"
                  href={spotMapUrl(ps.lat, ps.lng)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <ExternalLink size={14} />
                </a>
                <button
                  title="Remove pre-spot"
                  onClick={() => removePreSpot(ps.id)}
                  className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* ── Position editor modal ── */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
          <Card className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-b-none sm:rounded-lg">
            <CardHeader
              title={editing.__isNew ? "New spot" : `Edit ${editing.id}`}
              action={
                <button onClick={() => setEditing(null)} className="p-1.5 text-slate-400 hover:text-slate-700">
                  <X size={16} />
                </button>
              }
            />
            <div className="grid sm:grid-cols-2">
            {/* Left — spot details form */}
            <div className="grid content-start gap-4 p-4">
              <Field label="Spot name">
                <Input
                  value={editing.photographer}
                  onChange={(e) => setEditing({ ...editing, photographer: e.target.value })}
                  placeholder="e.g. Chakan bridge — outbound"
                  autoFocus
                />
              </Field>

              <Field label="Map link">
                <Input
                  value={editing.mapLink}
                  onChange={(e) => setEditing({ ...editing, mapLink: e.target.value })}
                  onBlur={(e) => resolveMapLink(e.target.value, editing)}
                  placeholder="https://maps.google.com/…"
                />
                {resolving && (
                  <p className="mt-1 text-[11px] text-blue-600">Getting coordinates…</p>
                )}
                {resolveError && (
                  <p className="mt-1 text-[11px] text-amber-600">{resolveError}</p>
                )}
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Latitude">
                  <Input
                    value={editing.latText ?? (editing.lat != null ? String(editing.lat) : "")}
                    onBlur={(e) => {
                      const lat = e.target.value === "" ? null : parseFloat(e.target.value);
                      const { distances, sport } = deriveFromCourse(lat, editing.lng);
                      setEditing({ ...editing, lat, latText: undefined, distances: distances.length ? distances : editing.distances, sport });
                    }}
                    onChange={(e) => setEditing({ ...editing, latText: e.target.value })}
                    placeholder="31.23041"
                    className="font-mono"
                  />
                </Field>
                <Field label="Longitude">
                  <Input
                    value={editing.lngText ?? (editing.lng != null ? String(editing.lng) : "")}
                    onBlur={(e) => {
                      const lng = e.target.value === "" ? null : parseFloat(e.target.value);
                      const { distances, sport } = deriveFromCourse(editing.lat, lng);
                      setEditing({ ...editing, lng, lngText: undefined, distances: distances.length ? distances : editing.distances, sport });
                    }}
                    onChange={(e) => setEditing({ ...editing, lngText: e.target.value })}
                    placeholder="121.47370"
                    className="font-mono"
                  />
                </Field>
              </div>

              {/* Course analysis */}
              {legs.length > 0 && editing.lat !== null && editing.lng !== null && (
                <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3 text-xs">
                  {analysis ? (
                    <>
                      <p className="mb-1 font-semibold text-slate-800">
                        Nearest course point:{" "}
                        <span className="font-mono">{legs[analysis.nearestLeg]?.name} — {analysis.nearestKm.toFixed(1)} km</span>
                      </p>
                      <p className="mb-2 text-slate-500">
                        {Math.round(analysis.distToCourseM)} m off course
                        {analysis.distToCourseM > 25 && (
                          <span className="ml-1 inline-flex items-center gap-1 font-medium text-amber-600">
                            <CircleAlert size={11} /> verify manually
                          </span>
                        )}
                      </p>
                      {analysis.candidates.length > 0 && (
                        <>
                          <p className="mb-1 font-semibold text-slate-700">
                            Possible course distances{analysis.candidates.length > 1 ? " (loop!)" : ""}:
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {analysis.candidates.map((c, i) => {
                              const km = round1(c.km);
                              const active = editing.distances.some((d) => Math.abs(d - km) < 0.15);
                              return (
                                <button
                                  key={i}
                                  onClick={() => {
                                    const next = active
                                      ? editing.distances.filter((d) => Math.abs(d - km) >= 0.15)
                                      : [...editing.distances, km].sort((a, b) => a - b);
                                    setEditing({ ...editing, distances: next, sport: c.sport });
                                  }}
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold transition-colors",
                                    active
                                      ? "border-blue-600 bg-blue-600 text-white"
                                      : "border-slate-300 bg-white text-slate-600 hover:border-blue-400"
                                  )}
                                >
                                  {c.legName} · {km.toFixed(1)} km
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <p className="text-slate-500">Outside course corridor — set distances manually.</p>
                  )}
                </div>
              )}

              <Field label="Distances (km) — multiple for loops">
                <Input
                  value={editing.distances.join(" / ")}
                  onChange={(e) => {
                    const ds = e.target.value
                      .split(/[\/,;\s]+/)
                      .map((x) => parseFloat(x))
                      .filter((x) => isFinite(x));
                    setEditing({ ...editing, distances: ds });
                  }}
                  placeholder="2.5 / 7.2"
                  className="font-mono"
                />
              </Field>
              <Field label="Note">
                <Input
                  value={editing.notes}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  placeholder="Stand at bridge exit, shoot towards skyline"
                />
              </Field>
              <Field label="Scouting photos">
                <div className="flex flex-wrap items-center gap-2">
                  {(editing.images || []).map((url) => (
                    <div key={url} className="group relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt="Scouting"
                        className="h-16 w-16 rounded-md border border-slate-200 object-cover"
                      />
                      <button
                        title="Remove photo"
                        onClick={() =>
                          setEditing({
                            ...editing,
                            images: (editing.images || []).filter((u) => u !== url),
                          })
                        }
                        className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-900 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ))}
                  <input
                    ref={imgInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => uploadSpotImages(e.target.files)}
                  />
                  <button
                    type="button"
                    onClick={() => imgInputRef.current?.click()}
                    disabled={uploadingImgs}
                    className="flex h-16 w-16 items-center justify-center rounded-md border border-dashed border-slate-300 text-slate-400 transition-colors hover:border-blue-400 hover:text-blue-600 disabled:opacity-50"
                  >
                    <ImagePlus size={18} />
                  </button>
                  {uploadingImgs && <span className="text-[11px] text-blue-600">Uploading…</span>}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Photos from course scouting — internal only, not shown to photographers.
                </p>
              </Field>
              <Field label="Status">
                <Select
                  value={editing.status}
                  onChange={(e) =>
                    setEditing({ ...editing, status: e.target.value as Position["status"] })
                  }
                >
                  <option value="draft">Draft</option>
                  <option value="confirmed">Confirmed</option>
                </Select>
              </Field>
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <Button variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button
                  variant="accent"
                  loading={saving}
                  onClick={saveEditing}
                  disabled={!editing.photographer.trim()}
                >
                  <Check size={13} /> Done
                </Button>
              </div>
            </div>
            {/* Right — real 360° Street View panorama at the spot.
                Google snaps to the nearest panorama if the exact point has no coverage */}
            {editing.lat != null && editing.lng != null && (
              <div className="flex flex-col border-t border-slate-100 sm:border-l sm:border-t-0">
                <iframe
                  title="Street View 360 at this spot"
                  src={`https://maps.google.com/maps?q=&layer=c&cbll=${editing.lat},${editing.lng}&cbp=12,0,0,0,0&output=svembed`}
                  className="min-h-[280px] w-full flex-1"
                  loading="lazy"
                  allowFullScreen
                />
                <p className="px-4 pb-2 pt-1.5 text-[11px] text-slate-400">
                  Street View — drag to look around. If this spot has no coverage, Google shows the nearest available view.
                </p>
              </div>
            )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
