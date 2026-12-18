"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarClock, Check, X, Minus } from "lucide-react";
import type { DashEvent } from "@/lib/admin-dashboard";
import { ReadinessLegend, REQ_STATES } from "./vocab";

type ReqState = "done" | "missing" | "na";

function ReqIcon({ state, label }: { state: ReqState; label: string }) {
  const inner =
    state === "done" ? <Check size={9} strokeWidth={3} /> :
    state === "missing" ? <X size={9} strokeWidth={3} /> :
    <Minus size={9} strokeWidth={3} />;
  const cls =
    state === "done" ? "bg-emerald-100 text-emerald-700" :
    state === "missing" ? "bg-red-100 text-red-700" :
    "bg-slate-100 text-slate-400";
  return (
    <span className={`flex h-4 w-4 items-center justify-center rounded ${cls}`} title={label}>
      {inner}
    </span>
  );
}

/**
 * Upcoming operations — readiness monitoring cards. Big tabular countdown,
 * icon checklist with per-requirement tooltips, categorical readiness —
 * no fabricated percentages, no penalties for non-applicable features.
 */
const BAND_DISPLAY: Record<DashEvent["readinessBand"], { label: string; cls: string }> = {
  ready: { label: "Ready", cls: "bg-emerald-100 text-emerald-700" },
  needs_attention: { label: "Needs attention", cls: "bg-amber-100 text-amber-700" },
  not_ready: { label: "Not ready", cls: "bg-red-100 text-red-700" },
  unknown: { label: "Unknown", cls: "bg-slate-100 text-slate-400" },
};

export default function UpcomingOps({ events, nowIso }: { events: DashEvent[]; nowIso: string }) {
  const [window7d, setWindow7d] = useState(false);
  const now = new Date(nowIso).getTime();
  const limitH = window7d ? 168 : 72;
  const shown = events.filter((e) => e.startMs > 0 && e.startMs - now < limitH * 3600000);

  return (
    <div className="rounded-lg border border-slate-200 bg-white lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 py-2">
        <CalendarClock size={13} className="text-blue-600" />
        <span className="text-[13px] font-bold text-slate-800">Upcoming</span>
        <span className="text-[9px] text-slate-400" title="The checklist tracks preparation completeness regardless of time pressure. Action Required separately shows time-critical risks — a preparation gap here only appears there once the event enters an operational window.">preparation status</span>
        <div className="ml-auto flex items-center gap-0.5 rounded-md border border-slate-200 p-0.5">
          {[72, 168].map((h) => (
            <button
              key={h}
              onClick={() => setWindow7d(h === 168)}
              className={`rounded px-1.5 py-0.5 text-[9px] font-bold tabular-nums ${limitH === h ? "bg-slate-900 text-white" : "text-slate-500"}`}
            >
              {h === 72 ? "72h" : "7d"}
            </button>
          ))}
        </div>
      </div>
      <div className="divide-y divide-slate-100 overscroll-contain lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {shown.length === 0 && (
          <p className="px-3 py-5 text-center text-xs text-slate-400">Nothing starts within {window7d ? "7 days" : "72 hours"}.</p>
        )}
        {shown.map((e) => {
          const r = BAND_DISPLAY[e.readinessBand] || BAND_DISPLAY.unknown;
          const reqs = e.reqs;
          const startMs = e.startMs;
          const hours = Math.max(0, Math.round((startMs - now) / 3600000));
          const countdown = hours < 1 ? `${Math.max(1, Math.round((startMs - now) / 60000))}m` : hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
          return (
            <Link key={e.id} href={`/events/${e.id}`} className="flex items-center gap-2.5 px-3 py-2 hover:bg-slate-50">
              {/* countdown — the dominant visual, tabular numerals */}
              <div className={`w-12 shrink-0 text-center ${hours < 24 ? "text-red-600" : "text-slate-700"}`}>
                <div className="text-base font-extrabold leading-none tabular-nums">{countdown}</div>
                <div className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide text-slate-400">
                  {hours < 1 ? "left" : hours < 48 ? "hours" : "left"}
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[12px] font-bold text-slate-900">{e.name}</span>
                  <span className={`shrink-0 rounded px-1 py-px text-[8px] font-extrabold ${r.cls}`}>{r.label}</span>
                </div>
                {/* labeled readiness checklist — every requirement names itself;
                    tooltip explains the exact state, no hover required to scan */}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {reqs.map((req, i) => {
                    const stateCls = REQ_STATES.find((r) => r.key === req.state) || REQ_STATES[2];
                    return (
                      <span key={i} className="flex items-center gap-0.5" title={req.label} aria-label={req.label}>
                        <ReqIcon state={req.state} label={req.label} />
                        <span
                          className={`text-[8px] font-semibold uppercase tracking-wide ${
                            req.state === "missing" ? "text-red-600" : req.state === "done" ? "text-slate-500" : "text-slate-300"
                          }`}
                        >
                          {req.short}
                        </span>
                        <span className="sr-only">{stateCls.label}</span>
                      </span>
                    );
                  })}
                  <span className="ml-auto truncate text-[9px] text-slate-400">{e.location || e.country}</span>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
      {/* fixed legend — what the checklist colors mean, always visible */}
      <div className="flex shrink-0 items-center border-t border-slate-100 px-3 py-1">
        <ReadinessLegend compact />
      </div>
    </div>
  );
}
