"use client";

import { useState, useRef, useLayoutEffect } from "react";

/**
 * Full analytical time-series chart — the anti-sparkline.
 *
 * RENDERING MODEL: the SVG is measured with ResizeObserver and rendered at
 * its actual pixel dimensions — viewBox always matches rendered pixels 1:1.
 * There is NO preserveAspectRatio="none" scaling anywhere, so text, stroke
 * widths, and geometry keep their natural proportions at every container
 * size. All coordinates are recomputed when the container resizes.
 *
 * DATA HONESTY: empty buckets break the line (no interpolation across missing
 * telemetry), isolated measurements get visible point markers, and outliers
 * in focused mode are marked explicitly — never removed.
 */

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
  /** extract the value from a bucket; null/undefined = no data (gap) */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get: (bucket: any) => number | null | undefined;
  dashed?: boolean;
}

interface Props {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buckets: (any | null)[];           // fixed-resolution buckets, null = no data
  series: SeriesDef[];
  height?: number;
  /** flexHeight: measure the container's flexible height as well as width.
      Still exact-pixel rendering — never scaling, just re-laid-out. */
  flexHeight?: boolean;
  minHeight?: number;
  unit?: "ms" | "count" | "percent";
  threshold?: { value: number; label: string; color?: string };
  sinceMs: number;
  nowMs: number;
  sampleNote?: string;
  /** synchronized crosshair: shared bucket index across sibling charts.
      Buckets are aligned server-side on the same fixed grid, so an index
      is the same instant in every chart. */
  syncIndex?: number | null;
  onSync?: (index: number | null) => void;
}

function fmtUnit(v: number, unit: string): string {
  if (unit === "ms") {
    if (v < 1) return `${Math.round(v * 1000)}µs`;
    if (v < 1000) return `${Math.round(v)}ms`;
    if (v < 60_000) return `${(v / 1000).toFixed(1)}s`;
    return `${(v / 60_000).toFixed(1)}min`;
  }
  if (unit === "percent") return `${v.toFixed(1)}%`;
  return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v));
}

