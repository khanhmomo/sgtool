"use client";

import { useState } from "react";
import { Radio, CalendarClock, Timer, Users, AlertTriangle, AlertOctagon, Maximize, Minimize } from "lucide-react";
import type { DashboardData } from "@/lib/admin-dashboard";
import { useNow } from "./useNow";
import SystemStatusBar from "./SystemStatusBar";
import WorldMap from "./WorldMap";
import OpsTimeline from "./OpsTimeline";
import LiveOps from "./LiveOps";
import ActionRequired from "./ActionRequired";
import UpcomingOps from "./UpcomingOps";
import DashboardKey from "./DashboardKey";

const REFRESH_MS = 60000;

/**
 * Command Center — the default operations view. Layout priorities:
 *   1. system status strip (thin, always visible)
 *   2. operational KPIs (compact, single row)
 *   3. map + live operations side by side — the situational core
 *   4. action queue + upcoming — the intervention core
 * Auto-refreshes every minute via server re-render; the data timestamp is
 * what it is — if refresh fails, the stale indicator tells the truth.
 */
export default function CommandCenter({ data, onOpenSystem }: { data: DashboardData; onOpenSystem: () => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  // NOTE: no router.refresh polling here anymore — the dataset is owned by
  // SWR in AdminDashboardClient, which revalidates in the background WITHOUT
  // remounting this tree. Panel scroll, expansion state, selection and map
  // viewport survive every refresh by construction.

  const nowMs = useNow(30000);
  const ageMs = nowMs ? nowMs - new Date(data.generatedAt).getTime() : 0;
  const stale = nowMs !== null && ageMs > REFRESH_MS * 2.5;

  // semantic hierarchy: color appears ONLY where it carries meaning —
  // live = green pulse, critical>0 = red alarm. everything else stays
  // neutral so the eye lands on what matters
  const kpis = [
    {
      label: "Live now", value: data.kpis.liveNow, icon: <Radio size={13} />,
      numCls: data.kpis.liveNow ? "text-emerald-600" : "text-slate-300",
      iconCls: "text-emerald-600",
      title: "Events whose SCHEDULE says they are running right now — regardless of what status someone remembered to set",
    },
    {
      label: "Planning/ready", value: data.kpis.planningReady, icon: <CalendarClock size={13} />,
      numCls: "text-slate-800", iconCls: "text-slate-400",
      title: "Events in planning or ready status",
    },
    {
      label: "Starting <72h", value: data.kpis.starting72h, icon: <Timer size={13} />,
      numCls: data.kpis.starting72h ? "text-slate-800" : "text-slate-300", iconCls: "text-slate-400",
      title: "Events whose start date falls within the next 72 hours",
    },
    {
      label: "Photogs on live", value: data.kpis.livePhotographers, icon: <Users size={13} />,
      numCls: "text-slate-800", iconCls: "text-slate-400",
      title: "Unique photographers on the ROSTERS of currently-running events — one person on two events counts once. This is roster presence: physical deployment cannot be verified and is not claimed.",
    },
    {
      label: "Events w/ issues", value: data.kpis.eventsWithIssues, icon: <AlertTriangle size={13} />,
      numCls: data.kpis.eventsWithIssues ? "text-amber-600" : "text-slate-300",
      iconCls: data.kpis.eventsWithIssues ? "text-amber-500" : "text-slate-300",
      title: "Count of affected EVENTS — distinct from the number of individual issues",
    },
    {
      label: "Critical issues", value: data.kpis.criticalIssues, icon: <AlertOctagon size={13} />,
      numCls: data.kpis.criticalIssues ? "text-red-600" : "text-slate-300",
      iconCls: data.kpis.criticalIssues ? "text-red-500" : "text-slate-300",
      title: "Count of individual critical ISSUES across all events",
    },
  ];

  return (
    <div className={fullscreen ? "fixed inset-0 z-50 flex flex-col overflow-y-auto bg-slate-100 p-2 md:p-3 lg:overflow-hidden" : "flex flex-col lg:min-h-0 lg:flex-1"}>
      <div className="flex flex-col gap-1.5 lg:min-h-0 lg:flex-1">
        <div className="flex shrink-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <SystemStatusBar data={data} onOpenSystem={onOpenSystem} />
          </div>
          <DashboardKey />
          <button
            onClick={() => setFullscreen(!fullscreen)}
            className="shrink-0 rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50"
            title={fullscreen ? "Exit monitoring mode" : "Fullscreen monitoring mode"}
          >
            {fullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
          </button>
        </div>
        {stale && (
          <p className="shrink-0 rounded-md bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">
            Data is stale — the last successful refresh was {Math.round(ageMs / 60000)}m ago. Check connectivity.
          </p>
        )}

        {/* compact operational KPI strip */}
        <div className="grid shrink-0 grid-cols-3 gap-1.5 sm:grid-cols-6">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-md border border-slate-200 bg-white px-2 py-1.5" title={k.title}>
              <div className="flex items-center gap-1.5">
                <span className={k.iconCls}>{k.icon}</span>
                <span className={`text-[22px] font-extrabold leading-none tracking-tight tabular-nums ${k.numCls}`}>{k.value}</span>
              </div>
              <div className="mt-1 truncate text-[8px] font-semibold uppercase tracking-wider text-slate-400">{k.label}</div>
            </div>
          ))}
        </div>

        {/*
          The NOC grid: one grid, four panels, two flexible rows. minmax(0,…)
          tracks are what let panels SHRINK instead of forcing the layout to
          grow — content overflow lives inside each panel's own scroll body.
          Below lg this collapses to natural mobile flow.
        */}
        <div
          className="grid grid-cols-1 gap-1.5 lg:min-h-0 lg:flex-1 lg:grid-cols-12 lg:grid-rows-[minmax(0,1.45fr)_minmax(0,1fr)]"
        >
          {/*
            upper left:  Live Operations + Operations Timeline (stacked)
            upper right: Global Event Map — the narrower, taller right panel
                         gives the fixed world visualization a far better
                         aspect ratio than the old wide-shallow strip
            lower left:  Action Required · lower right: Upcoming Operations
          */}
          <div className="lg:flex lg:min-h-0 lg:flex-col lg:col-span-7 lg:row-start-1 lg:gap-1.5">
            <LiveOps events={data.liveOps} selectedId={selectedId} onSelect={setSelectedId} nowIso={data.generatedAt} />
            <OpsTimeline events={data.events} generatedAt={data.generatedAt} />
          </div>
          <div className="lg:flex lg:min-h-0 lg:flex-col lg:col-span-5 lg:row-start-1">
            <WorldMap pins={data.pins} unpinned={data.unpinned} selectedId={selectedId} onSelect={setSelectedId} />
          </div>
          <div className="lg:flex lg:min-h-0 lg:flex-col lg:col-span-7 lg:row-start-2">
            <ActionRequired groups={data.attention} />
          </div>
          <div className="lg:flex lg:min-h-0 lg:flex-col lg:col-span-5 lg:row-start-2">
            <UpcomingOps events={data.upcoming} nowIso={data.generatedAt} />
          </div>
        </div>

        <p className="shrink-0 text-right text-[9px] text-slate-400">
          auto-refresh 60s · last data {new Date(data.generatedAt).toLocaleTimeString()} ·{" "}
          <button onClick={onOpenSystem} className="font-semibold text-blue-600 hover:underline">technical detail →</button>
        </p>
      </div>
    </div>
  );
}
