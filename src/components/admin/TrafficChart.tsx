"use client";

import { useState, useRef, useLayoutEffect } from "react";
import type { DashboardData } from "@/lib/admin-dashboard";

/** Photographer vs Team-leader traffic — grouped daily bars with a shared
    legend. Blue/purple are THE canonical category colors across the whole
    dashboard: never reuse them for anything else. */
export default function TrafficChart({ traffic, compact }: { traffic: DashboardData["traffic"]; compact?: boolean }) {
  const [showPhotog, setShowPhotog] = useState(true);
  const [showTl, setShowTl] = useState(true);
  const series = traffic.series;
  const max = Math.max(1, ...series.map((s) => Math.max(showPhotog ? s.photog : 0, showTl ? s.tl : 0)));
  // measured responsive width — no viewBox scaling distortion
  const wrapRef = useRef<HTMLDivElement>(null);
  const [measuredW, setMeasuredW] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((es) => {
      const w = es[0]?.contentRect.width;
      if (w) setMeasuredW(Math.floor(w));
    });
    ro.observe(el);
    setMeasuredW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  const W = Math.max(80, measuredW);
  const H = compact ? 80 : 112;
  const bw = W / Math.max(1, series.length);
  const delta = (cur: number, prev: number) => {
    if (!prev) return null;
    const d = Math.round(((cur - prev) / prev) * 100);
    return `${d >= 0 ? "+" : ""}${d}% vs prev`;
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-2">
        <span className="text-[13px] font-bold text-slate-800">Traffic</span>
        <button onClick={() => setShowPhotog(!showPhotog)} className={`flex items-center gap-1 text-[10px] font-semibold ${showPhotog ? "text-blue-600" : "text-slate-300"}`}>
          <span className="h-2 w-2 rounded-sm bg-blue-500" style={{ opacity: showPhotog ? 1 : 0.3 }} />
          Photographer {traffic.photogTotal}
          {delta(traffic.photogTotal, traffic.photogPrev) && <span className="text-slate-400">({delta(traffic.photogTotal, traffic.photogPrev)})</span>}
        </button>
        <button onClick={() => setShowTl(!showTl)} className={`flex items-center gap-1 text-[10px] font-semibold ${showTl ? "text-violet-600" : "text-slate-300"}`}>
          <span className="h-2 w-2 rounded-sm bg-violet-500" style={{ opacity: showTl ? 1 : 0.3 }} />
          Team leader {traffic.tlTotal}
          {delta(traffic.tlTotal, traffic.tlPrev) && <span className="text-slate-400">({delta(traffic.tlTotal, traffic.tlPrev)})</span>}
        </button>
        <span className="ml-auto text-[10px] text-slate-400">
          {traffic.photogUnique} unique visitors · {traffic.tlUniqueUsers} TL users
        </span>
      </div>
      <div className="px-2 pb-1.5 pt-2" ref={wrapRef}>
        {series.every((s) => !s.photog && !s.tl) ? (
          <p className="py-4 text-center text-xs text-slate-400">No traffic recorded in this window — tracking began with the analytics deploy.</p>
        ) : (
          <>
            {measuredW > 0 && (
            <svg width={W} height={H + 4} viewBox={`0 0 ${W} ${H + 4}`} className="block">
              {series.map((s, i) => {
                const half = Math.min(28, bw * 0.38);
                const x1 = i * bw + Math.max(1, bw * 0.08);
                const x2 = i * bw + Math.max(2, bw * 0.54);
                const h1 = showPhotog ? (s.photog / max) * (H - 3) : 0;
                const h2 = showTl ? (s.tl / max) * (H - 3) : 0;
                return (
                  <g key={s.t}>
                    {showPhotog && (
                      <rect x={x1} y={H - h1} width={half} height={Math.max(h1, s.photog ? 1 : 0)} className="fill-blue-500/90">
                        <title>{`${s.t} — ${s.photog} photographer views`}</title>
                      </rect>
                    )}
                    {showTl && (
                      <rect x={x2} y={H - h2} width={half} height={Math.max(h2, s.tl ? 1 : 0)} className="fill-violet-500/90">
                        <title>{`${s.t} — ${s.tl} team-leader views`}</title>
                      </rect>
                    )}
                  </g>
                );
              })}
              <line x1="0" y1={H + 0.5} x2={W} y2={H + 0.5} className="stroke-slate-200" strokeWidth="1" />
            </svg>
            )}
            <div className="flex justify-between px-1 text-[9px] text-slate-400">
              <span>{series[0]?.t.slice(5)}</span>
              <span>{series[series.length - 1]?.t.slice(5)}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