function fmtAxisTime(t: number, spanMs: number): string {
  const d = new Date(t);
  if (spanMs <= 26 * 3_600_000) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function TimeSeriesChart({ buckets, series, height = 220, unit = "ms", threshold, sinceMs, nowMs, sampleNote, flexHeight, minHeight = 110, syncIndex, onSync }: Props) {
  const spanMs = nowMs - sinceMs;

  // ── true responsive sizing: measure the container, render at actual pixels ──
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [measuredH, setMeasuredH] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && Math.abs(r.width - width) > 1) setWidth(Math.floor(r.width));
      if (flexHeight && r.height > minHeight) setMeasuredH(Math.floor(r.height));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flexHeight, minHeight]);

  // plot geometry in REAL pixels — the svg element is exactly width×height
  const W = Math.max(120, width);
  const H = flexHeight && measuredH ? Math.max(minHeight, measuredH - 24) : height;
  const padL = 46, padR = 10, padT = 12, padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  // collect ALL values — outliers are never dropped, only displayed differently
  const allValues: number[] = [];
  let max = 0;
  for (const b of buckets) {
    if (!b) continue;
    for (const s of series) {
      const v = s.get(b);
      if (v !== null && v !== undefined && isFinite(v)) {
        allValues.push(v);
        max = Math.max(max, v);
      }
    }
  }
  const totalSamples = allValues.length;
  const sorted = [...allValues].sort((a, b) => a - b);
  const medianVal = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const p75val = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))] : 0;

  // median-based outlier detection: robust even when few buckets carry data.
  // a single multi-minute request must not flatten minutes of normal operation.
  const hasOutliers = sorted.length >= 3 && max > Math.max(medianVal * 6, p75val * 3, (threshold?.value || 0) * 3, 1000);
  const [mode, setMode] = useState<"focused" | "auto" | "log">("focused");
  const effectiveMode = !hasOutliers && mode === "focused" ? "auto" : mode;

  let ceiling: number;
  if (effectiveMode === "focused" && hasOutliers) {
    const focusBase = Math.max(p75val * 1.8, (threshold?.value || 0) * 1.3, medianVal * 3, 1);
    const magF = Math.pow(10, Math.floor(Math.log10(focusBase)));
    ceiling = Math.ceil(focusBase / magF * 2) / 2 * magF;
  } else {
    const rawMax = Math.max(max, threshold ? threshold.value * 1.1 : 0, 1);
    const mag = Math.pow(10, Math.floor(Math.log10(rawMax)));
    ceiling = Math.ceil(rawMax / mag * 2) / 2 * mag;
  }
  const clippedCount = effectiveMode === "focused" ? allValues.filter((v) => v > ceiling).length : 0;

  const n = buckets.length;
  const x = (i: number) => padL + ((i + 0.5) / n) * innerW;
  const LOG_FLOOR = unit === "ms" ? 1 : 0.5;
  const logMax = Math.max(max, 2);
  const y = (v: number) => {
    if (effectiveMode === "log") {
      const lv = Math.log10(Math.max(v, LOG_FLOOR));
      const lc = Math.log10(logMax * 1.2);
      const lf = Math.log10(LOG_FLOOR);
      return padT + innerH - ((lv - lf) / (lc - lf)) * innerH;
    }
    const vc = Math.min(v, ceiling);
    return padT + innerH - (vc / ceiling) * innerH;
  };

  // series paths with honest gap breaks + isolated-point markers
  const paths = series.map((s) => {
    let d = "";
    let pen = false;
    const points: { i: number; v: number; isolated: boolean }[] = [];
    buckets.forEach((b, i) => {
      const v = b ? s.get(b) : null;
      if (v === null || v === undefined || !isFinite(v)) {
        pen = false;
        return;
      }
      const prev = i > 0 && buckets[i - 1] ? buckets[i - 1] : null;
      const next = i < n - 1 && buckets[i + 1] ? buckets[i + 1] : null;
      const prevV = prev ? s.get(prev) : null;
      const nextV = next ? s.get(next) : null;
      const isolated = !pen && (nextV === null || nextV === undefined || !isFinite(nextV as number));
      void prevV;
      points.push({ i, v, isolated });
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return { ...s, d, points };
  });

  // gridlines
  const yTicks = effectiveMode === "log"
    ? (() => {
        const out: { frac: number; value: number }[] = [];
        const lo = Math.log10(LOG_FLOOR), hi = Math.log10(logMax * 1.2);
        for (let d = Math.ceil(lo); d <= Math.floor(hi) + 1; d++) {
          const v = Math.pow(10, d);
          if (v <= logMax * 1.2) out.push({ frac: (d - lo) / (hi - lo), value: v });
        }
        return out;
      })()
    : [0, 0.25, 0.5, 0.75, 1].map((f) => ({ frac: f, value: ceiling * f }));

  // x ticks — count adapts to actual pixel width so labels never overlap
  const xTickCount = Math.max(2, Math.min(7, Math.floor(innerW / 110)));
  const xTicks = Array.from({ length: xTickCount }, (_, i) => {
    const idx = Math.floor((i / (xTickCount - 1)) * (n - 1));
    return { idx, t: sinceMs + ((idx + 0.5) / n) * spanMs };
  });

  const outlierMarks: { i: number; color: string; value: number; label: string }[] = [];
  if (effectiveMode === "focused") {
    buckets.forEach((b, i) => {
      if (!b) return;
      for (const sr of series) {
        const v = sr.get(b);
        if (v !== null && v !== undefined && isFinite(v) && v > ceiling) {
          outlierMarks.push({ i, color: sr.color, value: v, label: sr.label });
        }
      }
    });
  }

  const insufficient = totalSamples < 3;

  return (
    <div className={`relative ${flexHeight ? "flex h-full min-h-0 flex-col" : ""}`} ref={wrapRef}>
      {/* legend + scale controls */}
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-1 text-[11px] text-slate-500">
            <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
        {sampleNote && <span className="ml-auto text-[10px] text-slate-400">{sampleNote}</span>}
        {unit === "ms" && sorted.length >= 4 && (
          <span className="flex items-center gap-0.5" title="Y-axis scaling. Focused caps the display at a readable ceiling and marks outliers explicitly; auto fits the maximum value; log uses logarithmic spacing. No data is ever removed.">
            {(["focused", "auto", "log"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`rounded px-1 py-px text-[9px] font-medium ${effectiveMode === m ? "bg-slate-200 text-slate-700" : "text-slate-400 hover:text-slate-500"}`}
              >
                {m}
              </button>
            ))}
          </span>
        )}
      </div>
      {effectiveMode === "focused" && clippedCount > 0 && (
        <p className="mb-0.5 text-[10px] text-amber-600">
          ▲ {clippedCount} value{clippedCount === 1 ? "" : "s"} beyond {fmtUnit(ceiling, unit)} — markers show position, tooltips show real values, nothing removed
        </p>
      )}
      <div className={`group relative ${flexHeight ? "min-h-0 flex-1" : ""}`}>
        {/*
          svg renders at EXACTLY its measured pixel size — width and height
          attributes match the viewBox 1:1, so nothing is ever scaled and
          text/strokes keep natural proportions at any container size.
        */}
        {width > 0 && (
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block">
            {/* gridlines + y labels */}
            {yTicks.map((t, i) => {
              const gy = effectiveMode === "log" ? padT + innerH - t.frac * innerH : y(t.value);
              return (
                <g key={i}>
                  <line x1={padL} x2={W - padR} y1={gy} y2={gy} stroke="var(--sg-chart-grid)" strokeWidth={i === 0 ? 1.2 : 0.6} />
                  <text x={padL - 5} y={gy + 3} textAnchor="end" fontSize="10" fill="var(--sg-chart-axis)">{fmtUnit(t.value, unit)}</text>
                </g>
              );
            })}
            {/* x labels */}
            {xTicks.map((t, i) => (
              <text key={i} x={x(t.idx)} y={H - 7} textAnchor="middle" fontSize="10" fill="var(--sg-chart-axis)">{fmtAxisTime(t.t, spanMs)}</text>
            ))}
            {/* threshold */}
            {threshold && (effectiveMode !== "log" || threshold.value >= LOG_FLOOR) && y(threshold.value) > padT && (
              <g>
                <line x1={padL} x2={W - padR} y1={y(threshold.value)} y2={y(threshold.value)} stroke={threshold.color || "#f59e0b"} strokeWidth="1" strokeDasharray="4 3" />
                <text x={padL + 4} y={y(threshold.value) - 4} textAnchor="start" fontSize="10" fill={threshold.color || "#f59e0b"}>{threshold.label}</text>
              </g>
            )}
            {/* series lines */}
            {!insufficient && paths.map((p) => (
              <path key={p.key} d={p.d} fill="none" stroke={p.color} strokeWidth="1.6" strokeLinejoin="round" strokeDasharray={p.dashed ? "3 2" : undefined} />
            ))}
            {/* point markers — critical for isolated measurements that would
                otherwise be invisible single-pixel line stubs */}
            {!insufficient && paths.map((p) =>
              p.points.map((pt) => (
                <circle
                  key={`${p.key}-${pt.i}`}
                  cx={x(pt.i)} cy={y(pt.v)}
                  r={pt.isolated ? 2.6 : 1.4}
                  fill={p.color}
                  opacity={pt.isolated ? 1 : 0.55}
                >
                  <title>{`${p.label}: ${fmtUnit(pt.v, unit)}${pt.isolated ? " — isolated measurement (adjacent buckets empty)" : ""}`}</title>
                </circle>
              ))
            )}
            {/* outlier markers — real values beyond the focused scale */}
            {!insufficient && outlierMarks.map((m, k) => (
              <path key={k} d={`M${x(m.i) - 4},${padT + 6} L${x(m.i) + 4},${padT + 6} L${x(m.i)},${padT - 1} Z`} fill={m.color}>
                <title>{`${m.label} outlier: ${fmtUnit(m.value, unit)} — beyond focused scale, actual value preserved`}</title>
              </path>
            ))}
            {/* synchronized crosshair — same bucket index = same instant in
                every aligned chart */}
            {syncIndex !== null && syncIndex !== undefined && syncIndex >= 0 && syncIndex < n && (
              <line x1={x(syncIndex)} x2={x(syncIndex)} y1={padT} y2={padT + innerH} stroke="#6366f1" strokeWidth="1" strokeDasharray="2 2" opacity="0.7" />
            )}
            {/* hover targets — report bucket index for cross-chart sync;
                native titles remain as per-chart fallback */}
            {buckets.map((b, i) => (
              <rect
                key={i}
                x={padL + (i / n) * innerW} y={padT} width={innerW / n} height={innerH} fill="transparent"
                onMouseEnter={() => onSync?.(i)}
                onMouseLeave={() => onSync?.(null)}
              >
                <title>{hoverText(b, series, sinceMs + ((i + 0.5) / n) * spanMs, unit)}</title>
              </rect>
            ))}
          </svg>
        )}
        {syncIndex !== null && syncIndex !== undefined && syncIndex >= 0 && syncIndex < n && width > 0 && (
          <div className="pointer-events-none absolute right-1 top-0 rounded bg-white/95 px-1.5 py-0.5 text-[10px] shadow-sm ring-1 ring-slate-200">
            <span className="mr-1.5 tabular-nums text-slate-400">{fmtAxisTime(sinceMs + ((syncIndex + 0.5) / n) * spanMs, spanMs)}</span>
            {series.map((sr) => {
              const b = buckets[syncIndex];
              const v = b ? sr.get(b) : null;
              return (
                <span key={sr.key} className="mr-1.5 tabular-nums" style={{ color: sr.color }}>
                  {sr.label} {v === null || v === undefined || !b ? "no data" : fmtUnit(v as number, unit)}
                </span>
              );
            })}
          </div>
        )}
        {insufficient && width > 0 && (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="rounded bg-white/90 px-3 py-1 text-[11px] font-medium text-slate-400">
              insufficient samples for a reliable trend — {totalSamples} bucket{totalSamples === 1 ? "" : "s"} with data
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function hoverText(b: any, series: SeriesDef[], t: number, unit: string): string {
  const time = new Date(t);
  const hh = `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
  const day = `${time.getMonth() + 1}/${time.getDate()}`;
  if (!b) return `${day} ${hh} — no data`;
  const parts = series.map((s) => {
    const v = s.get(b);
    return `${s.label}: ${v === null || v === undefined ? "—" : fmtUnit(v, unit)}`;
  });
  if (typeof b.count === "number") parts.push(`samples: ${b.count}`);
  return `${day} ${hh}\n${parts.join("\n")}`;
}
