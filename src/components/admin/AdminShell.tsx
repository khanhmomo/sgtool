"use client";

import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw, Radar, BarChart3 } from "lucide-react";
import type { DashboardData, DashFilters } from "@/lib/admin-dashboard";

const RANGES = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "year", label: "This year" },
  { id: "all", label: "All time" },
];

const TABS = [
  { id: "command", label: "Command Center", icon: <Radar size={12} /> },
  { id: "system", label: "System & Analytics", icon: <BarChart3 size={12} /> },
];

function relUpdated(iso: string, tick: number): string {
  void tick;
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

/**
 * Command-center shell — controlled component: tab and filter state are
 * owned by AdminDashboardClient, so switching never hits the network.
 * The data prop may be null on first paint — the chrome renders regardless,
 * because the shell appearing instantly is the whole point.
 */
export default function AdminShell({
  data,
  tab,
  onTabChange,
  filters,
  onFilterChange,
  hideFilters,
  revalidating,
  onRefresh,
  children,
}: {
  data: DashboardData | null;
  tab: string;
  onTabChange: (tab: string) => void;
  filters: DashFilters;
  onFilterChange: (key: keyof DashFilters, value: string) => void;
  hideFilters?: boolean;
  revalidating: boolean;
  onRefresh: () => void;
  children: ReactNode;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const sel = "h-7 rounded-md border border-slate-200 bg-white px-1.5 text-[11px] text-slate-700 outline-none focus:border-blue-400";

  return (
    <div className="mx-auto flex w-full max-w-[1800px] flex-col px-1 py-2 md:px-2 lg:min-h-0 lg:flex-1 lg:py-1">
      {/* header */}
      <div className="mb-1.5 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-base font-bold tracking-tight text-slate-900 md:text-lg">{tab === "system" ? "System & Analytics" : "Command Center"}</h1>
        <nav className="flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => onTabChange(t.id)}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors md:px-2.5 ${
                tab === t.id ? "bg-slate-900 text-white" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {t.icon}
              <span className="hidden sm:inline">{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {/* subtle refresh truth: quiet dot while revalidating, never a spinner takeover */}
          {revalidating && data && (
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" title="Refreshing data in the background" />
          )}
          {data && (
            <span className="text-[10px] text-slate-400">updated {relUpdated(data.generatedAt, tick)}</span>
          )}
          <button
            onClick={onRefresh}
            className="flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw size={11} className={revalidating ? "animate-spin" : ""} style={{ animationDuration: "1.6s" }} /> Refresh
          </button>
        </div>
      </div>

      {/* filter bar — operational event filters. Hidden in technical monitoring
          views where they would be irrelevant (spec: filter scoping). */}
      {!hideFilters && (
      <div className="mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5">
        <select value={filters.range} onChange={(e) => onFilterChange("range", e.target.value)} className={sel} title="Analytics window — affects traffic and trend charts only, never operational status">
          {RANGES.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
        <select value={filters.type} onChange={(e) => onFilterChange("type", e.target.value)} className={sel}>
          <option value="">All types</option>
          {(data?.filterOptions.types || []).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={filters.country} onChange={(e) => onFilterChange("country", e.target.value)} className={sel}>
          <option value="">All countries</option>
          {(data?.filterOptions.countries || []).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={filters.tl} onChange={(e) => onFilterChange("tl", e.target.value)} className={sel}>
          <option value="">All team leaders</option>
          {(data?.filterOptions.tls || []).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={filters.status} onChange={(e) => onFilterChange("status", e.target.value)} className={sel}>
          <option value="">All statuses</option>
          <option value="planning">Planning</option>
          <option value="ready">Ready</option>
          <option value="live">Live</option>
          <option value="completed">Completed</option>
          <option value="archived">Archived</option>
        </select>
        <span className="hidden text-[9px] text-slate-400 lg:inline" title="Live/planning counts, the map, and attention items always reflect the present moment">
          Date range affects analytics only — operational status is always current
        </span>
      </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:overflow-hidden">{children}</div>
    </div>
  );
}
