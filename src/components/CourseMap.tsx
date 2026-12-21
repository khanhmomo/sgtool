"use client";

import { useEffect, useRef, useState } from "react";
import type { CourseLeg, Position, PreSpot } from "@/types";
import { haversineM } from "@/lib/geo";
import { SPORT_META } from "@/lib/design";
import { fmtDistances } from "@/lib/utils";
import type L from "leaflet";

export interface CourseMapFix {
  id: string;
  spot: string;
  acronym: string;
  photographerName: string;
  type: "camera" | "ls";
  lsIndex: number | null;
  seq: number;
  label: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  sentAt: string;
  distanceToPlannedM?: number | null;
  sentAtEventLabel?: string;
}

interface Props {
  legs: CourseLeg[];
  positions: Position[];
  preSpots?: PreSpot[];
  /** Latest one-shot hand-camera/LS fixes — clustered separately by type */
  gpxLogs?: CourseMapFix[];
  showCourse?: boolean;
  showPositions?: boolean;
  selectedId?: string | null;
  /** Selected one-shot report id — visually highlighted without rebuilding the map */
  selectedGpxLogId?: string | null;
  onSelectPosition?: (id: string) => void;
  onSelectGpxLog?: (id: string) => void;
  onMapClick?: (lat: number, lng: number) => void;
  /** Point under the elevation-chart cursor — shows a moving dot on the map */
  hoverPoint?: { lat: number; lng: number } | null;
  /** Override marker background per position id (e.g. tactic row color) */
  positionColors?: Record<string, string>;
  height?: number;
}

/** Group logs whose fixes land within 25m of each other — same physical
    spot means one marker, with the cluster centroid as its anchor. */
function clusterLogs(logs: CourseMapFix[]): { lat: number; lng: number; logs: CourseMapFix[] }[] {
  const clusters: { lat: number; lng: number; logs: CourseMapFix[] }[] = [];
  for (const log of logs) {
    if (!Number.isFinite(log.lat) || !Number.isFinite(log.lng)) continue;
    const c = clusters.find((cl) => cl.logs[0]?.type === log.type && haversineM(cl.lat, cl.lng, log.lat, log.lng) <= 25);
    if (c) {
      c.logs.push(log);
      c.lat = c.logs.reduce((sum, l) => sum + l.lat, 0) / c.logs.length;
      c.lng = c.logs.reduce((sum, l) => sum + l.lng, 0) / c.logs.length;
    } else {
      clusters.push({ lat: log.lat, lng: log.lng, logs: [log] });
    }
  }
  return clusters;
}

