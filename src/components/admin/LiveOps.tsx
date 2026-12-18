"use client";

import { useState } from "react";
import Link from "next/link";
import { Radio, Users, Eye, AlertTriangle, FileCheck, FileX, ChevronDown, UserCircle2, Pin } from "lucide-react";
import type { DashEvent } from "@/lib/admin-dashboard";
import { localTimeInTz } from "@/lib/event-day";
import { DaySegLegend } from "./vocab";

function relTime(iso: string | null, ref: number): string {
  if (!iso) return "";
  const diff = ref - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** vertical status accent — color + shape never the only carrier, the state
    chip beside the name always spells it out */
function accentFor(e: DashEvent, critical: boolean): string {
  if (critical) return "bg-red-500";
  if (e.inconsistent) return "bg-amber-500";
  if (e.opState === "in_progress") return "bg-emerald-500";
  if (e.opState === "between_days") return "bg-teal-500";
  return "bg-slate-300";
}

function stateChip(e: DashEvent): { text: string; cls: string } {
  if (e.opState === "in_progress") return { text: "LIVE", cls: "bg-emerald-100 text-emerald-800" };
  if (e.opState === "between_days") return { text: "REST DAY", cls: "bg-teal-100 text-teal-800" };
  return { text: e.opState.replace("_", " ").toUpperCase(), cls: "bg-slate-100 text-slate-500" };
}

/** segmented day bar — completed/current/upcoming, pure geometry */
export function DayBar({ day, total }: { day: number; total: number }) {
  if (!total || day === null) return null;
  const segs = Math.min(total, 40); // beyond this segments lose meaning — compress evenly
  return (
    <span className="flex h-[7px] flex-1 items-center gap-[2px]" title={`Day ${day} of ${total} — schedule position, not task completion`}>
      {Array.from({ length: segs }, (_, i) => {
        const segDay = Math.floor((i / segs) * total) + 1;
        const state = segDay < day ? "done" : segDay === day ? "now" : "next";
        return (
          <span
            key={i}
            className={`h-full flex-1 rounded-[2px] ${
              state === "done" ? "bg-slate-300" : state === "now" ? "bg-emerald-500" : "bg-slate-100"
            }`}
          />
        );
      })}
    </span>
  );
}

/** coverage bar — staffed vs required, color by operational impact */
function CoverageBar({ assigned, total }: { assigned: number; total: number }) {
  const pct = total ? (assigned / total) * 100 : 0;
  const color = pct === 100 ? "bg-emerald-500" : pct >= 75 ? "bg-amber-500" : "bg-red-500";
  return (
    <div
      className="flex items-center gap-1"
      title={`Assignment coverage: ${assigned} of ${total} required shooting positions have an assigned photographer. This is staffing of positions, not photographer count.`}
      aria-label={`Staffed ${assigned} of ${total} positions`}
    >
      <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">staffed</span>
      <div className="h-[5px] w-12 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[10px] font-semibold tabular-nums text-slate-600">
        {assigned}/{total}
      </span>
    </div>
  );
}

/**
 * Live operations — visual monitoring cards. Status reads from the accent
 * edge + chip; day position from the segmented bar; staffing from the
 * coverage bar; everything else is one icon-metric row with tooltips.
 * Text exists for identity and detail — not for status.
 */
export default function LiveOps({
  events,
  selectedId,
  onSelect,
  nowIso,
}: {
  events: DashEvent[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  nowIso: string;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const ref = new Date(nowIso).getTime();

  return (
    <div className="rounded-lg border border-slate-200 bg-white lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 py-2">
        <Radio size={13} className="text-red-600" />
        <span className="text-[13px] font-bold text-slate-800">Live operations</span>
        <span className="ml-auto rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-emerald-700">
          {events.length}
        </span>
      </div>
      <div className="divide-y divide-slate-100 overscroll-contain lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {events.length === 0 && (
          <p className="px-3 py-5 text-center text-xs text-slate-400">Nothing is running right now.</p>
        )}
        {events.map((e) => {
          const chip = stateChip(e);
          const critical = e.opState === "in_progress" && !e.tacticPublished;
          const open = expanded === e.id;
          const issueCount = e.issueCounts?.total ?? 0;
          return (
            <div
              key={e.id}
              className={`relative pl-3 transition-colors ${selectedId === e.id ? "bg-blue-50/60" : ""}`}
              onMouseEnter={() => onSelect(e.id)}
              onMouseLeave={() => onSelect(null)}
            >
              {/* status accent edge */}
              <span className={`absolute inset-y-0 left-0 w-[3px] ${accentFor(e, critical)}`} />
              <div className="cursor-pointer px-2 py-1.5" onClick={() => setExpanded(open ? null : e.id)}>
                {/* identity row */}
                <div className="flex items-center gap-1.5">
                  <Link
                    href={`/events/${e.id}`}
                    onClick={(ev) => ev.stopPropagation()}
                    className="min-w-0 flex-1 truncate text-[12px] font-bold text-slate-900 hover:text-blue-700"
                  >
                    {e.name}
                  </Link>
                  <span className={`shrink-0 rounded px-1 py-px text-[8px] font-extrabold tracking-wide ${chip.cls}`}>
                    {chip.text}
                  </span>
                  {e.inconsistent && (
                    <span className="shrink-0 rounded bg-amber-100 px-1 py-px text-[8px] font-extrabold text-amber-800" title={e.inconsistent}>
                      CONFLICT
                    </span>
                  )}
                  {e.statusMode === "manual" && (
                    <span
                      className="shrink-0 text-violet-500"
                      title="Manual override — a human pinned this status. Automatic lifecycle management is paused; the engine still monitors and reports conflicts. Resume from the event's settings."
                      aria-label="Manual override active"
                    >
                      <Pin size={10} />
                    </span>
                  )}
                  <ChevronDown size={12} className={`shrink-0 text-slate-300 transition-transform ${open ? "rotate-180" : ""}`} />
                </div>

                {/* day progress — the visual centerpiece */}
                {e.dayInfo && e.dayInfo.day !== null && (
                  <div className="mt-1 flex items-center gap-1.5">
                    <DayBar day={e.dayInfo.day} total={e.dayInfo.total} />
                    <span className="shrink-0 text-[9px] font-bold tabular-nums text-emerald-700">
                      Day {e.dayInfo.day}/{e.dayInfo.total}
                    </span>
                  </div>
                )}

                {/* labeled metric row — every value carries its meaning inline;
                    icons reinforce, they never carry meaning alone */}
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500">
                  <span className="flex items-center gap-1" title={`${e.photographerCount} photographers on the roster`}>
                    <Users size={10} className="text-slate-400" aria-hidden />
                    <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">photogs</span>
                    <b className="tabular-nums text-slate-700">{e.photographerCount}</b>
                  </span>
                  {e.totalRows > 0 && <CoverageBar assigned={e.assignedRows} total={e.totalRows} />}
                  <span
                    className="flex items-center gap-1"
                    title={e.tacticPublished ? "Tactic published — photographers can see their assignments" : "Tactic UNPUBLISHED — photographers see nothing"}
                  >
                    {e.tacticPublished
                      ? <FileCheck size={10} className="text-emerald-600" aria-hidden />
                      : <FileX size={10} className="text-red-600" aria-hidden />}
                    <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">tactic</span>
                    <b className={e.tacticPublished ? "text-emerald-700" : "text-red-600"}>
                      {e.tacticPublished ? "published" : "unpublished"}
                    </b>
                  </span>
                  <span
                    className="flex items-center gap-1"
                    title={`Photographer Page views today: ${e.todayPhotogViews} recorded during the event's current local calendar day. Attention signal — this does not represent photographer attendance.`}
                  >
                    <Eye size={10} className="text-blue-500" aria-hidden />
                    <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">views</span>
                    <b className="tabular-nums text-blue-600">{e.todayPhotogViews}</b>
                  </span>
                  {issueCount > 0 && (
                    <span className="flex items-center gap-1" title={`${issueCount} operational issue${issueCount === 1 ? "" : "s"} — see Action required`}>
                      <AlertTriangle size={10} className="text-red-500" aria-hidden />
                      <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">issues</span>
                      <b className="tabular-nums text-red-600">{issueCount}</b>
                    </span>
                  )}
                  <span className="ml-auto flex items-center gap-1" title={`Team leader: ${e.ownerAcronym || "unassigned"}`}>
                    <UserCircle2 size={10} className="text-slate-400" aria-hidden />
                    <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-400">TL</span>
                    <b className="text-slate-600">{e.ownerAcronym || "—"}</b>
                  </span>
                </div>
              </div>

              {open && (
                <div className="space-y-1 border-t border-slate-100 bg-slate-50/60 px-3 py-2 text-[10px] text-slate-600">
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                    <span className="tabular-nums font-semibold">{e.dayInfo ? localTimeInTz(e.dayInfo.tz) : "--:--"} local</span>
                    <span>{e.location || e.country}</span>
                    <span className="tabular-nums">{e.date}{e.endDate && e.endDate !== e.date ? ` → ${e.endDate}` : ""}</span>
                  </div>
                  {e.inconsistent && (
                    <p className="flex items-center gap-1 font-semibold text-amber-700">
                      <AlertTriangle size={10} /> {e.inconsistent} — open the event and correct the status
                    </p>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-slate-500">
                    <span>window photog <b className="text-blue-600">{e.photogViews}</b> · TL <b className="text-violet-600">{e.tlViews}</b></span>
                    {e.lastAccess && <span>last access {relTime(e.lastAccess, ref)} ago</span>}
                    {e.gpxLogs > 0 && <span>{e.gpxLogs} GPX check-ins</span>}
                  </div>
                  <Link href={`/events/${e.id}`} className="inline-block font-semibold text-blue-600 hover:underline">
                    Open event →
                  </Link>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {/* fixed legend — visible while the list scrolls */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-slate-100 px-3 py-1">
        <DaySegLegend compact />
        <span className="text-[8px] text-slate-300" title="Day segments show schedule position, not completed photography work">schedule position, not task completion</span>
      </div>
    </div>
  );
}
