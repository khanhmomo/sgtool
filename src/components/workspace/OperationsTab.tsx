"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Flag,
  Info,
  ListTodo,
  LocateFixed,
  MapPin,
  NotebookPen,
  RefreshCw,
} from "lucide-react";
import { Badge, Button, Card, CardHeader, Empty, Notice, Select, Textarea } from "@/components/ui";
import { STATUS_META } from "@/lib/design";
import { cn, fmtDate } from "@/lib/utils";
import type {
  OperationsIssue,
  OperationsNote,
  OperationsNoteKind,
  OperationsPosition,
  OperationsReport,
  OperationsSnapshot,
  OperationsTargetType,
} from "@/lib/operations";
import type { TabId, TabProps } from "./EventWorkspace";

function pctWidth(done: number, total: number) {
  return total > 0 ? `${Math.round((done / total) * 100)}%` : "0%";
}

function ageText(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "age unknown";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m ago` : `${h}h ago`;
}

function reportTone(r: OperationsReport) {
  if (r.freshness === "fresh") return "text-emerald-700 bg-emerald-50 border-emerald-200";
  if (r.freshness === "recent") return "text-blue-700 bg-blue-50 border-blue-200";
  return "text-slate-600 bg-slate-50 border-slate-200";
}

function ReportChip({ report }: { report: OperationsReport }) {
  return (
    <span
      title={`${report.label} · one-shot ${report.type === "ls" ? "LS" : "hand-camera"} report${report.matchesAssignment ? "" : " · sender is not the current planned assignment"}`}
      className={cn("inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold", reportTone(report))}
    >
      <span className="truncate">
        {report.acronym}{report.type === "ls" ? ` LS${report.lsIndex || 1}` : ""} · {report.sentAtEventTime || "time unknown"} · {typeof report.accuracy === "number" ? `±${report.accuracy}m` : "accuracy unknown"} · {ageText(report.ageMinutes)}
      </span>
    </span>
  );
}

function Progress({ done, total, tone = "blue" }: { done: number; total: number; tone?: "blue" | "emerald" | "amber" }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
      <div
        className={cn("h-full rounded-full", tone === "emerald" ? "bg-emerald-500" : tone === "amber" ? "bg-amber-500" : "bg-blue-600")}
        style={{ width: pctWidth(done, total) }}
      />
    </div>
  );
}

function zonedClockParts(utcMs: number, tz: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`,
  };
}

function relationLabel(snapshot: OperationsSnapshot) {
  if (snapshot.selectedRelation === "today") return "Actual current event day";
  if (snapshot.selectedRelation === "past") return "Selected historical day";
  if (snapshot.selectedRelation === "future") return "Selected upcoming day";
  return "Current event day unknown";
}

function issueTone(issue: OperationsIssue) {
  return issue.severity === "critical"
    ? "border-red-200 bg-red-50 text-red-800"
    : "border-amber-200 bg-amber-50 text-amber-800";
}

