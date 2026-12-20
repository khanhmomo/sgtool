import type { Course, Position } from "@/types";
import type { OperationsReport } from "./operations";

export interface CourseExportInput {
  eventName: string;
  generatedAt: string;
  course: Course | null | undefined;
  positions: Position[];
  reports: OperationsReport[];
  includeCourse: boolean;
  includePositions: boolean;
  includeReports: boolean;
}

export interface CourseExportResult {
  xml: string;
  counts: {
    legs: number;
    positions: number;
    reports: number;
    skippedInvalid: number;
  };
}

export function xmlEscape(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function finite(lat: unknown, lng: unknown): lat is number {
  return typeof lat === "number" && Number.isFinite(lat) && typeof lng === "number" && Number.isFinite(lng);
}

function reportType(report: OperationsReport): string {
  return report.type === "ls" ? `ls${report.lsIndex || 1}` : "hand-camera";
}

function reportDescription(report: OperationsReport): string {
  const accuracy = typeof report.accuracy === "number" ? `accuracy ±${report.accuracy}m` : "accuracy unknown";
  const offset = typeof report.distanceToPlannedM === "number" ? `straight-line offset ${Math.round(report.distanceToPlannedM)}m` : "straight-line offset unavailable";
  const when = report.sentAtEventLabel || report.sentAtEventTime || "event-local time unknown";
  return `One-shot ${reportType(report)} report · ${report.acronym} · ${when} · ${accuracy} · ${offset}. Not continuous tracking or verified attendance.`;
}

function collect(input: CourseExportInput) {
  const legs = input.includeCourse
    ? (input.course?.legs || [])
        .map((leg) => ({ ...leg, points: leg.points.filter((p) => finite(p.lat, p.lng)) }))
        .filter((leg) => leg.points.length >= 2)
    : [];
  const positions = input.includePositions ? input.positions.filter((p) => finite(p.lat, p.lng)) : [];
  const reports = input.includeReports ? input.reports.filter((r) => finite(r.lat, r.lng)) : [];
  const expected =
    (input.includeCourse ? (input.course?.legs || []).length : 0) +
    (input.includePositions ? input.positions.length : 0) +
    (input.includeReports ? input.reports.length : 0);
  return { legs, positions, reports, skippedInvalid: Math.max(0, expected - legs.length - positions.length - reports.length) };
}

export function buildCourseGpx(input: CourseExportInput): CourseExportResult {
  const { legs, positions, reports, skippedInvalid } = collect(input);
  const chunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="SGTool" xmlns="http://www.topografix.com/GPX/1/1">`,
    `<metadata><name>${xmlEscape(input.eventName)} course and positions</name><time>${xmlEscape(input.generatedAt)}</time></metadata>`,
  ];
  for (const p of positions) {
    chunks.push(
      `<wpt lat="${p.lat}" lon="${p.lng}"><name>${xmlEscape(p.photographer || p.id)}</name><desc>${xmlEscape(`Planned shooting position · ${p.sport} · ${p.status}`)}</desc><type>planned-position</type></wpt>`
    );
  }
  for (const r of reports) {
    const time = Date.parse(r.sentAt) ? `<time>${xmlEscape(new Date(r.sentAt).toISOString())}</time>` : "";
    chunks.push(
      `<wpt lat="${r.lat}" lon="${r.lng}">${time}<name>${xmlEscape(r.label || `${r.acronym} ${r.spot}`)}</name><desc>${xmlEscape(reportDescription(r))}</desc><type>${xmlEscape(reportType(r))}-report</type></wpt>`
    );
  }
  for (const leg of legs) {
    chunks.push(`<trk><name>${xmlEscape(leg.name)}</name><type>${xmlEscape(leg.sport)}</type><trkseg>`);
    for (const pt of leg.points) {
      chunks.push(`<trkpt lat="${pt.lat}" lon="${pt.lng}">${typeof pt.ele === "number" && Number.isFinite(pt.ele) ? `<ele>${pt.ele}</ele>` : ""}</trkpt>`);
    }
    chunks.push(`</trkseg></trk>`);
  }
  chunks.push(`</gpx>`);
  return { xml: chunks.join("\n"), counts: { legs: legs.length, positions: positions.length, reports: reports.length, skippedInvalid } };
}

export function buildCourseKml(input: CourseExportInput): CourseExportResult {
  const { legs, positions, reports, skippedInvalid } = collect(input);
  const chunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>`,
    `<name>${xmlEscape(input.eventName)} course and positions</name>`,
    `<description>${xmlEscape(`Generated ${input.generatedAt}. One-shot reports are not continuous tracking.`)}</description>`,
    `<Style id="planned"><IconStyle><color>ffcc6633</color><scale>1.1</scale></IconStyle></Style>`,
    `<Style id="hand"><IconStyle><color>ffff8800</color><scale>1.0</scale></IconStyle></Style>`,
    `<Style id="ls"><IconStyle><color>ff00aaff</color><scale>1.0</scale></IconStyle></Style>`,
  ];
  for (const leg of legs) {
    chunks.push(
      `<Placemark><name>${xmlEscape(leg.name)}</name><description>${xmlEscape(`Course leg · ${leg.sport} · ${leg.distanceKm.toFixed(2)} km`)}</description><Style><LineStyle><color>${xmlEscape(kmlColor(leg.color || "#3b82f6"))}</color><width>4</width></LineStyle></Style><LineString><tessellate>1</tessellate><coordinates>${leg.points.map((p) => `${p.lng},${p.lat},${typeof p.ele === "number" && Number.isFinite(p.ele) ? p.ele : 0}`).join(" ")}</coordinates></LineString></Placemark>`
    );
  }
  for (const p of positions) {
    chunks.push(
      `<Placemark><name>${xmlEscape(p.photographer || p.id)}</name><description>${xmlEscape(`Planned shooting position · ${p.sport} · ${p.status}`)}</description><styleUrl>#planned</styleUrl><Point><coordinates>${p.lng},${p.lat},0</coordinates></Point></Placemark>`
    );
  }
  for (const r of reports) {
    const when = Date.parse(r.sentAt) ? `<TimeStamp><when>${xmlEscape(new Date(r.sentAt).toISOString())}</when></TimeStamp>` : "";
    chunks.push(
      `<Placemark><name>${xmlEscape(r.label || `${r.acronym} ${r.spot}`)}</name><description>${xmlEscape(reportDescription(r))}</description>${when}<styleUrl>${r.type === "ls" ? "#ls" : "#hand"}</styleUrl><Point><coordinates>${r.lng},${r.lat},0</coordinates></Point></Placemark>`
    );
  }
  chunks.push(`</Document></kml>`);
  return { xml: chunks.join("\n"), counts: { legs: legs.length, positions: positions.length, reports: reports.length, skippedInvalid } };
}

function kmlColor(hex: string): string {
  const clean = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return "ffcc6633";
  const rr = clean.slice(0, 2);
  const gg = clean.slice(2, 4);
  const bb = clean.slice(4, 6);
  return `ff${bb}${gg}${rr}`.toLowerCase();
}
