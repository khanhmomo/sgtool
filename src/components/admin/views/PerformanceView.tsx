"use client";

/**
 * Performance — dedicated latency/throughput investigation workspace.
 * Three canonical sections: API, Database, Frontend. No metric appears
 * twice; sample counts sit beside every percentile.
 */
import { useEffect, useState } from "react";
import { Panel, EmptyState, Th, Td, fmtMs, fmtPct, relTime } from "../sysui";
import TimeSeriesChart from "../TimeSeriesChart";
import TraceWaterfall from "../TraceWaterfall";
import { CAT_COLORS } from "./OverviewView";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mon = any;

function rangeMs(range: string): number {
  return { "15m": 9e5, "1h": 3.6e6, "6h": 2.16e7, "24h": 8.64e7, "7d": 6.048e8, "30d": 2.592e9 }[range] || 8.64e7;
}

const VITAL_META: Record<string, { help: string; good: number; poor: number; unitless?: boolean }> = {
  LCP: { help: "Largest Contentful Paint — loading. Good <2.5s, poor >4s", good: 2500, poor: 4000 },
  FCP: { help: "First Contentful Paint — first pixels. Good <1.8s", good: 1800, poor: 3000 },
  INP: { help: "Interaction to Next Paint — responsiveness. Good <200ms", good: 200, poor: 500 },
  CLS: { help: "Cumulative Layout Shift — stability. Good <0.1", good: 0.1, poor: 0.25, unitless: true },
  TTFB: { help: "Time to First Byte — server/network. Good <800ms", good: 800, poor: 1800 },
};

