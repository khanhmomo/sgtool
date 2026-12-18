"use client";

/**
 * TraceWaterfall — renders REAL measured request traces.
 *
 * Each row is an actual recorded span: auth lookup, individual database
 * operations with their real start offsets and durations. Nothing is
 * estimated or reconstructed — if a stage wasn't instrumented, it doesn't
 * appear, and unaccounted time is shown as a gap, honestly labeled.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Span = any;

const KIND_COLORS: Record<string, string> = {
  auth: "#0ea5e9",
  db: "#8b5cf6",
  external: "#f59e0b",
  stage: "#6366f1",
};

export default function TraceWaterfall({ sample }: { sample: Span }) {
  const total = sample.durMs;
  const spans: Span[] = [...(sample.spans || [])].sort((a, b) => a.startOffsetMs - b.startOffsetMs);
  const scale = (ms: number) => `${Math.min(100, (ms / total) * 100)}%`;

  // measured time inside spans vs unaccounted remainder (framework overhead,
  // business logic, serialization — not yet stage-instrumented)
  const measuredMs = spans.reduce((a, s) => a + s.durMs, 0);
  const dbMs = spans.filter((s) => s.kind === "db").reduce((a, s) => a + s.durMs, 0);
  const unaccounted = Math.max(0, total - Math.min(measuredMs, total));

  return (
    <div className="text-xs">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-mono text-[11px] text-slate-400">{sample.reqId || "no-req-id"}</span>
        <span className="tabular-nums font-bold text-slate-800">{Math.round(total)}ms total</span>
        <span className={sample.status >= 500 ? "font-semibold text-red-600" : sample.status >= 400 ? "text-amber-600" : "text-emerald-600"}>
          HTTP {sample.status}
        </span>
        {sample.category && <span className="text-slate-400">{sample.category}</span>}
        <span className="text-slate-400">{new Date(sample.ts).toLocaleTimeString()}</span>
      </div>

      {spans.length === 0 ? (
        <p className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-400">
          No waterfall spans on this sample — captured before span instrumentation, or the request performed no measured stages.
          The total duration is real; the breakdown is unknown, not zero.
        </p>
      ) : (
        <>
          {/* timeline bar rows */}
          <div className="space-y-1">
            {/* total bar */}
            <div className="flex items-center gap-2">
              <span className="w-28 truncate text-right text-[11px] font-medium text-slate-600">total request</span>
              <div className="relative h-3.5 flex-1 rounded bg-slate-100">
                <div className="absolute inset-y-0 left-0 rounded bg-slate-400/70" style={{ width: "100%" }} />
              </div>
              <span className="w-16 tabular-nums text-[11px] text-slate-500">{Math.round(total)}ms</span>
            </div>
            {spans.map((sp, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-28 truncate text-right font-mono text-[11px] text-slate-500" title={sp.name}>{sp.name}</span>
                <div className="relative h-3.5 flex-1 rounded bg-slate-100">
                  <div
                    className="absolute inset-y-0 rounded"
                    style={{
                      left: scale(sp.startOffsetMs),
                      width: `max(2px, ${scale(sp.durMs)})`,
                      background: sp.error ? "#ef4444" : KIND_COLORS[sp.kind] || "#6366f1",
                    }}
                    title={`${sp.kind}: ${sp.name} — started +${Math.round(sp.startOffsetMs)}ms, took ${Math.round(sp.durMs)}ms${sp.error ? " — FAILED" : ""}`}
                  />
                </div>
                <span className={`w-16 tabular-nums text-[11px] ${sp.error ? "font-semibold text-red-600" : "text-slate-500"}`}>
                  {Math.round(sp.durMs)}ms
                </span>
              </div>
            ))}
          </div>

          {/* honest composition summary */}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-500">
            <span><span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: KIND_COLORS.db }} />database {Math.round(dbMs)}ms ({spans.filter((s) => s.kind === "db").length} ops)</span>
            {spans.some((s) => s.kind === "auth") && (
              <span><span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: KIND_COLORS.auth }} />auth {Math.round(spans.filter((s) => s.kind === "auth").reduce((a, s) => a + s.durMs, 0))}ms</span>
            )}
            <span className="text-slate-400">
              unaccounted {Math.round(unaccounted)}ms — business logic, serialization, framework overhead (not yet stage-instrumented)
            </span>
          </div>
        </>
      )}
    </div>
  );
}