function esc(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Interactive course map (Leaflet + OSM tiles).
 * Renders GPX legs as colored polylines, start/finish flags, direction arrows,
 * and photographer position markers with acronym + distances.
 */
export default function CourseMap({
  legs,
  positions,
  preSpots = [],
  gpxLogs = [],
  showCourse = true,
  showPositions = true,
  selectedId,
  selectedGpxLogId,
  onSelectPosition,
  onSelectGpxLog,
  onMapClick,
  hoverPoint,
  positionColors,
  height = 420,
}: Props) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const posRef = useRef<L.LayerGroup | null>(null);
  const hoverRef = useRef<L.CircleMarker | null>(null);
  /** Legs already framed by fitBounds — keeps user zoom when only positions change */
  const fittedLegsRef = useRef<CourseLeg[] | null>(null);
  const [satellite, setSatellite] = useState(false);
  const [tilesFailed, setTilesFailed] = useState(false);
  // The click handler is registered once at init — keep latest callback in a ref
  const onMapClickRef = useRef(onMapClick);
  useEffect(() => {
    onMapClickRef.current = onMapClick;
  });

  function renderLayers(leaflet: typeof L) {
    const map = mapRef.current;
    const courseGroup = layersRef.current;
    const posGroup = posRef.current;
    if (!map || !courseGroup || !posGroup) return;

    courseGroup.clearLayers();
    posGroup.clearLayers();
    const bounds: [number, number][] = [];

    if (showCourse) {
      legs.forEach((leg) => {
        const color = leg.color || SPORT_META[leg.sport]?.line || SPORT_META.other.line;
        const latlngs = leg.points.map((p) => [p.lat, p.lng] as [number, number]);
        if (latlngs.length < 2) return;
        latlngs.forEach((ll) => bounds.push(ll));

        leaflet
          .polyline(latlngs, { color: "#ffffff", weight: 7, opacity: 0.7 })
          .addTo(courseGroup);
        leaflet
          .polyline(latlngs, { color, weight: 4, opacity: 0.95 })
          .addTo(courseGroup);

        // start / finish flags
        const mk = (pt: [number, number], label: string, bg: string) =>
          leaflet
            .marker(pt, {
              icon: leaflet.divIcon({
                className: "",
                html: `<div class="course-flag" style="background:${bg};color:#fff;width:26px;height:26px">${label}</div>`,
                iconSize: [26, 26],
                iconAnchor: [13, 13],
              }),
              interactive: false,
            })
            .addTo(courseGroup);
        mk(latlngs[0], "S", "#0f172a");
        mk(latlngs[latlngs.length - 1], "F", "#dc2626");

        // direction arrows every ~10% of the leg
        const pts = leg.points;
        const total = pts[pts.length - 1].d || 1;
        for (let frac = 0.1; frac < 0.95; frac += 0.1) {
          const target = frac * total;
          const idx = pts.findIndex((p) => p.d >= target);
          if (idx <= 0 || idx >= pts.length) continue;
          const a = pts[idx - 1];
          const b = pts[idx];
          const angle =
            (Math.atan2(b.lng - a.lng, b.lat - a.lat) * 180) / Math.PI;
          leaflet
            .marker([b.lat, b.lng], {
              icon: leaflet.divIcon({
                className: "",
                html: `<div class="course-arrow" style="transform:rotate(${angle}deg)">▲</div>`,
                iconSize: [14, 14],
                iconAnchor: [7, 7],
              }),
              interactive: false,
            })
            .addTo(courseGroup);
        }
      });
    }

    if (showPositions) {
      positions.forEach((pos) => {
        if (pos.lat === null || pos.lng === null) return;
        const meta = SPORT_META[pos.sport] || SPORT_META.other;
        const isSel = pos.id === selectedId;
        // Long KMZ spot names need a wider pill — size the icon to the label
        // so white text stays inside the colored box instead of spilling over.
        const label = pos.id.length > 24 ? `${pos.id.slice(0, 23)}…` : `${pos.id}`;
        const w = Math.max(isSel ? 44 : 36, label.length * 7 + 14);
        const h = isSel ? 22 : 18;
        const requestedBg = positionColors?.[pos.id] || meta.hex;
        const bg = /^#[0-9a-f]{6}$/i.test(requestedBg) ? requestedBg : meta.hex;
        // Light tactic colors (e.g. #fef3c7) need dark text to stay readable
        const hexNum = parseInt(bg.replace("#", ""), 16);
        const lum = (0.299 * (hexNum >> 16) + 0.587 * ((hexNum >> 8) & 255) + 0.114 * (hexNum & 255)) / 255;
        const fg = lum > 0.6 ? "#1e293b" : "#ffffff";
        const icon = leaflet.divIcon({
          className: "",
          html: `<div class="pos-marker" style="background:${bg};color:${fg};width:${w}px;height:${h}px;padding:0 5px;${isSel ? "outline:3px solid #fbbf24;" : ""}">${esc(label)}</div>`,
          iconSize: [w + 2, h + 2],
          iconAnchor: [(w + 2) / 2, (h + 2) / 2],
        });
        const marker = leaflet
          .marker([pos.lat, pos.lng], { icon })
          .addTo(posGroup);
        const tip = `${esc(pos.id)} — ${meta.label} — ${fmtDistances(pos.distances)}${pos.notes ? `\n${esc(pos.notes)}` : ""}`;
        marker.bindTooltip(tip, { direction: "top", offset: [0, -12] });
        const select = () => onSelectPosition?.(pos.id);
        marker.on("click", (e) => {
          e.originalEvent?.stopPropagation?.();
          select();
        });
        marker.on("keydown", (e) => {
          const key = e.originalEvent?.key;
          if (key !== "Enter" && key !== " ") return;
          e.originalEvent?.preventDefault?.();
          e.originalEvent?.stopPropagation?.();
          select();
        });
        bounds.push([pos.lat, pos.lng]);
      });
    }

    // Pre-spots imported from KMZ — grey until promoted into the position list
    preSpots.forEach((ps) => {
      const bg = ps.added ? "#16a34a" : "#94a3b8"; // bold green once added, grey otherwise
      const icon = leaflet.divIcon({
        className: "",
        html: `<div class="pos-marker" style="background:${bg};min-width:30px;height:18px;padding:0 6px;opacity:${ps.added ? 1 : 0.85};${ps.added ? "outline:2px solid #ffffff;font-weight:800;" : ""}">${esc(ps.name)}</div>`,
        iconSize: [ps.name.length * 7 + 14, 20],
        iconAnchor: [(ps.name.length * 7 + 14) / 2, 10],
      });
      leaflet
        .marker([ps.lat, ps.lng], { icon, interactive: false })
        .bindTooltip(
          `${esc(ps.name)} — pre-spot${ps.added ? " (added to position list)" : " (not added yet)"}`,
          { direction: "top", offset: [0, -10] }
        )
        .addTo(posGroup);
      bounds.push([ps.lat, ps.lng]);
    });

    if (gpxLogs.length) {
      for (const cl of clusterLogs(gpxLogs)) {
        const isLs = cl.logs[0]?.type === "ls";
        const sortedLogs = [...cl.logs].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
        const clustered = cl.logs.length > 1;
        const isSel = cl.logs.some((l) => l.id === selectedGpxLogId);
        const rawTag = sortedLogs[0]?.label.split(" - ")[0] || (isLs ? "LS" : "HC");
        const tag = rawTag.length > 12 ? `${rawTag.slice(0, 11)}…` : rawTag;
        const label = clustered ? String(cl.logs.length) : tag;
        const w = clustered ? 28 : Math.max(30, label.length * 7 + 10);
        const h = clustered ? 28 : 24;
        const icon = leaflet.divIcon({
          className: "",
          html: `<div style="background:${isLs ? "#d97706" : "#2563eb"};color:#fff;width:${w}px;height:${h}px;border-radius:${isLs ? "6px" : "9999px"};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;font-size:${clustered ? 11 : 9}px;font-weight:800;font-family:inherit;${isSel ? "outline:3px solid #fbbf24;" : ""}">${esc(label)}</div>`,
          iconSize: [w + 2, h + 2],
          iconAnchor: [(w + 2) / 2, (h + 2) / 2],
        });
        const rows = sortedLogs.map((l) => {
          const rowTag = esc(l.label.split(" - ")[0]) + (l.seq > 1 ? ` (#${l.seq})` : "");
          const who = esc(l.acronym) + (l.photographerName && l.photographerName !== l.acronym ? ` · ${esc(l.photographerName)}` : "");
          const when = esc(l.sentAtEventLabel || "event-local time unknown");
          const acc = typeof l.accuracy === "number" ? `±${l.accuracy}m` : "accuracy unknown";
          const accColor = typeof l.accuracy === "number" && l.accuracy <= 10 ? "var(--sg-map-good,#059669)" : "var(--sg-map-warn,#d97706)";
          const offset = typeof l.distanceToPlannedM === "number" ? ` · offset ${Math.round(l.distanceToPlannedM)}m` : "";
          return `<div style="padding:4px 0;border-top:1px solid var(--sg-border,#e2e8f0)">
            <span style="font-weight:700;font-family:monospace">${rowTag}</span>
            <span style="color:var(--sg-text-secondary,#475569)"> ${who}</span><br/>
            <span style="font-weight:800;color:${isLs ? "var(--sg-warning-text,#b45309)" : "var(--sg-info-text,#1d4ed8)"}">${isLs ? "LS" : "hand camera"}</span>
            <span style="color:${accColor};font-weight:600"> · ${acc}</span>
            <span style="color:var(--sg-map-detail,#94a3b8)"> · ${when}${offset}</span>
          </div>`;
        }).join("");
        const panel = `<div style="min-width:220px;max-width:290px;font-size:11px;line-height:1.4">
          <div style="font-weight:800;padding-bottom:2px">Latest ${isLs ? "LS" : "hand-camera"} one-shot report${clustered ? `s (${cl.logs.length})` : ""} — ${esc(cl.logs[0].spot)}</div>
          ${rows}
          <div style="color:var(--sg-text-muted,#64748b);border-top:1px solid var(--sg-border,#e2e8f0);padding-top:4px">One-shot reports only — not live tracking.</div>
        </div>`;
        const marker = leaflet
          .marker([cl.lat, cl.lng], { icon })
          .bindPopup(panel, { offset: [0, -10], maxWidth: 320 })
          .addTo(posGroup);
        marker.on("click", (e) => {
          e.originalEvent?.stopPropagation?.();
          if (sortedLogs[0]) onSelectGpxLog?.(sortedLogs[0].id);
        });
        bounds.push([cl.lat, cl.lng]);
      }
    }

    if (bounds.length && fittedLegsRef.current !== legs) {
      fittedLegsRef.current = legs;
      map.fitBounds(leaflet.latLngBounds(bounds).pad(0.12));
    }
  }

  // init once
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const leaflet = await import("leaflet");
      if (cancelled || !elRef.current || mapRef.current) return;
      const map = leaflet.map(elRef.current, {
        zoomControl: true,
        attributionControl: false, // hide "Leaflet | © Google Maps" corner label
      });
      // Google Maps raster tiles — lyrs=m roadmap, lyrs=y satellite+labels.
      tileRef.current = leaflet
        .tileLayer("https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
          subdomains: ["0", "1", "2", "3"],
          attribution: "&copy; Google Maps",
          maxZoom: 20,
        })
        .addTo(map);
      tileRef.current.on("tileerror", () => setTilesFailed(true));
      tileRef.current.on("tileload", () => setTilesFailed(false));
      layersRef.current = leaflet.layerGroup().addTo(map);
      posRef.current = leaflet.layerGroup().addTo(map);
      map.on("click", (e: L.LeafletMouseEvent) => {
        onMapClickRef.current?.(e.latlng.lat, e.latlng.lng);
      });
      mapRef.current = map;
      renderLayers(leaflet);
      const invalidate = () => map.invalidateSize();
      const observer = typeof ResizeObserver !== "undefined" && elRef.current ? new ResizeObserver(invalidate) : null;
      if (observer && elRef.current) observer.observe(elRef.current);
      document.addEventListener("visibilitychange", invalidate);
      const cleanup = () => {
        observer?.disconnect();
        document.removeEventListener("visibilitychange", invalidate);
      };
      (map as L.Map & { __sgCleanup?: () => void }).__sgCleanup = cleanup;
    })();
    return () => {
      cancelled = true;
      const map = mapRef.current as (L.Map & { __sgCleanup?: () => void }) | null;
      map?.__sgCleanup?.();
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // re-render layers only when map data changes — not on unrelated parent
  // re-renders (e.g. hoverPoint state churn would otherwise reset zoom)
  useEffect(() => {
    (async () => {
      const leaflet = await import("leaflet");
      renderLayers(leaflet);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legs, positions, preSpots, gpxLogs, showCourse, showPositions, selectedId, selectedGpxLogId, positionColors]);

  // Elevation-chart hover dot — lightweight, updates without re-rendering layers
  useEffect(() => {
    (async () => {
      const leaflet = await import("leaflet");
      const map = mapRef.current;
      if (!map) return;
      if (!hoverPoint) {
        hoverRef.current?.remove();
        hoverRef.current = null;
        return;
      }
      if (hoverRef.current) {
        hoverRef.current.setLatLng([hoverPoint.lat, hoverPoint.lng]);
      } else {
        hoverRef.current = leaflet
          .circleMarker([hoverPoint.lat, hoverPoint.lng], {
            radius: 9,
            color: "#fff",
            weight: 3,
            fillColor: "#f97316",
            fillOpacity: 1,
            interactive: false,
          })
          .addTo(map);
      }
    })();
  }, [hoverPoint]);

  useEffect(() => {
    if (!selectedId) return;
    const pos = positions.find((p) => p.id === selectedId);
    if (!pos || pos.lat === null || pos.lng === null || !mapRef.current) return;
    mapRef.current.panTo([pos.lat, pos.lng], { animate: true });
  }, [selectedId, positions]);

  useEffect(() => {
    if (!selectedGpxLogId) return;
    const fix = gpxLogs.find((l) => l.id === selectedGpxLogId);
    if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || !mapRef.current) return;
    mapRef.current.panTo([fix.lat, fix.lng], { animate: true });
  }, [selectedGpxLogId, gpxLogs]);

  return (
    <div className="relative z-0">
      <div
        ref={elRef}
        style={{ height }}
        className="relative z-0 w-full overflow-hidden rounded-lg border border-slate-200"
      />
      <button
        type="button"
        onClick={() => {
          const next = !satellite;
          setSatellite(next);
          tileRef.current?.setUrl(`https://mt{s}.google.com/vt/lyrs=${next ? "y" : "m"}&x={x}&y={y}&z={z}`);
        }}
        className="absolute right-2 top-2 z-[400] rounded-md bg-white/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md ring-1 ring-slate-300 hover:bg-white"
      >
        {satellite ? "Street" : "Satellite"}
      </button>
      {tilesFailed && (
        <div className="absolute bottom-2 left-2 z-[400] max-w-[calc(100%-1rem)] rounded-md bg-white/95 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 shadow-md ring-1 ring-amber-300">
          Map tiles are unavailable; course geometry and position markers remain usable.
        </div>
      )}
    </div>
  );
}
