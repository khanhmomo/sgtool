import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";

/** SG-12 isolated MongoDB integration regression. The harness is deliberately
    guarded exactly like the prior SG integration suites: it drops only a
    throwaway localhost database whose path names the sg02 test family. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-course-export`;
    return u.toString();
  } catch {
    return baseUri;
  }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch { isolated = false; }
const suite = isolated ? describe : describe.skip;

let mongoose;
let Event;
let User;
let connectDB;
let loadCourseExport;
let loadOperationsSnapshot;
let serializePublicEvent;

const row = (id, spot, photographer = "", extra = {}) => ({
  id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra,
});
const position = (id, name, lat, lng) => ({
  id, photographer: name, sport: "bike", section: "", distances: [10], lat, lng,
  mapLink: "", notes: "", status: "confirmed",
});
const log = (id, spot, acronym, sentAt, over = {}) => ({
  id, spot, acronym, photographerName: `Name ${acronym}`, type: "camera", lsIndex: null,
  seq: 1, label: `${acronym}1 - ${spot} (#1)`, lat: 25.033, lng: 121.565,
  accuracy: 12, sentAt: new Date(sentAt), ...over,
});

suite("SG-12 course/position operations review and export (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, User } = await import("./models"));
    ({ connectDB } = await import("./db"));
    ({ loadCourseExport } = await import("./course-export-db"));
    ({ loadOperationsSnapshot } = await import("./operations-db"));
    ({ serializePublicEvent } = await import("./serialize"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("reuses Operations authorization and projects day-aware latest hand/LS evidence", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Course Owner", acronym: "COW", email: "course-own@example.com", passwordHash: "x" });
    const coDoc = await User.create({ name: "Course Co", acronym: "CCO", email: "course-co@example.com", passwordHash: "x" });
    const adminDoc = await User.create({ name: "Course Admin", acronym: "CAD", email: "course-admin@example.com", passwordHash: "x", role: "admin" });
    const outDoc = await User.create({ name: "Course Outsider", acronym: "OUT", email: "course-out@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "COW", role: "team_leader" };
    const coleader = { id: String(coDoc._id), acronym: "CCO", role: "team_leader" };
    const admin = { id: String(adminDoc._id), acronym: "CAD", role: "admin" };
    const outsider = { id: String(outDoc._id), acronym: "OUT", role: "team_leader" };

    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "COW",
      teamLeaders: [coDoc._id],
      name: "SG12 Course Fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-21",
      status: "live",
      photographers: [
        { id: "p-aa", acronym: "AA", name: "A Photographer", phone: "", email: "", role: "Photographer", vehicle: "", notes: "" },
        { id: "p-bb", acronym: "BB", name: "B Photographer", phone: "", email: "", role: "Photographer", vehicle: "", notes: "" },
      ],
      positions: [
        position("pos-swim", "Swim Bridge", 25.033, 121.565),
        position("pos-run", "Run Corner", 25.04, 121.57),
        position("pos-missing", "Missing Coordinates", null, null),
      ],
      course: {
        fileName: "fixture.gpx",
        updatedAt: "2026-06-01T00:00:00Z",
        legs: [{ name: "Bike", sport: "bike", color: "#0000ff", distanceKm: 1, points: [
          { lat: 25.03, lng: 121.56, d: 0, ele: 10 }, { lat: 25.04, lng: 121.57, d: 1, ele: 20 },
        ] }],
      },
      tacticDays: [
        { date: "2026-06-20", rows: [row("r-swim", "Swim Bridge", "AA"), row("r-missing", "Missing Coordinates", "BB")] },
        { date: "2026-06-21", rows: [row("r-run", "Run Corner", "AA")] },
      ],
      locationLogs: [
        log("g-old", "Swim Bridge", "AA", "2026-06-20T01:10:00Z", { accuracy: 30, lat: 25.0335 }),
        log("g-new", "Swim Bridge", "AA", "2026-06-20T01:20:00Z", { seq: 2, label: "AA1 - Swim Bridge (#2)", accuracy: 0, lat: 25.0331 }),
        log("g-ls", "Swim Bridge", "AA", "2026-06-20T01:25:00Z", { type: "ls", lsIndex: 1, seq: 1, label: "AA1LS1 - Swim Bridge (#1)", accuracy: null, lat: 25.0332 }),
        log("g-invalid", "Swim Bridge", "AA", "2026-06-20T01:30:00Z", { type: "ls", lsIndex: 2, seq: 1, label: "AA1LS2 - Swim Bridge (#1)", lat: NaN }),
        log("g-day2", "Run Corner", "AA", "2026-06-21T01:20:00Z", { spot: "Run Corner", label: "AA1 - Run Corner (#1)", lat: 25.0401, lng: 121.5701 }),
      ],
    });
    const id = String(ev._id);

    for (const [label, user] of [["owner", owner], ["co-leader", coleader], ["admin", admin]]) {
      const exported = await loadCourseExport(id, user, { format: "gpx", includeCourse: true, includePositions: true, includeReports: false, day: "2026-06-20" });
      assert(exported.ok, `${label} could not export without reports: ${exported.error}`);
    }
    const denied = await loadCourseExport(id, outsider, { format: "gpx", includeCourse: true, includePositions: true, includeReports: true, day: "2026-06-20" });
    assert(!denied.ok && denied.status === 404, "outsider could export private course data");

    const snap1 = await loadOperationsSnapshot(id, owner, "2026-06-20");
    const swim = snap1.positions.find((p) => p.rowId === "r-swim");
    assert(swim.handReports.length === 1 && swim.handReports[0].id === "g-new", "latest hand-camera report did not win by server timestamp");
    assert(swim.handReports[0].accuracy === 0, "confirmed zero accuracy was not preserved as zero");
    assert(swim.handReports[0].distanceToPlannedM > 0, "nonzero straight-line distance missing");
    assert(swim.lsReports.length === 2, "LS1 and LS2 reports were not distinguished");
    assert(swim.lsReports.find((r) => r.lsIndex === 1).accuracy === null, "unknown accuracy was not distinguished from zero");
    assert(swim.lsReports.find((r) => r.lsIndex === 2).distanceToPlannedM === null, "invalid submitted coordinates produced a distance");
    assert(swim.handReports[0].sentAtEventLabel.includes("event local"), "event-local timestamp label missing");
    const snap2 = await loadOperationsSnapshot(id, owner, "2026-06-21");
    assert(snap2.positions.length === 1 && snap2.positions[0].rowId === "r-run", "day switching did not isolate day-two rows");
    assert(snap2.positions[0].handReports[0].id === "g-day2", "day-two report missing");
    assert(!snap2.positions.some((p) => p.rowId === "r-swim"), "day-one row leaked into day two");

    const withoutReports = await loadCourseExport(id, owner, { format: "gpx", includeCourse: true, includePositions: true, includeReports: false, day: "2026-06-20" });
    assert(withoutReports.ok, "planned/course GPX export failed");
    assert(!withoutReports.result.xml.includes("hand-camera-report") && !withoutReports.result.xml.includes("ls1-report"), "private reports included by default");
    assert(withoutReports.result.xml.includes("planned-position"), "planned position missing from GPX");
    assert(!withoutReports.result.xml.includes("Missing Coordinates"), "position without coordinates was exported as a point");

    const withReports = await loadCourseExport(id, owner, { format: "gpx", includeCourse: true, includePositions: true, includeReports: true, day: "2026-06-20" });
    assert(withReports.ok, `private-report GPX export failed: ${withReports.error}`);
    const gpx = new XMLParser({ ignoreAttributes: false }).parse(withReports.result.xml);
    assert(gpx.gpx.trk.name === "Bike", "GPX course leg invalid");
    assert(withReports.result.xml.includes("AA1 - Swim Bridge (#2)"), "latest hand report missing from export");
    assert(!withReports.result.xml.includes("AA1 - Swim Bridge (#1)"), "superseded hand report included in export");
    assert(withReports.result.xml.includes("AA1LS1 - Swim Bridge"), "LS report missing from export");
    assert(!withReports.result.xml.includes("AA1 - Run Corner"), "wrong-day report included in export");
    assert(withReports.result.counts.reports === 2, `expected latest hand + valid LS1 only, got ${JSON.stringify(withReports.result.counts)}`);
    assert(withReports.result.counts.skippedInvalid >= 2, "invalid report/position coordinates were not counted as skipped");

    const kml = await loadCourseExport(id, owner, { format: "kml", includeCourse: true, includePositions: true, includeReports: true, day: "2026-06-20" });
    assert(kml.ok, "KML export failed");
    const parsedKml = new XMLParser({ ignoreAttributes: false }).parse(kml.result.xml);
    assert(parsedKml.kml.Document.name.includes("SG12"), "KML document invalid");
    assert(kml.result.xml.includes("AA1LS1"), "KML missing LS report");

    const selectedOnly = await loadCourseExport(id, owner, { format: "gpx", includeCourse: false, includePositions: true, includeReports: false, positionIds: ["pos-swim"], day: "2026-06-20" });
    assert(selectedOnly.ok, "selected planned-position export failed");
    assert(selectedOnly.result.xml.includes("Swim Bridge"), "selected position missing from selected export");
    assert(!selectedOnly.result.xml.includes("Run Corner"), "unselected position leaked into selected export");
    assert(selectedOnly.result.counts.positions === 1, "selected export did not contain exactly one position");

    const foreign = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "COW",
      name: "Foreign position fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-20",
      positions: [position("foreign-pos", "Foreign", 25, 121)],
    });
    const selectedForeign = await loadCourseExport(id, owner, { format: "gpx", includeCourse: false, includePositions: true, includeReports: false, positionIds: ["foreign-pos"] });
    assert(!selectedForeign.ok && selectedForeign.status === 400, "foreign event position id accepted for export");
    assert(foreign._id, "foreign fixture missing");

    const publicEvent = serializePublicEvent(await Event.findById(id));
    assert(Array.isArray(publicEvent.locationLogs) && publicEvent.locationLogs.length === 0, "public DTO exposed private one-shot location entries");
    const publicJson = JSON.stringify(publicEvent);
    for (const token of ["AA1LS1", "25.0332"]) {
      assert(!publicJson.includes(token), `public DTO leaked private one-shot location data token ${token}`);
    }

    expect(true).toBe(true);
  }, 30000);
});
