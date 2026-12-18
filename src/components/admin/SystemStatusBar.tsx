"use client";

import { Gauge, AlertOctagon } from "lucide-react";
import type { DashboardData } from "@/lib/admin-dashboard";
import { useNow } from "./useNow";

type State = "operational" | "degraded" | "critical" | "unknown" | "unmonitored";

const DOT: Record<State, string> = {
  operational: "bg-emerald-500",
  degraded: "bg-amber-500",
  critical: "bg-red-500",
  unknown: "bg-slate-400",
  unmonitored: "bg-slate-300",
};

function Metric({
  label, state, value, unit, title,
}: {
  label: string; state: State; value: string; unit?: string; title: string;
}) {
  return (
    <span className="flex items-baseline gap-1" title={title}>
      <span className={`h-1.5 w-1.5 self-center rounded-full ${DOT[state]}`} />
      <span className="text-[9px] font-medium uppercase tracking-wide text-slate-400">{label}</span>
      <span className={`text-[11px] font-bold tabular-nums ${state === "unmonitored" || state === "unknown" ? "font-medium text-slate-400" : "text-slate-800"}`}>
        {value}
      </span>
      {unit && <span className="text-[8px] text-slate-400">{unit}</span>}
    </span>
  );
}

/**
 * Infrastructure telemetry strip — instrument-style: health dot, big-ish
 * tabular value, muted label. Unmonitored reads as distinctly dead text,
 * never as a healthy zero. Click anywhere for System & Analytics detail.
 */
export default function SystemStatusBar({
  data,
  onOpenSystem,
}: {
  data: DashboardData;
  onOpenSystem: () => void;
}) {
  const { health, errors } = data;
  const nowMs = useNow(30000);

  const dbState: State = health.dbMs < 400 ? "operational" : health.dbMs < 1500 ? "degraded" : "critical";
  const errState: State = errors.total24h === 0 ? "operational" : errors.total24h < 10 ? "degraded" : "critical";
  const ingestAge = health.lastPageviewAt && nowMs ? nowMs - new Date(health.lastPageviewAt).getTime() : null;
  const ingestState: State = !health.lastPageviewAt ? "unknown" : ingestAge !== null && ingestAge < 86400000 ? "operational" : "degraded";

  return (
    <button
      onClick={onOpenSystem}
      className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-left transition-colors hover:border-slate-300"
      title="Open System & Analytics for technical detail"
    >
      <span className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
        <Gauge size={11} /> Telemetry
      </span>
      <Metric
        label="Database" state={dbState} value={String(health.dbMs)} unit="ms"
        title={`Database query latency measured in this request: ${health.dbMs}ms — proves connectivity now, not historical availability`}
      />
      <Metric
        label="Errors · 24h" state={errState} value={String(errors.total24h)} unit="24h"
        title="Server-side errors captured by application instrumentation — coverage is partial, see System & Analytics"
      />
      <Metric
        label="Analytics ingestion" state={ingestState} value={health.lastPageviewAt ? String(health.pageviews24h) : "—"} unit="/24h"
        title={health.lastPageviewAt ? `Analytics ingestion active — ${health.pageviews24h} events in 24h, last ${health.lastPageviewAt}` : "No analytics events recorded yet"}
      />
      <Metric
        label="Lifecycle engine"
        state={
          // canonical classifyLifecycle output — the SAME state System &
          // Analytics shows, so the two can never contradict
          (health.lifecycle as { state?: string }).state === "critical" ? "critical" :
          (health.lifecycle as { state?: string }).state === "stale" ? "degraded" :
          (health.lifecycle as { state?: string }).state === "operational" ? "operational" :
          !health.lifecycle.lastFinishedAt ? "unknown" :
          health.lifecycle.failed || health.lifecycle.error ? "critical" :
          health.lifecycle.stale ? "degraded" : "operational"
        }
        value={!health.lifecycle.lastFinishedAt ? "never run" : health.lifecycle.stale ? "stale" : `${health.lifecycle.transitioned}Δ`}
        title={
          !health.lifecycle.lastFinishedAt
            ? "The automatic event lifecycle engine has never recorded a run — check cron deployment"
            : `Automatic lifecycle engine — last reconciliation ${health.lifecycle.lastFinishedAt}, ${health.lifecycle.evaluated} events evaluated, ${health.lifecycle.transitioned} transitions, ${health.lifecycle.failed} failures`
        }
      />
      {errors.total24h > 0 && <AlertOctagon size={12} className="ml-auto text-red-500" />}
    </button>
  );
}
