"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import countries110m from "world-atlas/countries-110m.json";
import type { Pin } from "@/lib/admin-dashboard";
import { MarkerSwatch } from "./vocab";

/**
 * Global event map — a FIXED geographic operations visualization.
 *
 * Deliberately NOT an interactive tile map: no zooming, panning, dragging,
 * recentering, or external tile requests. The geographic viewport is a
 * constant — all six inhabited continents — rendered as vector paths from
 * locally bundled Natural Earth data (public domain, world-atlas package).
 * Resizing rescales the drawing uniformly; the geography never changes.
 *
 * Implementation: d3-geo Natural Earth projection fitted to the country
 * collection MINUS Antarctica — the projection fit is solved against the
 * inhabited world, so the drawing fills the panel without the dead southern
 * ocean consuming vertical space, and no inhabited region is ever cropped.
 * Markers are projected with the same projection — geographically exact.
 */

// ── static geography — parsed ONCE at module level, never again ──
const topo = countries110m as unknown as Topology;
const allCountries = feature(topo, topo.objects.countries as GeometryCollection).features;
// ISO numeric 010 = Antarctica — excluded from the FIT, not from existence:
// the projection still covers it mathematically, it simply lies outside the
// framed window (a sliver of its northern peninsula may edge into frame).
const inhabitedCountries = allCountries.filter((f) => String(f.id).padStart(3, "0") !== "010");
const inhabitedCollection = { type: "FeatureCollection" as const, features: inhabitedCountries };
const borders = mesh(topo, topo.objects.countries as GeometryCollection, (a, b) => a !== b);

const COLORS: Record<Pin["color"], string> = {
  green: "#059669",
  amber: "#d97706",
  red: "#dc2626",
  gray: "#94a3b8",
};

/* continent labels — static anchor coordinates, rendered only when the
   panel is wide enough for them to read; never interactive */
const CONTINENT_LABELS: { text: string; lng: number; lat: number }[] = [
  { text: "NORTH AMERICA", lng: -102, lat: 46 },
  { text: "SOUTH AMERICA", lng: -61, lat: -14 },
  { text: "EUROPE", lng: 16, lat: 54 },
  { text: "AFRICA", lng: 18, lat: 6 },
  { text: "ASIA", lng: 88, lat: 48 },
  { text: "OCEANIA", lng: 134, lat: -30 },
];

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** marker glyphs as JSX — same shape language as the operational legend:
    haloed circle live, teardrop pin upcoming, alert diamond critical,
    hollow dot inactive. Shape AND color carry meaning together. */
function MarkerGlyph({ color, size, approximate }: { color: Pin["color"]; size: number; approximate?: boolean }) {
  const c = COLORS[color];
  const half = size / 2;
  if (color === "green") {
    return (
      <g>
        <circle r={half * 0.83} fill="none" stroke={c} strokeOpacity={0.35} strokeWidth={size * 0.13} />
        <circle r={half * 0.54} fill={c} stroke="white" strokeWidth={1.6} />
      </g>
    );
  }
  if (color === "red") {
    return (
      <g>
        <rect x={-half * 0.54} y={-half * 0.54} width={size * 0.54 * 2} height={size * 0.54 * 2} rx={2.5}
          transform="rotate(45)" fill={c} stroke="white" strokeWidth={1.6} />
        <circle r={size * 0.1} fill="white" />
      </g>
    );
  }
  if (color === "gray") {
    return <circle r={half * 0.5} fill="white" fillOpacity={0.9} stroke={c} strokeWidth={2.2} strokeDasharray={approximate ? "2 1.5" : undefined} />;
  }
  // amber upcoming — classic teardrop pin
  return (
    <g transform={`translate(0,${-half * 0.7})`}>
      <path
        d={`M0 ${half * 0.9} C ${-half * 0.75} ${-half * 0.1}, ${-half * 0.62} ${-half * 0.9}, 0 ${-half * 0.9} C ${half * 0.62} ${-half * 0.9}, ${half * 0.75} ${-half * 0.1}, 0 ${half * 0.9} Z`}
        fill={c} stroke="white" strokeWidth={1.4}
      />
      <circle cy={-half * 0.28} r={size * 0.14} fill="white" />
    </g>
  );
}

interface Cluster {
  pins: Pin[];
  x: number;
  y: number;
}

