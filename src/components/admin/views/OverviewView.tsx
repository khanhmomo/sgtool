"use client";

/**
 * Overview — the single-viewport system health answer.
 * Questions answered here, top to bottom:
 *   1. Is the application healthy?          → health banner
 *   2. How fast / reliable is it?           → KPI row
 *   3. Which services are degraded?         → service matrix
 *   4. What should IT investigate first?    → incident queue + slowest endpoints
 * Everything dense links to the detailed view that owns the metric.
 */
import { useState } from "react";
import { Panel, Kpi, StateBadge, EmptyState, Td, fmtMs, fmtPct, relTime, SeverityChip, STATE } from "../sysui";
import type { HealthState } from "../sysui";
import TimeSeriesChart from "../TimeSeriesChart";
import type { SystemView } from "../SystemWorkspace";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mon = any;

// audience colors — blue/purple convention preserved from usage analytics
export const CAT_COLORS: Record<string, string> = {
  photographer: "#3b82f6",   // blue — photographer traffic
  "team-leader": "#8b5cf6",  // purple — team leader traffic
  admin: "#14b8a6",
  internal: "#94a3b8",
  cron: "#64748b",
  auth: "#0ea5e9",
  other: "#cbd5e1",
};

export default function OverviewView({ mon, onNavigate }: { mon: Mon; onNavigate: (v: SystemView) => void }) {
  const { data, error, isLoading } = mon;
  // synchronized crosshair index — buckets share the server-aligned fixed
  // grid across all three charts, so one index is one instant everywhere
  const [syncIndex, setSyncIndex] = useState<number | null>(null);

  if (error) {
    return (
      <Panel className="p-3">
        <p className="text-xs text-amber-600">
          Monitoring backend unavailable — operational data in the Command Center remains valid.
          Monitoring failures never affect event operations.
        </p>
      </Panel>
    );
  }
  if (isLoading || !data) {
    return (
      <div className="grid min-h-0 flex-1 grid-rows-[auto_auto_auto_minmax(0,1fr)] gap-2">
        <div className="h-9 rounded-md border border-slate-200 bg-white" />
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[62px] rounded-md border border-slate-200 bg-white" />)}
        </div>
        <div className="rounded-md border border-slate-200 bg-white" />
      </div>
    );
  }

  // overall health = worst of (services, lifecycle, incidents) — one canonical roll-up
  const serviceStates: HealthState[] = [
    ...data.services.map((s: Mon) => s.state as HealthState),
    data.lifecycle.state as HealthState,
  ];
  const critIncidents = data.incidents.filter((i: Mon) => i.severity === "critical").length;
  const overall: HealthState =
    serviceStates.includes("critical") || critIncidents ? "critical"
    : serviceStates.includes("degraded") || data.incidents.length ? "degraded"
    : serviceStates.every((s) => s === "operational") ? "operational"
    : serviceStates.includes("stale") ? "stale" : "unknown";

  // probe-measured database availability over 24h — independent measurement,
  // explicitly NOT the request success rate
  const avail24 = data.availabilityWindows.find((w: Mon) => w.window === "24h")?.database ?? null;
  const latSeries = data.api.latencySeries || [];
  const spark95 = latSeries.filter(Boolean).map((b: Mon) => b.p95);
  const dbSpark = (data.db.latencySeries || []).filter(Boolean).map((b: Mon) => b.p95);
  const thrSpark = (data.api.throughputSeries || []).filter(Boolean).map((b: Mon) => b.total);
  const nowMs = new Date(data.generatedAt).getTime();
  const sinceMs = nowMs - rangeMs(data.range);
  const slowest = [...data.endpoints].sort((a: Mon, b: Mon) => b.p95 - a.p95).slice(0, 8);

  return (
    <div className="grid min-h-0 flex-1 gap-2 lg:grid-rows-[auto_auto_auto_minmax(0,1fr)] lg:overflow-hidden">
      {/* ── health banner — the one-line answer ── */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-white px-3 py-2">
        <div className="flex items-center gap-2">
          <StateBadge state={overall} className="text-sm font-semibold" />
          <span className="text-sm font-semibold text-slate-800">System health</span>
        </div>
        <span className="text-xs text-slate-400">
          rolled up from {data.services.length + 1} monitored services · {data.incidents.length} active incident{data.incidents.length === 1 ? "" : "s"}
        </span>
        {data.incidents.length > 0 && (
          <button onClick={() => onNavigate("incidents")} className="ml-auto text-xs font-medium text-indigo-600 hover:underline">
            investigate {data.incidents.length} incident{data.incidents.length === 1 ? "" : "s"} →
          </button>
        )}
      </div>

      {/* ── KPI row — each links to its canonical detailed view ── */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <Kpi
          label="Request volume"
          value={data.api.total ? String(data.api.total) : "—"}
          sub={data.api.total ? `${data.api.rpm} req/min avg` : "no samples in window"}
          tone="text-slate-800"
          spark={thrSpark} color="#6366f1"
          onClick={() => onNavigate("performance")}
          title="Total recorded API requests in the window. Composition by audience is shown in the strip below."
        />
        <Kpi
          label="API p95 latency"
          value={fmtMs(data.api.p95)}
          sub={`p50 ${fmtMs(data.api.p50)} · ${data.api.total} samples`}
          tone={data.api.p95 > 3000 ? "text-red-600" : data.api.p95 > 1000 ? "text-amber-600" : "text-emerald-600"}
          spark={spark95} color="#f59e0b"
          onClick={() => onNavigate("performance")}
        />
        <Kpi
          label="Database p95"
          value={fmtMs(data.db.p95)}
          sub={`${data.db.count} queries · ${data.db.slowCount} slow`}
          tone={data.db.p95 > 2000 ? "text-red-600" : data.db.p95 > 800 ? "text-amber-600" : "text-emerald-600"}
          spark={dbSpark} color="#f59e0b"
          onClick={() => onNavigate("performance")}
        />
        <Kpi
          label="HTTP 5xx rate"
          value={fmtPct(data.api.errorRate)}
          sub={`${data.api.distribution.s5xx} of ${data.api.total} requests`}
          tone={data.api.errorRate > 5 ? "text-red-600" : data.api.errorRate > 0 ? "text-amber-600" : "text-emerald-600"}
          onClick={() => onNavigate("performance")}
        />
        <Kpi
          label="Navigation p95"
          value={data.rum.navigation.samples ? fmtMs(data.rum.navigation.p95) : "—"}
          sub={data.rum.navigation.samples ? `${data.rum.navigation.samples} real-user navs` : "awaiting real-user samples"}
          tone={data.rum.navigation.p95 > 2000 ? "text-red-600" : data.rum.navigation.p95 > 500 ? "text-amber-600" : "text-emerald-600"}
          onClick={() => onNavigate("performance")}
        />
        <Kpi
          label="Probe availability 24h"
          value={avail24 === null ? "—" : fmtPct(avail24)}
          sub={avail24 === null ? "no probe coverage" : "independently probed"}
          tone={avail24 === null ? "text-slate-400" : avail24 < 99 ? "text-amber-600" : "text-emerald-600"}
          onClick={() => onNavigate("infrastructure")}
          title="Database reachability measured by scheduled probes — independent of user traffic. Distinct from request success rate."
        />
      </div>

      {/* ── traffic composition — who is generating the requests ── */}
      {data.api.composition?.length > 0 && (
        <button onClick={() => onNavigate("performance")} className="block w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-left hover:border-slate-300" title="Request composition by audience. Internal monitoring and admin traffic are measured separately so they never obscure user-facing performance. Details in Performance.">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full">
            {data.api.composition.map((c: Mon) => (
              <div key={c.category} style={{ width: `${(c.count / Math.max(1, data.api.total)) * 100}%`, background: CAT_COLORS[c.category] || "#cbd5e1" }} />
            ))}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
            {data.api.composition.map((c: Mon) => (
              <span key={c.category} className="flex items-center gap-1 text-[11px] text-slate-500">
                <span className="inline-block size-2 rounded-full" style={{ background: CAT_COLORS[c.category] || "#cbd5e1" }} />
                {c.category} <span className="tabular-nums text-slate-400">{Math.round((c.count / Math.max(1, data.api.total)) * 100)}%</span>
              </span>
            ))}
            {data.api.userFacing?.count > 0 && (
              <span className="ml-auto text-[11px] text-slate-500">
                user-facing p95 <span className={`font-semibold tabular-nums ${data.api.userFacing.p95 > 3000 ? "text-red-600" : data.api.userFacing.p95 > 1000 ? "text-amber-600" : "text-emerald-600"}`}>{fmtMs(data.api.userFacing.p95)}</span>
                <span className="text-slate-400"> · {data.api.userFacing.count} req</span>
              </span>
            )}
          </div>
        </button>
      )}

      {/* ── main region: two balanced columns ── */}
      <div className="grid min-h-0 gap-2 lg:grid-cols-12">
        {/* LEFT — correlated technical trends, flexible heights share space */}
        <div className="flex min-h-0 flex-col gap-2 lg:col-span-7 lg:overflow-y-auto">
          {/* API latency */}
          <Panel
            title="API latency"
            subtitle={`p50 / p95 · ${data.range}`}
            className="min-h-[168px] flex-1"
            bodyClassName="flex flex-col"
            action={<button onClick={() => onNavigate("performance")} className="text-[11px] font-medium text-indigo-600 hover:underline">Performance →</button>}
          >
            <TimeSeriesChart
              buckets={latSeries}
              sinceMs={sinceMs}
              nowMs={nowMs}
              unit="ms"
              flexHeight
              minHeight={100}
              series={[
                { key: "p95", label: "p95", color: "#f59e0b", get: (b) => b.p95 },
                { key: "p50", label: "p50", color: "#10b981", get: (b) => b.p50 },
              ]}
              threshold={{ value: 3000, label: "3s degradation threshold" }}
              syncIndex={syncIndex}
              onSync={setSyncIndex}
            />
          </Panel>

          {/* database latency — same aligned grid, same range */}
          <Panel
            title="Database latency"
            subtitle="driver round-trip p50 / p95"
            className="min-h-[168px] flex-1"
            bodyClassName="flex flex-col"
            action={
              <span className="flex items-center gap-2 text-[11px] text-slate-400">
                <span className="tabular-nums">{data.db.count} queries</span>
                <span className={`tabular-nums ${data.db.slowCount ? "text-amber-600" : ""}`}>
                  {data.db.slowCount} slow{data.db.count ? ` (${Math.round((data.db.slowCount / data.db.count) * 1000) / 10}%)` : ""}
                </span>
                {data.db.errors > 0 && <span className="tabular-nums font-semibold text-red-600">{data.db.errors} errors</span>}
              </span>
            }
          >
            <TimeSeriesChart
              buckets={data.db.latencySeries || []}
              sinceMs={sinceMs}
              nowMs={nowMs}
              unit="ms"
              flexHeight
              minHeight={100}
              series={[
                { key: "p95", label: "p95", color: "#f59e0b", get: (b) => b.p95 },
                { key: "p50", label: "p50", color: "#10b981", get: (b) => b.p50 },
              ]}
              threshold={{ value: 2000, label: "2s slow-query threshold" }}
              syncIndex={syncIndex}
              onSync={setSyncIndex}
            />
          </Panel>

          {/* throughput + 5xx — counts and errors visually distinct */}
          <Panel
            title="Request throughput & 5xx errors"
            subtitle="per time bucket"
            className="min-h-[168px] flex-1"
            bodyClassName="flex flex-col"
            action={
              <span className="text-[11px] tabular-nums text-slate-400">
                {data.api.total} requests · {data.api.rpm}/min avg
              </span>
            }
          >
            <TimeSeriesChart
              buckets={data.api.throughputSeries || []}
              sinceMs={sinceMs}
              nowMs={nowMs}
              unit="count"
              flexHeight
              minHeight={100}
              series={[
                { key: "total", label: "requests", color: "#6366f1", get: (b) => b.total },
                { key: "errors", label: "5xx errors", color: "#ef4444", get: (b) => b.errors },
              ]}
              syncIndex={syncIndex}
              onSync={setSyncIndex}
            />
          </Panel>
        </div>

        {/* RIGHT — health + investigation, content-sized, lists scroll internally */}
        <div className="flex min-h-0 flex-col gap-2 lg:col-span-5">
        {/* service matrix compact — content-sized, never stretched */}
        <Panel
          title="Services"
          className="shrink-0"
          bodyClassName="overflow-y-auto"
          pad={false}
          action={<button onClick={() => onNavigate("infrastructure")} className="text-[11px] font-medium text-indigo-600 hover:underline">Infrastructure →</button>}
        >
          <table className="w-full">
            <tbody>
              {data.services.map((svc: Mon) => (
                <tr key={svc.service} className="border-b border-slate-50 last:border-0">
                  <Td className="pl-3 font-medium text-slate-700">{svc.service}</Td>
                  <Td><StateBadge state={svc.state} /></Td>
                  <Td num className="pr-3 text-slate-400">{fmtMs(svc.p95)}</Td>
                </tr>
              ))}
              <tr className="border-b border-slate-50 last:border-0">
                <Td className="pl-3 font-medium text-slate-700">lifecycle engine</Td>
                <Td><StateBadge state={data.lifecycle.state} /></Td>
                <Td num className="pr-3 text-slate-400">{relTime(data.lifecycle.lastRun)}</Td>
              </tr>
            </tbody>
          </table>
        </Panel>

        {/* incidents — content-sized, capped; never inflated to fill space */}
          <Panel
            title="Active incidents"
            className="max-h-44 shrink-0"
            bodyClassName="overflow-y-auto"
            pad={false}
            action={<button onClick={() => onNavigate("incidents")} className="text-[11px] font-medium text-indigo-600 hover:underline">all →</button>}
          >
            {data.incidents.length === 0 ? (
              <EmptyState compact title="No active incidents" hint="Threshold-based detection over the current window — minimum sample counts applied." />
            ) : (
              <div className="divide-y divide-slate-50">
                {data.incidents.slice(0, 5).map((inc: Mon, i: number) => (
                  <button key={i} onClick={() => onNavigate("incidents")} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50">
                    <SeverityChip severity={inc.severity} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-slate-800">{inc.title}</div>
                      <div className="truncate text-[11px] text-slate-400">{inc.service} · {inc.detail}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Panel>
          <Panel
            title="Slowest endpoints"
            subtitle="p95 in window"
            className="min-h-0 lg:flex-1"
            bodyClassName="overflow-y-auto"
            pad={false}
            action={<button onClick={() => onNavigate("performance")} className="text-[11px] font-medium text-indigo-600 hover:underline">all →</button>}
          >
            {slowest.length === 0 ? (
              <EmptyState compact title="No request samples in window" />
            ) : (
              <div className="divide-y divide-slate-50">
                {slowest.map((e: Mon) => {
                  const maxP95 = slowest[0]?.p95 || 1;
                  const barColor = e.p95 > 3000 ? "#ef4444" : e.p95 > 1000 ? "#f59e0b" : "#94a3b8";
                  return (
                    <button key={e.endpoint} onClick={() => onNavigate("performance")} className="block w-full px-3 py-1.5 text-left hover:bg-slate-50" title={`${e.endpoint} — p95 ${fmtMs(e.p95)}, p50 ${fmtMs(e.p50)}, ${e.count} requests`}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700">{e.endpoint}</span>
                        <span className={`shrink-0 tabular-nums text-[11px] font-semibold ${e.p95 > 3000 ? "text-red-600" : e.p95 > 1000 ? "text-amber-600" : "text-slate-600"}`}>{fmtMs(e.p95)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <div className="h-full rounded-full" style={{ width: `${Math.max(2, (e.p95 / maxP95) * 100)}%`, background: barColor }} />
                        </div>
                        <span className="shrink-0 tabular-nums text-[10px] text-slate-400">{e.count} req</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function rangeMs(range: string): number {
  return { "15m": 9e5, "1h": 3.6e6, "6h": 2.16e7, "24h": 8.64e7, "7d": 6.048e8, "30d": 2.592e9 }[range] || 8.64e7;
}

// re-export for consumers that need STATE
export { STATE };
