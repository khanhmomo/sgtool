import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import { buildCourseGpx, buildCourseKml, xmlEscape } from "./course-export";
import type { OperationsReport } from "./operations";
import type { Course, Position } from "@/types";

const course: Course = {
  fileName: "course.gpx",
  updatedAt: "2026-06-01T00:00:00Z",
  legs: [{
    name: "Bike <East>",
    sport: "bike",
    color: "#ff0000",
    distanceKm: 2,
    points: [
      { lat: 25, lng: 121, d: 0, ele: 10 },
      { lat: 25.01, lng: 121.01, d: 2, ele: 20 },
    ],
  }],
};

const positions: Position[] = [{
  id: "pos-1",
  photographer: "Bridge & Corner",
  sport: "bike",
  section: "",
  distances: [10],
  lat: 25.002,
  lng: 121.002,
  mapLink: "",
  notes: "",
  status: "confirmed",
}, {
  id: "bad-position",
  photographer: "No coordinates",
  sport: "other",
  section: "",
  distances: [],
  lat: null,
  lng: null,
  mapLink: "",
  notes: "",
  status: "draft",
}];

function report(id: string, over: Partial<OperationsReport> = {}): OperationsReport {
  return {
    id,
    spot: "Bridge & Corner",
    acronym: "AA",
    photographerName: "A Photographer",
    type: "camera",
    lsIndex: null,
    seq: 2,
    label: "AA1 - Bridge & Corner (#2)",
    accuracy: 0,
    lat: 25.002,
    lng: 121.002,
    distanceToPlannedM: 0,
    sentAt: "2026-06-20T01:15:00Z",
    assignmentDay: "2026-06-20",
    assignmentDaySource: "timestamp",
    sentAtEventTime: "09:15",
    sentAtEventLabel: "09:15 event local",
    ageMinutes: 5,
    freshness: "fresh",
    matchesAssignment: true,
    ...over,
  };
}

function input(includeReports = true) {
  return {
    eventName: "Test <Event>",
    generatedAt: "2026-06-20T02:00:00Z",
    course,
    positions,
    reports: [
      report("r-zero"),
      report("r-unknown", { accuracy: null, type: "ls", lsIndex: 1, distanceToPlannedM: null, lat: 25.003 }),
      report("r-invalid", { lat: NaN }),
    ],
    includeCourse: true,
    includePositions: true,
    includeReports,
  };
}

describe("course GPX/KML export", () => {
  it("escapes XML text and attribute-adjacent content", () => {
    expect(xmlEscape(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });

  it("builds valid GPX with course legs, planned positions and typed one-shot reports", () => {
    const result = buildCourseGpx(input());
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(result.xml);
    expect(parsed.gpx.metadata.name).toContain("Test");
    expect(parsed.gpx.trk.name).toBe("Bike <East>");
    const waypoints = Array.isArray(parsed.gpx.wpt) ? parsed.gpx.wpt : [parsed.gpx.wpt];
    expect(waypoints.some((w: Record<string, string>) => w.type === "planned-position")).toBe(true);
    expect(waypoints.some((w: Record<string, string>) => w.type === "hand-camera-report")).toBe(true);
    expect(waypoints.some((w: Record<string, string>) => w.type === "ls1-report")).toBe(true);
    expect(result.counts).toMatchObject({ legs: 1, positions: 1, reports: 2, skippedInvalid: 2 });
    expect(result.xml).toContain("accuracy ±0m");
    expect(result.xml).toContain("accuracy unknown");
    expect(result.xml).toContain("straight-line offset 0m");
    expect(result.xml).toContain("straight-line offset unavailable");
    expect(result.xml).toContain("Not continuous tracking or verified attendance");
    // GPX 1.1 waypoint order requires time before name/desc/type; consumers can
    // be strict even though generic XML parsers accept either order.
    expect(result.xml.indexOf("<time>")).toBeLessThan(result.xml.indexOf("<name>AA1"));
  });

  it("omits private reports unless explicitly included", () => {
    const result = buildCourseGpx(input(false));
    expect(result.xml).not.toContain("hand-camera-report");
    expect(result.counts.reports).toBe(0);
  });

  it("builds valid KML with line strings, points and timestamps", () => {
    const result = buildCourseKml(input());
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(result.xml);
    expect(parsed.kml.Document.name).toContain("Test");
    const placemarks = Array.isArray(parsed.kml.Document.Placemark) ? parsed.kml.Document.Placemark : [parsed.kml.Document.Placemark];
    expect(placemarks.some((p: Record<string, unknown>) => p.LineString)).toBe(true);
    expect(placemarks.filter((p: Record<string, unknown>) => p.Point)).toHaveLength(3);
    expect(result.xml).toContain("<TimeStamp>");
    expect(result.counts.reports).toBe(2);
  });
});
