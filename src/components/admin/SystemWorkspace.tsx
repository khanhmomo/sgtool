"use client";

/**
 * SystemWorkspace — the System & Analytics observability workspace.
 *
 * Information architecture:
 *   Overview       — is the system healthy? what needs investigation first?
 *   Performance    — API / database / frontend latency investigation
 *   Infrastructure — services, dependencies, jobs, coverage
 *   Incidents      — errors, incidents, audit log investigation
 *   Usage          — product usage analytics (photographer/TL traffic)
 *
 * Data architecture: ONE monitoring payload, fetched once per time range,
 * shared by all technical views through the SWR cache — switching views is
 * instant and issues zero requests. The payload is a single compact
 * aggregate (~30KB); the heavy cost is server-side aggregation, which is
 * TTL-cached and would not benefit from per-view splitting because all
 * views draw on overlapping collections. Usage analytics reuses the
 * already-loaded operational dashboard data — no additional fetch at all.
 */
import { useState } from "react";
import useSWR from "swr";
import type { DashboardData } from "@/lib/admin-dashboard";
import { SegmentedNav, RangePicker } from "./sysui";
import OverviewView from "./views/OverviewView";
import PerformanceView from "./views/PerformanceView";
import InfrastructureView from "./views/InfrastructureView";
import IncidentsView from "./views/IncidentsView";
import UsageView from "./views/UsageView";

export type SystemView = "overview" | "performance" | "infrastructure" | "incidents" | "usage";

const VIEWS: { id: SystemView; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "performance", label: "Performance" },
  { id: "infrastructure", label: "Infrastructure" },
  { id: "incidents", label: "Incidents & Errors" },
  { id: "usage", label: "Usage" },
];

const fetcher = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));

export function useMonitoring(range: string, active = true) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return useSWR<any>(`/api/admin/monitoring?range=${range}`, fetcher, {
    refreshInterval: 30000,
    revalidateOnFocus: true,
    dedupingInterval: 5000,
    keepPreviousData: true,
    // visibility-aware: polling pauses entirely while the workspace is hidden
    // (Command Center active) or the browser tab is in the background. The
    // monitoring dashboard must never become the app's primary load source.
    isPaused: () => !active || (typeof document !== "undefined" && document.hidden),
  });
}

export default function SystemWorkspace({
  data,
  view,
  onViewChange,
  range,
  onRangeChange,
  active = true,
}: {
  data: DashboardData;
  active?: boolean;
  view: SystemView;
  onViewChange: (v: SystemView) => void;
  range: string;
  onRangeChange: (r: string) => void;
}) {
  const mon = useMonitoring(range, active);
  const [visited, setVisited] = useState<Set<SystemView>>(new Set([view]));

  const changeView = (v: SystemView) => {
    setVisited((prev) => new Set(prev).add(v));
    onViewChange(v);
  };

  const isTechView = view !== "usage";

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:h-full">
      {/* workspace header — navigation + scoped filters, always visible */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 pb-2">
        <SegmentedNav options={VIEWS} value={view} onChange={changeView} />
        <div className="ml-auto flex items-center gap-2">
          {isTechView && <RangePicker value={range} onChange={onRangeChange} />}
          {isTechView && mon.data && (
            <span className="hidden text-[11px] text-slate-400 sm:inline" title="Deployment identity of the telemetry being displayed">
              {mon.data.env} · v{mon.data.version}
            </span>
          )}
          {isTechView && mon.isValidating && !mon.isLoading && (
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" title="refreshing in background" />
          )}
        </div>
      </div>

      {/* views — visited views stay mounted (hidden) so chart state, scroll
          positions and filters survive switching; first visit lazy-mounts */}
      <ViewPane active={view === "overview"} mounted={visited.has("overview") || view === "overview"} fill>
        <OverviewView mon={mon} onNavigate={changeView} />
      </ViewPane>
      <ViewPane active={view === "performance"} mounted={visited.has("performance") || view === "performance"}>
        <PerformanceView mon={mon} />
      </ViewPane>
      <ViewPane active={view === "infrastructure"} mounted={visited.has("infrastructure") || view === "infrastructure"}>
        <InfrastructureView mon={mon} />
      </ViewPane>
      <ViewPane active={view === "incidents"} mounted={visited.has("incidents") || view === "incidents"}>
        <IncidentsView mon={mon} data={data} />
      </ViewPane>
      <ViewPane active={view === "usage"} mounted={visited.has("usage") || view === "usage"}>
        <UsageView data={data} />
      </ViewPane>
    </div>
  );
}

function ViewPane({ active, mounted, children, fill }: {
  active: boolean; mounted: boolean; children: React.ReactNode; fill?: boolean;
}) {
  if (!mounted) return null;
  return (
    <div className={active
      ? `min-h-0 ${fill ? "flex flex-1 flex-col lg:overflow-hidden" : "flex-1 lg:overflow-y-auto"}`
      : "hidden"
    }>
      {children}
    </div>
  );
}
