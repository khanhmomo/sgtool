"use client";

import { useEffect, useRef, useState } from "react";
import { unzipSync, strFromU8 } from "fflate";
import dynamic from "next/dynamic";
import {
  Route,
  Upload,
  MapPin,
  Copy,
  Check,
  Trash2,
  Pencil,
  Plus,
  X,
  ExternalLink,
  Crosshair,
  ListChecks,
  CircleAlert,
  ImagePlus,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Field,
  Input,
  Notice,
  Select,
} from "@/components/ui";
import { SPORT_META } from "@/lib/design";
import { cn, fmtDistances, spotMapUrl, uid } from "@/lib/utils";
import { analyzePosition } from "@/lib/geo";
import { buildLeg } from "@/lib/gpx";
import ElevationChart from "@/components/ElevationChart";
import { extractCoords, parseLatLngText } from "@/lib/coords";
import type { CourseLeg, Position, PositionAnalysis, PreSpot } from "@/types";
import type { TabProps } from "./EventWorkspace";
import { useLiveState } from "./useLiveState";

const CourseMap = dynamic(() => import("@/components/CourseMap"), { ssr: false });

/** Same 7 bold colors used for tactic rows */
const SPOT_COLORS = [
  "#64748b", // slate (visible on map instead of white)
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#3b82f6", // blue
  "#a855f7", // violet
];

type EditingPosition = Position & { __isNew?: boolean; latText?: string; lngText?: string };

/** Per-leg km marks for a coordinate — deduped, sorted, grouped by leg name.
    Shared by the position rows and the photographer GPX log table. */
function kmByLeg(legs: Parameters<typeof analyzePosition>[0], lat: number, lng: number): [string, number[]][] {
  const an = analyzePosition(legs, lat, lng);
  if (!an?.candidates?.length) return [];
  const byLeg = new Map<string, number[]>();
  for (const c of an.candidates) {
    const arr = byLeg.get(c.legName) || [];
    arr.push(c.km);
    byLeg.set(c.legName, arr);
  }
  return [...byLeg.entries()].map(([n, ks]) => [
    n,
    [...new Set(ks.map((k) => +k.toFixed(1)))].sort((a, b) => a - b),
  ]);
}

