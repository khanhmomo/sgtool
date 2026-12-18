"use client";

import { useCallback, useEffect, useState } from "react";
import type { DashFilters } from "@/lib/admin-dashboard";
import { useDashboardData } from "./useDashboardData";
import AdminShell from "./AdminShell";
import CommandCenter from "./CommandCenter";
import SystemWorkspace, { type SystemView } from "./SystemWorkspace";

/**
 * Client root of the admin dashboard — the performance-critical piece.
 *
 * Tab and filter state live HERE, in the browser:
 * - switching tabs is a pure client render — zero network, zero remount of
 *   the shell, no server round-trip. The URL is synchronized shallowly via
 *   the native History API (the Next.js-integrated pattern), preserving
 *   deep links and back/forward navigation.
 * - filter changes swap the SWR key — cached combinations render instantly,
 *   uncached ones keep the previous board visible while fetching.
 * - data persists across in-app navigation via the SWR cache: returning to
 *   the dashboard shows the last dataset immediately and refreshes it in
 *   the background.
 */
const VALID_VIEWS: SystemView[] = ["overview", "performance", "infrastructure", "incidents", "usage"];

export default function AdminDashboardClient({
  initialTab,
  initialFilters,
  initialView,
  initialMonRange,
}: {
  initialTab: string;
  initialFilters: DashFilters;
  initialView?: string;
  initialMonRange?: string;
}) {
  const [tab, setTab] = useState(initialTab === "system" ? "system" : "command");
  const [systemVisited, setSystemVisited] = useState(initialTab === "system");
  const [filters, setFilters] = useState<DashFilters>(initialFilters);
  const [systemView, setSystemView] = useState<SystemView>(
    VALID_VIEWS.includes(initialView as SystemView) ? (initialView as SystemView) : "overview"
  );
  const [monRange, setMonRange] = useState(initialMonRange || "24h");
  const { data, initialLoading, revalidating, error, refresh } = useDashboardData(filters);

  // shallow URL sync — pushState is integrated into the Next router, so
  // useSearchParams-driven components stay correct and back/forward works
  const syncUrl = useCallback((nextTab: string, nextFilters: DashFilters, nextView?: string, nextMonRange?: string) => {
    const p = new URLSearchParams();
    if (nextTab !== "command") p.set("tab", nextTab);
    if (nextFilters.range !== "7d") p.set("range", nextFilters.range);
    if (nextFilters.type) p.set("type", nextFilters.type);
    if (nextFilters.country) p.set("country", nextFilters.country);
    if (nextFilters.tl) p.set("tl", nextFilters.tl);
    if (nextFilters.status) p.set("status", nextFilters.status);
    if (nextTab === "system" && nextView && nextView !== "overview") p.set("view", nextView);
    if (nextTab === "system" && nextMonRange && nextMonRange !== "24h") p.set("mrange", nextMonRange);
    const qs = p.toString();
    window.history.pushState(null, "", `/dashboard${qs ? `?${qs}` : ""}`);
  }, []);

  const changeTab = useCallback(
    (next: string) => {
      setTab(next);
      if (next === "system") setSystemVisited(true);
      syncUrl(next, filters, systemView, monRange);
    },
    [filters, syncUrl, systemView, monRange]
  );

  const changeSystemView = useCallback(
    (v: SystemView) => {
      setSystemView(v);
      syncUrl(tab, filters, v, monRange);
    },
    [tab, filters, monRange, syncUrl]
  );

  const changeMonRange = useCallback(
    (r: string) => {
      setMonRange(r);
      syncUrl(tab, filters, systemView, r);
    },
    [tab, filters, systemView, syncUrl]
  );

  const changeFilter = useCallback(
    (key: keyof DashFilters, value: string) => {
      setFilters((prev) => {
        const next = { ...prev, [key]: value };
        syncUrl(tab, next, systemView, monRange);
        return next;
      });
    },
    [tab, syncUrl, systemView, monRange]
  );

  // browser back/forward — adopt the URL state
  useEffect(() => {
    const onPop = () => {
      const p = new URLSearchParams(window.location.search);
      setTab(p.get("tab") === "system" ? "system" : "command");
      setFilters({
        range: p.get("range") || "7d",
        type: p.get("type") || "",
        country: p.get("country") || "",
        tl: p.get("tl") || "",
        status: p.get("status") || "",
      });
      const v = p.get("view");
      if (v && VALID_VIEWS.includes(v as SystemView)) setSystemView(v as SystemView);
      setMonRange(p.get("mrange") || "24h");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return (
    <AdminShell
      data={data}
      tab={tab}
      onTabChange={changeTab}
      filters={filters}
      onFilterChange={changeFilter}
      revalidating={revalidating}
      onRefresh={() => void refresh()}
      hideFilters={tab === "system" && systemView !== "usage"}
    >
      {initialLoading || !data ? (
        <DashboardLoading error={error ? String(error) : ""} />
      ) : (
        <>
          {/*
            State preservation strategy: once a tab has been visited it STAYS
            MOUNTED, hidden with CSS. The Leaflet map, panel scroll positions,
            expanded cards and chart state survive switching — tabs flip in
            single-digit milliseconds instead of remounting a map.
            System is lazy-mounted on first visit: nobody pays for analytics
            they never open. Memory cost is one map instance + one analytics
            tree — the correct trade for a monitoring workspace, and bounded.
          */}
          <div className={tab === "command" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <CommandCenter data={data} onOpenSystem={() => changeTab("system")} />
          </div>
          {(tab === "system" || systemVisited) && (
            <div className={tab === "system" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <SystemWorkspace
                active={tab === "system"}
                data={data}
                view={systemView}
                onViewChange={changeSystemView}
                range={monRange}
                onRangeChange={changeMonRange}
              />
            </div>
          )}
        </>
      )}
    </AdminShell>
  );
}

/** first-paint placeholder — fixed grid geometry so nothing jumps when data arrives */
function DashboardLoading({ error }: { error: string }) {
  return (
    <div className="grid grid-cols-1 gap-1.5 lg:min-h-0 lg:flex-1 lg:grid-cols-12 lg:grid-rows-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-white lg:col-span-7 lg:row-start-1">
        <p className="text-xs text-slate-400">{error ? `Dashboard failed to load — ${error}` : "Loading operations data…"}</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white lg:col-span-5 lg:row-start-1" />
      <div className="rounded-lg border border-slate-200 bg-white lg:col-span-7 lg:row-start-2" />
      <div className="rounded-lg border border-slate-200 bg-white lg:col-span-5 lg:row-start-2" />
    </div>
  );
}