export default function WorldMap({
  pins,
  unpinned,
  selectedId,
  onSelect,
}: {
  pins: Pin[];
  unpinned: { id: string; name: string; location: string }[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [hovered, setHovered] = useState<Cluster | null>(null);

  // container measurement — resizing uniformly rescales the drawing; the
  // geographic viewport is constant by construction (projection fit target
  // never changes)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (w > 0 && h > 0) setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // geography paths — memoized per container size; event data plays no part
  const geo = useMemo(() => {
    if (!size.w || !size.h) return null;
    const projection = geoNaturalEarth1().fitSize([size.w, size.h], inhabitedCollection as never);
    const path = geoPath(projection);
    return {
      projection,
      land: path(inhabitedCollection as never) || "",
      borders: path(borders as never) || "",
      labels: CONTINENT_LABELS.map((l) => {
        const p = projection([l.lng, l.lat]);
        return p ? { ...l, x: p[0], y: p[1] } : null;
      }).filter(Boolean) as { text: string; x: number; y: number }[],
    };
  }, [size]);

  // markers — projected positions recomputed when pins OR size change;
  // clustering happens in PIXEL space (26px grouping radius) so overlap
  // resolution is resolution-independent
  const clusters = useMemo((): Cluster[] => {
    if (!geo) return [];
    const pts = pins
      .map((p) => {
        const xy = geo.projection([p.lng, p.lat]);
        return xy ? { p, x: xy[0], y: xy[1] } : null;
      })
      .filter(Boolean) as { p: Pin; x: number; y: number }[];
    const used = new Set<number>();
    const out: Cluster[] = [];
    for (let i = 0; i < pts.length; i++) {
      if (used.has(i)) continue;
      const group = [pts[i]];
      used.add(i);
      for (let j = i + 1; j < pts.length; j++) {
        if (used.has(j)) continue;
        if (Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) < 26) {
          group.push(pts[j]);
          used.add(j);
        }
      }
      out.push({
        pins: group.map((g) => g.p),
        x: group.reduce((n, g) => n + g.x, 0) / group.length,
        y: group.reduce((n, g) => n + g.y, 0) / group.length,
      });
    }
    return out;
  }, [geo, pins]);

  const open = (id: string) => router.push(`/events/${id}`);

  return (
    <div className="rounded-lg border border-slate-200 bg-white lg:flex lg:h-full lg:min-h-0 lg:flex-1 lg:flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 py-2">
        <span className="text-[13px] font-bold text-slate-800">Global event map</span>
        <span className="ml-auto flex items-center gap-2 text-[9px] font-semibold text-slate-500">
          <span className="flex items-center gap-0.5" title="Haloed circle — live now, no critical issue"><MarkerSwatch kind="green" /> Live</span>
          <span className="flex items-center gap-0.5" title="Teardrop pin — upcoming or running with a warning"><MarkerSwatch kind="amber" /> Upcoming</span>
          <span className="flex items-center gap-0.5" title="Alert diamond — critical operational issue"><MarkerSwatch kind="red" /> Critical</span>
          <span className="flex items-center gap-0.5" title="Hollow dot — ended, unknown, or status conflict"><MarkerSwatch kind="gray" /> Inactive</span>
        </span>
      </div>

      <div ref={ref} className="relative h-56 overflow-hidden lg:h-auto lg:min-h-0 lg:flex-1" style={{ background: "var(--sg-map-water)" }}>
        {geo && (
          <svg width={size.w} height={size.h} className="block" role="img" aria-label="World map with event locations">
            {/* ocean — the full panel IS the ocean, so no rectangular
                boundary can ever appear between content and background */}
            <rect width={size.w} height={size.h} fill="var(--sg-map-water)" />
            {/* land — light neutral, receding */}
            <path d={geo.land} fill="var(--sg-map-land)" stroke="none" />
            {/* country boundaries — hairline, definition without noise */}
            <path d={geo.borders} fill="none" stroke="var(--sg-map-border)" strokeWidth={0.5} strokeOpacity={0.75} />
            {/* continent labels — only when wide enough to breathe */}
            {size.w > 520 && geo.labels.map((l) => (
              <text
                key={l.text}
                x={l.x}
                y={l.y}
                textAnchor="middle"
                className="pointer-events-none select-none"
                style={{ fontSize: size.w > 800 ? 10 : 8, letterSpacing: "0.14em", fill: "var(--sg-map-label)", fontWeight: 700, opacity: 0.8 }}
              >
                {l.text}
              </text>
            ))}

            {/* event markers — the operational layer; the ONLY interactive
                elements on the map */}
            {clusters.map((c, i) => {
              if (c.pins.length === 1) {
                const p = c.pins[0];
                return (
                  <g
                    key={p.id}
                    transform={`translate(${c.x},${c.y})`}
                    className="cursor-pointer"
                    onMouseEnter={() => { setHovered(c); onSelect(p.id); }}
                    onMouseLeave={() => { setHovered(null); onSelect(null); }}
                    onClick={() => open(p.id)}
                  >
                    {/* invisible hit area — generous for small markers */}
                    <circle r={13} fill="transparent" />
                    <g className={selectedId === p.id ? "pin-selected" : undefined}>
                      <MarkerGlyph color={p.color} size={p.color === "green" ? 26 : p.color === "red" ? 24 : p.color === "gray" ? 16 : 19} approximate={p.approximate} />
                    </g>
                  </g>
                );
              }
              const worst = c.pins.some((p) => p.color === "red") ? "red" : c.pins.some((p) => p.color === "green") ? "green" : c.pins.some((p) => p.color === "amber") ? "amber" : "gray";
              return (
                <g
                  key={`cluster-${i}`}
                  transform={`translate(${c.x},${c.y})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHovered(c)}
                  onMouseLeave={() => setHovered(null)}
                >
                  <circle r={13} fill="transparent" />
                  <rect x={-12} y={-12} width={24} height={24} rx={7} fill={COLORS[worst]} stroke="white" strokeWidth={2} />
                  <text textAnchor="middle" dy={4} style={{ fontSize: 11, fontWeight: 800, fill: "white" }}>{c.pins.length}</text>
                </g>
              );
            })}
          </svg>
        )}

        {/* hover tooltip — HTML overlay, carries the full operational detail
            the old tile-map popup used to show; nothing here depends on color alone */}
        {hovered && geo && (
          <div
            className="pointer-events-auto absolute z-10 max-w-[260px] rounded-md border border-slate-200 bg-white/97 px-2.5 py-2 shadow-lg"
            style={{
              left: Math.min(Math.max(hovered.x + 14, 8), Math.max(8, size.w - 270)),
              top: Math.min(Math.max(hovered.y - 10, 8), Math.max(8, size.h - 150)),
            }}
            onMouseEnter={() => setHovered(hovered)}
            onMouseLeave={() => setHovered(null)}
          >
            {hovered.pins.map((p, idx) => {
              const color = COLORS[p.color];
              const day = p.day ? ` · Day ${p.day} of ${p.total}` : p.restDay ? " · Rest day" : "";
              return (
                <div key={p.id} className={idx > 0 ? "mt-2 border-t border-slate-100 pt-2" : ""}>
                  <button onClick={() => open(p.id)} className="text-left text-[12px] font-bold text-slate-900 hover:text-blue-700">
                    {p.name}
                  </button>
                  <div className="mt-0.5 text-[10px] leading-snug text-slate-500">
                    {esc(p.type)} · {esc(p.location) || "—"}
                    <br />
                    {p.date}{p.endDate && p.endDate !== p.date ? ` – ${p.endDate}` : ""}
                    <span className="ml-1 rounded px-1 text-[9px] font-bold" style={{ background: color + "22", color }}>
                      {p.color === "green" ? "live" : p.color === "red" ? "critical" : p.color === "gray" ? "unknown" : "upcoming"}
                    </span>
                    {day}
                    <br />
                    TL {p.ownerAcronym || "—"} · {p.photographers} photographers · {p.coverage} staffed
                  </div>
                  {p.warnings.length > 0 && (
                    <div className="mt-1 text-[10px] leading-snug text-red-600">
                      {p.warnings.map((w, wi) => <div key={wi}>{w}</div>)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {unpinned.length > 0 && (
        <div className="shrink-0 border-t border-slate-100 px-3 py-1 text-[10px] text-slate-400">
          {unpinned.length} without location data: {unpinned.slice(0, 3).map((u) => u.name).join(", ")}{unpinned.length > 3 ? "…" : ""}
        </div>
      )}
    </div>
  );
}
