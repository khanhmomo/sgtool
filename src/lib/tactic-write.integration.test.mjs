import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * SG-02 isolated MongoDB integration regression.
 *
 * Set SG02_TEST_MONGODB_URI to a throwaway localhost database (the SG-01
 * mongodb-memory-server harness is intended) to enable it. The guard is
 * deliberate: this suite drops its target database, so it refuses non-local
 * or non-SG02 connection strings instead of endangering real data.
 */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-tactic-write`;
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
let decodeTacticSnapshot;
let encodeTacticSnapshot;
let pruneTacticRevisions;
let commitTacticRevisionCheckpoints;
let withTacticScopeMeta;
let tacticDayKey;
let connectDB;

suite("SG-02 tactic revisions and scoped write safety (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, TacticRevision, User } = await import("./models"));
    ({ serializeEvent, serializePublicEvent } = await import("./serialize"));
    ({ applyProtectedTacticWrite } = await import("./tactic-write"));
    ({ decodeTacticSnapshot, encodeTacticSnapshot, pruneTacticRevisions, commitTacticRevisionCheckpoints } = await import("./tactic-revisions"));
    ({ withTacticScopeMeta, tacticDayKey } = await import("./tactic-meta"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
  });

  it("preserves independent edits, rejects stale writes, checkpoints meaningful revisions, recovers retries/failures, and bounds retention", async () => {
  const oid = () => new mongoose.Types.ObjectId();
  let seq = 0;
  const mid = (tag) => `mut-${tag}-${String(++seq).padStart(8, "0")}`;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const assert = (x, msg) => { if (!x) throw new Error(msg); };
  const dtoOf = async (id) => serializeEvent(await Event.findById(id));

  const ownerDoc = await User.create({ name: "Owner TL", acronym: "OWN", email: "own@example.com", passwordHash: "x" });
  const coDoc = await User.create({ name: "Co TL", acronym: "COL", email: "co@example.com", passwordHash: "x" });
  const adminDoc = await User.create({ name: "Admin", acronym: "ADM", email: "adm@example.com", passwordHash: "x", role: "admin" });
  await User.create({ name: "Outsider", acronym: "OUT", email: "out@example.com", passwordHash: "x" });
  const owner = { id: String(ownerDoc._id), acronym: "OWN", role: "team_leader" };
  const coleader = { id: String(coDoc._id), acronym: "COL", role: "team_leader" };
  const admin = { id: String(adminDoc._id), acronym: "ADM", role: "admin" };
  const outsider = { id: String(oid()), acronym: "OUT", role: "team_leader" };

  // ── Outdoor legacy multidate fixture ──
  const ev = await Event.create({
    ownerId: ownerDoc._id,
    ownerAcronym: "OWN",
    teamLeaders: [coDoc._id],
    name: "Concurrency fixture",
    type: "Triathlon",
    date: "2026-06-20",
    endDate: "2026-06-21",
    tacticDays: [
      { date: "2026-06-20", rows: [{ id: "r1", spot: "Swim", photographer: "AA" }] },
      { date: "2026-06-21", rows: [{ id: "r2", spot: "Run", photographer: "BB" }] },
    ],
  });
  const id = String(ev._id);
  await Event.updateOne({ _id: id }, { $unset: { tacticWriteFence: 1 } });
  const initial = await dtoOf(id);
  assert(initial.tacticDays.every((d) => d._sid && d._v === 0), "synthesized legacy scope metadata missing");
  const initialPublic = serializePublicEvent(await Event.findById(id));
  const initialPublicJson = JSON.stringify(initialPublic);
  assert(!initialPublicJson.includes('"_v"') && !initialPublicJson.includes('"_sid"') && !initialPublicJson.includes('"_key"') && !initialPublicJson.includes('"_w"') && !initialPublicJson.includes('"_m"'), "public DTO leaks scope metadata");

  const clientA = "client-aaaaaaaa";
  const clientB = "client-bbbbbbbb";
  const clientC = "client-cccccccc";
  const writeDays = (user, days, changed, client, tag, extra = {}) =>
    applyProtectedTacticWrite({
      eventId: id,
      user,
      body: { tacticDays: days, tacticDayChanged: changed, writeClientId: client, writeMutationId: mid(tag), ...extra },
    });
  const withSpot = (days, date, spot) =>
    days.map((d) => d.date === date ? { ...d, rows: [{ ...d.rows[0], spot }] } : d);

  const a1days = withSpot(clone(initial.tacticDays), "2026-06-20", "Swim A1");
  const a1body = { tacticDays: a1days, tacticDayChanged: [String(a1days[0]._sid)], writeClientId: clientA, writeMutationId: mid("a1") };
  const a1 = await applyProtectedTacticWrite({ eventId: id, user: owner, body: a1body });
  assert(a1.kind === "applied", `A1 not applied: ${a1.kind}`);
  const dup = await applyProtectedTacticWrite({ eventId: id, user: owner, body: clone(a1body) });
  assert(dup.kind === "duplicate", `exact retry not duplicate: ${dup.kind}`);
  let now = await dtoOf(id);
  assert(now.tacticDays[0]._v === 1, `duplicate advanced version to ${now.tacticDays[0]._v}`);

  // Same-workspace continuation: metadata captured before the first response is
  // safe because the current server writer is the same serialized client.
  const a2days = withSpot(clone(initial.tacticDays), "2026-06-20", "Swim A2");
  const a2 = await writeDays(owner, a2days, [String(a2days[0]._sid)], clientA, "a2");
  assert(a2.kind === "applied", `same-client continuation failed: ${a2.kind}`);
  now = await dtoOf(id);
  assert(now.tacticDays[0]._v === 2 && now.tacticDays[0].rows[0].spot === "Swim A2", "same-client continuation did not advance exactly once");

  // A stale full-array client can still edit an independent day without clobbering day 1.
  const b1days = withSpot(clone(initial.tacticDays), "2026-06-21", "Run B1");
  const b1 = await writeDays(coleader, b1days, [String(b1days[1]._sid)], clientB, "b1");
  assert(b1.kind === "applied", `independent day write failed: ${b1.kind}`);
  now = await dtoOf(id);
  const day1 = now.tacticDays.find((d) => d.date === "2026-06-20");
  const day2 = now.tacticDays.find((d) => d.date === "2026-06-21");
  assert(day1.rows[0].spot === "Swim A2" && day2.rows[0].spot === "Run B1", "independent edits were not preserved");
  assert(day1._v === 2 && day2._v === 1, `unexpected independent versions ${day1._v}/${day2._v}`);

  // Stale cross-client write to the same scope is a conflict and changes nothing.
  const staleDays = withSpot(clone(initial.tacticDays), "2026-06-20", "Stale overwrite");
  const stale = await writeDays(coleader, staleDays, [String(staleDays[0]._sid)], clientB, "stale");
  assert(stale.kind === "conflict", `stale write did not conflict: ${stale.kind}`);
  now = await dtoOf(id);
  assert(now.tacticDays.find((d) => d.date === "2026-06-20").rows[0].spot === "Swim A2", "stale write overwrote content");

  // Simultaneous same-scope writes: exactly one wins and the loser is always
  // rejected — never applied. The rejection has two equally safe shapes:
  // (a) a stale-scope conflict when the loser acquires the lock after the
  // winner committed, or (b) a retryable lock backoff when the winner's
  // critical section outlasts the acquisition wait. Which one occurs depends
  // on thread timing, so the assertions cover both branches deterministically
  // instead of assuming a particular interleaving. In either case the loser's
  // content must never reach the event, and a client-style retry of a locked
  // write must surface the stale conflict rather than resurrect the lost edit.
  const simBase = await dtoOf(id);
  const sA = withSpot(clone(simBase.tacticDays), "2026-06-20", " simultaneous A ");
  const sB = withSpot(clone(simBase.tacticDays), "2026-06-20", " simultaneous B ");
  const simSid = String(sA[0]._sid);
  const simMutA = mid("sim-a");
  const simMutB = mid("sim-b");
  const simBody = (days, client, mutation) => ({ tacticDays: days, tacticDayChanged: [simSid], writeClientId: client, writeMutationId: mutation });
  const sameResults = await Promise.all([
    applyProtectedTacticWrite({ eventId: id, user: owner, body: simBody(sA, clientA, simMutA) }),
    applyProtectedTacticWrite({ eventId: id, user: coleader, body: simBody(sB, clientB, simMutB) }),
  ]);
  assert(sameResults.filter((r) => r.kind === "applied").length === 1, `same-scope race winners ${sameResults.map((r)=>r.kind)}`);
  const loserIdx = sameResults[0].kind === "applied" ? 1 : 0;
  const loser = sameResults[loserIdx];
  assert(loser.kind === "conflict" || loser.kind === "locked", `same-scope loser was neither conflict nor locked: ${loser.kind}`);
  if (loser.kind === "locked") {
    // The real client retries a retryable lock backoff once with the same
    // mutation id. After the winner committed, that retry is validated from
    // scratch and must produce the stale conflict — never a resurrection.
    const retryBody = loserIdx === 0 ? simBody(sA, clientA, simMutA) : simBody(sB, clientB, simMutB);
    const retryUser = loserIdx === 0 ? owner : coleader;
    const retry = await applyProtectedTacticWrite({ eventId: id, user: retryUser, body: retryBody });
    assert(retry.kind === "conflict", `locked-then-retried write did not conflict: ${retry.kind}`);
  }
  now = await dtoOf(id);
  const raceSpot = now.tacticDays.find((d) => d.date === "2026-06-20").rows[0].spot;
  assert(raceSpot === " simultaneous A " || raceSpot === " simultaneous B ", `torn or unexpected race outcome: ${JSON.stringify(raceSpot)}`);

  // Deterministic lock backoff, no thread timing involved: while an unexpired
  // foreign lock document exists, every protected write waits out the
  // acquisition window and fails retryable. Deleting the lock immediately
  // restores writability — backoff never wedges the event.
  const { TacticWriteLock } = await import("./models");
  await TacticWriteLock.updateOne(
    { eventId: id },
    { $set: { eventId: id, token: "external-test-hold", expiresAt: new Date(Date.now() + 60000) } },
    { upsert: true }
  );
  const lockBase = await dtoOf(id);
  const lockDays = withSpot(clone(lockBase.tacticDays), "2026-06-20", "write behind held lock");
  const blocked = await writeDays(owner, lockDays, [String(lockDays[0]._sid)], clientA, "blocked");
  assert(blocked.kind === "locked", `write behind held lock was not backed off: ${blocked.kind}`);
  now = await dtoOf(id);
  assert(now.tacticDays.find((d) => d.date === "2026-06-20").rows[0].spot !== "write behind held lock", "backed-off write reached the event");
  await TacticWriteLock.deleteMany({ eventId: id });
  const afterLock = await writeDays(owner, lockDays, [String(lockDays[0]._sid)], clientA, "after-lock");
  assert(afterLock.kind === "applied", `write after lock release did not apply: ${afterLock.kind}`);

  // Simultaneous independent-day writes both win.
  const indBase = await dtoOf(id);
  const iA = withSpot(clone(indBase.tacticDays), "2026-06-20", "independent race A");
  const iB = withSpot(clone(indBase.tacticDays), "2026-06-21", "independent race B");
  const indResults = await Promise.all([
    writeDays(owner, iA, [String(iA[0]._sid)], clientA, "ind-a"),
    writeDays(coleader, iB, [String(iB[1]._sid)], clientB, "ind-b"),
  ]);
  assert(indResults.every((r) => r.kind === "applied"), `independent race results ${indResults.map((r)=>r.kind)}`);
  now = await dtoOf(id);
  assert(now.tacticDays.find((d) => d.date === "2026-06-20").rows[0].spot === "independent race A", "independent race day1 missing");
  assert(now.tacticDays.find((d) => d.date === "2026-06-21").rows[0].spot === "independent race B", "independent race day2 missing");

  // Same-client continuation is only a linear continuation while that client
  // still owns the current scope write. After another Team Leader wins the
  // scope, the first client's stale metadata must conflict rather than bypass.
  const preRemote = await dtoOf(id);
  const remoteWinsDays = withSpot(clone(preRemote.tacticDays), "2026-06-20", "remote newer edit");
  const remoteWins = await writeDays(coleader, remoteWinsDays, [String(remoteWinsDays[0]._sid)], clientB, "remote-wins");
  assert(remoteWins.kind === "applied", `remote newer write failed: ${remoteWins.kind}`);
  const staleContinuationDays = withSpot(clone(preRemote.tacticDays), "2026-06-20", "stale same-client continuation");
  const staleContinuation = await writeDays(owner, staleContinuationDays, [String(staleContinuationDays[0]._sid)], clientA, "stale-continuation");
  assert(staleContinuation.kind === "conflict", `same-client continuation bypassed remote edit: ${staleContinuation.kind}`);
  now = await dtoOf(id);
  assert(now.tacticDays.find((d) => d.date === "2026-06-20").rows[0].spot === "remote newer edit", "same-client continuation overwrote remote newer edit");

  // Legacy/pre-SG-02 clients cannot silently bypass protection: missing writer
  // metadata is rejected, and valid metadata without changed-scope metadata is
  // a no-op rather than an array overwrite.
  let missingMetadataRejected = false;
  try {
    await applyProtectedTacticWrite({ eventId: id, user: owner, body: { tacticDays: clone(now.tacticDays) } });
  } catch (e) {
    missingMetadataRejected = e.status === 400;
  }
  assert(missingMetadataRejected, "legacy client missing writer metadata was not rejected");
  const beforeBypass = await dtoOf(id);
  const bypass = await writeDays(owner, clone(beforeBypass.tacticDays).map((d, i) => i === 0 ? { ...d, note: "unmarked bypass" } : d), [], clientA, "bypass-attempt");
  assert(bypass.kind === "none" || bypass.kind === "applied", `unexpected unmarked write result ${bypass.kind}`);
  const afterBypass = await dtoOf(id);
  assert(afterBypass.tacticDays[0].note !== "unmarked bypass", "unchanged-scope metadata bypassed protection");
  assert(afterBypass.tacticDays[0]._v === beforeBypass.tacticDays[0]._v, "unmarked write advanced a scope version");

  // Publish toggle creates an explicit milestone revision even inside edit-coalescing time.
  const pubBase = await dtoOf(id);
  const pubDays = pubBase.tacticDays.map((d) => d.date === "2026-06-20" ? { ...d, published: true } : d);
  const pub = await writeDays(owner, pubDays, [String(pubDays.find((d) => d.date === "2026-06-20")._sid)], clientA, "publish");
  assert(pub.kind === "applied", `publish failed: ${pub.kind}`);
  const pubRev = await TacticRevision.findOne({ eventId: id, scopeType: "tactic-day", reason: "publish", status: "committed" }).lean();
  assert(pubRev, "publish milestone revision missing");
  const pubSnap = decodeTacticSnapshot(pubRev.snapshot);
  assert(pubSnap && !pubSnap.published, "publish snapshot is not the pre-publish scope");

  // Delete is destructive and checkpointed; re-add is a new structure scope.
  const delBase = await dtoOf(id);
  const victim = delBase.tacticDays.find((d) => d.date === "2026-06-21");
  const remaining = delBase.tacticDays.filter((d) => d.date !== "2026-06-21");
  const del = await writeDays(owner, remaining, [], clientA, "delete", {
    tacticDayDeletedScopes: [{ sid: victim._sid, key: victim._key, baseVersion: victim._v }],
  });
  assert(del.kind === "applied", `delete failed: ${del.kind}`);
  now = await dtoOf(id);
  assert(!now.tacticDays.some((d) => d.date === "2026-06-21"), "deleted day still present");
  const delRev = await TacticRevision.findOne({ eventId: id, scopeType: "tactic-day", reason: "destructive", status: "committed" }).sort({ createdAt: -1 }).lean();
  assert(delRev, "destructive deletion checkpoint missing");
  assert(decodeTacticSnapshot(delRev.snapshot)?.rows?.[0]?.spot === "independent race B", "deletion snapshot missing pre-delete rows");

  const addBase = await dtoOf(id);
  const bare = { date: "", label: "100K", rows: [{ id: "r3", spot: "Finish", photographer: "CC" }], callTime: "", note: "" };
  const added = withTacticScopeMeta(id, "tactic-day", tacticDayKey(bare), bare);
  const addDays = [...clone(addBase.tacticDays), added];
  const add = await writeDays(owner, addDays, [String(added._sid)], clientA, "add");
  assert(add.kind === "applied", `add failed: ${add.kind}`);
  now = await dtoOf(id);
  assert(now.tacticDays.some((d) => d.label === "100K" && d._v === 1), "added custom tab missing/versioned incorrectly");

  // Co-leader and admin can write; unrelated users are rejected before mutation.
  const adminDays = clone((await dtoOf(id)).tacticDays);
  adminDays[0] = { ...adminDays[0], note: "admin note" };
  const adm = await writeDays(admin, adminDays, [String(adminDays[0]._sid)], clientC, "admin");
  assert(adm.kind === "applied", `admin write failed: ${adm.kind}`);
  const beforeOut = await dtoOf(id);
  const outDays = clone(beforeOut.tacticDays);
  outDays[0] = { ...outDays[0], note: "outsider" };
  let denied = false;
  try {
    await writeDays(outsider, outDays, [String(outDays[0]._sid)], clientC, "denied");
  } catch (e) {
    denied = e.status === 404;
  }
  assert(denied, "unrelated user write was not rejected");
  assert((await dtoOf(id)).tacticDays[0].note === "admin note", "unrelated user mutated content");

  // ── HYROX scoped fixture ──
  const hx = await Event.create({
    ownerId: ownerDoc._id,
    ownerAcronym: "OWN",
    teamLeaders: [coDoc._id],
    name: "HYROX concurrency fixture",
    type: "HYROX",
    date: "2026-07-04",
    endDate: "2026-07-05",
    hyrox: [
      { date: "2026-07-04", callTime: "", published: false, tactic: { shifts: [], switchGroups: [], breaks: [] } },
      { date: "2026-07-05", callTime: "", published: false, tactic: { shifts: [], switchGroups: [], breaks: [] } },
    ],
  });
  const hxid = String(hx._id);
  const hx0 = await dtoOf(hxid);
  assert(hx0.hyrox.length === 2 && hx0.hyrox.every((d) => d._sid && d._v === 0), "HYROX metadata missing");
  const hxA = clone(hx0.hyrox);
  hxA[0] = { ...hxA[0], note: "day one note" };
  const hxWriteA = await applyProtectedTacticWrite({ eventId: hxid, user: owner, body: {
    hyrox: hxA, hyroxChanged: [String(hxA[0]._sid)], writeClientId: clientA, writeMutationId: mid("hxa"),
  }});
  assert(hxWriteA.kind === "applied", `HYROX day1 write failed: ${hxWriteA.kind}`);
  const hxB = clone(hx0.hyrox);
  hxB[1] = { ...hxB[1], callTime: "07:30" };
  const hxWriteB = await applyProtectedTacticWrite({ eventId: hxid, user: coleader, body: {
    hyrox: hxB, hyroxChanged: [String(hxB[1]._sid)], writeClientId: clientB, writeMutationId: mid("hxb"),
  }});
  assert(hxWriteB.kind === "applied", `HYROX independent write failed: ${hxWriteB.kind}`);
  const hxNow = await dtoOf(hxid);
  assert(hxNow.hyrox[0].note === "day one note" && hxNow.hyrox[1].callTime === "07:30", "HYROX independent edits not preserved");
  assert(!JSON.stringify(serializePublicEvent(await Event.findById(hxid))).includes('"_w"'), "HYROX public metadata leak");

  // ── Legacy flat tactic fixture ──
  const flat = await Event.create({
    ownerId: ownerDoc._id,
    ownerAcronym: "OWN",
    teamLeaders: [coDoc._id],
    name: "Legacy flat fixture",
    type: "Triathlon",
    date: "2026-08-01",
    tactic: [{ id: "fr1", spot: "Bike", photographer: "AA" }],
  });
  const fid = String(flat._id);
  const flatRows = [{ id: "fr1", spot: "Bike", photographer: "AA", note: "first" }];
  const flatBody = { tactic: flatRows, tacticBaseVersion: 0, writeClientId: clientA, writeMutationId: mid("flat1") };
  const flat1 = await applyProtectedTacticWrite({ eventId: fid, user: owner, body: flatBody });
  assert(flat1.kind === "applied", `legacy flat write failed: ${flat1.kind}`);
  assert((await dtoOf(fid)).tacticVersion === 1, "legacy tactic did not version");
  assert((await applyProtectedTacticWrite({ eventId: fid, user: owner, body: clone(flatBody) })).kind === "duplicate", "legacy exact retry not duplicate");
  const flat2 = await applyProtectedTacticWrite({ eventId: fid, user: owner, body: {
    tactic: [{ id: "fr1", spot: "Bike", photographer: "AA", note: "second" }],
    tacticBaseVersion: 0, writeClientId: clientA, writeMutationId: mid("flat2"),
  }});
  assert(flat2.kind === "applied", `legacy same-client continuation failed: ${flat2.kind}`);
  const flatStale = await applyProtectedTacticWrite({ eventId: fid, user: coleader, body: {
    tactic: [{ id: "fr1", spot: "Bike", photographer: "BB", note: "remote stale" }],
    tacticBaseVersion: 0, writeClientId: clientB, writeMutationId: mid("flatstale"),
  }});
  assert(flatStale.kind === "conflict", `legacy stale write did not conflict: ${flatStale.kind}`);
  const flatPubBase = await dtoOf(fid);
  const flatPub = await applyProtectedTacticWrite({ eventId: fid, user: owner, body: {
    tacticPublished: true,
    tacticBaseVersion: flatPubBase.tacticVersion,
    writeClientId: clientA,
    writeMutationId: mid("flatpub"),
  }});
  assert(flatPub.kind === "applied", `legacy publish failed: ${flatPub.kind}`);
  assert(await TacticRevision.exists({ eventId: fid, scopeType: "legacy", reason: "publish", status: "committed" }), "legacy publish checkpoint missing");
  const flatPublicJson = JSON.stringify(serializePublicEvent(await Event.findById(fid)));
  assert(!flatPublicJson.includes("tacticVersion") && !flatPublicJson.includes("tacticWriter") && !flatPublicJson.includes("tacticMutationId"), "legacy public DTO leaks tactic concurrency metadata");

  // ── Recovery protocol: pending orphans delete, acknowledged pendings commit ──
  const snap = encodeTacticSnapshot({ rows: [], published: false });
  await TacticRevision.create({
    eventId: id, scopeType: "tactic-day", scopeKey: "fake-orphan", scopeLabel: "orphan",
    reason: "edit", actorId: owner.id, actorAcronym: "OWN", mutationId: "mut-orphan-000001",
    baseVersion: 0, resultVersion: 1, ...snap, status: "pending",
    createdAt: new Date(Date.now() - 10 * 60 * 1000),
  });
  const acks = (await Event.findById(id).lean()).tacticMutationAcks;
  const ackedMutation = acks[acks.length - 1];
  await TacticRevision.create({
    eventId: id, scopeType: "tactic-day", scopeKey: "fake-committed", scopeLabel: "committed",
    reason: "edit", actorId: owner.id, actorAcronym: "OWN", mutationId: ackedMutation,
    baseVersion: 0, resultVersion: 1, ...snap, status: "pending",
    createdAt: new Date(Date.now() - 10 * 60 * 1000),
  });
  const recBase = await dtoOf(id);
  const recDays = recBase.tacticDays.map((d, i) => i === 0 ? { ...d, note: `recovery ${Date.now()}` } : d);
  const rec = await writeDays(owner, recDays, [String(recDays[0]._sid)], clientA, "recover");
  assert(rec.kind === "applied", `recovery-triggering write failed: ${rec.kind}`);
  assert(!(await TacticRevision.exists({ scopeKey: "fake-orphan" })), "orphaned pending revision was not deleted");
  assert(await TacticRevision.exists({ scopeKey: "fake-committed", status: "committed" }), "acknowledged pending revision was not committed");

  // If an expired-lock race deleted a pending checkpoint just before the event
  // commit landed, the original writer's commit phase can recreate it directly
  // as committed from the same mutation-id/scope identity.
  const doomed = await TacticRevision.create({
    eventId: id, scopeType: "tactic-day", scopeKey: "repair-scope", scopeLabel: "repair",
    reason: "edit", actorId: owner.id, actorAcronym: "OWN", mutationId: "mut-repair-000001",
    baseVersion: 0, resultVersion: 1, ...snap, status: "pending",
  });
  await TacticRevision.deleteOne({ _id: doomed._id });
  await commitTacticRevisionCheckpoints({
    eventId: id,
    mutationId: "mut-repair-000001",
    checkpoints: [{
      scopeType: "tactic-day", scopeKey: "repair-scope", scopeLabel: "repair", reason: "edit",
      actorId: owner.id, actorAcronym: "OWN", baseVersion: 0, resultVersion: 1,
      before: { rows: [{ id: "repair-row" }], published: false },
    }],
  });
  const repaired = await TacticRevision.findOne({ eventId: id, mutationId: "mut-repair-000001", scopeKey: "repair-scope" }).lean();
  assert(repaired?.status === "committed", "commit repair did not recreate checkpoint as committed");
  assert(decodeTacticSnapshot(repaired.snapshot)?.rows?.[0]?.id === "repair-row", "commit repair checkpoint contents incorrect");
  assert((await TacticRevision.countDocuments({ eventId: id, mutationId: "mut-repair-000001", scopeKey: "repair-scope" })) === 1, "commit repair duplicated a checkpoint");

  // Ack pruning must not lose a committed pending checkpoint. The mutation id
  // embedded in the affected scope is independent positive proof even when the
  // bounded acknowledgement ring no longer contains the id.
  const preProofBase = await dtoOf(id);
  const preProofDays = preProofBase.tacticDays.map((d, i) => i === 0 ? { ...d, note: `coalesced proof ${Date.now()}` } : d);
  const preProofWrite = await writeDays(owner, preProofDays, [String(preProofDays[0]._sid)], clientA, "coalesced-proof");
  assert(preProofWrite.kind === "applied", `coalesced proof write failed: ${preProofWrite.kind}`);
  const proofBase = await dtoOf(id);
  const proofScope = proofBase.tacticDays[0];
  assert(!(await TacticRevision.exists({ eventId: id, mutationId: proofScope._m, scopeKey: proofScope._sid })), "coalesced proof write unexpectedly created a revision");
  await TacticRevision.create({
    eventId: id, scopeType: "tactic-day", scopeKey: proofScope._sid, scopeLabel: "ack proof",
    reason: "edit", actorId: owner.id, actorAcronym: "OWN", mutationId: proofScope._m,
    baseVersion: Math.max(0, proofScope._v - 1), resultVersion: proofScope._v,
    ...snap, status: "pending", createdAt: new Date(),
  });
  await Event.updateOne({ _id: id }, { $set: { tacticMutationAcks: [] } });
  const proofDays = proofBase.tacticDays.map((d, i) => i === 1 ? { ...d, note: `ack proof ${Date.now()}` } : d);
  const proofWrite = await writeDays(owner, proofDays, [String(proofDays[1]._sid)], clientA, "ack-proof");
  assert(proofWrite.kind === "applied", `ack-proof triggering write failed: ${proofWrite.kind}`);
  assert(await TacticRevision.exists({ eventId: id, mutationId: proofScope._m, scopeKey: proofScope._sid, status: "committed" }), "pruned-ack pending revision was not recovered from scope proof");

  // ── Retention is bounded per scope/type/reason ──
  for (let i = 0; i < 25; i++) {
    await TacticRevision.create({
      eventId: id, scopeType: "hyrox-day", scopeKey: "retention-scope", scopeLabel: "retention",
      reason: "edit", actorId: owner.id, actorAcronym: "OWN", mutationId: `mut-ret-${String(i).padStart(8, "0")}`,
      baseVersion: i, resultVersion: i + 1, ...encodeTacticSnapshot({ i }), status: "committed",
    });
  }
  await pruneTacticRevisions(id);
  const retained = await TacticRevision.countDocuments({ eventId: id, scopeType: "hyrox-day", scopeKey: "retention-scope", reason: "edit" });
  assert(retained === 20, `retention cap expected 20, got ${retained}`);
  const indexes = await TacticRevision.collection.indexes();
  assert(!indexes.some((x) => x.expireAfterSeconds), "obsolete fixed-age revision TTL index is still declared");

  // Revision snapshots decode and routine edits are coalesced rather than per keystroke.
  assert(!(await TacticRevision.exists({ eventId: id, mutationId: /^mut-a2-/ })), "same-actor rapid routine edit was not coalesced");
  assert(await TacticRevision.exists({ eventId: id, mutationId: /^mut-a1-/ }), "initial routine edit checkpoint missing");
  const totalCommitted = await TacticRevision.countDocuments({ eventId: id, status: "committed" });
  assert(totalCommitted > 0, "no committed revisions");
  assert(!(await TacticRevision.exists({ eventId: id, status: "pending", mutationId: { $in: (await Event.findById(id).lean()).tacticMutationAcks } })), "acknowledged pending revision remains");

  console.log("SG-02 smoke OK", {
    outdoorRevisions: totalCommitted,
    outdoorDays: now.tacticDays.length,
    hyroxVersions: hxNow.hyrox.map((d) => d._v),
    flatVersion: (await dtoOf(fid)).tacticVersion,
    retainedAfterCap: retained,
  });
    expect(totalCommitted).toBeGreaterThan(0);
  }, 30000);
});
