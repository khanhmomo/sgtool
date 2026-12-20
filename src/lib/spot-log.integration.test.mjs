import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Isolated public spot-log integration regression. Guarded exactly like the
    other SG suites: only a throwaway localhost sg02-path database may be used. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-spot-log`;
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
let connectDB;
let GET;
let POST;

const row = (id, spot, photographer = "", extra = {}) => ({
  id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra,
});
const position = (id, name, lat, lng) => ({
  id, photographer: name, sport: "bike", section: "", distances: [10], lat, lng,
  mapLink: "", notes: "", status: "confirmed",
});
const photographer = (id, acronym, name) => ({ id, acronym, name, phone: "", email: "", role: "Photographer", vehicle: "", notes: "" });

function ymdInTaipei(ms = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function shiftYmd(ymd, days) {
  return new Date(Date.parse(`${ymd}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
async function callPost(slug, body) {
  const res = await POST(new Request(`http://localhost/api/public/spot-log/${slug}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ slug }) });
  return { status: res.status, json: await res.json() };
}
async function callGet(slug, acronym) {
  const res = await GET(new Request(`http://localhost/api/public/spot-log/${slug}?acronym=${acronym}`), { params: Promise.resolve({ slug }) });
  return { status: res.status, json: await res.json() };
}

function basePositions() {
  return [
    position("p-lang", "Đỉnh Lang Biang", 25.0000, 121.0000),
    position("p-thien", "Đồi Thiên Phúc Đức", 25.0100, 121.0100),
    position("p-finish", "Finish Line", 25.0200, 121.0200),
    position("p-decoy", "Unassigned Nearby", 25.00001, 121.00001),
  ];
}
function basePhotographers() {
  return [photographer("p1", "AKT", "An K. Tran"), photographer("p2", "BB", "Bao Bui")];
}

suite("public spot-log automatic matching (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event } = await import("./models"));
    ({ connectDB } = await import("./db"));
    ({ GET, POST } = await import("../app/api/public/spot-log/[slug]/route"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("matches authoritative assigned positions and generates per-day individual sequence names", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    const yesterday = shiftYmd(today, -1);
    const tomorrow = shiftYmd(today, 1);
    const ev = await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX matching fixture", type: "Triathlon",
      date: yesterday, endDate: tomorrow, status: "live", shareSlug: "gpx-match-fixture",
      photographers: basePhotographers(),
      positions: basePositions(),
      tacticPublished: false,
      tacticDays: [
        { date: yesterday, published: true, rows: [row("r-y1", "Đỉnh Lang Biang", "AKT"), row("r-y2", "Đồi Thiên Phúc Đức", "AKT")] },
        { date: today, published: true, rows: [row("r-lang", "Đỉnh Lang Biang", "AKT"), row("r-thien", "Đồi Thiên Phúc Đức", "AKT"), row("r-finish", "Finish Line", "AKT,BB")] },
        { date: tomorrow, published: true, rows: [row("r-tomorrow", "Finish Line", "AKT")] },
      ],
      locationLogs: [],
    });
    assert(ev._id, "fixture not created");

    const gate = await callGet("gpx-match-fixture", "AKT");
    assert(gate.status === 200, `GET gate failed ${gate.status}: ${JSON.stringify(gate.json)}`);
    assert(gate.json.day === today, `wrong relevant day ${gate.json.day} vs ${today}`);
    assert(gate.json.assignments.length === 3, "wrong day assignments exposed");
    assert(gate.json.assignments[0].spot === "Đỉnh Lang Biang" && gate.json.assignments[0].sequence === 1, "arbitrary first position sequence wrong");
    assert(!("positions" in gate.json) && gate.json.assignments.every((a) => !("lat" in a) && !("lng" in a)), "public gate exposed planned coordinates or a full position list");

    const first = await callPost("gpx-match-fixture", {
      acronym: "AKT", type: "camera", lat: 25.00002, lng: 121.00002, accuracy: 4,
    });
    assert(first.status === 200, `automatic hand match failed ${first.status}: ${JSON.stringify(first.json)}`);
    assert(first.json.label === "AKT1 - Đỉnh Lang Biang (#1)", `wrong first label ${first.json.label}`);
    assert(first.json.matchMethod === "auto", "first submission not automatic");
    assert(first.json.distanceM <= 5, "closest assigned position not used");

    const second = await callPost("gpx-match-fixture", {
      acronym: "AKT", type: "camera", lat: 25.00002, lng: 121.00002, accuracy: 4,
    });
    assert(second.status === 200 && second.json.label === "AKT1 - Đỉnh Lang Biang (#2)", `retransmission sequence wrong ${JSON.stringify(second.json)}`);

    const ls = await callPost("gpx-match-fixture", {
      acronym: "AKT", type: "ls", lsIndex: 1, lat: 25.01001, lng: 121.01001, accuracy: 4,
    });
    assert(ls.status === 200 && ls.json.label === "AKT2LS1 - Đồi Thiên Phúc Đức (#1)", `LS label wrong ${JSON.stringify(ls.json)}`);

    const bb = await callPost("gpx-match-fixture", {
      acronym: "BB", type: "camera", lat: 25.02001, lng: 121.02001, accuracy: 4,
    });
    assert(bb.status === 200 && bb.json.label === "BB1 - Finish Line (#1)", `independent photographer sequence wrong ${JSON.stringify(bb.json)}`);

    const saved = await Event.findById(ev._id).lean();
    const logs = saved.locationLogs || [];
    assert(logs.length === 4, `expected 4 logs, got ${logs.length}`);
    const firstLog = logs.find((l) => l.label.startsWith("AKT1 -"));
    assert(firstLog.positionId === "p-lang" && firstLog.tacticRowId === "r-lang", "stable position/row identifiers missing");
    assert(firstLog.day === today && firstLog.positionSeq === 1, "day or position sequence missing");
    assert(!logs.some((l) => l.label.includes("AKT3") && l.spot === "Đỉnh Lang Biang"), "prior-day assignment order leaked into current-day naming");
    expect(true).toBe(true);
  }, 30000);

  it("allocates duplicate retry sequence numbers atomically under concurrent same-position submissions", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX concurrent sequence fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: "gpx-concurrent-sequence-fixture",
      photographers: basePhotographers(),
      positions: [position("p-one", "First Bridge", 25, 121), position("p-two", "Far Finish", 25.02, 121.02)],
      tacticPublished: false,
      tacticDays: [{ date: today, published: true, rows: [row("r-one", "First Bridge", "AKT"), row("r-two", "Far Finish", "AKT")] }],
      locationLogs: [],
    });
    const body = { acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 5, confirmRowId: "r-one" };
    const rs = await Promise.all(Array.from({ length: 8 }, () => callPost("gpx-concurrent-sequence-fixture", body)));
    assert(rs.every((r) => r.status === 200), `concurrent submissions failed: ${JSON.stringify(rs.map((r) => [r.status, r.json]))}`);
    const saved = await Event.findOne({ shareSlug: "gpx-concurrent-sequence-fixture" }).lean();
    const logs = (saved.locationLogs || []).filter((l) => l.acronym === "AKT" && l.tacticRowId === "r-one");
    expect(logs).toHaveLength(8);
    expect(logs.map((l) => l.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(logs.map((l) => l.label)).size).toBe(8);
  }, 30000);

  it("treats one client mutation id as one logical submission under concurrent interrupted retries", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX idempotent retry fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: "gpx-idempotent-retry-fixture",
      photographers: basePhotographers(),
      positions: [position("p-one", "First Bridge", 25, 121), position("p-two", "Far Finish", 25.02, 121.02)],
      tacticPublished: false,
      tacticDays: [{ date: today, published: true, rows: [row("r-one", "First Bridge", "AKT"), row("r-two", "Far Finish", "AKT")] }],
      locationLogs: [],
    });
    const body = {
      acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 5,
      confirmRowId: "r-one", clientMutationId: "gpx-retry-00000000000000000001",
    };
    const rs = await Promise.all(Array.from({ length: 8 }, () => callPost("gpx-idempotent-retry-fixture", body)));
    assert(rs.every((r) => r.status === 200), `idempotent retries failed: ${JSON.stringify(rs.map((r) => [r.status, r.json]))}`);
    let saved = await Event.findOne({ shareSlug: "gpx-idempotent-retry-fixture" }).lean();
    let logs = (saved.locationLogs || []).filter((l) => l.acronym === "AKT" && l.tacticRowId === "r-one");
    expect(logs).toHaveLength(1);
    expect(logs[0].clientMutationId).toBe(body.clientMutationId);
    expect(rs.some((r) => r.json.idempotentReplay === true)).toBe(true);

    const secondLogicalSubmission = await callPost("gpx-idempotent-retry-fixture", {
      ...body, clientMutationId: "gpx-retry-00000000000000000002",
    });
    assert(secondLogicalSubmission.status === 200, `second logical submission failed: ${JSON.stringify(secondLogicalSubmission)}`);
    saved = await Event.findOne({ shareSlug: "gpx-idempotent-retry-fixture" }).lean();
    logs = (saved.locationLogs || []).filter((l) => l.acronym === "AKT" && l.tacticRowId === "r-one");
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => l.seq).sort((a, b) => a - b)).toEqual([1, 2]);
  }, 30000);

  it("returns ambiguity without writing, then accepts an explicit candidate confirmation", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX ambiguity fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: "gpx-ambiguous-fixture",
      photographers: basePhotographers(),
      positions: [
        position("p-near-a", "Near A", 25.000000, 121.000000),
        position("p-near-b", "Near B", 25.000001, 121.000080),
      ],
      tacticDays: [{ date: today, published: true, rows: [row("r-near-a", "Near A", "AKT"), row("r-near-b", "Near B", "AKT")] }],
      locationLogs: [],
    });
    const fix = { acronym: "AKT", type: "camera", lat: 25, lng: 121.00004, accuracy: 5 };
    const ambiguous = await callPost("gpx-ambiguous-fixture", fix);
    assert(ambiguous.status === 409, `expected 409 ambiguity, got ${ambiguous.status}: ${JSON.stringify(ambiguous.json)}`);
    assert(ambiguous.json.code === "ambiguous" && ambiguous.json.candidates.length === 2, "ambiguous candidates missing");
    let saved = await Event.findOne({ shareSlug: "gpx-ambiguous-fixture" }).lean();
    assert((saved.locationLogs || []).length === 0, "ambiguous automatic attempt wrote a log");

    const confirm = await callPost("gpx-ambiguous-fixture", { ...fix, confirmRowId: "r-near-b" });
    assert(confirm.status === 200, `candidate confirmation failed ${confirm.status}: ${JSON.stringify(confirm.json)}`);
    assert(confirm.json.label === "AKT2 - Near B (#1)", `confirmed label wrong ${confirm.json.label}`);
    assert(confirm.json.matchMethod === "confirmed", "confirmation method not recorded");
    saved = await Event.findOne({ shareSlug: "gpx-ambiguous-fixture" }).lean();
    assert((saved.locationLogs || []).length === 1, "confirmation did not write exactly one log");
    expect(true).toBe(true);
  }, 30000);

  it("rejects insufficient accuracy and missing planned coordinates without false automatic claims", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX uncertainty fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: "gpx-uncertain-fixture",
      photographers: basePhotographers(),
      positions: [
        position("p-valid", "Valid", 25, 121),
        position("p-missing", "Missing Coordinates", null, null),
      ],
      tacticDays: [{ date: today, published: true, rows: [row("r-valid", "Valid", "AKT"), row("r-missing", "Missing Coordinates", "AKT")] }],
      locationLogs: [],
    });
    const poor = await callPost("gpx-uncertain-fixture", { acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 80 });
    assert(poor.status === 422 && poor.json.code === "insufficient-accuracy", `poor accuracy not rejected: ${JSON.stringify(poor)}`);
    const missing = await callPost("gpx-uncertain-fixture", { acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 4 });
    assert(missing.status === 422 && missing.json.code === "missing-coordinates", `missing coordinates not explicit: ${JSON.stringify(missing)}`);
    let saved = await Event.findOne({ shareSlug: "gpx-uncertain-fixture" }).lean();
    assert((saved.locationLogs || []).length === 0, "uncertain automatic attempts wrote logs");

    const manual = await callPost("gpx-uncertain-fixture", {
      acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 4,
      manualRowId: "r-valid", manualConfirm: true,
    });
    assert(manual.status === 200 && manual.json.matchMethod === "manual", `manual fallback failed: ${JSON.stringify(manual)}`);
    assert(manual.json.label === "AKT1 - Valid (#1)", `manual sequence label wrong ${manual.json.label}`);
    saved = await Event.findOne({ shareSlug: "gpx-uncertain-fixture" }).lean();
    assert((saved.locationLogs || []).length === 1, "manual fallback did not write exactly one log");
    expect(true).toBe(true);
  }, 30000);

  it("enforces assignment, publication, LS slot and event-type validation", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const today = ymdInTaipei();
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX validation fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: "gpx-validation-fixture",
      photographers: basePhotographers(),
      positions: basePositions(),
      tacticDays: [{ date: today, published: false, rows: [row("r-draft", "Finish Line", "AKT")] }],
      locationLogs: [],
    });
    const unpublished = await callPost("gpx-validation-fixture", { acronym: "AKT", type: "camera", lat: 25.02, lng: 121.02, accuracy: 4 });
    assert(unpublished.status === 400 && unpublished.json.code === "no-assignments", `unpublished tactic accepted: ${JSON.stringify(unpublished)}`);
    const outsider = await callPost("gpx-validation-fixture", { acronym: "ZZ", type: "camera", lat: 25, lng: 121, accuracy: 4 });
    assert(outsider.status === 404, "unknown acronym accepted");
    const badLs = await callPost("gpx-validation-fixture", { acronym: "AKT", type: "ls", lsIndex: 3, lat: 25, lng: 121, accuracy: 4 });
    assert(badLs.status === 400, "unsupported LS slot accepted");

    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "GPX HYROX fixture", type: "HYROX",
      date: today, endDate: today, status: "live", shareSlug: "gpx-hyrox-fixture",
      photographers: basePhotographers(), positions: basePositions(), tacticDays: [], locationLogs: [],
    });
    const hyrox = await callPost("gpx-hyrox-fixture", { acronym: "AKT", type: "camera", lat: 25, lng: 121, accuracy: 4 });
    assert(hyrox.status === 400, "indoor/HYROX event accepted outdoor GPX submission");
    expect(true).toBe(true);
  }, 30000);
});
