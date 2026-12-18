"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, AlertCircle, Info, ChevronDown } from "lucide-react";
import type { IssueGroup } from "@/lib/admin-dashboard";

const SEV_ORDER = { critical: 0, warning: 1, info: 2 } as const;
const DOT = { critical: "bg-red-500", warning: "bg-amber-500", info: "bg-blue-400" } as const;

/**
 * Action required — a visual incident queue, not a sentence generator.
 * Severity summary strip up top; one collapsed row per affected event with
 * concise issue labels; full explanations exist only inside the expansion.
 * Historical status conflicts rank below live operational failures because
 * the sort already weighs severity and time pressure.
 */
export default function ActionRequired({ groups }: { groups: IssueGroup[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const counts = { critical: 0, warning: 0, info: 0 };
  for (const g of groups) for (const i of g.issues) counts[i.severity]++;

  return (
    <div className="rounded-lg border border-slate-200 bg-white lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 py-2">
        <AlertTriangle size={13} className="text-amber-500" />
        <span className="text-[13px] font-bold text-slate-800">Action required</span>
        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold tabular-nums text-slate-500" title={`${groups.length} affected event${groups.length === 1 ? "" : "s"}`}>
          {groups.length} event{groups.length === 1 ? "" : "s"}
        </span>
        {/* labeled severity counters — the number of individual issues at each level */}
        <span className="ml-auto flex items-center gap-2 text-[10px] tabular-nums">
          <span className="flex items-center gap-1" title={`${counts.critical} critical issues — immediate intervention required`}>
            <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />
            <span className="font-medium text-slate-400">Critical</span>
            <b className={counts.critical ? "text-red-600" : "text-slate-400"}>{counts.critical}</b>
          </span>
          <span className="flex items-center gap-1" title={`${counts.warning} warnings — attention needed soon`}>
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
            <span className="font-medium text-slate-400">Warnings</span>
            <b className={counts.warning ? "text-amber-600" : "text-slate-400"}>{counts.warning}</b>
          </span>
          <span className="flex items-center gap-1" title={`${counts.info} informational — no immediate risk`}>
            <span className="h-1.5 w-1.5 rounded-full bg-blue-400" aria-hidden />
            <span className="font-medium text-slate-400">Info</span>
            <b className="text-slate-500">{counts.info}</b>
          </span>
        </span>
      </div>

      <div className="divide-y divide-slate-100 overscroll-contain lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {groups.length === 0 && (
          <div className="flex items-center justify-center gap-2 px-3 py-5 text-emerald-600">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span className="text-xs font-semibold">All clear — nothing needs intervention</span>
          </div>
        )}
        {groups.map((g) => {
          const open = expanded === g.eventId;
          const WorstIcon = g.worst === "critical" ? AlertTriangle : g.worst === "warning" ? AlertCircle : Info;
          const worstCls = g.worst === "critical" ? "text-red-500" : g.worst === "warning" ? "text-amber-500" : "text-blue-400";
          const sorted = [...g.issues].sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
          return (
            <div key={g.eventId}>
              <div className="cursor-pointer px-3 py-1.5" onClick={() => setExpanded(open ? null : g.eventId)}>
                <div className="flex items-center gap-1.5">
                  <WorstIcon size={12} className={`shrink-0 ${worstCls}`} />
                  <Link
                    href={`/events/${g.eventId}`}
                    onClick={(ev) => ev.stopPropagation()}
                    className="min-w-0 flex-1 truncate text-[12px] font-bold text-slate-900 hover:text-blue-700"
                  >
                    {g.eventName}
                  </Link>
                  {g.startsInH !== null && (
                    <span className={`shrink-0 text-[10px] font-bold tabular-nums ${g.startsInH < 24 ? "text-red-600" : "text-slate-500"}`}
                      title={`Starts in ~${g.startsInH} hours`}>
                      {g.startsInH < 1 ? "<1h" : g.startsInH < 48 ? `${g.startsInH}h` : `${Math.round(g.startsInH / 24)}d`}
                    </span>
                  )}
                  <span className="shrink-0 rounded bg-slate-100 px-1 py-px text-[9px] font-bold tabular-nums text-slate-500">
                    {g.issues.length}
                  </span>
                  <ChevronDown size={12} className={`shrink-0 text-slate-300 transition-transform ${open ? "rotate-180" : ""}`} />
                </div>
                {/* concise labels — scan without reading sentences */}
                <div className="ml-5 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {sorted.map((issue, i) => (
                    <span key={i} className="flex items-center gap-1 text-[10px] font-medium text-slate-600">
                      <span className={`h-1 w-1 rounded-full ${DOT[issue.severity]}`} />
                      {issue.label}
                    </span>
                  ))}
                </div>
              </div>
              {open && (
                <div className="space-y-1 border-t border-slate-100 bg-slate-50/60 px-3 py-2 pl-8 text-[10px]">
                  {sorted.map((issue, i) => (
                    <p key={i} className="flex items-start gap-1.5 leading-snug text-slate-600">
                      <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${DOT[issue.severity]}`} />
                      {issue.text}
                    </p>
                  ))}
                  <p className="pt-0.5 text-[9px] text-slate-400">
                    TL {g.ownerAcronym || "—"} ·{" "}
                    <Link href={`/events/${g.eventId}`} className="font-semibold text-blue-600 hover:underline">
                      investigate →
                    </Link>
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
