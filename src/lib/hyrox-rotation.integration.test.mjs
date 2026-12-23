import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * SG-10 isolated MongoDB integration regression. Like the SG-02 suites this
 * test drops its target database and therefore runs only against a positively
 * verified throwaway localhost SG02 database supplied by the harness.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-hyrox-rotation`;
    return u.toString();
  } catch {
    return baseUri;
  }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch {
  isolated = false;
}

const suite = isolated ? describe : describe.skip;
let mongoose;
let Event;
let TacticRevision;
let User;
let serializeEvent;
let serializePublicEvent;
let applyProtectedTacticWrite;
let previewHyroxRotationInDb;
let applyHyroxRotationInDb;
let restoreTacticRevision;
let connectDB;
let validateHyroxSwitchCompleteness;

const REQUIRED = [0, 1, 2, 4, 6, 7];
const SHOOTING = [0, 1, 2, 3, 4, 6, 7, 8, 9];
const D1 = "2026-08-01";
const D2 = "2026-08-02";
const OUTSIDE = "2026-08-03";

const stations = [
  "SkiErg", "Sled Push", "Sled Pull", "Burpees", "Rowing", "Farmers Carry",
  "Sandbag Lunges", "Wall Ball", "Finish", "Hero Wall", "LS Arch",
];
const blankShift = () => stations.map((station) => ({ station, photographers: [], ls: [], breaks: [], cover: [], note: "" }));
const blankTactic = (shiftCount = 1) => ({
  shifts: Array.from({ length: shiftCount }, blankShift),
  switchGroups: [],
  breaks: [],
});
const person = (acr) => ({
  id: `p-${acr}`, acronym: acr, name: `Photographer ${acr}`, phone: "", email: "", role: "Photographer", vehicle: "", notes: "", lenses: "16-35mm f/2.8",
});
const people = ["AA", "BB", "CC", "DD", "EE", "FF", "GG", "HH"].map(person);
const clone = (v) => JSON.parse(JSON.stringify(v));
const assert = (x, msg) => { if (!x) throw new Error(msg); };

function configFor(scope, overrides = {}) {
  return {
    scope,
    photographers: people.map((p) => ({ tag: p.acronym, eligible: true, unavailable: [], allowedStations: null })),
    stations: SHOOTING.map((stationIndex) => ({
      stationIndex,
      required: REQUIRED.includes(stationIndex),
      slots: REQUIRED.includes(stationIndex) ? 1 : 0,
    })),
    locks: [],
    options: {
      avoidConsecutiveDays: true,
      avoidSameDayRepeats: true,
      avoidSeparateRepeats: true,
      balanceWorkload: true,
      preferEquipmentFit: true,
      preserveExisting: true,
    },
    ...overrides,
  };
}

suite("SG-10 HYROX rotation preview/apply (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, TacticRevision, User } = await import("./models"));
    ({ serializeEvent, serializePublicEvent } = await import("./serialize"));
    ({ applyProtectedTacticWrite } = await import("./tactic-write"));
    ({ previewHyroxRotationInDb, applyHyroxRotationInDb } = await import("./hyrox-rotation-db"));
    ({ restoreTacticRevision } = await import("./tactic-history"));
    ({ connectDB } = await import("./db"));
    ({ validateHyroxSwitchCompleteness } = await import("./hyrox-transition"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("previews without writing, applies atomically with checkpoints, preserves unrelated data, rejects staleness, retries idempotently and restores pre-generation tactics", async () => {
    const ownerDoc = await User.create({ name: "Owner SG10", acronym: "O10", email: "o10@example.com", passwordHash: "x" });
    const coDoc = await User.create({ name: "Co SG10", acronym: "C10", email: "c10@example.com", passwordHash: "x" });
    const adminDoc = await User.create({ name: "Admin SG10", acronym: "A10", email: "a10@example.com", passwordHash: "x", role: "admin" });
    const outsiderDoc = await User.create({ name: "Out SG10", acronym: "X10", email: "x10@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "O10", role: "team_leader" };
    const coleader = { id: String(coDoc._id), acronym: "C10", role: "team_leader" };
    const admin = { id: String(adminDoc._id), acronym: "A10", role: "admin" };
    const outsider = { id: String(outsiderDoc._id), acronym: "X10", role: "team_leader" };

    const d1tactic = blankTactic(2);
    d1tactic.shifts[0][5].photographers = ["EXT1"];
    d1tactic.shifts[0][8].ls = ["LS1"];
    d1tactic.shifts[0][4].cover = ["JJ"];
    d1tactic.shifts[0][4].breaks = [{ start: "10:00", end: "10:30" }];
    d1tactic.switchGroups = [{ id: "sg1", name: "Round", photographers: ["AA"], stations: ["SkiErg"] }];
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "O10",
      teamLeaders: [coDoc._id],
      name: "SG10 rotation fixture",
      type: "HYROX",
      date: D1,
      endDate: D2,
      photographers: clone(people),
      hyrox: [
        { date: D1, callTime: "07:00", note: "day one note", published: true, tactic: d1tactic },
        // Day 2 intentionally absent: generation must be able to create the
        // in-range skeleton as a new scope rather than inventing a parallel model.
        { date: OUTSIDE, callTime: "", published: false, tactic: blankTactic(1) },
      ],
    });
    const id = String(ev._id);
    const scope = [{ date: D1, shifts: [0, 1] }, { date: D2, shifts: [0] }];
    const cfg = configFor(scope);
    cfg.jumpers = [
      { date: D1, photographers: ["GG", "HH"] },
      { date: D2, photographers: ["GG", "HH"] },
    ];
    cfg.locks = [{ date: D1, shift: 0, stationIndex: 1, photographers: ["AA"] }];
    const beforeJson = JSON.stringify((await Event.findById(id).lean()).hyrox);

    const denied = await previewHyroxRotationInDb(id, outsider, cfg);
    assert(!denied.ok && denied.status === 404, "outsider could read rotation preview");
    const coPreview = await previewHyroxRotationInDb(id, coleader, cfg);
    assert(coPreview.ok && coPreview.generation.ok, `co-leader preview failed: ${JSON.stringify(coPreview)}`);
    assert(JSON.stringify((await Event.findById(id).lean()).hyrox) === beforeJson, "preview mutated event data");
    assert(coPreview.generation.summary.affectedPublishedDays.includes(D1), "published impact missing from preview summary");
    assert(coPreview.generation.cells.some((c) => c.date === D2), "missing in-range skeleton day was not generated");

    const applyInput = {
      eventId: id,
      user: owner,
      config: cfg,
      previewKey: coPreview.previewKey,
      resultKey: coPreview.generation.resultFingerprint,
      writeClientId: "sg10client-a",
      writeMutationId: "sg10mutation-00000001",
    };
    const applied = await applyHyroxRotationInDb(applyInput);
    assert(applied.ok, `apply failed: ${JSON.stringify(applied)}`);
    assert(applied.appliedScopes === 2, `expected two day scopes, got ${applied.appliedScopes}`);
    assert(applied.checkpointedScopes === 2, `expected generation checkpoints, got ${applied.checkpointedScopes}`);

    let dto = serializeEvent(await Event.findById(id));
    const day1 = dto.hyrox.find((d) => d.date === D1);
    const day2 = dto.hyrox.find((d) => d.date === D2);
    const outside = dto.hyrox.find((d) => d.date === OUTSIDE);
    assert(day1 && day2, "generated days missing after apply");
    assert(day1.published === true && day2.published === false, "publication flags changed");
    assert(day1.note === "day one note" && day1.callTime === "07:00", "day metadata was not preserved");
    assert(day1.tactic.shifts[0][5].photographers[0] === "EXT1", "external Farmers Carry role changed");
    assert(day1.tactic.shifts[0][8].ls[0] === "LS1", "LS role changed");
    assert(day1.tactic.shifts[0][4].cover[0] === "JJ", "jumper cover changed");
    assert(day1.tactic.shifts[0][4].breaks[0].start === "10:00", "break windows changed");
    assert(day1.tactic.switchGroups.length > 1, "generated transition plan did not populate the existing switch schedule");
    assert(day1.tactic.switchGroups.some((g) => g.separator), "generated switch schedule is missing parallel/follow-up separators");
    assert(day1.tactic.switchGroups.some((g) => !g.separator && (/Jumper (GG|HH)/.test(g.name) || ["GG", "HH"].includes(g.startJumper))), "generated switch schedule does not name an available jumper");
    assert(typeof day1.tactic.switchNote === "string" && day1.tactic.switchNote.includes("Generated transition guide"), "generated switch instructions missing");
    const completeness = validateHyroxSwitchCompleteness({
      date: D1,
      stations,
      shootingIndexes: SHOOTING,
      shift1: day1.tactic.shifts[0],
      shift2: day1.tactic.shifts[1],
      jumpers: day1.jumpers || [],
      switchGroups: day1.tactic.switchGroups,
    });
    assert(completeness.complete, `server-applied switch schedule failed independent completeness validation: ${JSON.stringify(completeness.issues)}`);
    assert(completeness.coveredCount === completeness.expectedCount, "server-applied completeness count mismatch");
    assert(day1.tactic.shifts[0][1].photographers.join(",") === "AA", `server apply did not preserve the exact locked assignment: ${day1.tactic.shifts[0][1].photographers}`);
    assert(outside && outside.tactic.shifts[0].every((s) => s.photographers.length === 0), "out-of-range saved day was not preserved");
    for (const shift of [0, 1]) {
      const used = [];
      for (const si of REQUIRED) {
        const cell = day1.tactic.shifts[shift].find((s) => s.station === stations[si]);
        assert(cell.photographers.length === 1, `required station ${si} unfilled in shift ${shift}`);
        used.push(cell.photographers[0]);
      }
      assert(new Set(used).size === used.length, "simultaneous duplicate appeared in one shift");
    }
    assert(day1._v === 1 && day2._v === 1, `unexpected generated scope versions ${day1._v}/${day2._v}`);

    const revisions = await TacticRevision.find({ eventId: id, mutationId: "sg10mutation-00000001", status: "committed" }).sort({ createdAt: 1, _id: 1 }).lean();
    assert(revisions.length === 2, `expected two committed generation-batch revisions, got ${revisions.length}`);
    assert(revisions.every((r) => r.scopeType === "hyrox-day" && r.resultVersion === 1), "generation revision metadata incorrect");
    assert(revisions.some((r) => r.reason === "generate"), "existing day was not labeled as a generation");
    assert(revisions.some((r) => r.reason === "structure"), "new skeleton day did not receive its factual structure checkpoint");

    const retry = await applyHyroxRotationInDb(applyInput);
    assert(retry.ok && retry.duplicate === true, `exact apply retry was not idempotent: ${JSON.stringify(retry)}`);
    assert(serializeEvent(retry.event).id === id, "duplicate apply did not return a reserializable authoritative event");
    dto = serializeEvent(await Event.findById(id));
    assert(dto.hyrox.find((d) => d.date === D1)._v === 1, "retry advanced scope version");

    // Restore both pre-generation snapshots through the existing SG-03 recovery path.
    const preApply = {
      d1: clone(day1.tactic.shifts.map((shift) => shift.map((s) => s.photographers))),
      d2: clone(day2.tactic.shifts.map((shift) => shift.map((s) => s.photographers))),
    };
    for (const rev of revisions) {
      const current = serializeEvent(await Event.findById(id)).hyrox.find((d) => String(d._sid) === String(rev.scopeKey));
      const restored = await restoreTacticRevision({
        eventId: id,
        user: owner,
        revisionId: String(rev._id),
        baseVersion: Number(current._v),
        writeClientId: "sg10client-restore",
        writeMutationId: `sg10restore-${String(rev._id).slice(-8)}`,
      });
      assert(restored.restored || restored.alreadyRestored, `restore failed for ${rev.scopeLabel}`);
    }
    dto = serializeEvent(await Event.findById(id));
    const restored1 = dto.hyrox.find((d) => d.date === D1);
    assert(restored1.tactic.shifts[0].every((s, i) => i === 5 ? s.photographers.join(",") === "EXT1" : s.photographers.length === 0), `pre-generation day was not restored: ${JSON.stringify({ preApply, now: restored1.tactic.shifts.map((sh) => sh.map((s) => s.photographers)) })}`);
    assert(restored1.published === true, "restore changed publication state");
    assert(restored1.tactic.switchGroups.length === 1 && restored1.tactic.switchGroups[0].id === "sg1", "restore did not recover the pre-generation manual switch schedule");

    // A preview becomes stale after either a scoped tactic edit or roster change;
    // applying it must not overwrite the concurrent fact.
    const cfg2 = configFor([{ date: D1, shifts: [0] }]);
    const preview2 = await previewHyroxRotationInDb(id, admin, cfg2);
    assert(preview2.ok && preview2.generation.ok, "second preview failed");
    const current = serializeEvent(await Event.findById(id));
    const day = current.hyrox.find((d) => d.date === D1);
    const concurrentDays = current.hyrox.map((d) => d.date === D1 ? { ...d, note: `concurrent-${Date.now()}` } : d);
    const concurrent = await applyProtectedTacticWrite({
      eventId: id,
      user: coleader,
      strictBase: true,
      body: {
        hyrox: concurrentDays,
        hyroxChanged: [String(day._sid)],
        writeClientId: "sg10client-b",
        writeMutationId: "sg10mutation-concurrent",
      },
    });
    assert(concurrent.kind === "applied", `concurrent write setup failed: ${concurrent.kind}`);
    const stale = await applyHyroxRotationInDb({
      eventId: id,
      user: owner,
      config: cfg2,
      previewKey: preview2.previewKey,
      resultKey: preview2.generation.resultFingerprint,
      writeClientId: "sg10client-c",
      writeMutationId: "sg10mutation-stale0001",
    });
    assert(!stale.ok && stale.status === 409 && stale.conflict, `stale preview applied: ${JSON.stringify(stale)}`);
    const afterStale = serializeEvent(await Event.findById(id));
    assert(afterStale.hyrox.find((d) => d.date === D1).note.startsWith("concurrent-"), "stale apply overwrote concurrent tactic edit");

    // Infeasible configuration remains preview-only and writes nothing.
    const infeasibleCfg = configFor([{ date: D1, shifts: [0] }]);
    infeasibleCfg.photographers = infeasibleCfg.photographers.slice(0, 4).concat(infeasibleCfg.photographers.slice(4).map((p) => ({ ...p, eligible: false })));
    const infeasible = await previewHyroxRotationInDb(id, owner, infeasibleCfg);
    assert(infeasible.ok && !infeasible.generation.ok, "insufficient roster did not produce an explained infeasible preview");
    assert(infeasible.generation.problems.some((p) => p.code === "insufficient-photographers" || p.code === "missing-photographer-config" || p.code === "no-eligible-photographers"), "infeasible explanation missing");
    expect(infeasible.generation.hyrox).toBeUndefined();
  }, 30000);


  it("applies explicit shift creation, per-unit staffing and daily jumper exclusion without touching support roles", async () => {
    const ownerDoc = await User.create({ name: "Owner SG10R", acronym: "OR10", email: "or10@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "OR10", role: "team_leader" };
    const many = Array.from({ length: 18 }, (_, i) => person(`P${String(i + 1).padStart(2, "0")}`));
    const d1 = { date: D1, callTime: "06:30", published: false, tactic: blankTactic(1) };
    d1.tactic.shifts[0][8].ls = ["P01"];
    d1.tactic.shifts[0][4].cover = ["P03"];
    const d2 = { date: D2, callTime: "06:30", published: false, tactic: blankTactic(1) };
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "OR10",
      name: "SG10 operational refinement fixture",
      type: "HYROX",
      date: D1,
      endDate: D2,
      photographers: many,
      hyrox: [clone(d1), clone(d2)],
    });
    const id = String(ev._id);
    const cfg = configFor([
      { date: D1, shifts: [0, 1], shiftCount: 2, createShifts: [1] },
      { date: D2, shifts: [0, 1], shiftCount: 2, createShifts: [1] },
    ]);
    cfg.photographers = many.map((p) => ({ tag: p.acronym, eligible: true, unavailable: [], allowedStations: null }));
    cfg.stations = SHOOTING.map((stationIndex) => ({ stationIndex, required: false, slots: 0 }));
    cfg.stationUnits = [];
    for (const date of [D1, D2]) {
      for (const shift of [0, 1]) {
        cfg.stationUnits.push(
          { date, shift, stationIndex: 0, slots: 4 },
          { date, shift, stationIndex: 1, slots: 2 },
          { date, shift, stationIndex: 3, slots: 2 },
          { date, shift, stationIndex: 8, slots: 1 },
        );
      }
    }
    cfg.stationUnits.push({ date: D2, shift: 1, stationIndex: 9, slots: 2 });
    cfg.jumpers = [
      { date: D1, photographers: ["P01", "P02"] },
      { date: D2, photographers: ["P02", "P03"] },
    ];
    const before = JSON.stringify((await Event.findById(id).lean()).hyrox);
    const preview = await previewHyroxRotationInDb(id, owner, cfg);
    assert(preview.ok && preview.generation.ok, `operational preview failed: ${JSON.stringify(preview.ok ? preview.generation.problems : preview)}`);
    assert(preview.generation.summary.createdShifts.length === 2, "missing created-shift summary");
    assert(JSON.stringify((await Event.findById(id).lean()).hyrox) === before, "shift-creation preview mutated the event");
    const d1Cells = preview.generation.cells.filter((c) => c.date === D1);
    assert(!d1Cells.some((c) => c.after.includes("P01") || c.after.includes("P02")), "daily jumpers received primary assignments");
    assert(d1Cells.filter((c) => c.shift === 0 && c.stationIndex === 0)[0].after.length === 4, "per-unit multi-photographer staffing was not solved");

    const applied = await applyHyroxRotationInDb({
      eventId: id,
      user: owner,
      config: cfg,
      previewKey: preview.previewKey,
      resultKey: preview.generation.resultFingerprint,
      writeClientId: "sg10client-refine",
      writeMutationId: "sg10mutation-refine001",
    });
    assert(applied.ok, `operational apply failed: ${JSON.stringify(applied)}`);
    assert(applied.appliedScopes === 2, `expected both configured days to be checkpointed, got ${applied.appliedScopes}`);
    const dto = serializeEvent(await Event.findById(id));
    for (const date of [D1, D2]) {
      const day = dto.hyrox.find((d) => d.date === date);
      assert(day.tactic.shifts.length === 2, `${date} did not persist explicit shift creation`);
      for (const shift of [0, 1]) {
        const ski = day.tactic.shifts[shift].find((s) => s.station === "SkiErg");
        const push = day.tactic.shifts[shift].find((s) => s.station === "Sled Push");
        const burpees = day.tactic.shifts[shift].find((s) => s.station === "Burpees");
        const finish = day.tactic.shifts[shift].find((s) => s.station === "Finish");
        assert(ski.photographers.length === 4 && push.photographers.length === 2 && burpees.photographers.length === 2 && finish.photographers.length === 1, `${date} shift ${shift + 1} staffing counts incorrect`);
        const used = [ski, push, burpees, finish].flatMap((s) => s.photographers);
        assert(new Set(used).size === used.length, `${date} shift ${shift + 1} has simultaneous duplicate primary assignments`);
      }
    }
    const out1 = dto.hyrox.find((d) => d.date === D1);
    const out2 = dto.hyrox.find((d) => d.date === D2);
    assert(out1.jumpers.join(",") === "P01,P02", "confirmed jumper pool was not persisted");
    assert(out2.jumpers.join(",") === "P02,P03", "day-specific jumper pool for the second day was not persisted");
    for (const day of [out1, out2]) {
      assert(day.tactic.switchGroups.some((g) => !g.separator), `${day.date} did not persist its generated switch schedule`);
    }
    assert(out1.tactic.shifts[0][8].ls[0] === "P01", "jumper's existing LS assignment was not preserved");
    assert(out1.tactic.shifts[0][4].cover[0] === "P03", "manual cover assignment was not preserved");
    const unpublishedPublicDto = serializePublicEvent(await Event.findById(id));
    assert(unpublishedPublicDto.hyrox.length === 0, "unpublished HYROX working copies leaked into the public event DTO");
    const publicSource = (await Event.findById(id).lean());
    publicSource.hyrox = (publicSource.hyrox || []).map((d) => ({ ...d, published: true }));
    const publicDto = serializePublicEvent(publicSource);
    assert(!Object.prototype.hasOwnProperty.call(publicDto.hyrox.find((d) => d.date === D1), "jumpers"), "TL-only jumper pool leaked into the public event DTO");
    for (const shift of out1.tactic.shifts) {
      for (const row of shift.filter((s) => !["Farmers Carry", "LS Arch"].includes(s.station))) {
        assert(!row.photographers.includes("P01") && !row.photographers.includes("P02"), "persisted plan contains a jumper primary");
      }
    }

    // Generation checkpoints also cover the compound structural change: restoring
    // the pre-generation day removes the newly created shift row and jumper pool
    // while keeping the original manually configured support roles intact.
    const refineRevision = await TacticRevision.findOne({ eventId: id, mutationId: "sg10mutation-refine001", scopeKey: String(out1._sid), status: "committed" }).lean();
    assert(refineRevision, "missing generation checkpoint for refined day");
    const beforeRestore = serializeEvent(await Event.findById(id)).hyrox.find((d) => d.date === D1);
    const restored = await restoreTacticRevision({
      eventId: id,
      user: owner,
      revisionId: String(refineRevision._id),
      baseVersion: Number(beforeRestore._v),
      writeClientId: "sg10client-refine-restore",
      writeMutationId: "sg10mutation-refine-restore1",
    });
    assert(restored.restored || restored.alreadyRestored, `refined-day restore failed: ${JSON.stringify(restored)}`);
    const restoredDay = serializeEvent(await Event.findById(id)).hyrox.find((d) => d.date === D1);
    assert(restoredDay.tactic.shifts.length === 1, "restore did not roll back the explicitly created shift row");
    assert(!restoredDay.jumpers || restoredDay.jumpers.length === 0, "restore did not roll back the generated jumper pool change");
    assert(restoredDay.tactic.shifts[0][8].ls[0] === "P01" && restoredDay.tactic.shifts[0][4].cover[0] === "P03", "restore lost original support roles");
  }, 30000);


  it("stales fallback previews on persisted workload drift, never explicit-input previews, and keeps workload TL-private", async () => {
    const ownerDoc = await User.create({ name: "Owner SG19", acronym: "O19", email: "o19@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "O19", role: "team_leader" };
    const initialWorkload = { difficultyOverrides: { sledPush: 5 }, timing: { firstWaveStart: "08:00", expectedFinish: "22:00" } };
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "O19",
      name: "SG19 workload staleness",
      type: "HYROX",
      date: D1,
      endDate: D1,
      photographers: clone(people),
      hyrox: [{ date: D1, callTime: "", published: false, tactic: blankTactic(1) }],
      hyroxWorkload: clone(initialWorkload),
    });
    const id = String(ev._id);
    const cfg = configFor([{ date: D1, shifts: [0] }]);
    cfg.workload = clone(initialWorkload);
    const preview = await previewHyroxRotationInDb(id, owner, cfg);
    assert(preview.ok && preview.generation.ok, `SG19 preview failed: ${JSON.stringify(preview)}`);
    assert(preview.generation.summary.workloadIntelligence, "preview did not include shared workload analysis");

    await Event.findByIdAndUpdate(id, { $set: { hyroxWorkload: { ...clone(initialWorkload), difficultyOverrides: { sledPush: 4 } } } });
    // Explicit-input path: the client config carries the exact assumptions the
    // solver used, so a persisted-only drift must NOT spuriously stale the
    // preview — nothing the reviewer saw depends on the stale persisted copy.
    const explicitApply = await applyHyroxRotationInDb({
      eventId: id,
      user: owner,
      config: cfg,
      previewKey: preview.previewKey,
      resultKey: preview.generation.resultFingerprint,
      writeClientId: "sg19client-explicit",
      writeMutationId: "sg19mutation-explicit01",
    });
    assert(explicitApply.ok, `explicit-input apply was spuriously staled: ${JSON.stringify(explicitApply)}`);

    // Fallback path: when the request omits workload assumptions, the persisted
    // event configuration IS the solver input, so changing it must stale the
    // preview.
    const evFallback = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "O19",
      name: "SG19 workload staleness fallback",
      type: "HYROX",
      date: D1,
      endDate: D1,
      photographers: clone(people),
      hyrox: [{ date: D1, callTime: "", published: false, tactic: blankTactic(1) }],
      hyroxWorkload: clone(initialWorkload),
    });
    const fallbackId = String(evFallback._id);
    const fallbackCfg = configFor([{ date: D1, shifts: [0] }]);
    delete fallbackCfg.workload;
    const fallbackPreview = await previewHyroxRotationInDb(fallbackId, owner, fallbackCfg);
    assert(fallbackPreview.ok && fallbackPreview.generation.ok, `SG19 fallback preview failed: ${JSON.stringify(fallbackPreview)}`);
    await Event.findByIdAndUpdate(fallbackId, { $set: { hyroxWorkload: { ...clone(initialWorkload), difficultyOverrides: { sledPush: 4 } } } });
    const applied = await applyHyroxRotationInDb({
      eventId: fallbackId,
      user: owner,
      config: fallbackCfg,
      previewKey: fallbackPreview.previewKey,
      resultKey: fallbackPreview.generation.resultFingerprint,
      writeClientId: "sg19client-stale",
      writeMutationId: "sg19mutation-stale001",
    });
    assert(!applied.ok && applied.status === 409 && applied.conflict, `workload input change did not stale the fallback preview: ${JSON.stringify(applied)}`);
    const unchanged = serializeEvent(await Event.findById(fallbackId));
    assert(unchanged.hyrox[0].tactic.shifts[0].every((s) => s.photographers.length === 0), "stale apply mutated primary assignments");
    assert(unchanged.hyroxWorkload?.difficultyOverrides?.sledPush === 4, "private workload configuration was not persisted/read back");
    const publicDto = serializePublicEvent(await Event.findById(fallbackId));
    assert(!Object.prototype.hasOwnProperty.call(publicDto, "hyroxWorkload"), "TL-only workload planning configuration leaked into the public DTO");
  }, 20000);
});
