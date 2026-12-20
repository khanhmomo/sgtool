import { authorizedOperationsEvent, type OperationsUser } from "./operations-db";
import { buildOperationsSnapshot, operationsEventDays, type OperationsEventInput, type OperationsReport } from "./operations";
import { isIndoorLifecycleEvent } from "./lifecycle";
import { buildCourseGpx, buildCourseKml, type CourseExportResult } from "./course-export";
import type { Course } from "@/types";

export interface CourseExportOptions {
  format: "gpx" | "kml";
  includeCourse: boolean;
  includePositions: boolean;
  includeReports: boolean;
  day?: string;
  positionIds?: string[];
}

function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function safeFilePart(name: string): string {
  return (name || "event").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "event";
}

function uniqueReports(reports: OperationsReport[]): OperationsReport[] {
  const byId = new Map<string, OperationsReport>();
  for (const report of reports) if (report.id && !byId.has(report.id)) byId.set(report.id, report);
  return [...byId.values()].sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.acronym.localeCompare(b.acronym));
}

export async function loadCourseExport(
  eventId: string,
  user: OperationsUser,
  options: CourseExportOptions
): Promise<
  | { ok: true; result: CourseExportResult; filename: string; contentType: string }
  | { ok: false; status: number; error: string }
> {
  if (!["gpx", "kml"].includes(options.format)) return { ok: false, status: 400, error: "Unsupported export format" };
  if (!options.includeCourse && !options.includePositions && !options.includeReports) {
    return { ok: false, status: 400, error: "Select at least one export layer" };
  }
  if ((options.positionIds || []).length > 200) return { ok: false, status: 400, error: "Too many selected positions" };

  const event = await authorizedOperationsEvent(eventId, user);
  if (!event) return { ok: false, status: 404, error: "Event not found" };
  const shape = plain(event) as OperationsEventInput & { name?: string };
  if (isIndoorLifecycleEvent(shape.type)) return { ok: false, status: 404, error: "Event not found" };

  const days = operationsEventDays(shape);
  const day = options.day || days[0] || "";
  if (options.includeReports && (!day || !days.includes(day))) {
    return { ok: false, status: 400, error: "A valid event day is required for submission export" };
  }

  let positions = shape.positions || [];
  if (options.positionIds?.length) {
    const wanted = new Set(options.positionIds);
    positions = positions.filter((p) => wanted.has(p.id));
    if (positions.length !== wanted.size) return { ok: false, status: 400, error: "Selected position does not belong to this event" };
  }

  let reports: OperationsReport[] = [];
  if (options.includeReports) {
    const snapshot = buildOperationsSnapshot(shape, [], [], day, new Date());
    reports = uniqueReports(snapshot.positions.flatMap((p) => [...p.handReports, ...p.lsReports]));
  }

  const generatedAt = new Date().toISOString();
  const input = {
    eventName: shape.name || "Event",
    generatedAt,
    course: shape.course as unknown as Course | null,
    positions,
    reports,
    includeCourse: options.includeCourse,
    includePositions: options.includePositions,
    includeReports: options.includeReports,
  };
  const result = options.format === "gpx" ? buildCourseGpx(input) : buildCourseKml(input);
  if (!result.counts.legs && !result.counts.positions && !result.counts.reports) {
    return { ok: false, status: 400, error: "No valid coordinates or course geometry are available for the selected export" };
  }
  return {
    ok: true,
    result,
    filename: `${safeFilePart(shape.name || "event")}-${day || "course"}.${options.format}`,
    contentType: options.format === "gpx" ? "application/gpx+xml; charset=utf-8" : "application/vnd.google-earth.kml+xml; charset=utf-8",
  };
}
