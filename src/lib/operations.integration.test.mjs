import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** SG-05 isolated MongoDB integration regression. Uses the same deliberately
    guarded throwaway localhost harness as SG-02..SG-04; this suite drops the
    target database and refuses non-local/non-sg02 connection strings. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-operations`;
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
let OperationalNote;
let OperationalNoteCounter;
let CameraCheckSubmission;
let serializePublicEvent;
let validateOperationsNoteInput;
let loadOperationsSnapshot;
let createOperationalNote;
let resolveOperationalIssue;
let connectDB;

const row = (id, spot, photographer = "", extra = {}) => ({
  id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra,
});

function cleanNoteInput(over = {}) {
  const result = validateOperationsNoteInput({
    day: "2026-06-20",
    kind: "note",
    text: "Operational note",
    targetType: "none",
    targetId: "",
    targetLabel: "",
    mutationId: `mut-${Math.random().toString(36).slice(2)}-12345678`,
    ...over,
  });
  if (!result.ok) throw new Error(`fixture note invalid: ${result.error}`);
  return result.value;
}

suite("SG-05 operations persistence, permissions and collaboration (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, User, OperationalNote, OperationalNoteCounter, CameraCheckSubmission } = await import("./models"));
    ({ serializePublicEvent } = await import("./serialize"));
    ({ validateOperationsNoteInput } = await import("./operations"));
    ({ loadOperationsSnapshot, createOperationalNote, resolveOperationalIssue } = await import("./operations-db"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
    await Promise.all([
      OperationalNote.createIndexes(),
      OperationalNoteCounter.createIndexes(),
      CameraCheckSubmission.createIndexes(),
    ]);
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("loads scoped snapshots for owner/co-leader/admin, denies outsiders, and keeps notes private", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Ops Owner", acronym: "OWN", email: "ops-own@example.com", passwordHash: "x" });
    const coDoc = await User.create({ name: "Ops Co", acronym: "COL", email: "ops-co@example.com", passwordHash: "x" });
    const adminDoc = await User.create({ name: "Ops Admin", acronym: "ADM", email: "ops-adm@example.com", passwordHash: "x", role: "admin" });
    const outDoc = await User.create({ name: "Ops Outsider", acronym: "OUT", email: "ops-out@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "OWN", role: "team_leader" };
    const coleader = { id: String(coDoc._id), acronym: "COL", role: "team_leader" };
    const admin = { id: String(adminDoc._id), acronym: "ADM", role: "admin" };
    const outsider = { id: String(outDoc._id), acronym: "OUT", role: "team_leader" };

    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "OWN",
      teamLeaders: [coDoc._id],
      name: "Operations fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-21",
      status: "live",
      photographers: [
        { id: "p-aa", acronym: "AA", name: "A Photographer", phone: "", email: "aa@example.com", role: "Photographer", vehicle: "", notes: "" },
        { id: "p-bb", acronym: "BB", name: "B Photographer", phone: "", email: "bb@example.com", role: "Photographer", vehicle: "", notes: "" },
      ],
      positions: [{ id: "pos-swim", photographer: "Swim", sport: "swim", section: "", distances: [], lat: 25.033, lng: 121.565, mapLink: "", notes: "", status: "confirmed" }],
      tacticDays: [
        { date: "2026-06-20", rows: [row("r-swim", "Swim", "AA", { arrival: "08:00", finish: "11:00" }), row("r-bike", "Bike", "")] },
        { date: "2026-06-21", rows: [row("r-run", "Run", "BB")] },
      ],
      schedule: [
        { id: "s-brief", day: "day 1", time: "08:45", title: "Crew briefing", detail: "" },
        { id: "s-day2", day: "day 2", time: "08:00", title: "Second day briefing", detail: "" },
      ],
      locationLogs: [{
        id: "g1", spot: "Swim", acronym: "AA", photographerName: "A Photographer", type: "camera", lsIndex: null,
        seq: 1, label: "AA1 - Swim (#1)", lat: 25.033, lng: 121.565, accuracy: 12, sentAt: new Date("2026-06-20T01:30:00Z"),
      }],
    });
    const id = String(ev._id);

    for (const [label, user] of [["owner", owner], ["co-leader", coleader], ["admin", admin]]) {
      const snap = await loadOperationsSnapshot(id, user, "2026-06-20");
      assert(snap, `${label} could not load operations`);
      assert(snap.selectedDay === "2026-06-20", `${label} selected day wrong`);
      assert(snap.positions.some((p) => p.rowId === "r-swim"), `${label} snapshot missing tactic row`);
    }
    assert((await loadOperationsSnapshot(id, outsider, "2026-06-20")) === null, "outsider read operations snapshot");

    const noteInput = cleanNoteInput({ kind: "confirmation", text: "Swim deployment confirmed", targetType: "position", targetId: "r-swim", targetLabel: "Swim", mutationId: "confirm-retry-0001" });
    const created = await createOperationalNote(id, owner, noteInput);
    assert(created.ok, `owner note rejected: ${created.error}`);
    assert(created.note.authorId === owner.id && created.note.authorAcronym === "OWN", "author attribution wrong");
    assert(Date.parse(created.note.createdAt) > 0, "server timestamp missing");

    const retry = await createOperationalNote(id, owner, noteInput);
    assert(retry.ok && retry.note.id === created.note.id, "exact mutation retry duplicated or lost note");
    assert((await OperationalNote.countDocuments({ eventId: id, mutationId: noteInput.mutationId })) === 1, "retry created duplicate document");

    const sameMutationRace = await Promise.all([
      createOperationalNote(id, owner, cleanNoteInput({ text: "Race retry note", mutationId: "race-retry-000001" })),
      createOperationalNote(id, coleader, cleanNoteInput({ text: "Race retry note", mutationId: "race-retry-000001" })),
    ]);
    assert(sameMutationRace.every((r) => r.ok), `same-mutation race failed ${JSON.stringify(sameMutationRace)}`);
    assert(sameMutationRace[0].note.id === sameMutationRace[1].note.id, "same-mutation race returned different notes");
    assert((await OperationalNote.countDocuments({ eventId: id, mutationId: "race-retry-000001" })) === 1, "same-mutation race duplicated note");
    const raceCounter = await OperationalNoteCounter.findOne({ eventId: id, day: "2026-06-20" }).lean();
    assert(raceCounter.count === 2, `idempotent race leaked cap slots: ${raceCounter.count}`);

    const distinctRace = await Promise.all([
      createOperationalNote(id, owner, cleanNoteInput({ text: "Concurrent owner note", mutationId: "distinct-owner-0001" })),
      createOperationalNote(id, coleader, cleanNoteInput({ text: "Concurrent co-leader note", mutationId: "distinct-colead-001" })),
    ]);
    assert(distinctRace.every((r) => r.ok), "distinct concurrent notes were not both preserved");
    assert((await OperationalNote.countDocuments({ eventId: id, day: "2026-06-20" })) === 4, "concurrent append count wrong");

    const reusedMutation = await createOperationalNote(id, owner, cleanNoteInput({ text: "changed payload", mutationId: noteInput.mutationId }));
    assert(!reusedMutation.ok && reusedMutation.status === 409, "mutation id reuse with changed payload was not rejected");

    const invalidDay = await createOperationalNote(id, owner, cleanNoteInput({ day: "2026-06-22", mutationId: "invalid-day-000001" }));
    assert(!invalidDay.ok && invalidDay.status === 400, "invalid event day accepted");
    const invalidTarget = await createOperationalNote(id, owner, cleanNoteInput({ kind: "confirmation", targetType: "position", targetId: "not-a-row", targetLabel: "Bad", mutationId: "invalid-target-001" }));
    assert(!invalidTarget.ok && invalidTarget.status === 400, "foreign confirmation target accepted");
    const validSchedule = await createOperationalNote(id, coleader, cleanNoteInput({ kind: "confirmation", text: "Briefing done", targetType: "schedule", targetId: "s-brief", targetLabel: "Crew briefing", mutationId: "schedule-confirm-01" }));
    assert(validSchedule.ok, `valid schedule confirmation rejected: ${validSchedule.error}`);

    const relabeledTarget = await createOperationalNote(id, owner, cleanNoteInput({ kind: "confirmation", text: "Canonical target label", targetType: "position", targetId: "r-swim", targetLabel: "Forged target name", mutationId: "canonical-target-001" }));
    assert(relabeledTarget.ok && relabeledTarget.note.targetLabel === "Swim", `target label was not canonicalized: ${JSON.stringify(relabeledTarget)}`);

    const deniedCreate = await createOperationalNote(id, outsider, cleanNoteInput({ text: "outsider", mutationId: "outsider-create-001" }));
    assert(!deniedCreate.ok && deniedCreate.status === 404, "outsider created a note");

    const issueInput = cleanNoteInput({ kind: "issue", text: "Radio channel intermittent", mutationId: "issue-original-0001" });
    const issue = await createOperationalNote(id, owner, issueInput);
    assert(issue.ok, "issue fixture creation failed");
    const resolves = await Promise.all([
      resolveOperationalIssue(id, issue.note.id, owner),
      resolveOperationalIssue(id, issue.note.id, coleader),
    ]);
    assert(resolves.filter((r) => r.ok).length === 1, `concurrent resolves winners wrong: ${resolves.map((r) => r.ok)}`);
    assert(resolves.filter((r) => !r.ok && r.status === 409).length === 1, `concurrent resolve conflict missing: ${JSON.stringify(resolves)}`);
    const finalIssue = await OperationalNote.findById(issue.note.id).lean();
    assert(finalIssue.status === "resolved" && finalIssue.resolvedAt, "issue was not atomically resolved once");
    const deniedResolve = await resolveOperationalIssue(id, issue.note.id, outsider);
    assert(!deniedResolve.ok && deniedResolve.status === 404, "outsider resolved an issue");
    const malformedResolve = await resolveOperationalIssue(id, "not-an-object-id", owner);
    assert(!malformedResolve.ok && malformedResolve.status === 400, "malformed note id was not rejected cleanly");

    const snap = await loadOperationsSnapshot(id, owner, "2026-06-20");
    assert(snap.notes.length >= 5, "day-scoped notes missing from snapshot");
    assert(snap.notes.every((n) => n.day === "2026-06-20"), "snapshot leaked notes across days");
    assert(snap.positions.find((p) => p.rowId === "r-swim").manuallyConfirmed === true, "position confirmation not projected");
    assert(snap.schedule.entries.find((s) => s.id === "s-brief").manuallyConfirmed === true, "schedule confirmation not projected");
    assert(!snap.actions.some((a) => a.id === `manual-issue:${issue.note.id}`), "resolved issue still action-required");

    const publicJson = JSON.stringify(serializePublicEvent(await Event.findById(id)));
    for (const token of ["Swim deployment confirmed", "Radio channel intermittent", "operations_note", "mutationId"]) {
      assert(!publicJson.includes(token), `public DTO leaked ${token}`);
    }

    expect(true).toBe(true);
  }, 30000);

  it("enforces the per-day note cap cleanly and day-scoped reads cannot starve earlier days", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Cap Owner", acronym: "CAP", email: "cap-own@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "CAP", role: "team_leader" };
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "CAP",
      name: "Operations cap fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-21",
      status: "planning",
      positions: [{ id: "pos", photographer: "Swim", sport: "swim", section: "", distances: [], lat: 25.033, lng: 121.565, mapLink: "", notes: "", status: "confirmed" }],
      tacticDays: [
        { date: "2026-06-20", rows: [row("r1", "Swim", "")] },
        { date: "2026-06-21", rows: [row("r2", "Run", "")] },
      ],
    });
    const id = String(ev._id);

    await OperationalNoteCounter.create({ eventId: ev._id, day: "2026-06-20", count: 99 });
    const first = await createOperationalNote(id, owner, cleanNoteInput({ text: "slot 100", mutationId: "cap-slot-100-00001" }));
    assert(first.ok, `slot 100 rejected: ${first.error}`);
    const full = await createOperationalNote(id, owner, cleanNoteInput({ text: "slot 101", mutationId: "cap-slot-101-00001" }));
    assert(!full.ok && full.status === 429, `cap did not reject cleanly: ${JSON.stringify(full)}`);
    assert((await OperationalNote.countDocuments({ eventId: id, day: "2026-06-20", text: "slot 101" })) === 0, "rejected over-cap note was stored");
    assert((await OperationalNoteCounter.findOne({ eventId: id, day: "2026-06-20" }).lean()).count === 100, "cap counter exceeded 100");

    // Replace the single fixture note with a full day of realistic notes plus
    // newer day-two notes. A flat newest-first read would starve day one; the
    // day-scoped query must return exactly the selected day's bounded set.
    await OperationalNote.deleteMany({ eventId: id });
    const docs = [];
    for (let i = 0; i < 100; i++) {
      docs.push({ eventId: ev._id, day: "2026-06-20", kind: "note", text: `day one note ${i}`, authorId: owner.id, authorAcronym: "CAP", createdAt: new Date(Date.UTC(2026, 5, 20, 1, i % 60)) });
    }
    for (let i = 0; i < 12; i++) {
      docs.push({ eventId: ev._id, day: "2026-06-21", kind: "note", text: `day two newer note ${i}`, authorId: owner.id, authorAcronym: "CAP", createdAt: new Date(Date.UTC(2026, 5, 21, 2, i)) });
    }
    await OperationalNote.insertMany(docs);
    const dayOne = await loadOperationsSnapshot(id, owner, "2026-06-20");
    const dayTwo = await loadOperationsSnapshot(id, owner, "2026-06-21");
    assert(dayOne.notes.length === 100 && dayOne.notes.every((n) => n.day === "2026-06-20"), `day-one read wrong: ${dayOne.notes.length}`);
    assert(dayTwo.notes.length === 12 && dayTwo.notes.every((n) => n.day === "2026-06-21"), `day-two read wrong: ${dayTwo.notes.length}`);

    expect(true).toBe(true);
  }, 30000);

  it("keeps Operations unavailable for indoor event types without deleting legacy note data", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Removal Owner", acronym: "REM", email: "removal-own@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "REM", role: "team_leader" };

    for (const [type, emailKey] of [["HYROX", "hx"], ["Fitness Indoor", "fit"]]) {
      const ev = await Event.create({
        ownerId: ownerDoc._id,
        ownerAcronym: "REM",
        name: `${type} operations removal fixture`,
        type,
        date: "2026-06-20",
        endDate: "2026-06-20",
        status: "live",
        photographers: [],
        positions: [],
        tacticDays: [{ date: "2026-06-20", rows: [] }],
      });
      const id = String(ev._id);
      assert((await loadOperationsSnapshot(id, owner, "2026-06-20")) === null, `${type} operations snapshot remained available`);
      const create = await createOperationalNote(id, owner, cleanNoteInput({ text: `${type} write must be unavailable`, mutationId: `${emailKey}-indoor-block-001` }));
      assert(!create.ok && create.status === 404, `${type} note write remained available: ${JSON.stringify(create)}`);
    }

    // A legacy SG-06-era document remains stored and untouched even though the
    // removed station target type and indoor Operations API are no longer available.
    const hx = await Event.findOne({ name: "HYROX operations removal fixture" }).lean();
    const legacy = await OperationalNote.create({
      eventId: hx._id,
      day: "2026-06-20",
      kind: "issue",
      text: "Legacy indoor station issue",
      targetType: "station",
      targetId: "hyrox:2026-06-20:s1:SkiErg",
      targetLabel: "Shift 1 · SkiErg",
      authorId: owner.id,
      authorAcronym: "REM",
      status: "open",
    });
    const resolve = await resolveOperationalIssue(String(hx._id), String(legacy._id), owner);
    assert(!resolve.ok && resolve.status === 404, `legacy indoor issue was still resolvable through Operations: ${JSON.stringify(resolve)}`);
    const preserved = await OperationalNote.findById(legacy._id).lean();
    assert(preserved && preserved.text === "Legacy indoor station issue" && preserved.status === "open" && preserved.targetType === "station", "legacy indoor note data was deleted or mutated");

    expect(true).toBe(true);
  }, 30000);

});
