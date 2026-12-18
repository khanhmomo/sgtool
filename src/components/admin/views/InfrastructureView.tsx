"use client";

/**
 * Infrastructure — services, dependencies, scheduled jobs, deployment.
 * The compact service health table is the primary component. Monitoring
 * coverage lives in a drawer, not a permanent card.
 */
import { useState } from "react";
import { Panel, EmptyState, Th, Td, StateBadge, fmtMs, fmtPct, relTime, fmtBytes, Drawer } from "../sysui";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mon = any;

export default function InfrastructureView({ mon }: { mon: Mon }) {
  const { data, isLoading, error } = mon;
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  if (error) return <Panel className="p-3"><p className="text-xs text-amber-600">Monitoring data unavailable.</p></Panel>;
  if (isLoading || !data) return <div className="grid gap-2"><div className="h-40 rounded-md border border-slate-200 bg-white" /><div className="h-40 rounded-md border border-slate-200 bg-white" /></div>;

  return (
    <div className="grid content-start items-start gap-2 pb-4 lg:grid-cols-2">
      {/* ═══ service health — primary component ═══ */}
      <Panel title="Service health" subtitle="state derives only from measured probes" className="lg:col-span-2" pad={false} bodyClassName="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-slate-100">
              <Th className="pl-3">Service</Th>
              <Th>State</Th>
              <Th num title="Share of successful probes within measured coverage — never extrapolated">Availability</Th>
              <Th num>Latency p95</Th>
              <Th num>Failure rate</Th>
              <Th num>Last success</Th>
              <Th num title="Most recent probe attempt — freshness of the monitoring itself">Last probe</Th>
              <Th num className="pr-3">Probes</Th>
            </tr>
          </thead>
          <tbody>
            {data.services.map((svc: Mon) => (
              <tr key={svc.service} className="border-b border-slate-50">
                <Td className="pl-3 font-medium text-slate-700">{svc.service}</Td>
                <Td><StateBadge state={svc.state} /></Td>
                <Td num>{svc.availability === null ? <span className="text-slate-300">no coverage</span> : fmtPct(svc.availability)}</Td>
                <Td num>{fmtMs(svc.p95)}</Td>
                <Td num className={svc.failureRate > 5 ? "text-amber-600" : ""}>{svc.failureRate === null ? "—" : fmtPct(svc.failureRate)}</Td>
                <Td num className="text-slate-500">{relTime(svc.lastSuccess)}</Td>
                <Td num className="text-slate-500">{relTime(svc.lastSample)}</Td>
                <Td num className="pr-3 text-slate-400">{svc.samples}</Td>
              </tr>
            ))}
            {/* lifecycle engine — a service row like any other */}
            <tr className="border-b border-slate-50">
              <Td className="pl-3 font-medium text-slate-700">lifecycle engine</Td>
              <Td><StateBadge state={data.lifecycle.state} /></Td>
              <Td num className="text-slate-300">n/a</Td>
              <Td num>{fmtMs(data.lifecycle.avgDurationMs)}</Td>
              <Td num className={data.lifecycle.consecutiveFailures ? "text-amber-600" : ""}>{data.lifecycle.consecutiveFailures ? `${data.lifecycle.consecutiveFailures} consec.` : "0"}</Td>
              <Td num className="text-slate-500">{relTime(data.lifecycle.lastRun)}</Td>
              <Td num className="text-slate-500">{relTime(data.lifecycle.lastRun)}</Td>
              <Td num className="pr-3 text-slate-400">{data.lifecycle.recentRuns.length}</Td>
            </tr>
          </tbody>
        </table>
        {/* probe-measured availability across windows */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500">
          <span className="font-medium text-slate-400">Database availability:</span>
          {data.availabilityWindows.map((w: Mon) => (
            <span key={w.window} className="tabular-nums">
              {w.window} <strong className={w.database === null ? "text-slate-300" : w.database < 99 ? "text-amber-600" : "text-emerald-600"}>{w.database === null ? "—" : fmtPct(w.database)}</strong>
            </span>
          ))}
          <span className="text-slate-400" title="Computed strictly within windows that have probe coverage — gaps are never assumed healthy">coverage-bound, never extrapolated</span>
        </div>
      </Panel>

      {/* ═══ scheduled jobs ═══ */}
      <Panel
        title="Scheduled jobs — lifecycle engine"
        subtitle={`expected every ${Math.round(data.lifecycle.expectedIntervalMs / 60000)}min`}
        pad={false}
        bodyClassName="overflow-y-auto max-h-64"
        action={
          <span className="flex items-center gap-2">
            <ManualRunButton onDone={() => mon.mutate?.()} />
            <button onClick={() => setJobsOpen(!jobsOpen)} className="text-[11px] font-medium text-indigo-600 hover:underline">{jobsOpen ? "less" : "details"}</button>
          </span>
        }
      >
        <div className="grid grid-cols-2 gap-1.5 px-3 pt-2 sm:grid-cols-5">
          <JobStat label="Last run" value={relTime(data.lifecycle.lastRun)} />
          <JobStat label="Next expected" value={nextExpected(data.lifecycle)} />
          <JobStat label="Scheduling delay" value={data.lifecycle.schedulingDelay === null ? "—" : fmtMs(data.lifecycle.schedulingDelay)} warn={(data.lifecycle.schedulingDelay || 0) > 180000} />
          <JobStat label="Consec. failures" value={String(data.lifecycle.consecutiveFailures)} warn={data.lifecycle.consecutiveFailures > 0} />
          <JobStat label="Avg duration" value={fmtMs(data.lifecycle.avgDurationMs)} />
        </div>
        {data.lifecycle.recentRuns.length === 0 ? (
          <EmptyState compact title="No recorded cron executions" hint={`Expected interval is every ${Math.round(data.lifecycle.expectedIntervalMs / 60000)}min — if this persists, the cron trigger is not configured.`} />
        ) : (
          <table className="mt-1 w-full">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-slate-100">
                <Th className="pl-3">Time</Th><Th>Source</Th><Th num>Duration</Th><Th num>Evaluated</Th><Th num>Transitions</Th><Th num className="pr-3">Result</Th>
              </tr>
            </thead>
            <tbody>
              {data.lifecycle.recentRuns.slice(0, jobsOpen ? 30 : 6).map((r: Mon, i: number) => (
                <tr key={i} className="border-b border-slate-50">
                  <Td className="pl-3 tabular-nums text-slate-500">{relTime(r.at)}</Td>
                  <Td>{r.source === "manual" ? <span className="rounded bg-indigo-50 px-1 text-[10px] font-semibold text-indigo-600">manual</span> : <span className="text-slate-400">{r.source || "cron"}</span>}</Td>
                  <Td num>{fmtMs(r.durationMs)}</Td>
                  <Td num>{r.evaluated}</Td>
                  <Td num>{r.transitioned}</Td>
                  <Td num className="pr-3">{r.error ? <span className="font-medium text-red-600" title={r.error}>failed</span> : <span className="text-emerald-600">ok</span>}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {/* ═══ uploads — TECHNICAL upload performance (not GPX adoption) ═══ */}
      <Panel title="Storage & upload pipeline" subtitle="server-side storage writes">
        <div className="grid grid-cols-4 gap-1.5">
          <JobStat label="Attempts" value={String(data.uploads.attempts)} />
          <JobStat label="Success rate" value={data.uploads.successRate === null ? "—" : fmtPct(data.uploads.successRate)} warn={data.uploads.successRate !== null && data.uploads.successRate < 95} />
          <JobStat label="p95 write time" value={data.uploads.count ? fmtMs(data.uploads.p95) : "—"} />
          <JobStat label="Bytes stored" value={fmtBytes(data.uploads.bytes)} />
        </div>
        <p className="mt-2 text-[11px] leading-snug text-slate-400">
          Measures the actual storage write inside upload handlers. Missing GPX submissions are operational
          readiness gaps tracked in the Command Center; GPX adoption statistics live in Usage Analytics.
        </p>
      </Panel>

      {/* ═══ runtime metadata strip — compact, deployment details in drawer ═══ */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 lg:col-span-2">
        <span className="text-[11px] text-slate-500">env <strong className="font-mono text-slate-700">{data.env}</strong></span>
        <span className="text-[11px] text-slate-500">version <strong className="font-mono text-slate-700">v{data.version}</strong></span>
        <span className="text-[11px] text-slate-500">region <strong className="font-mono text-slate-700">{data.region}</strong></span>
        <span className="text-[11px] text-slate-500">generated <strong className="tabular-nums text-slate-700">{relTime(data.generatedAt)}</strong></span>
        <span className="text-[11px] text-slate-500">
          coverage <strong className="text-slate-700">{data.coverage.filter((c: Mon) => c.state === "instrumented").length}/{data.coverage.length} instrumented</strong>
        </span>
        <button onClick={() => setCoverageOpen(true)} className="ml-auto text-[11px] font-medium text-indigo-600 hover:underline">
          deployment &amp; coverage details →
        </button>
      </div>

      {coverageOpen && (
        <Drawer title="Deployment & monitoring coverage" onClose={() => setCoverageOpen(false)}>
          <div className="mb-3 rounded-md border border-slate-100 p-2.5">
            <h4 className="mb-1 text-xs font-semibold text-slate-700">Runtime & deployment</h4>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <MetaRow k="Environment" v={data.env} />
              <MetaRow k="Version" v={`v${data.version}`} mono />
              <MetaRow k="Region" v={data.region} mono />
              <MetaRow k="Generated" v={relTime(data.generatedAt)} />
            </dl>
            <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
              Serverless instances cannot self-measure cold starts, memory or CPU — those require the hosting
              provider&apos;s observability APIs. Telemetry is environment-scoped: development data never mixes
              into production statistics.
            </p>
          </div>
          <p className="mb-3 text-xs leading-snug text-slate-500">
            Every metric is either instrumented with real measurement, partially covered, blocked by a
            documented infrastructure limitation, or not monitored. Nothing here is fabricated.
          </p>
          <div className="space-y-2">
            {data.coverage.map((c: Mon) => (
              <div key={c.metric} className="rounded-md border border-slate-100 px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">{c.metric}</span>
                  <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${
                    c.state === "instrumented" ? "bg-emerald-100 text-emerald-700"
                    : c.state === "partial" ? "bg-amber-100 text-amber-700"
                    : c.state === "blocked" ? "bg-red-100 text-red-600"
                    : "bg-slate-100 text-slate-400"
                  }`}>{c.state}</span>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-slate-500">{c.note}</p>
              </div>
            ))}
          </div>
        </Drawer>
      )}
    </div>
  );
}

function nextExpected(lc: Mon): string {
  if (!lc.lastRun) return "—";
  const at = new Date(lc.lastRun).getTime() + lc.expectedIntervalMs;
  const diff = at - Date.now();
  if (diff <= 0) return "overdue";
  const mins = Math.floor(diff / 60000);
  return mins < 1 ? `in ${Math.max(1, Math.floor(diff / 1000))}s` : `in ${mins}m`;
}

function ManualRunButton({ onDone }: { onDone?: () => void }) {
  const [state, setState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [msg, setMsg] = useState("");
  async function run() {
    setState("running");
    try {
      const r = await fetch("/api/admin/lifecycle/run", { method: "POST" });
      const d = await r.json();
      if (!r.ok) {
        setState("error");
        setMsg(d.concurrent ? "already running" : d.error || "failed");
      } else {
        setState("done");
        setMsg(`${d.transitioned ?? 0} transitions, ${d.evaluated ?? 0} evaluated`);
        onDone?.();
      }
    } catch {
      setState("error");
      setMsg("network error");
    }
    setTimeout(() => { setState("idle"); setMsg(""); }, 8000);
  }
  return (
    <span className="flex items-center gap-1.5" title="Manually execute lifecycle reconciliation. Idempotent (conditional atomic writes), concurrency-guarded, audited via LifecycleRun source:manual.">
      <button
        onClick={run}
        disabled={state === "running"}
        className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
      >
        {state === "running" ? "running…" : "run now"}
      </button>
      {msg && <span className={`text-[10px] ${state === "error" ? "text-red-600" : "text-emerald-600"}`}>{msg}</span>}
    </span>
  );
}

function JobStat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded bg-slate-50 px-2 py-1">
      <div className="text-[10px] font-medium text-slate-400">{label}</div>
      <div className={`tabular-nums text-sm font-bold ${warn ? "text-red-600" : "text-slate-700"}`}>{value}</div>
    </div>
  );
}
function MetaRow({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-slate-50 pb-1">
      <dt className="text-slate-400">{k}</dt>
      <dd className={`font-medium text-slate-700 ${mono ? "font-mono text-[11px]" : ""}`}>{v}</dd>
    </div>
  );
}