function noteKindBadge(note: OperationsNote) {
  if (note.kind === "confirmation") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (note.kind === "issue") return note.status === "open" ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-slate-50 text-slate-500";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

type ComposerTarget = {
  targetType: OperationsTargetType;
  targetId: string;
  targetLabel: string;
} | null;

/** Outdoor race-day command view. This is a read-first operational surface:
    the only writes are explicit, append-oriented TL notes/confirmations. */

export default function OperationsTab({ event, openWorkspaceTab, focusDay }: TabProps) {
  const [day, setDay] = useState("");
  const [data, setData] = useState<OperationsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [clockMs, setClockMs] = useState(0);
  const [receivedAtMs, setReceivedAtMs] = useState(0);
  const [kind, setKind] = useState<OperationsNoteKind>("note");
  const [text, setText] = useState("");
  const [target, setTarget] = useState<ComposerTarget>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [noteMessage, setNoteMessage] = useState("");
  const [resolving, setResolving] = useState("");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const noteMutationRef = useRef({ key: "", id: "" });
  const requestSeq = useRef(0);
  const lastEventUpdate = useRef(event.updatedAt);

  const load = useCallback(async (requestedDay = day, background = false) => {
    const seq = ++requestSeq.current;
    if (!background) setLoading(true);
    else setRefreshing(true);
    if (!background) setError("");
    try {
      const params = requestedDay ? `?day=${encodeURIComponent(requestedDay)}` : "";
      const res = await fetch(`/api/events/${event.id}/operations${params}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (requestSeq.current !== seq) return;
      if (!res.ok) throw new Error(json.error || "Operations data could not be loaded");
      setData(json.operations);
      setReceivedAtMs(performance.now());
      setDay(json.operations.selectedDay || "");
    } catch (e) {
      if (requestSeq.current === seq) setError(e instanceof Error ? e.message : "Operations data could not be loaded");
    } finally {
      if (requestSeq.current === seq) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [day, event.id]);

  useEffect(() => {
    const first = window.setTimeout(() => void load(focusDay || ""), 0);
    return () => window.clearTimeout(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one initial targeted read; later day changes call load explicitly
  }, [event.id]);

  // External one-shot GPX reports and teammate tactic edits are reflected in
  // the workspace event mirror. Refresh this targeted aggregate when that mirror
  // changes — no continuous full-event duplication is introduced here.
  useEffect(() => {
    if (!data || event.updatedAt === lastEventUpdate.current) return;
    lastEventUpdate.current = event.updatedAt;
    const t = window.setTimeout(() => void load(day, true), 350);
    return () => window.clearTimeout(t);
  }, [event.updatedAt, data, day, load]);

  // Live race days need bounded freshness. Twenty seconds is intentionally
  // slower than the tactic/workspace channel and queries only the compact
  // operations projection; non-live events do not poll.
  useEffect(() => {
    if (!data || data.status !== "live") return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(day, true);
    }, 20000);
    return () => window.clearInterval(timer);
  }, [data, day, load]);

  useEffect(() => {
    const update = () => setClockMs(performance.now());
    const first = window.setTimeout(update, 0);
    const timer = window.setInterval(update, 5000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  function chooseDay(next: string) {
    if (!next || next === day) return;
    setDay(next);
    // Notes are event-day-specific. A save message or confirmation target from
    // the previous day must never be presented as evidence for the new day.
    setTarget(null);
    setNoteMessage("");
    void load(next);
  }

  function stepDay(direction: -1 | 1) {
    if (!data) return;
    const idx = data.days.findIndex((d) => d.date === day);
    const next = data.days[idx + direction];
    if (next) chooseDay(next.date);
  }

  function primeConfirmation(targetType: OperationsTargetType, targetId: string, targetLabel: string, seed: string) {
    setKind("confirmation");
    setTarget({ targetType, targetId, targetLabel });
    setText(seed);
    setNoteMessage("");
    window.setTimeout(() => noteRef.current?.focus(), 30);
  }

  async function submitNote() {
    if (!data || savingNote) return;
    const clean = text.trim();
    if (!clean) {
      setNoteMessage("Write a concise note before saving.");
      return;
    }
    setSavingNote(true);
    setNoteMessage("");
    try {
      const payload = {
        day: data.selectedDay,
        kind,
        text: clean,
        targetType: target?.targetType || "none",
        targetId: target?.targetId || "",
        targetLabel: target?.targetLabel || "",
      };
      const payloadKey = JSON.stringify(payload);
      if (noteMutationRef.current.key !== payloadKey) {
        noteMutationRef.current = {
          key: payloadKey,
          id: globalThis.crypto?.randomUUID?.() || `op-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
      }
      const res = await fetch(`/api/events/${event.id}/operations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, mutationId: noteMutationRef.current.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Note could not be saved");
      setText("");
      setTarget(null);
      setKind("note");
      noteMutationRef.current = { key: "", id: "" };
      setNoteMessage(json.note?.createdAt ? "Saved with server timestamp." : "Saved.");
      await load(day, true);
    } catch (e) {
      setNoteMessage(e instanceof Error ? e.message : "Note could not be saved");
    } finally {
      setSavingNote(false);
    }
  }

  async function resolveIssue(note: OperationsNote) {
    if (resolving) return;
    setResolving(note.id);
    setNoteMessage("");
    try {
      const res = await fetch(`/api/events/${event.id}/operations`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve", noteId: note.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Issue could not be resolved");
      setNoteMessage("Issue marked resolved.");
      await load(day, true);
    } catch (e) {
      setNoteMessage(e instanceof Error ? e.message : "Issue could not be resolved");
      if (e instanceof Error && /already resolved/i.test(e.message)) void load(day, true);
    } finally {
      setResolving("");
    }
  }

  function openAction(issue: OperationsIssue) {
    if (!openWorkspaceTab || issue.tab === "operations") return;
    openWorkspaceTab(issue.tab as TabId, { day: issue.dayKey || "", focus: issue.focus || "" });
  }

  if (loading && !data) {
    return (
      <Card className="mx-auto max-w-6xl">
        <div className="flex items-center gap-2 px-4 py-8 text-sm text-slate-500">
          <RefreshCw size={15} className="animate-spin text-blue-600" /> Loading operations…
        </div>
      </Card>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto max-w-3xl">
        <Notice kind="error">
          {error || "Operations data is unavailable."}
          <Button size="xs" variant="outline" className="ml-3" onClick={() => void load(day)}>Retry</Button>
        </Notice>
      </div>
    );
  }

  const status = STATUS_META[(data.status as keyof typeof STATUS_META) || "planning"] || STATUS_META.planning;
  const dataAgeSeconds = clockMs && receivedAtMs ? Math.max(0, Math.floor((clockMs - receivedAtMs) / 1000)) : null;
  // Advance the server timestamp by elapsed monotonic time only. The device
  // clock is never used as the authoritative event time, but a live
  // race-day clock should not freeze at the initial response minute.
  const serverNowMs = Date.parse(data.serverNow || data.generatedAt || "");
  const elapsedMs = clockMs && receivedAtMs ? Math.max(0, clockMs - receivedAtMs) : 0;
  const effectiveNowMs = Number.isFinite(serverNowMs) ? serverNowMs + elapsedMs : 0;
  const displayClock = data.timezone.reliable && effectiveNowMs
    ? zonedClockParts(effectiveNowMs, data.timezone.tz)
    : { date: data.timezone.localDate, time: data.timezone.localTime };
  const criticalCount = data.actions.filter((a) => a.severity === "critical").length;
  const advisoryCount = data.actions.length - criticalCount;
  const gpxPercent = data.gpx.expectedHandReports ? Math.round((data.gpx.observedExpectedHandReports / data.gpx.expectedHandReports) * 100) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-3">
      {/* Stable operational context */}
      <Card>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 md:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Activity size={17} className="shrink-0 text-blue-600" />
            <h2 className="text-base font-bold text-slate-900">Operations</h2>
            <Badge className={status.badge}><span className={cn("h-1.5 w-1.5 rounded-full", status.dot)} />{status.label}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <Clock3 size={13} className="text-slate-400" />
            {data.timezone.reliable ? (
              <span><b className="text-slate-700">{displayClock.time || "—"}</b> · {displayClock.date ? fmtDate(displayClock.date) : "date unknown"} event local · {data.timezone.offsetLabel}</span>
            ) : (
              <span className="font-medium text-amber-700">event-local time unknown</span>
            )}
            <span className="text-slate-300">·</span>
            <span>server data {dataAgeSeconds === null ? "age unknown" : dataAgeSeconds < 5 ? "current" : `${dataAgeSeconds}s old`}</span>
            {refreshing && <RefreshCw size={12} className="animate-spin text-blue-500" aria-label="Refreshing" />}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => stepDay(-1)}
              disabled={!data.days.some((d) => d.date < day)}
              className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-35"
              aria-label="Previous event day"
            ><ChevronLeft size={14} /></button>
            <Select value={day} onChange={(e) => chooseDay(e.target.value)} className="h-8 w-36 px-2 py-1 text-xs" aria-label="Select event day">
              {data.days.map((d) => <option key={d.date} value={d.date}>Day {d.index + 1} · {fmtDate(d.date)}</option>)}
            </Select>
            <button
              type="button"
              onClick={() => stepDay(1)}
              disabled={!data.days.some((d) => d.date > day)}
              className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-35"
              aria-label="Next event day"
            ><ChevronRight size={14} /></button>
            <Button size="xs" variant="outline" disabled={!data.actualDay || day === data.actualDay} onClick={() => data.actualDay && chooseDay(data.actualDay)}>Today</Button>
            <Button size="xs" variant="ghost" loading={refreshing} onClick={() => void load(day, true)}><RefreshCw size={12} /> Refresh</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500 md:px-4">
          <span className="font-semibold text-slate-700">
            Day {data.selectedDayIndex + 1} of {data.totalDays} · {fmtDate(data.selectedDay)}
          </span>
          <Badge className={data.selectedRelation === "today" ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-slate-50 text-slate-600"}>
            {relationLabel(data)}
          </Badge>
          {data.actualDay && data.selectedRelation !== "today" && <span>Actual current day: {fmtDate(data.actualDay)}</span>}
          {data.timezone.uncertain && (
            <span className="inline-flex items-center gap-1 font-medium text-amber-700"><AlertTriangle size={12} /> timezone uncertain — exact current day and GPX day attribution are unknown</span>
          )}
        </div>
      </Card>

      {error && <Notice kind="error">{error}</Notice>}

      {/* Compact indicators */}
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><ClipboardList size={14} className="text-blue-600" /> Planned coverage</span>
            <span className="text-sm font-bold text-slate-900">{data.coverage.assignedRows}/{data.coverage.plannedRows}</span>
          </div>
          <div className="mt-2"><Progress done={data.coverage.assignedRows} total={data.coverage.plannedRows} tone={data.coverage.unassignedRows ? "blue" : "emerald"} /></div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            {data.coverage.plannedRows
              ? `${data.coverage.unassignedRows} unassigned required position${data.coverage.unassignedRows === 1 ? "" : "s"}`
              : "No planned positions for this day"}
          </p>
        </Card>
        <Card className="p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Camera size={14} className="text-blue-600" /> Camera check</span>
            <span className="text-sm font-bold text-slate-900">{data.camera.accepted}/{data.camera.eligibleRoster}</span>
          </div>
          <div className="mt-2"><Progress done={data.camera.accepted} total={data.camera.eligibleRoster} tone={data.camera.denied ? "amber" : "blue"} /></div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            accepted · {data.camera.pending} pending · {data.camera.denied} denied · {data.camera.manuallyConfirmed} manual
          </p>
        </Card>
        <Card className="p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><LocateFixed size={14} className="text-blue-600" /> One-shot GPX</span>
            <span className="text-sm font-bold text-slate-900">{data.gpx.observedExpectedHandReports}/{data.gpx.expectedHandReports}</span>
          </div>
          <div className="mt-2"><Progress done={data.gpx.observedExpectedHandReports} total={data.gpx.expectedHandReports} tone={gpxPercent === 100 ? "emerald" : "blue"} /></div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            hand-camera assignments · {data.gpx.lsReports} LS observed{data.gpx.unattributedByTimezone ? ` · ${data.gpx.unattributedByTimezone} day unknown` : ""}
          </p>
        </Card>
        <Card className="p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><ListTodo size={14} className="text-blue-600" /> Open issues</span>
            <span className="text-sm font-bold text-slate-900">{criticalCount + advisoryCount}</span>
          </div>
          <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-slate-100">
            {data.actions.length > 0 && <div className="bg-red-500" style={{ width: `${(criticalCount / data.actions.length) * 100}%` }} />}
            {data.actions.length > 0 && <div className="bg-amber-400" style={{ width: `${(advisoryCount / data.actions.length) * 100}%` }} />}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">{criticalCount} critical · {advisoryCount} advisories</p>
        </Card>
      </div>

      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-2">
        {/* Schedule */}
        <Card className="min-w-0">
          <CardHeader
            title="Schedule timeline"
            icon={<Clock3 size={15} className="text-blue-600" />}
            action={<span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">planned ≠ completed</span>}
          />
          <div className="max-h-80 overflow-y-auto">
            {!data.schedule.entries.length ? (
              <div className="p-4">
                <Empty icon={<Clock3 size={22} />} title="No schedule entries allocated to this day" hint={data.schedule.unallocatedCount ? `${data.schedule.unallocatedCount} entr${data.schedule.unallocatedCount === 1 ? "y has" : "ies have"} an ambiguous day label and were not guessed.` : "No timing data exists for this event day."} />
              </div>
            ) : (
              <ol className="divide-y divide-slate-100">
                {data.schedule.entries.map((item) => (
                  <li key={item.id} className="flex gap-3 px-4 py-2.5">
                    <div className="flex w-14 shrink-0 flex-col items-end border-r border-slate-100 pr-3">
                      <span className="text-xs font-bold text-slate-800">{item.time || "—"}</span>
                      {item.timeMinutes === null && <span className="text-[9px] font-semibold uppercase text-amber-600">time unknown</span>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold text-slate-900">{item.title}</span>
                        {item.manuallyConfirmed ? (
                          <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700"><CheckCircle2 size={11} /> TL confirmed</Badge>
                        ) : item.temporal === "next" ? (
                          <Badge className="border-blue-200 bg-blue-50 text-blue-700">next planned</Badge>
                        ) : item.temporal === "earlier" ? (
                          <Badge className="border-slate-200 bg-slate-50 text-slate-500">planned time passed</Badge>
                        ) : (
                          <Badge className="border-slate-200 bg-slate-50 text-slate-500">planned</Badge>
                        )}
                      </div>
                      {item.detail && <p className="mt-0.5 whitespace-normal text-xs text-slate-500">{item.detail}</p>}
                      {item.confirmationText && <p className="mt-0.5 text-[11px] text-emerald-700">Confirmation: {item.confirmationText}</p>}
                    </div>
                    {!item.manuallyConfirmed && (
                      <Button size="xs" variant="ghost" className="shrink-0" onClick={() => primeConfirmation("schedule", item.id, item.title, `Schedule completed: ${item.title}`)}>
                        Confirm
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
          {(data.schedule.unallocatedCount > 0 || data.schedule.hasIncompleteTiming) && (
            <p className="border-t border-slate-100 px-4 py-1.5 text-[11px] text-amber-700">
              {data.schedule.unallocatedCount > 0 && `${data.schedule.unallocatedCount} schedule entr${data.schedule.unallocatedCount === 1 ? "y" : "ies"} could not be allocated safely. `}
              {data.schedule.hasIncompleteTiming && "Entries without valid HH:MM timing are shown as unknown."}
            </p>
          )}
        </Card>

        {/* Action required */}
        <Card className="min-w-0">
          <CardHeader
            title="Action required"
            icon={<ListTodo size={15} className="text-blue-600" />}
            action={<span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">critical first</span>}
          />
          <div className="max-h-80 overflow-y-auto">
            {!data.actions.length ? (
              <div className="p-4">
                <Empty icon={<CheckCircle2 size={22} />} title="No operational actions identified" hint="This reflects available evidence only — missing data is not treated as healthy." />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.actions.slice(0, 20).map((issue) => (
                  <li key={issue.id} className="px-4 py-2.5">
                    <div className="flex items-start gap-2.5">
                      <span className={cn("mt-0.5 rounded-full border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide", issueTone(issue))}>
                        {issue.severity}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-slate-900">{issue.title}</p>
                        <p className="mt-0.5 text-xs leading-4 text-slate-500">{issue.detail}</p>
                      </div>
                      {issue.tab !== "operations" && (
                        <Button size="xs" variant="outline" className="shrink-0" onClick={() => openAction(issue)}>Open</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {data.actions.length > 20 && <p className="border-t border-slate-100 px-4 py-1.5 text-[11px] text-slate-500">Showing first 20 of {data.actions.length}; use the position overview for the complete picture.</p>}
        </Card>

        {/* Positions */}
        <Card className="min-w-0">
          <CardHeader
            title="Position overview"
            icon={<MapPin size={15} className="text-blue-600" />}
            action={<Button size="xs" variant="outline" onClick={() => openWorkspaceTab?.("course")}>Course & Positions</Button>}
          />
          <div className="max-h-96 overflow-y-auto">
            {!data.positions.length ? (
              <div className="p-4">
                <Empty
                  icon={<MapPin size={22} />}
                  title="No planned positions for this day"
                  hint="Add or select tactic rows in the Tactic editor; they will appear here without duplicating the editor."
                />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.positions.map((p) => (
                  <PositionRow key={p.rowId} position={p} onConfirm={() => primeConfirmation("position", p.rowId, p.spot, `Position deployment confirmed: ${p.spot}`)} onOpenCourse={() => openWorkspaceTab?.("course", { day: data.selectedDay, focus: p.positionId })} />
                ))}
              </ul>
            )}
          </div>
          <p className="border-t border-slate-100 px-4 py-1.5 text-[11px] leading-4 text-slate-500">
            Legend: <b>planned</b> comes from the tactic; <b>one-shot GPX</b> is a single submitted fix with time/accuracy/age; <b>TL confirmed</b> is a manual note. None proves continuous presence or physical attendance.
          </p>
        </Card>

        {/* Notes */}
        <Card className="min-w-0">
          <CardHeader
            title="Operational notes"
            icon={<NotebookPen size={15} className="text-blue-600" />}
            action={<span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">private · server timestamped</span>}
          />
          <div className="border-b border-slate-100 p-3">
            {target && (
              <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-2 py-1.5 text-xs text-blue-800">
                <Flag size={12} /> Confirming: <b>{target.targetLabel}</b>
                <button type="button" className="ml-auto font-semibold text-blue-700 hover:underline" onClick={() => setTarget(null)}>clear target</button>
              </div>
            )}
            <div className="grid gap-2 sm:grid-cols-[130px_1fr_auto]">
              <Select value={kind} onChange={(e) => setKind(e.target.value as OperationsNoteKind)} className="h-8 text-xs" aria-label="Note type">
                <option value="note">Note</option>
                <option value="issue">Issue</option>
                <option value="confirmation">Confirmation</option>
              </Select>
              <Textarea
                ref={noteRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="Concise private race-day note, issue or confirmation…"
                className="min-h-9 resize-none py-1.5 text-xs"
              />
              <Button size="sm" variant="accent" loading={savingNote} disabled={!text.trim()} onClick={submitNote}>Save</Button>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10px] text-slate-400">
              <span>{text.length}/500</span>
              <span>Append-only notes; issue resolution is atomic.</span>
              {noteMessage && <span className="font-medium text-blue-600">{noteMessage}</span>}
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto">
            {!data.notes.length ? (
              <div className="p-4">
                <Empty icon={<NotebookPen size={22} />} title="No notes for this event day" hint="Use notes only for deliberate TL observations, issues and confirmations." />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.notes.map((note) => (
                  <li key={note.id} className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Badge className={noteKindBadge(note)}>
                        {note.kind === "confirmation" ? "TL confirmation" : note.kind === "issue" ? (note.status === "open" ? "open issue" : "resolved issue") : "manual note"}
                      </Badge>
                      <span className="text-[11px] font-semibold text-slate-600">{note.authorAcronym || "TL"}</span>
                      <span className="text-[11px] text-slate-400">{note.createdAt ? new Date(note.createdAt).toLocaleString() : "timestamp unknown"}</span>
                      {note.kind === "issue" && note.status === "open" && (
                        <Button size="xs" variant="outline" className="ml-auto" loading={resolving === note.id} onClick={() => void resolveIssue(note)}>Resolve</Button>
                      )}
                    </div>
                    <p className="mt-1 whitespace-normal text-sm text-slate-800">{note.text}</p>
                    {note.targetLabel && <p className="mt-0.5 text-[11px] text-slate-500">Target: {note.targetLabel}</p>}
                    {note.status === "resolved" && <p className="mt-0.5 text-[11px] text-emerald-700">Resolved by {note.resolvedByAcronym || "TL"}{note.resolvedAt ? ` · ${new Date(note.resolvedAt).toLocaleString()}` : ""}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>

      <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] leading-4 text-slate-500">
        <Info size={13} className="mt-0.5 shrink-0 text-blue-500" />
        <p>
          Evidence rule: roster membership does not prove physical attendance; a planned assignment does not prove deployment; one-shot GPX is not continuous tracking. Unknown, stale or missing evidence remains explicit rather than becoming zero or healthy.
        </p>
      </div>
    </div>
  );
}

function PositionRow({ position: p, onConfirm, onOpenCourse }: { position: OperationsPosition; onConfirm: () => void; onOpenCourse: () => void }) {
  const missingHand = p.assignedAcronyms.filter((a) => !p.handReports.some((r) => r.acronym === a));
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-bold text-slate-900">{p.spot}</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">{p.category}</span>
            {p.manuallyConfirmed && <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700"><CheckCircle2 size={11} /> TL confirmed</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            planned: <b className="text-slate-700">{p.photographers || "unassigned"}</b>
            {p.assignedAcronyms.length > 0 && missingHand.length > 0 && ` · no hand report: ${missingHand.join(", ")}`}
          </p>
          {(p.arrival || p.finish) && (
            <p className="mt-0.5 text-[11px] text-slate-400">planned {p.arrival || "—"} → {p.finish || "—"} event-local</p>
          )}
        </div>
        <div className="min-w-52 flex-[1.2]">
          <div className="flex flex-wrap gap-1">
            {p.handReports.map((r) => <ReportChip key={r.id} report={r} />)}
            {p.lsReports.map((r) => <ReportChip key={r.id} report={r} />)}
            {!p.handReports.length && !p.lsReports.length && <span className="text-[11px] text-slate-400">No one-shot reports attributed to this day</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!p.manuallyConfirmed && <Button size="xs" variant="ghost" onClick={onConfirm}>Confirm</Button>}
          {p.positionId && <Button size="xs" variant="outline" onClick={onOpenCourse}>Map detail</Button>}
        </div>
      </div>
      {p.note && <p className="mt-1.5 rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-500">{p.note}</p>}
    </li>
  );
}
