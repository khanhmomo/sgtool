import { afterAll, beforeAll, describe, it } from "vitest";
import { promises as fs } from "fs";
import path from "path";

/** SG-09 isolated MongoDB integration regression — same guarded throwaway
    localhost harness as SG-02..SG-05: the suite drops its target database and
    refuses non-local/non-sg02 connection strings. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-duplicate-event`;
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
let FileDoc;
let duplicateEventInDb;
let connectDB;

const ALL = { info: true, briefing: true, roster: true, equipment: true, tactic: true, schedule: true, course: true, checklist: true };
const mid = (tag) => `dup-${tag}-${Math.random().toString(36).slice(2)}-12345678`;

function sourceFixture(ownerId, over = {}) {
  return {
    ownerId,
    ownerAcronym: "OWN",
    teamLeaders: [],
    name: "Cozumel 2026",
    type: "Triathlon",
    date: "2026-11-20",
    endDate: "2026-11-22",
    location: "Cozumel",
    country: "Mexico",
    organizer: "Org",
    status: "completed",
    shareSlug: `srcslug-${Math.random().toString(36).slice(2)}`,
    venue: { name: "Venue", notes: "Gate A" },
    hotels: [{ name: "H", checkIn: "Nov 19, 14:00" }],
    briefing: "# Briefing text",
    transport: [{ id: "t1", date: "2026-11-21", time: "05:30" }],
    schedule: [{ id: "s1", day: "2026-11-21", time: "06:00", title: "X" }],
    contacts: [{ id: "c1", role: "Event Manager", name: "Ana" }],
    photographers: [
      { id: "p1", acronym: "AA", name: "Alex", lenses: "70-200 f2.8", flashes: "yes" },
      { id: "p2", acronym: "BB", name: "Ben" },
    ],
    positions: [{ id: "pos1", photographer: "AA", lat: 20.4, lng: -86.9, images: [] }],
    preSpots: [],
    tactic: [],
    tacticPublished: true,
    tacticManaged: true,
    tacticDays: [
      { date: "2026-11-20", rows: [{ id: "r1", spot: "Swim", photographer: "AA" }], published: true, _sid: "x", _v: 3 },
      { date: "2026-11-21", rows: [], published: true },
      { date: "2026-11-22", rows: [{ id: "r3", spot: "Finish" }] },
    ],
    hyrox: [],
    course: { legs: [{ name: "Bike", sport: "bike", points: [{ lat: 1, lng: 2, d: 0 }], distanceKm: 180 }], fileName: "bike.gpx", updatedAt: "x" },
    documents: [],
    checklist: [{ id: "g1", title: "Prep", items: [{ id: "i1", text: "X", done: true }] }],
    cameraCheck: { "2026-11-20": { p1: { checked: true } } },
    locationLogs: [{ id: "l1", acronym: "AA" }],
    notes: "private",
    ...over,
  };
}

suite("SG-09 event duplication (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, User, FileDoc } = await import("./models"));
    ({ duplicateEventInDb } = await import("./duplicate-event-db"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
    await Event.createIndexes();
    await FileDoc.createIndexes();
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("duplicates all sections with shifted dates and never copies live state or permissions", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Dup Owner", acronym: "DOW", email: "dup-own@example.com", passwordHash: "x" });
    const coDoc = await User.create({ name: "Dup Co", acronym: "DCO", email: "dup-co@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };

    const src = await Event.create(sourceFixture(ownerDoc._id, { teamLeaders: [coDoc._id] }));
    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "Cozumel 2027", date: "2027-11-19", endDate: "2027-11-21", sections: ALL, mutationId: mid("full"),
    });
    assert(out.ok, `duplication failed: ${out.error}`);
    const copy = await Event.findById(out.eventId).lean();
    assert(copy, "copy missing");
    assert(copy.name === "Cozumel 2027", "name");
    assert(copy.date === "2027-11-19" && copy.endDate === "2027-11-21", "dates");
    assert(copy.status === "planning", `status ${copy.status} must start planning`);
    assert(copy.shareSlug && copy.shareSlug !== src.shareSlug, "share slug must be fresh");
    assert(String(copy.ownerId) === owner.id, "owner");
    assert((copy.teamLeaders || []).length === 0, "co-leaders must not carry over");
    assert(copy.tacticPublished === false, "tacticPublished must be false");
    assert(copy.tacticDays.length === 3, "3 tactic days");
    assert(!copy.tacticDays.some((d) => d.published), "day publication stripped");
    assert(!copy.tacticDays.some((d) => d._sid || d._v), "concurrency metadata stripped");
    const off = 364; // 2026-11-20 → 2027-11-19
    void off;
    assert(copy.tacticDays[0].date === "2027-11-19", `day1 shifted: ${copy.tacticDays[0].date}`);
    assert(copy.tacticDays[2].date === "2027-11-21", `day3 shifted: ${copy.tacticDays[2].date}`);
    assert(copy.schedule[0].day === "2027-11-20", `schedule shifted: ${copy.schedule[0].day}`);
    assert(copy.schedule[0].time === "06:00", "literal time preserved");
    assert(copy.transport[0].date === "2027-11-20", "transport shifted");
    assert(!copy.cameraCheck || Object.keys(copy.cameraCheck).length === 0, `cameraCheck must be empty, got ${JSON.stringify(copy.cameraCheck)}`);
    assert((copy.locationLogs || []).length === 0, "locationLogs empty");
    assert(copy.checklist[0].items[0].done === false, "checklist completion reset");
    assert(copy.photographers.length === 2, "roster");
    assert(copy.photographers[0].lenses === "70-200 f2.8", "equipment kept");
    assert(copy.positions.length === 1 && copy.course.legs.length === 1, "course+positions");
    assert(copy.briefing.includes("Briefing"), "briefing");

    // source unchanged
    const srcAfter = await Event.findById(src._id).lean();
    assert(srcAfter.tacticDays.length === 3 && srcAfter.tacticDays[0].published === true, "source publication intact");
    assert(srcAfter.tacticPublished === true, "source tacticPublished intact");
    assert((srcAfter.teamLeaders || []).length === 1, "source co-leaders intact");
    assert(srcAfter.shareSlug === src.shareSlug, "source slug intact");
  });

  it("is idempotent across retries and same-mutation races — exactly one event created", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };
    const src = await Event.findOne({ name: "Cozumel 2026" });
    const mutationId = mid("retry");
    const input = { name: "Retry Copy", date: "2027-11-19", endDate: "", sections: ALL, mutationId };

    const first = await duplicateEventInDb(String(src._id), owner, input);
    assert(first.ok && !first.retried, "first creation");
    const second = await duplicateEventInDb(String(src._id), owner, input);
    assert(second.ok && second.retried, "retry recognized");
    assert(second.eventId === first.eventId, "same event returned");

    // same-mutation race — losers must not create duplicates
    const raceId = mid("race");
    const raceInput = { name: "Race Copy", date: "2027-11-19", endDate: "", sections: ALL, mutationId: raceId };
    const results = await Promise.allSettled([
      duplicateEventInDb(String(src._id), owner, raceInput),
      duplicateEventInDb(String(src._id), owner, raceInput),
      duplicateEventInDb(String(src._id), owner, raceInput),
    ]);
    const oks = results.filter((r) => r.status === "fulfilled" && r.value.ok).map((r) => r.value);
    assert(oks.length >= 1, "at least one success");
    const ids = new Set(oks.map((o) => o.eventId));
    assert(ids.size === 1, `race produced ${ids.size} distinct events`);
    const count = await Event.countDocuments({ duplicateMutationId: raceId });
    assert(count === 1, `race left ${count} events`);
    const retryCount = await Event.countDocuments({ name: "Retry Copy" });
    assert(retryCount === 1, "retry created a second copy");
  });

  it("enforces authorization: outsiders cannot duplicate, co-leaders duplicate as their own event", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const src = await Event.findOne({ name: "Cozumel 2026" });
    const coDoc = await User.findOne({ acronym: "DCO" });
    const outDoc = await User.create({ name: "Dup Out", acronym: "DOUT", email: "dup-out@example.com", passwordHash: "x" });
    const outsider = { id: String(outDoc._id), acronym: "DOUT", role: "team_leader" };
    const coleader = { id: String(coDoc._id), acronym: "DCO", role: "team_leader" };

    const denied = await duplicateEventInDb(String(src._id), outsider, {
      name: "Steal", date: "2027-11-19", endDate: "", sections: ALL, mutationId: mid("denied"),
    });
    assert(!denied.ok && denied.status === 404, "outsider must not find the event");
    assert(!(await Event.findOne({ name: "Steal" })), "no event created by outsider");

    const byCo = await duplicateEventInDb(String(src._id), coleader, {
      name: "Co Copy", date: "2027-11-19", endDate: "", sections: ALL, mutationId: mid("co"),
    });
    assert(byCo.ok, "co-leader may duplicate");
    const coCopy = await Event.findById(byCo.eventId).lean();
    assert(String(coCopy.ownerId) === String(coDoc._id), "co-leader becomes owner of the copy");
    assert((coCopy.teamLeaders || []).length === 0, "no inherited permissions");
  });

  it("drops overflow days explicitly for shorter target ranges", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };
    const src = await Event.findOne({ name: "Cozumel 2026" });
    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "Short Copy", date: "2027-11-19", endDate: "2027-11-19", sections: ALL, mutationId: mid("short"),
    });
    assert(out.ok, "short duplication");
    const copy = await Event.findById(out.eventId).lean();
    assert(copy.tacticDays.length === 1, `expected 1 day, got ${copy.tacticDays.length}`);
    assert(out.summary.dropped.length === 2, `expected 2 dropped, got ${out.summary.dropped.length}`);
  });

  it("clones referenced file objects so deletion never crosses events", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };

    // write a real object into local uploads storage
    const dir = path.join(process.cwd(), "public", "uploads");
    await fs.mkdir(dir, { recursive: true });
    const srcObj = `testdup-${Date.now()}-scout.jpg`;
    await fs.writeFile(path.join(dir, srcObj), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const src = await Event.create(sourceFixture(ownerDoc._id, {
      name: "File Event 2026",
      positions: [{ id: "pos1", photographer: "AA", lat: 1, lng: 2, images: [`/uploads/${srcObj}`] }],
    }));
    await FileDoc.create({
      eventId: src._id, ownerId: ownerDoc._id, url: `/uploads/${srcObj}`,
      filename: "scout.jpg", mime: "image/jpeg", size: 4, category: "scouting", hidden: true,
    });

    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "File Copy", date: "2027-11-19", endDate: "", sections: ALL, mutationId: mid("files"),
    });
    assert(out.ok, "file duplication");
    assert(out.summary.clonedFiles === 1, `expected 1 cloned file, got ${out.summary.clonedFiles}`);
    const copy = await Event.findById(out.eventId).lean();
    const newUrl = copy.positions[0].images[0];
    assert(newUrl && newUrl !== `/uploads/${srcObj}`, "reference rewritten to a new object");
    assert(newUrl.startsWith("/uploads/"), "local clone");

    const newFile = await FileDoc.findOne({ eventId: copy._id }).lean();
    assert(newFile && newFile.url === newUrl, "new FileDoc owned by the copy");
    assert(newFile.hidden === true, "hidden flag carried");
    assert(String(newFile.ownerId) === owner.id, "file owner");

    // the cloned object physically exists and deleting the SOURCE object does not affect it
    const clonePath = path.join(process.cwd(), "public", newUrl);
    assert((await fs.stat(clonePath).catch(() => null)), "clone object on disk");
    await fs.unlink(path.join(dir, srcObj));
    assert((await fs.stat(clonePath).catch(() => null)), "clone survives source deletion");
    await fs.unlink(clonePath).catch(() => {});
  });

  it("strips references whose objects cannot be copied instead of sharing them", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };
    const src = await Event.create(sourceFixture(ownerDoc._id, {
      name: "Broken File Event",
      positions: [{ id: "pos1", photographer: "AA", lat: 1, lng: 2, images: ["/uploads/definitely-missing-xyz.jpg"] }],
    }));
    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "Broken Copy", date: "2027-11-19", endDate: "", sections: ALL, mutationId: mid("broken"),
    });
    assert(out.ok, "broken-file duplication");
    const copy = await Event.findById(out.eventId).lean();
    const imgs = copy.positions[0].images || [];
    assert(!imgs.some((u) => u.includes("definitely-missing")), "dangling reference stripped, not shared");
    assert(out.summary.droppedFileRefs === 1, "drop reported");
  });

  it("copies nothing but structure when no sections are selected", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };
    const src = await Event.findOne({ name: "Cozumel 2026" });
    const NONE = { info: false, briefing: false, roster: false, equipment: false, tactic: false, schedule: false, course: false, checklist: false };
    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "Empty Copy", date: "2027-11-19", endDate: "", sections: NONE, mutationId: mid("none"),
    });
    assert(out.ok, "empty duplication");
    const copy = await Event.findById(out.eventId).lean();
    assert(copy.photographers.length === 0 && copy.tacticDays.length === 0, "no content");
    assert(copy.type === "Triathlon", "type always carried");
    assert(copy.briefing === "", "no briefing");
  });

  it("handles HYROX multi-day events with day shifting and publication stripping", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.findOne({ acronym: "DOW" });
    const owner = { id: String(ownerDoc._id), acronym: "DOW", role: "team_leader" };
    const src = await Event.create(sourceFixture(ownerDoc._id, {
      name: "HYROX Source", type: "HYROX", tacticDays: [],
      hyrox: [
        { date: "2026-11-20", callTime: "07:00", published: true, tactic: { shifts: [[{ station: "SkiErg", photographers: ["AA"], ls: [], breaks: [], cover: [] }]], switchGroups: [], breaks: [] }, _sid: "q" },
        { date: "2026-11-21", callTime: "07:30", tactic: { shifts: [[]], switchGroups: [], breaks: [] } },
      ],
    }));
    const out = await duplicateEventInDb(String(src._id), owner, {
      name: "HYROX Copy", date: "2027-11-19", endDate: "2027-11-21", sections: ALL, mutationId: mid("hyrox"),
    });
    assert(out.ok, "hyrox duplication");
    const copy = await Event.findById(out.eventId).lean();
    assert(copy.hyrox.length === 2, "2 hyrox days");
    assert(copy.hyrox[0].date === "2027-11-19", `hyrox day shifted: ${copy.hyrox[0].date}`);
    assert(copy.hyrox[1].date === "2027-11-20", `hyrox day2 shifted: ${copy.hyrox[1].date}`);
    assert(!copy.hyrox[0].published, "publication stripped");
    assert(!copy.hyrox[0]._sid, "concurrency stripped");
    assert(copy.hyrox[0].tactic.shifts[0][0].photographers[0] === "AA", "station assignments copied");
    assert(copy.hyrox[0].callTime === "07:00", "literal call time preserved");
  });
});