export default function PerformanceView({ mon }: { mon: Mon }) {
  const { data, isLoading, error } = mon;
  const [drillEndpoint, setDrillEndpoint] = useState<string | null>(null);
  if (error) return <Panel className="p-3"><p className="text-xs text-amber-600">Monitoring data unavailable.</p></Panel>;
  if (isLoading || !data) return <div className="grid gap-2"><div className="h-40 rounded-md border border-slate-200 bg-white" /><div className="h-40 rounded-md border border-slate-200 bg-white" /></div>;

  const now = new Date(data.generatedAt).getTime();
  const sinceMs = now - rangeMs(data.range);
  const endpoints = [...data.endpoints].sort((a: Mon, b: Mon) => b.p95 - a.p95);
  const totalDist = data.api.distribution.s2xx + data.api.distribution.s3xx + data.api.distribution.s4xx + data.api.distribution.s5xx;

  return (
    <div className="grid content-start items-start gap-2 pb-4 lg:grid-cols-2">
      {/* ═══ API PERFORMANCE ═══ */}
      <h2 className="col-span-full mt-1 text-sm font-semibold text-slate-800">API performance</h2>

      <Panel title="Latency percentiles" subtitle={`p50 / p95 · ${data.range} · server-side approximation`} className="lg:col-span-1">
        <div className="mb-1.5 grid grid-cols-4 gap-1.5">
          <MiniStat label="p50" value={fmtMs(data.api.p50)} />
          <MiniStat label="p95" value={fmtMs(data.api.p95)} tone={data.api.p95 > 3000 ? "text-red-600" : data.api.p95 > 1000 ? "text-amber-600" : undefined} />
          <MiniStat label="p99" value={fmtMs(data.api.p99)} tone={data.api.p99 > 5000 ? "text-red-600" : undefined} />
          <MiniStat label="max" value={fmtMs(data.api.max)} />
        </div>
        <TimeSeriesChart
          buckets={data.api.latencySeries}
          sinceMs={sinceMs} nowMs={now} unit="ms" height={160}
          series={[
            { key: "p95", label: "p95", color: "#f59e0b", get: (b) => b.p95 },
            { key: "p50", label: "p50", color: "#10b981", get: (b) => b.p50 },
          ]}
          threshold={{ value: 3000, label: "3s degradation" }}
          sampleNote={`${data.api.total} requests in window`}
        />
      </Panel>

      <Panel title="Throughput & errors" subtitle="per bucket" className="lg:col-span-1">
        <div className="mb-1.5 grid grid-cols-4 gap-1.5">
          <MiniStat label="requests" value={String(data.api.total)} />
          <MiniStat label="req/min" value={String(data.api.rpm)} />
          <MiniStat label="5xx" value={fmtPct(data.api.errorRate)} tone={data.api.errorRate > 5 ? "text-red-600" : data.api.errorRate ? "text-amber-600" : undefined} />
          <MiniStat label="samples" value={String(data.api.count)} title="requests measured for latency percentiles" />
        </div>
        <TimeSeriesChart
          buckets={data.api.throughputSeries}
          sinceMs={sinceMs} nowMs={now} unit="count" height={160}
          series={[
            { key: "total", label: "requests", color: "#6366f1", get: (b) => b.total },
            { key: "errors", label: "5xx errors", color: "#ef4444", get: (b) => b.errors },
          ]}
        />
        {/* status distribution — compact proportional strip, not another chart */}
        {totalDist > 0 && (
          <div className="mt-2">
            <div className="flex h-2 w-full overflow-hidden rounded-full">
              <div className="bg-emerald-500" style={{ width: `${(data.api.distribution.s2xx / totalDist) * 100}%` }} title={`2xx — ${data.api.distribution.s2xx}`} />
              <div className="bg-slate-300" style={{ width: `${(data.api.distribution.s3xx / totalDist) * 100}%` }} title={`3xx — ${data.api.distribution.s3xx}`} />
              <div className="bg-amber-400" style={{ width: `${(data.api.distribution.s4xx / totalDist) * 100}%` }} title={`4xx — ${data.api.distribution.s4xx}`} />
              <div className="bg-red-500" style={{ width: `${(data.api.distribution.s5xx / totalDist) * 100}%` }} title={`5xx — ${data.api.distribution.s5xx}`} />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
              <span><span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />2xx {fmtPct((data.api.distribution.s2xx / totalDist) * 100, 0)}</span>
              <span><span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-slate-300" />3xx {fmtPct((data.api.distribution.s3xx / totalDist) * 100, 0)}</span>
              <span><span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-amber-400" />4xx {fmtPct((data.api.distribution.s4xx / totalDist) * 100, 0)}</span>
              <span><span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-red-500" />5xx {fmtPct((data.api.distribution.s5xx / totalDist) * 100, 0)}</span>
            </div>
          </div>
        )}
      </Panel>

      {/* traffic composition — user-facing traffic must not be obscured by
          internal monitoring noise */}
      {data.api.composition?.length > 0 && (
        <Panel title="Traffic composition" subtitle="request audience breakdown" className="lg:col-span-2" pad={false}>
          {data.api.userFacing?.count > 0 && (
            <div className="mx-3 mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 rounded bg-indigo-50/60 px-2.5 py-1.5">
              <span className="text-xs font-semibold text-slate-700">User-facing only</span>
              <span className="text-[11px] text-slate-500">photographer + team-leader + auth — excludes admin & internal monitoring</span>
              <span className="text-[11px] text-slate-600">p50 <strong className="tabular-nums">{fmtMs(data.api.userFacing.p50)}</strong></span>
              <span className="text-[11px] text-slate-600">p95 <strong className={`tabular-nums ${data.api.userFacing.p95 > 3000 ? "text-red-600" : data.api.userFacing.p95 > 1000 ? "text-amber-600" : ""}`}>{fmtMs(data.api.userFacing.p95)}</strong></span>
              <span className="text-[11px] text-slate-600">p99 <strong className="tabular-nums">{fmtMs(data.api.userFacing.p99)}</strong></span>
              <span className="text-[11px] text-slate-600">5xx <strong className={`tabular-nums ${data.api.userFacing.errorRate ? "text-red-600" : ""}`}>{fmtPct(data.api.userFacing.errorRate)}</strong></span>
              <span className="text-[11px] tabular-nums text-slate-400">{data.api.userFacing.count} req</span>
            </div>
          )}
          <table className="mt-1 w-full">
            <thead>
              <tr className="border-b border-slate-100">
                <Th className="pl-3">Audience</Th><Th className="w-2/5">Share</Th><Th num>Requests</Th><Th num>p50</Th><Th num>p95</Th><Th num className="pr-3">5xx</Th>
              </tr>
            </thead>
            <tbody>
              {data.api.composition.map((c: Mon) => (
                <tr key={c.category} className="border-b border-slate-50">
                  <Td className="pl-3">
                    <span className="flex items-center gap-1.5 font-medium text-slate-700">
                      <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: CAT_COLORS[c.category] || "#cbd5e1" }} />
                      {c.category}
                    </span>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-1.5">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full" style={{ width: `${(c.count / Math.max(1, data.api.total)) * 100}%`, background: CAT_COLORS[c.category] || "#cbd5e1" }} />
                      </div>
                      <span className="w-9 tabular-nums text-[11px] text-slate-400">{Math.round((c.count / Math.max(1, data.api.total)) * 100)}%</span>
                    </div>
                  </Td>
                  <Td num>{c.count}</Td>
                  <Td num>{fmtMs(c.p50)}</Td>
                  <Td num className={c.p95 > 3000 ? "font-semibold text-red-600" : c.p95 > 1000 ? "text-amber-600" : ""}>{fmtMs(c.p95)}</Td>
                  <Td num className={`pr-3 ${c.errorRate ? "font-semibold text-red-600" : "text-slate-400"}`}>{fmtPct(c.errorRate)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-3 py-1.5 text-[11px] text-slate-400">
            Classification is capture-time, by route. Routes serving both admins and team leaders classify by their primary audience.
            In development, admin/monitoring traffic dominates because the only active user is the dashboard itself — this is not evidence about production traffic.
          </p>
        </Panel>
      )}

      {/* endpoint table — the canonical endpoint performance location */}
      <Panel title="Endpoint performance" subtitle={`${endpoints.length} endpoints`} className="lg:col-span-2" pad={false} bodyClassName="overflow-y-auto max-h-80">
        {endpoints.length === 0 ? (
          <EmptyState title="No request samples in window" hint="Traffic or instrumentation coverage may be missing — quiet periods are genuine, not hidden." />
        ) : (
          <table className="w-full">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-slate-100">
                <Th className="pl-3">Endpoint</Th><Th num>Requests</Th><Th num>p50</Th><Th num>p95</Th><Th num>p99</Th><Th num>Max</Th><Th num>Err 5xx</Th><Th num>Err 4xx</Th><Th num>Last</Th><Th num className="pr-3">Trend</Th>
              </tr>
            </thead>
            <tbody>
              {endpoints.map((e: Mon) => (
                <tr key={e.endpoint} onClick={() => setDrillEndpoint(e.endpoint)} className={`cursor-pointer border-b border-slate-50 hover:bg-indigo-50/40 ${e.errorRate > 5 ? "bg-red-50/40" : ""}`} title="Click to inspect actual recorded request traces">
                  <Td className="max-w-56 truncate pl-3 font-mono text-[11px] text-indigo-700" title={e.endpoint}>{e.endpoint}</Td>
                  <Td num>{e.count}</Td>
                  <Td num>{fmtMs(e.p50)}</Td>
                  <Td num className={e.p95 > 3000 ? "font-semibold text-red-600" : e.p95 > 1000 ? "text-amber-600" : ""}>{fmtMs(e.p95)}</Td>
                  <Td num>{fmtMs(e.p99)}</Td>
                  <Td num className="text-slate-400">{fmtMs(e.max)}</Td>
                  <Td num className={e.errorRate > 0 ? "font-semibold text-red-600" : "text-slate-400"}>{fmtPct(e.errorRate)}</Td>
                  <Td num className="text-slate-400">{fmtPct(e.clientErrorRate)}</Td>
                  <Td num className="text-slate-400">{relTime(e.lastRequest)}</Td>
                  <Td num className="pr-3">{e.trend === "up" ? <span className="font-semibold text-red-500">↑ slower</span> : e.trend === "down" ? <span className="text-emerald-500">↓ faster</span> : <span className="text-slate-300">—</span>}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {/* ═══ DATABASE PERFORMANCE ═══ */}
      <h2 className="col-span-full mt-2 text-sm font-semibold text-slate-800">Database performance</h2>

      <Panel title="Query latency" subtitle="driver-measured round trips · server-side approximation">
        <div className="mb-1.5 grid grid-cols-4 gap-1.5">
          <MiniStat label="p50" value={fmtMs(data.db.p50)} />
          <MiniStat label="p95" value={fmtMs(data.db.p95)} tone={data.db.p95 > 2000 ? "text-red-600" : data.db.p95 > 800 ? "text-amber-600" : undefined} />
          <MiniStat label="slow ≥500ms" value={String(data.db.slowCount)} tone={data.db.slowCount ? "text-amber-600" : undefined} />
          <MiniStat label="errors" value={String(data.db.errors)} tone={data.db.errors ? "text-red-600" : undefined} />
        </div>
        <TimeSeriesChart
          buckets={data.db.latencySeries}
          sinceMs={sinceMs} nowMs={now} unit="ms" height={150}
          series={[
            { key: "p95", label: "p95", color: "#f59e0b", get: (b) => b.p95 },
            { key: "p50", label: "p50", color: "#10b981", get: (b) => b.p50 },
          ]}
          threshold={{ value: 2000, label: "2s" }}
          sampleNote={`${data.db.count} queries · ${data.db.qpm}/min`}
        />
      </Panel>

      <Panel title="Slowest operations" subtitle="by collection.operation" pad={false} bodyClassName="overflow-y-auto max-h-72">
        {data.db.ops.length === 0 ? (
          <EmptyState title="No query samples in window" />
        ) : (
          <table className="w-full">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-slate-100">
                <Th className="pl-3">Operation</Th><Th num>Count</Th><Th num>p50</Th><Th num>p95</Th><Th num className="pr-3">Errors</Th>
              </tr>
            </thead>
            <tbody>
              {data.db.ops.map((op: Mon) => (
                <tr key={op.op} className="border-b border-slate-50">
                  <Td className="pl-3 font-mono text-[11px]">{op.op}</Td>
                  <Td num>{op.count}</Td>
                  <Td num>{fmtMs(op.p50)}</Td>
                  <Td num className={op.p95 > 2000 ? "font-semibold text-red-600" : op.p95 > 800 ? "text-amber-600" : ""}>{fmtMs(op.p95)}</Td>
                  <Td num className={`pr-3 ${op.errors ? "font-semibold text-red-600" : "text-slate-400"}`}>{op.errors}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {/* ═══ FRONTEND PERFORMANCE ═══ */}
      <h2 className="col-span-full mt-2 text-sm font-semibold text-slate-800">Frontend performance — real users</h2>

      <Panel title="Core Web Vitals" subtitle="p75 assessment per web-vitals standard" pad={false}>
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-100">
              <Th className="pl-3">Vital</Th><Th num>p50</Th><Th num>p75</Th><Th num>p95</Th><Th num className="pr-3">Samples</Th>
            </tr>
          </thead>
          <tbody>
            {data.rum.vitals.map((v: Mon) => {
              const meta = VITAL_META[v.name] || { good: 0, poor: 0 };
              const assess = v.p75;
              const tone = !v.samples ? "" : assess <= meta.good ? "text-emerald-600" : assess <= meta.poor ? "text-amber-600" : "text-red-600";
              const fmtV = (x: number) => meta.unitless ? x.toFixed(3) : fmtMs(x);
              return (
                <tr key={v.name} className="border-b border-slate-50">
                  <Td className="pl-3 font-medium text-slate-700" title={meta.help}>{v.name}</Td>
                  <Td num>{v.samples ? fmtV(v.p50) : "—"}</Td>
                  <Td num className={`font-semibold ${tone}`}>{v.samples ? fmtV(assess) : "—"}</Td>
                  <Td num className="text-slate-400">{v.samples ? fmtV(v.p95) : "—"}</Td>
                  <Td num className="pr-3 text-slate-400">{v.samples}</Td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mt-1.5 flex flex-wrap gap-x-4 px-3 pb-1 text-[11px] text-slate-500">
          <span>JS errors in window: <strong className={data.rum.jsErrors ? "text-red-600" : "text-emerald-600"}>{data.rum.jsErrors}</strong></span>
          {data.rum.byDevice.map((d: Mon) => (
            <span key={d.device}>LCP p95 {d.device}: <strong className="tabular-nums">{fmtMs(d.p95)}</strong> <span className="text-slate-400">({d.samples})</span></span>
          ))}
        </div>
      </Panel>

      <Panel title="Client-side navigation" subtitle="user click → destination paint" pad={false} bodyClassName="overflow-y-auto max-h-64">
        <div className="grid grid-cols-3 gap-1.5 px-3 pt-2">
          <MiniStat label="p50" value={data.rum.navigation.samples ? fmtMs(data.rum.navigation.p50) : "—"} />
          <MiniStat label="p95" value={data.rum.navigation.samples ? fmtMs(data.rum.navigation.p95) : "—"} tone={data.rum.navigation.p95 > 2000 ? "text-red-600" : data.rum.navigation.p95 > 500 ? "text-amber-600" : undefined} />
          <MiniStat label="samples" value={String(data.rum.navigation.samples)} />
        </div>
        {data.rum.navigation.byRoute.length === 0 ? (
          <EmptyState compact title="No navigation samples yet" hint="Real-user navigation timing is captured as users move through the app — admin/event routes are tracked specifically." />
        ) : (
          <table className="mt-1 w-full">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-slate-100">
                <Th className="pl-3">Destination route</Th><Th num>Navs</Th><Th num>p50</Th><Th num className="pr-3">p95</Th>
              </tr>
            </thead>
            <tbody>
              {data.rum.navigation.byRoute.map((r: Mon) => (
                <tr key={r.route} className="border-b border-slate-50">
                  <Td className="pl-3 font-mono text-[11px]">{r.route}</Td>
                  <Td num>{r.count}</Td>
                  <Td num>{fmtMs(r.p50)}</Td>
                  <Td num className={`pr-3 ${r.p95 > 2000 ? "font-semibold text-red-600" : r.p95 > 500 ? "text-amber-600" : ""}`}>{fmtMs(r.p95)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {drillEndpoint && (
        <EndpointDrawer endpoint={drillEndpoint} range={data.range} onClose={() => setDrillEndpoint(null)} />
      )}
    </div>
  );
}

/** Investigation drawer — actual recorded traces for one endpoint, lazy-loaded on open. */
function EndpointDrawer({ endpoint, range, onClose }: { endpoint: string; range: string; onClose: () => void }) {
  const [state, setState] = useState<{ loading: boolean; samples: Mon[]; note: string | null }>({ loading: true, samples: [], note: null });
  useEffect(() => {
    let live = true;
    fetch(`/api/admin/monitoring/samples?endpoint=${encodeURIComponent(endpoint)}&range=${range}`)
      .then((r) => r.json())
      .then((d) => { if (live) setState({ loading: false, samples: d.samples || [], note: d.note || null }); })
      .catch(() => { if (live) setState({ loading: false, samples: [], note: "failed to load samples" }); });
    return () => { live = false; };
  }, [endpoint, range]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={onClose}>
      <div className="h-full w-full max-w-2xl overflow-y-auto bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-100 bg-white px-4 py-2.5">
          <h3 className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-slate-800" title={endpoint}>{endpoint}</h3>
          <button onClick={onClose} className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100">close ✕</button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[11px] text-slate-400">
            Slowest recorded requests in window, real measured waterfalls. Spans show actual start offsets and durations —
            gaps labeled unaccounted are genuinely uninstrumented time, never estimated.
          </p>
          {state.loading && <div className="h-24 animate-pulse rounded-md bg-slate-50" />}
          {!state.loading && state.samples.length === 0 && (
            <EmptyState title="No recorded samples" hint={state.note || "The sampler records a fraction of requests — this endpoint may not have been captured in the window."} />
          )}
          {state.note && state.samples.length > 0 && (
            <p className="rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-700">{state.note}</p>
          )}
          {state.samples.map((smp: Mon) => (
            <div key={smp.reqId || smp.ts} className="rounded-md border border-slate-200 p-2.5">
              <TraceWaterfall sample={smp} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function MiniStat({ label, value, tone, title }: { label: string; value: string; tone?: string; title?: string }) {
  return (
    <div className="rounded bg-slate-50 px-2 py-1" title={title}>
      <div className="text-[10px] font-medium text-slate-400">{label}</div>
      <div className={`tabular-nums text-sm font-bold ${tone || "text-slate-700"}`}>{value}</div>
    </div>
  );
}