export default function CourseTab({ event, patch, saving }: TabProps) {
  const [positions, setPositions] = useLiveState<Position[]>(event.positions);
  const [preSpots, setPreSpots] = useLiveState<PreSpot[]>(event.preSpots || []);
  const [chartOpen, setChartOpen] = useState(false);
  // Log ids deleted in this session — hidden instantly, the next poll
  // confirms server-side a moment later
  const [deletedLogs, setDeletedLogs] = useState<Set<string>>(new Set());

  // Log table sorting — one setting shared by every position's table.
  // Default: newest first, which is what matters during live operations.
  const [logSort, setLogSort] = useState<{ key: "log" | "who" | "sent"; dir: 1 | -1 }>({ key: "sent", dir: -1 });

  function toggleLogSort(key: "log" | "who" | "sent") {
    setLogSort((cur) => (cur.key === key ? { key, dir: (cur.dir * -1) as 1 | -1 } : { key, dir: 1 }));
  }

  // Live GPX logs — photographer sends are external writes that don't flow
  // through the workspace PATCH machinery, so they get their own lightweight
  // poll (small payload, every 4s) instead of relying on full-event sync.
  const [liveLogs, setLiveLogs] = useState(event.locationLogs || []);
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/events/${event.id}/spot-log`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.logs)) setLiveLogs(data.logs);
      } catch {
        // network blip — next tick retries
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [event.id]);

  async function deleteLog(logId: string) {
    setDeletedLogs((prev) => new Set(prev).add(logId));
    await fetch(`/api/events/${event.id}/spot-log`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ logId }),
    }).catch(() => {});
  }
  const [course, setCourse] = useLiveState(event.course);
  const [editing, setEditing] = useState<EditingPosition | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCourse, setShowCourse] = useState(true);
  /** Point under the elevation-chart cursor — mirrored as a dot on the map */
  const [hoverPt, setHoverPt] = useState<{ lat: number; lng: number } | null>(null);
  const [showPositions, setShowPositions] = useState(true);
  const [showGpxLogs, setShowGpxLogs] = useState(true);
  const [showPreSpots, setShowPreSpots] = useState(true);
  const [showAddedSpots, setShowAddedSpots] = useState(true);
  const [addMode, setAddMode] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState("");
  const [openColorLeg, setOpenColorLeg] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [gpxError, setGpxError] = useState("");
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importingKmz, setImportingKmz] = useState(false);
  const [kmzError, setKmzError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const kmzInput = useRef<HTMLInputElement>(null);

  const legs = course?.legs || [];
  // Bike Race = obstacle-style course but no KMZ import / pre-spots
  const noKmz = /bike\s*race/i.test(event.type);
  const showPreSpotUI = !noKmz && preSpots.length > 0;
  // Bike Race + Obstacle Race: new spots auto-add to the tactic list
  const autoTacticSpot = /bike\s*race|obstacle/i.test(event.type);

  // ── persistence ──────────────────────────────────────────────────────────
  async function savePositions(next: Position[]) {
    setPositions(next);
    await patch({ positions: next });
  }

  // ── Pre-spots (imported from KMZ) ────────────────────────────────────────
  async function savePreSpots(next: PreSpot[]) {
    setPreSpots(next);
    await patch({ preSpots: next });
  }

  /** Unzip a .kmz in the browser and pull every Point placemark into preSpots */
  async function importKmz(file: File) {
    setKmzError("");
    setImportingKmz(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = unzipSync(bytes);
      const kmlName = Object.keys(entries).find((n) => n.toLowerCase().endsWith(".kml"));
      if (!kmlName) throw new Error();
      const kmlText = strFromU8(entries[kmlName]);
      const doc = new DOMParser().parseFromString(kmlText, "application/xml");
      if (doc.querySelector("parsererror")) throw new Error();
      const found: PreSpot[] = [];
      const foundLegs: CourseLeg[] = [];
      doc.querySelectorAll("Placemark").forEach((pm) => {
        const name = pm.querySelector("name")?.textContent?.trim() || "";
        const pt = pm.querySelector("Point coordinates")?.textContent?.trim();
        if (pt) {
          const [lng, lat] = pt.split(",").map(Number);
          if (!isFinite(lat) || !isFinite(lng)) return;
          found.push({ id: `${Date.now()}-${found.length}`, name: name || `Spot ${found.length + 1}`, lat, lng });
          return;
        }
        // LineString / MultiGeometry path → course leg
        const line = pm.querySelector("LineString coordinates, MultiGeometry coordinates")?.textContent?.trim();
        if (!line) return;
        const raw = line
          .split(/\s+/)
          .map((c) => {
            const [ln, la, el] = c.split(",").map(Number);
            if (!isFinite(la) || !isFinite(ln)) return null;
            return { lat: la, lng: ln, ele: isFinite(el) ? el : undefined };
          })
          .filter((c): c is { lat: number; lng: number; ele: number | undefined } => !!c);
        const leg = buildLeg(name || `Path ${foundLegs.length + 1}`, raw);
        if (leg) foundLegs.push({ ...leg, source: "kmz" });
      });
      if (!found.length && !foundLegs.length) {
        setKmzError("No pin spots or paths found in this KMZ file.");
        return;
      }
      const keptLegs = (course?.legs || []).filter((l) => l.source !== "kmz");
      if (foundLegs.length || keptLegs.length !== (course?.legs || []).length) {
        // Re-import replaces prior KMZ legs; legs from GPX uploads stay
        const nextCourse = {
          fileName: file.name,
          updatedAt: new Date().toISOString(),
          legs: [...keptLegs, ...foundLegs],
        };
        setCourse(nextCourse);
        await patch({ course: nextCourse });
      }
      // Re-import replaces the whole pre-spot list
      await savePreSpots(found);
    } catch {
      setKmzError("Couldn't read that file — make sure it's a valid .kmz export.");
    } finally {
      setImportingKmz(false);
      if (kmzInput.current) kmzInput.current.value = "";
    }
  }

  /** Promote a pre-spot into the position list and flag it as added */
  async function addPreSpot(ps: PreSpot) {
    const p = newPosition(ps.lat, ps.lng);
    p.photographer = ps.name; // spot name
    p.mapLink = spotMapUrl(ps.lat, ps.lng);
    let newId = ps.name.trim() || p.id;
    for (let n = 2; positions.some((x) => x.id === newId); n++) newId = `${ps.name} (${n})`;
    p.id = newId;
    const { __isNew, ...clean } = p;
    void __isNew;
    const nextPositions = [...positions, clean];
    const nextPre = preSpots.map((s) => (s.id === ps.id ? { ...s, added: true } : s));
    setPositions(nextPositions);
    setPreSpots(nextPre);
    if (autoTacticSpot) {
      const tactic = [
        ...(event.tactic || []),
        {
          id: uid(),
          spot: clean.photographer || clean.id,
          photographer: "",
          lens: "",
          arrival: "",
          mapLink: clean.mapLink || "",
          note: "",
          color: "",
          ls: "",
        },
      ];
      await patch({ positions: nextPositions, preSpots: nextPre, tactic });
    } else {
      await patch({ positions: nextPositions, preSpots: nextPre });
    }
  }

  async function removePreSpot(id: string) {
    await savePreSpots(preSpots.filter((s) => s.id !== id));
  }

  // ── GPX upload ───────────────────────────────────────────────────────────
  async function uploadGpx(files: File[]) {
    setGpxError("");
    setUploading(true);
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        // merge=1 appends the file's legs to any existing course
        fd.append("merge", "1");
        const res = await fetch(`/api/events/${event.id}/gpx`, { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          setGpxError(data.error || `Unable to parse ${file.name}. Check that it is a valid GPX file.`);
          continue;
        }
        setCourse(data.event.course);
        setPositions(data.event.positions);
      }
    } catch {
      setGpxError("Upload failed. Please try again.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function updateLeg(i: number, patchLeg: { color?: string; name?: string }) {
    if (!course) return;
    const next = {
      ...course,
      legs: course.legs.map((l, j) => (j === i ? { ...l, ...patchLeg } : l)),
    };
    setCourse(next);
    await patch({ course: next });
  }

  async function removeLeg(i: number) {
    if (!course) return;
    const next = { ...course, legs: course.legs.filter((_, j) => j !== i) };
    setCourse(next);
    await patch({ course: next });
  }

  const round1 = (n: number) => Math.round(n * 10) / 10;

  // ── editing ──────────────────────────────────────────────────────────────
  function nextSpotId(existing: Position[]): string {
    let n = existing.length + 1;
    while (existing.some((p) => p.id === `S${n}`)) n++;
    return `S${n}`;
  }

  /** Distances + sport derived from the course for given coords (empty if none). */
  function deriveFromCourse(lat: number | null, lng: number | null): { distances: number[]; sport: Position["sport"] } {
    const analysis =
      legs.length && lat !== null && lng !== null ? analyzePosition(legs, lat, lng) : null;
    return {
      distances: analysis?.candidates?.length
        ? analysis.candidates.map((c) => round1(c.km))
        : analysis
          ? [round1(analysis.nearestKm)]
          : [],
      sport:
        analysis?.candidates?.[0]?.sport ||
        legs[analysis?.nearestLeg ?? 0]?.sport ||
        "other",
    };
  }

  function newPosition(lat?: number, lng?: number): EditingPosition {
    // Auto-derive distances/sport from the course when coords are known
    const { distances, sport } = deriveFromCourse(lat ?? null, lng ?? null);
    return {
      id: nextSpotId(positions),
      photographer: "", // repurposed as the free-text spot name
      sport,
      section: "",
      distances,
      lat: lat ?? null,
      lng: lng ?? null,
      mapLink: lat !== undefined && lng !== undefined ? spotMapUrl(lat, lng) : "",
      notes: "",
      status: "draft",
      images: [],
      __isNew: true,
    };
  }

  const [uploadingImgs, setUploadingImgs] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  /** Upload scouting photos → hidden event files; URLs stored on the position */
  async function uploadSpotImages(files: FileList | null) {
    if (!files?.length || !editing) return;
    setUploadingImgs(true);
    setResolveError("");
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", f);
        fd.append("eventId", event.id);
        fd.append("category", "scouting");
        fd.append("hidden", "1");
        fd.append("description", editing.photographer || editing.id);
        const res = await fetch("/api/files", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          setResolveError(data.error || "Image upload failed.");
          continue;
        }
        setEditing((cur) =>
          cur ? { ...cur, images: [...(cur.images || []), data.file.url] } : cur
        );
      }
    } finally {
      setUploadingImgs(false);
      if (imgInputRef.current) imgInputRef.current.value = "";
    }
  }

  /** Paste a maps link → try local extraction, else ask the server to resolve it */
  async function resolveMapLink(url: string, base: EditingPosition) {
    setResolveError("");
    const direct = extractCoords(url) || parseLatLngText(url);
    if (direct) {
      const { distances, sport } = deriveFromCourse(direct.lat, direct.lng);
      setEditing({ ...base, mapLink: url, lat: direct.lat, lng: direct.lng, distances, sport });
      return;
    }
    if (!url.trim()) {
      setEditing({ ...base, mapLink: url });
      return;
    }
    setResolving(true);
    try {
      const res = await fetch("/api/parse-location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: [{ url }] }),
      });
      const data = await res.json();
      const r = data.results?.[0];
      if (r?.ok && r.lat !== null && r.lat !== undefined) {
        const { distances, sport } = deriveFromCourse(r.lat, r.lng);
        setEditing({ ...base, mapLink: url, lat: r.lat, lng: r.lng, distances, sport });
      } else {
        setEditing({ ...base, mapLink: url });
        setResolveError("Couldn't get coordinates from this link — enter lat/lng manually.");
      }
    } catch {
      setEditing({ ...base, mapLink: url });
      setResolveError("Couldn't resolve link — enter lat/lng manually.");
    } finally {
      setResolving(false);
    }
  }

  async function saveEditing() {
    if (!editing) return;
    const { __isNew, latText, lngText, ...clean } = editing;
    void __isNew;
    if (latText !== undefined) {
      const v = latText.trim() === "" ? NaN : parseFloat(latText);
      clean.lat = isFinite(v) ? v : null;
    }
    if (lngText !== undefined) {
      const v = lngText.trim() === "" ? NaN : parseFloat(lngText);
      clean.lng = isFinite(v) ? v : null;
    }
    const derived = deriveFromCourse(clean.lat, clean.lng);
    if (derived.distances.length) {
      clean.distances = derived.distances;
      clean.sport = derived.sport;
    }
    // Spot ID mirrors the spot name; append a counter if another spot has it
    const base = clean.photographer.trim() || clean.id;
    let newId = base;
    for (let n = 2; positions.some((p) => p.id === newId && p.id !== editing.id); n++) {
      newId = `${base} (${n})`;
    }
    clean.id = newId;
    // Store a canonical exact-pin link — a pasted /place/ URL makes Google Maps
    // re-resolve to a nearby named place instead of the intended coordinates.
    const linkCoords = extractCoords(clean.mapLink || "");
    if (linkCoords) clean.mapLink = spotMapUrl(linkCoords.lat, linkCoords.lng);
    const next = editing.__isNew
      ? [...positions, clean]
      : positions.map((p) => (p.id === editing.id ? clean : p));
    // Bike Race / Obstacle Race: new spots go straight into the tactic list
    if (editing.__isNew && autoTacticSpot) {
      const tactic = [
        ...(event.tactic || []),
        {
          id: uid(),
          spot: clean.photographer || clean.id,
          photographer: "",
          lens: "",
          arrival: "",
          mapLink: clean.mapLink || (clean.lat != null && clean.lng != null ? spotMapUrl(clean.lat, clean.lng) : ""),
          note: "",
          color: "",
          ls: "",
        },
      ];
      setPositions(next);
      await patch({ positions: next, tactic });
    } else {
      await savePositions(next);
    }
    setEditing(null);
  }

  function removePosition(id: string) {
    const removed = positions.find((p) => p.id === id);
    const nextPositions = positions.filter((p) => p.id !== id);
    setPositions(nextPositions);
    if (selectedId === id) setSelectedId(null);
    const fields: Record<string, unknown> = { positions: nextPositions };
    // Bike/Obstacle: removing a spot also drops it from the tactic list
    if (autoTacticSpot && removed) {
      const spotName = removed.photographer || removed.id;
      fields.tactic = (event.tactic || []).filter(
        (r) => r.spot !== spotName && r.spot !== removed.id
      );
    }
    // If the spot came from a pre-spot, mark it available again
    const ps = removed
      ? preSpots.find(
          (s) => s.added && s.lat === removed.lat && s.lng === removed.lng && (s.name === removed.photographer || s.name === removed.id.replace(/ \(\d+\)$/, ""))
        )
      : undefined;
    if (ps) {
      const nextPre = preSpots.map((s) => (s.id === ps.id ? { ...s, added: false } : s));
      setPreSpots(nextPre);
      fields.preSpots = nextPre;
    }
    patch(fields);
  }

  // ── copy helpers ─────────────────────────────────────────────────────────
  const lineFor = (p: Position) =>
    `${p.photographer || p.id} — ${fmtDistances(p.distances)}`;

  async function copyAll() {
    const text = positions.map(lineFor).join("\n");
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  }

  async function exportTxt() {
    const text = `${event.name} — Position list\nGenerated ${new Date().toLocaleString()}\n\n${positions.map(lineFor).join("\n")}\n`;
    const blob = new Blob([text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${event.name.replace(/[^a-z0-9]+/gi, "-")}-positions.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function exportCsv() {
    const rows = [
      ["id", "photographer", "sport", "section", "distances_km", "lat", "lng", "map_link", "notes", "status"],
      ...positions.map((p) => [
        p.id, p.photographer, p.sport, p.section,
        [...new Set(p.distances.map((d) => +d.toFixed(1)))].sort((a, b) => a - b).join(" / "), p.lat ?? "", p.lng ?? "", p.mapLink, p.notes, p.status,
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${event.name.replace(/[^a-z0-9]+/gi, "-")}-positions.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const analysis: PositionAnalysis | null =
    editing && legs.length && editing.lat !== null && editing.lng !== null
      ? analyzePosition(legs, editing.lat, editing.lng)
      : null;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* ── GPX / Course ── */}
      <Card>
        <CardHeader
          title="GPX course"
          icon={<Route size={15} className="text-blue-600" />}
          action={
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-500">
                <input
                  type="checkbox"
                  checked={showCourse}
                  onChange={(e) => setShowCourse(e.target.checked)}
                  className="accent-blue-600"
                />
                Route
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-500">
                <input
                  type="checkbox"
                  checked={showPositions}
                  onChange={(e) => setShowPositions(e.target.checked)}
                  className="accent-blue-600"
                />
                Positions
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-500">
                <input
                  type="checkbox"
                  checked={showGpxLogs}
                  onChange={(e) => setShowGpxLogs(e.target.checked)}
                  className="accent-blue-600"
                />
                GPX log
              </label>
              {showPreSpotUI && (
                <>
                  <label className="flex items-center gap-1.5 text-xs text-slate-500">
                    <input
                      type="checkbox"
                      checked={showPreSpots}
                      onChange={(e) => setShowPreSpots(e.target.checked)}
                      className="accent-slate-500"
                    />
                    Show Pre-Spots
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-slate-500">
                    <input
                      type="checkbox"
                      checked={showAddedSpots}
                      onChange={(e) => setShowAddedSpots(e.target.checked)}
                      className="accent-green-600"
                    />
                    Show Added Spots
                  </label>
                </>
              )}
              <input
                ref={fileInput}
                type="file"
                accept=".gpx,.xml"
                multiple
                className="hidden"
                onChange={(e) => e.target.files?.length && uploadGpx(Array.from(e.target.files))}
              />
              <Button
                size="sm"
                variant="accent"
                loading={uploading}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={14} /> {course ? "Add GPX" : "Upload GPX"}
              </Button>
              {!noKmz && (
                <>
                  <input
                    ref={kmzInput}
                    type="file"
                    accept=".kmz"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && importKmz(e.target.files[0])}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    loading={importingKmz}
                    onClick={() => kmzInput.current?.click()}
                    title="Import pinned spots from a Google Earth .kmz file"
                  >
                    <MapPin size={14} /> Import KMZ
                  </Button>
                </>
              )}
            </div>
          }
        />
        <div className="p-4">
          {gpxError && <Notice kind="error" className="mb-3">{gpxError}</Notice>}
          {kmzError && <Notice kind="error" className="mb-3">{kmzError}</Notice>}
          {course || positions.length > 0 || preSpots.length > 0 ? (
            <>
              {course && (
                <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{course.fileName}</span>
                </div>
              )}
              <div className="mb-3 space-y-1.5">
                {legs.map((l, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <div className="relative">
                      <button
                        type="button"
                        title="Path color"
                        onClick={() => setOpenColorLeg(openColorLeg === i ? null : i)}
                        className="h-6 w-8 shrink-0 rounded border border-slate-300"
                        style={{ background: l.color || SPORT_META[l.sport]?.line || SPORT_META.other.line }}
                      />
                      {openColorLeg === i && (
                        <div className="absolute left-0 top-7 z-30 flex gap-1 rounded-md border border-slate-200 bg-white p-1.5 shadow-lg">
                          {SPOT_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => {
                                updateLeg(i, { color: c });
                                setOpenColorLeg(null);
                              }}
                              className="h-5 w-5 rounded border border-slate-200 hover:scale-110"
                              style={{ background: c }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                    <Input
                      value={l.name}
                      onChange={(e) => {
                        const next = { ...course!, legs: course!.legs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) };
                        setCourse(next);
                      }}
                      onBlur={(e) => updateLeg(i, { name: e.target.value })}
                      className="h-7 w-40 text-xs"
                    />
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {SPORT_META[l.sport]?.label || l.sport}
                    </span>
                    <span className="text-xs text-slate-500">{l.distanceKm.toFixed(1)} km</span>
                    <button
                      onClick={() => removeLeg(i)}
                      title="Remove this GPX track"
                      className="ml-auto rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
              <CourseMap
                legs={legs}
                positions={positions}
                hoverPoint={hoverPt}
                gpxLogs={showGpxLogs ? liveLogs : []}
                preSpots={noKmz ? [] : preSpots.filter(
                  (s) => (s.added && showAddedSpots) || (!s.added && showPreSpots)
                )}
                showCourse={showCourse}
                showPositions={showPositions}
                selectedId={selectedId}
                onSelectPosition={(id) => {
                  setSelectedId(id);
                  const p = positions.find((x) => x.id === id);
                  if (p) setEditing({ ...p });
                }}
                onMapClick={(lat, lng) => {
                  if (addMode) {
                    setEditing(newPosition(lat, lng));
                    setAddMode(false);
                  }
                }}
              />
              <p className="mt-2 text-xs text-slate-400">
                {addMode
                  ? "Click anywhere on the map to place a new spot."
                  : "Click a marker to edit that spot."}
              </p>
              {/* Elevation profile per course — only for legs whose GPX had <ele> */}
              {legs.some((l) => l.points.some((p) => p.ele !== undefined)) && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setChartOpen((o) => !o)}
                    className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800"
                  >
                    {chartOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    Elevation charts {chartOpen ? "" : "(collapsed)"}
                  </button>
                  {chartOpen && (
                    <div className="space-y-2">
                      {legs.map((l, i) => (
                        <ElevationChart
                          key={i}
                          name={l.name}
                          color={l.color || SPOT_COLORS[i % SPOT_COLORS.length]}
                          points={l.points}
                          onHover={setHoverPt}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <Empty
              icon={<Route size={26} />}
              title="No course uploaded"
              hint="Upload the .gpx course files (swim, bike, run…) — they combine into one map, and you can recolor each track."
              action={
                <Button size="sm" variant="accent" loading={uploading} onClick={() => fileInput.current?.click()}>
                  <Upload size={14} /> Upload GPX
                </Button>
              }
            />
          )}
        </div>
      </Card>

      {/* ── Position list ── */}
      <Card>
        <CardHeader
          title={`Position list (${positions.length})`}
          icon={<ListChecks size={15} className="text-blue-600" />}
          action={
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={addMode ? "accent" : "outline"} onClick={() => setAddMode((m) => !m)}>
                <Crosshair size={14} /> {addMode ? "Click map…" : "Place on map"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(newPosition())}>
                <Plus size={14} /> Add
              </Button>
              <Button size="sm" variant="outline" onClick={exportTxt} disabled={!positions.length}>
                TXT
              </Button>
              <Button size="sm" variant="outline" onClick={exportCsv} disabled={!positions.length}>
                CSV
              </Button>
              <Button size="sm" variant="primary" onClick={copyAll} disabled={!positions.length}>
                {copiedAll ? <Check size={14} /> : <Copy size={14} />}
                {copiedAll ? "Copied!" : "Copy all"}
              </Button>
            </div>
          }
        />
        <div className="divide-y divide-slate-100">
          {positions.length === 0 && (
            <div className="p-4">
              <Empty
                icon={<MapPin size={26} />}
                title="No spots yet"
                hint="Add a spot or place one directly on the course map."
              />
            </div>
          )}
          {positions.map((p) => {
            const meta = SPORT_META[p.sport] || SPORT_META.other;
            return (
              <div
                key={p.id}
                className={cn(
                  "flex flex-wrap items-center gap-2 px-4 py-2.5",
                  selectedId === p.id && "bg-blue-50/60"
                )}
              >
                <span
                  className="flex h-6 max-w-52 items-center truncate rounded px-2 text-[11px] font-bold text-white"
                  style={{ background: meta.hex }}
                  title={p.photographer || p.id}
                >
                  {p.photographer || p.id}
                </span>
                <span className="font-mono text-xs text-slate-500">{fmtDistances(p.distances)}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400">
                  {p.lat !== null && p.lng !== null ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : "no coords"}
                </span>
                {(p.images?.length ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                    <ImagePlus size={10} /> {p.images!.length}
                  </span>
                )}
                {p.status === "confirmed" ? (
                  <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700">confirmed</Badge>
                ) : (
                  <Badge className="border-slate-200 bg-slate-50 text-slate-500">draft</Badge>
                )}
                {p.lat !== null && p.lng !== null && legs.length > 0 && (() => {
                  const perLeg = kmByLeg(legs, p.lat, p.lng);
                  if (!perLeg.length) return null;
                  return (
                    <div className="basis-full pl-1 text-[11px] leading-4 text-slate-400">
                      {perLeg.map(([n, ks]) => (
                        <div key={n}>
                          <span className="font-semibold text-slate-500">{n} map:</span>{" "}
                          {ks.map((k) => `${k} km`).join(" / ")}
                        </div>
                      ))}
                    </div>
                  );
                })()}
                <div className="flex items-center gap-1">
                  {p.distances.length > 0 && (
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(fmtDistances(p.distances)).catch(() => {});
                        setCopiedId(p.id);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {copiedId === p.id ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                      {copiedId === p.id ? "Copied" : "Copy KM info"}
                    </button>
                  )}
                  {p.lat !== null && p.lng !== null && (
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(`${p.lat}, ${p.lng}`).catch(() => {});
                        setCopiedId(`g:${p.id}`);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {copiedId === `g:${p.id}` ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                      {copiedId === `g:${p.id}` ? "Copied" : "Copy coordinates"}
                    </button>
                  )}
                  {p.lat !== null && p.lng !== null && (
                    <a
                      title="Open in Maps"
                      href={spotMapUrl(p.lat, p.lng)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <ExternalLink size={14} />
                    </a>
                  )}
                  <button title="Edit" onClick={() => setEditing({ ...p })} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <Pencil size={14} />
                  </button>
                  <button title="Delete" onClick={() => removePosition(p.id)} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600">
                    <Trash2 size={14} />
                  </button>
                </div>
                {/* Photographer location logs — one-shot GPS fixes sent from
                    the public page, matched to this spot by its tactic name */}
                {(() => {
                  const key = p.photographer || p.id;
                  const logs = liveLogs.filter((l) => l.spot.trim() === key.trim() && !deletedLogs.has(l.id));
                  if (!logs.length) return null;
                  return (
                    <div className="basis-full">
                      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        <MapPin size={10} className="text-blue-500" />
                        Photographer GPX log
                      </div>
                      <div className="overflow-x-auto rounded-md border border-slate-200">
                        <table className="w-full text-left text-[11px]">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              {([
                                ["log", "Log"],
                                ["who", "Photographer"],
                              ] as const).map(([k, label]) => (
                                <th key={k} className="px-2 py-1.5">
                                  <button onClick={() => toggleLogSort(k)} className="flex items-center gap-0.5 uppercase tracking-wide hover:text-slate-800">
                                    {label}
                                    <span className={logSort.key === k ? "text-blue-600" : "text-slate-300"}>
                                      {logSort.key === k && logSort.dir === -1 ? "▼" : "▲"}
                                    </span>
                                  </button>
                                </th>
                              ))}
                              <th className="px-2 py-1.5">Coordinates</th>
                              {legs.length > 0 && <th className="px-2 py-1.5">On course</th>}
                              <th className="px-2 py-1.5">Accuracy</th>
                              {([
                                ["sent", "Sent"],
                              ] as const).map(([k, label]) => (
                                <th key={k} className="px-2 py-1.5">
                                  <button onClick={() => toggleLogSort(k)} className="flex items-center gap-0.5 uppercase tracking-wide hover:text-slate-800">
                                    {label}
                                    <span className={logSort.key === k ? "text-blue-600" : "text-slate-300"}>
                                      {logSort.key === k && logSort.dir === -1 ? "▼" : "▲"}
                                    </span>
                                  </button>
                                </th>
                              ))}
                              <th className="px-2 py-1.5" />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {[...logs].sort((a, b) => {
                              let cmp = 0;
                              if (logSort.key === "log") cmp = a.label.split(" - ")[0].localeCompare(b.label.split(" - ")[0]) || a.seq - b.seq;
                              else if (logSort.key === "who") cmp = (a.acronym + a.photographerName).localeCompare(b.acronym + b.photographerName);
                              else cmp = new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime();
                              return cmp * logSort.dir;
                            }).map((l) => {
                              const perLeg = legs.length > 0 ? kmByLeg(legs, l.lat, l.lng) : [];
                              const offCourse = legs.length > 0 && perLeg.length === 0;
                              return (
                              <tr key={l.id} className={offCourse ? "bg-red-50/80 hover:bg-red-100/60" : "hover:bg-slate-50/60"}>
                                <td className="whitespace-nowrap px-2 py-1.5 font-mono font-bold text-slate-800">
                                  {l.label.split(" - ")[0]}{l.seq > 1 ? ` (#${l.seq})` : ""}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5 font-semibold text-slate-600">
                                  {l.acronym}{l.photographerName && l.photographerName !== l.acronym ? ` · ${l.photographerName}` : ""}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5">
                                  <a
                                    href={spotMapUrl(l.lat, l.lng)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-mono text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-500"
                                  >
                                    {l.lat.toFixed(5)}, {l.lng.toFixed(5)}
                                  </a>
                                </td>
                                {legs.length > 0 && (
                                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">
                                    {perLeg.length
                                      ? perLeg.map(([n, ks]) => (
                                          <div key={n} className="leading-4">
                                            <span className="font-semibold text-slate-600">{n}:</span>{" "}
                                            {ks.map((k) => `${k} km`).join(" / ")}
                                          </div>
                                        ))
                                      : <span className="font-bold text-red-600">off course</span>}
                                  </td>
                                )}
                                <td className={`whitespace-nowrap px-2 py-1.5 font-medium ${l.accuracy <= 10 ? "text-emerald-600" : "text-amber-600"}`}>
                                  ±{l.accuracy}m
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">
                                  {new Date(l.sentAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true })}
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <button
                                    title="Delete this log"
                                    onClick={() => void deleteLog(l.id)}
                                    className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </td>
                              </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      </Card>

      {/* ── Pre-spot list (imported from KMZ) ── */}
      {showPreSpotUI && (
        <Card>
          <CardHeader
            title={`Pre-spot list (${preSpots.length})`}
            icon={<MapPin size={15} className="text-slate-500" />}
          />
          <div className="divide-y divide-slate-100">
            {preSpots.map((ps) => (
              <div key={ps.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span
                  className="flex h-6 max-w-52 items-center truncate rounded px-2 text-[11px] font-bold text-white"
                  style={{ background: ps.added ? "#22c55e" : "#94a3b8" }}
                  title={ps.name}
                >
                  {ps.name}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400">
                  {ps.lat.toFixed(5)}, {ps.lng.toFixed(5)}
                </span>
                {ps.added ? (
                  <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700">added</Badge>
                ) : (
                  <Button size="sm" variant="accent" onClick={() => addPreSpot(ps)}>
                    <Plus size={13} /> Add to positions
                  </Button>
                )}
                <a
                  title="Open in Maps"
                  href={spotMapUrl(ps.lat, ps.lng)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <ExternalLink size={14} />
                </a>
                <button
                  title="Remove pre-spot"
                  onClick={() => removePreSpot(ps.id)}
                  className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* ── Position editor modal ── */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
          <Card className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-b-none sm:rounded-lg">
            <CardHeader
              title={editing.__isNew ? "New spot" : `Edit ${editing.id}`}
              action={
                <button onClick={() => setEditing(null)} className="p-1.5 text-slate-400 hover:text-slate-700">
                  <X size={16} />
                </button>
              }
            />
            <div className="grid sm:grid-cols-2">
            {/* Left — spot details form */}
            <div className="grid content-start gap-4 p-4">
              <Field label="Spot name">
                <Input
                  value={editing.photographer}
                  onChange={(e) => setEditing({ ...editing, photographer: e.target.value })}
                  placeholder="e.g. Chakan bridge — outbound"
                  autoFocus
                />
              </Field>

              <Field label="Map link">
                <Input
                  value={editing.mapLink}
                  onChange={(e) => setEditing({ ...editing, mapLink: e.target.value })}
                  onBlur={(e) => resolveMapLink(e.target.value, editing)}
                  placeholder="https://maps.google.com/…"
                />
                {resolving && (
                  <p className="mt-1 text-[11px] text-blue-600">Getting coordinates…</p>
                )}
                {resolveError && (
                  <p className="mt-1 text-[11px] text-amber-600">{resolveError}</p>
                )}
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Latitude">
                  <Input
                    value={editing.latText ?? (editing.lat != null ? String(editing.lat) : "")}
                    onBlur={(e) => {
                      const lat = e.target.value === "" ? null : parseFloat(e.target.value);
                      const { distances, sport } = deriveFromCourse(lat, editing.lng);
                      setEditing({ ...editing, lat, latText: undefined, distances: distances.length ? distances : editing.distances, sport });
                    }}
                    onChange={(e) => setEditing({ ...editing, latText: e.target.value })}
                    placeholder="31.23041"
                    className="font-mono"
                  />
                </Field>
                <Field label="Longitude">
                  <Input
                    value={editing.lngText ?? (editing.lng != null ? String(editing.lng) : "")}
                    onBlur={(e) => {
                      const lng = e.target.value === "" ? null : parseFloat(e.target.value);
                      const { distances, sport } = deriveFromCourse(editing.lat, lng);
                      setEditing({ ...editing, lng, lngText: undefined, distances: distances.length ? distances : editing.distances, sport });
                    }}
                    onChange={(e) => setEditing({ ...editing, lngText: e.target.value })}
                    placeholder="121.47370"
                    className="font-mono"
                  />
                </Field>
              </div>

              {/* Course analysis */}
              {legs.length > 0 && editing.lat !== null && editing.lng !== null && (
                <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3 text-xs">
                  {analysis ? (
                    <>
                      <p className="mb-1 font-semibold text-slate-800">
                        Nearest course point:{" "}
                        <span className="font-mono">{legs[analysis.nearestLeg]?.name} — {analysis.nearestKm.toFixed(1)} km</span>
                      </p>
                      <p className="mb-2 text-slate-500">
                        {Math.round(analysis.distToCourseM)} m off course
                        {analysis.distToCourseM > 25 && (
                          <span className="ml-1 inline-flex items-center gap-1 font-medium text-amber-600">
                            <CircleAlert size={11} /> verify manually
                          </span>
                        )}
                      </p>
                      {analysis.candidates.length > 0 && (
                        <>
                          <p className="mb-1 font-semibold text-slate-700">
                            Possible course distances{analysis.candidates.length > 1 ? " (loop!)" : ""}:
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {analysis.candidates.map((c, i) => {
                              const km = round1(c.km);
                              const active = editing.distances.some((d) => Math.abs(d - km) < 0.15);
                              return (
                                <button
                                  key={i}
                                  onClick={() => {
                                    const next = active
                                      ? editing.distances.filter((d) => Math.abs(d - km) >= 0.15)
                                      : [...editing.distances, km].sort((a, b) => a - b);
                                    setEditing({ ...editing, distances: next, sport: c.sport });
                                  }}
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold transition-colors",
                                    active
                                      ? "border-blue-600 bg-blue-600 text-white"
                                      : "border-slate-300 bg-white text-slate-600 hover:border-blue-400"
                                  )}
                                >
                                  {c.legName} · {km.toFixed(1)} km
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <p className="text-slate-500">Outside course corridor — set distances manually.</p>
                  )}
                </div>
              )}

              <Field label="Distances (km) — multiple for loops">
                <Input
                  value={editing.distances.join(" / ")}
                  onChange={(e) => {
                    const ds = e.target.value
                      .split(/[\/,;\s]+/)
                      .map((x) => parseFloat(x))
                      .filter((x) => isFinite(x));
                    setEditing({ ...editing, distances: ds });
                  }}
                  placeholder="2.5 / 7.2"
                  className="font-mono"
                />
              </Field>
              <Field label="Note">
                <Input
                  value={editing.notes}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  placeholder="Stand at bridge exit, shoot towards skyline"
                />
              </Field>
              <Field label="Scouting photos">
                <div className="flex flex-wrap items-center gap-2">
                  {(editing.images || []).map((url) => (
                    <div key={url} className="group relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt="Scouting"
                        className="h-16 w-16 rounded-md border border-slate-200 object-cover"
                      />
                      <button
                        title="Remove photo"
                        onClick={() =>
                          setEditing({
                            ...editing,
                            images: (editing.images || []).filter((u) => u !== url),
                          })
                        }
                        className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-900 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ))}
                  <input
                    ref={imgInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => uploadSpotImages(e.target.files)}
                  />
                  <button
                    type="button"
                    onClick={() => imgInputRef.current?.click()}
                    disabled={uploadingImgs}
                    className="flex h-16 w-16 items-center justify-center rounded-md border border-dashed border-slate-300 text-slate-400 transition-colors hover:border-blue-400 hover:text-blue-600 disabled:opacity-50"
                  >
                    <ImagePlus size={18} />
                  </button>
                  {uploadingImgs && <span className="text-[11px] text-blue-600">Uploading…</span>}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Photos from course scouting — internal only, not shown to photographers.
                </p>
              </Field>
              <Field label="Status">
                <Select
                  value={editing.status}
                  onChange={(e) =>
                    setEditing({ ...editing, status: e.target.value as Position["status"] })
                  }
                >
                  <option value="draft">Draft</option>
                  <option value="confirmed">Confirmed</option>
                </Select>
              </Field>
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <Button variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button
                  variant="accent"
                  loading={saving}
                  onClick={saveEditing}
                  disabled={!editing.photographer.trim()}
                >
                  <Check size={13} /> Done
                </Button>
              </div>
            </div>
            {/* Right — real 360° Street View panorama at the spot.
                Google snaps to the nearest panorama if the exact point has no coverage */}
            {editing.lat != null && editing.lng != null && (
              <div className="flex flex-col border-t border-slate-100 sm:border-l sm:border-t-0">
                <iframe
                  title="Street View 360 at this spot"
                  src={`https://maps.google.com/maps?q=&layer=c&cbll=${editing.lat},${editing.lng}&cbp=12,0,0,0,0&output=svembed`}
                  className="min-h-[280px] w-full flex-1"
                  loading="lazy"
                  allowFullScreen
                />
                <p className="px-4 pb-2 pt-1.5 text-[11px] text-slate-400">
                  Street View — drag to look around. If this spot has no coverage, Google shows the nearest available view.
                </p>
              </div>
            )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
