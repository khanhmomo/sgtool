import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Event-relative revision-retention integration regression. Requires the
    throwaway localhost MongoDB harness; the suite drops its target database. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-tactic-retention`;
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
let TacticRevision;
let User;
let connectDB;
let applyProtectedTacticWrite;
let encodeTacticSnapshot;
let cleanupTacticHistoryForEvent;
let scanTacticHistoryRetention;
let tacticHistoryRetentionInfo;
let listTacticRevisions;

suite("event-relative tactic history retention (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, TacticRevision, User } = await import("./models"));
    ({ connectDB } = await import("./db"));
    ({ applyProtectedTacticWrite } = await import("./tactic-write"));
    ({ encodeTacticSnapshot } = await import("./tactic-revisions"));
    ({ cleanupTacticHistoryForEvent, scanTacticHistoryRetention, tacticHistoryRetentionInfo } = await import("./tactic-retention"));
    ({ listTacticRevisions } = await import("./tactic-history"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("expires eligible history on event-local schedule while preserving recovery, late edits, and event data", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Retention Owner", acronym: "RET", email: "retention-owner@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "RET", role: "team_leader" };
    const row = { id: "r1", spot: "Swim", photographer: "AA", ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "" };
    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "RET",
      name: "Retention outdoor fixture",
      type: "Triathlon",
      date: "2020-06-08",
      endDate: "2020-06-10",
      venue: { lat: 52.52, lng: 13.405 },
      tacticDays: [{ date: "2020-06-08", rows: [row] }],
    });
    const id = String(ev._id);
    const info = tacticHistoryRetentionInfo(ev, new Date("2020-06-21T00:00:00Z"));
    assert(info.certain && info.expiresOn === "2020-06-21" && info.expired, `fixture expiration incorrect ${JSON.stringify(info)}`);
    assert(info.expiresAt.toISOString() === "2020-06-20T22:00:00.000Z", `Berlin expiration instant incorrect ${info.expiresAt?.toISOString()}`);

    // Create one real protected-write revision, then age it into the event's
    // retention window. The write itself proves current event data still uses
    // the normal concurrency path.
    const firstDto = JSON.parse(JSON.stringify(await Event.findById(id).lean()));
    const day = firstDto.tacticDays[0];
    const { withTacticScopeMeta, tacticDayKey } = await import("./tactic-meta");
    const meta = withTacticScopeMeta(id, "tactic-day", tacticDayKey(day), day);
    const proper = { ...meta, rows: [{ ...row, photographer: "BB" }] };
    const realWrite = await applyProtectedTacticWrite({
      eventId: id,
      user: owner,
      body: { tacticDays: [proper], tacticDayChanged: [String(meta._sid)], writeClientId: "retention-client", writeMutationId: "retention-mutation-1" },
    });
    assert(realWrite.kind === "applied", `protected fixture write failed: ${realWrite.kind}`);
    const oldRev = await TacticRevision.findOne({ eventId: id, status: "committed" }).lean();
    assert(oldRev, "fixture revision missing");

    const beforeExpiry = new Date("2020-06-15T12:00:00Z");
    await TacticRevision.collection.updateOne({ _id: oldRev._id }, { $set: { createdAt: beforeExpiry, updatedAt: beforeExpiry } });

    const snap = encodeTacticSnapshot({ rows: [row], published: false });
    const mkRev = async (mutationId, status, createdAt, updatedAt) => {
      const doc = await TacticRevision.create({
        eventId: id,
        scopeType: "tactic-day",
        scopeKey: `retention-${mutationId}`,
        scopeLabel: "Retention fixture",
        schemaVersion: 1,
        reason: "edit",
        actorId: owner.id,
        actorAcronym: "RET",
        mutationId,
        baseVersion: 0,
        resultVersion: 1,
        ...snap,
        status,
      });
      await TacticRevision.collection.updateOne({ _id: doc._id }, { $set: { createdAt, updatedAt } });
      return doc;
    };

    const now = new Date("2020-06-20T22:02:00Z");
    // A recent pending revision is write-recovery state and must survive this pass.
    const recentPending = await mkRev("retention-pending-recent", "pending", beforeExpiry, new Date(now.getTime() - 3 * 60000));
    // A recently committed checkpoint may still be finishing its acknowledgement
    // or summary update; it is deferred until the grace expires.
    const recentCommitted = await mkRev("retention-committed-recent", "committed", beforeExpiry, new Date(now.getTime() - 3 * 60000));
    // A checkpoint created after the event-relative expiration is new late-edit
    // recovery history and is intentionally outside this purge generation. The
    // UTC clock date is still Jun 20 here, but it is already Jun 21 in Berlin;
    // the late-edit boundary must use the event-local effective write day.
    const postExpiry = await mkRev("retention-post-expiry", "committed", new Date("2020-06-20T22:01:00Z"), new Date("2020-06-20T22:01:00Z"));
    // A checkpoint created just before the boundary but committed/coalesced
    // just after it is also late-edit recovery state. The effective write time,
    // not merely creation time, determines its recovery generation.
    const boundaryCrossing = await mkRev("retention-boundary-crossing", "committed", new Date("2020-06-20T21:50:00Z"), new Date("2020-06-20T22:01:00Z"));

    const first = await cleanupTacticHistoryForEvent(id, now);
    assert(first.action === "expired" && first.deletedRevisions >= 1, `first cleanup did not expire old history ${JSON.stringify(first)}`);
    assert(!(await TacticRevision.exists({ _id: oldRev._id })), "eligible pre-expiration committed revision survived");
    assert(await TacticRevision.exists({ _id: recentPending._id }), "recent pending write-recovery revision was deleted");
    assert(await TacticRevision.exists({ _id: recentCommitted._id }), "recent committed revision was deleted inside write grace");
    assert(await TacticRevision.exists({ _id: postExpiry._id }), "post-expiration late-edit revision was deleted");
    assert(await TacticRevision.exists({ _id: boundaryCrossing._id }), "boundary-crossing recovery revision was deleted by creation time");

    const eventAfter = await Event.findById(id).lean();
    assert(eventAfter.tacticDays?.[0]?.rows?.[0]?.photographer === "BB", "cleanup changed current tactic content");
    assert(eventAfter.name === "Retention outdoor fixture" && eventAfter.date === "2020-06-08", "cleanup changed unrelated event data");

    // Repeat execution is idempotent and concurrent executions cannot double-delete
    // or corrupt anything: overlapping batch selections simply delete zero the second time.
    const again = await cleanupTacticHistoryForEvent(id, now);
    assert(again.deletedRevisions === 0, "repeat cleanup was not idempotent");
    const [c1, c2] = await Promise.all([cleanupTacticHistoryForEvent(id, now), cleanupTacticHistoryForEvent(id, now)]);
    assert(c1.deletedRevisions + c2.deletedRevisions === 0, "concurrent repeat cleanup deleted unexpectedly");

    // Once the write-recovery grace passes, old pending/stale committed artifacts
    // are eligible; late post-expiration history remains preserved and cap-bounded.
    const later = new Date(now.getTime() + 20 * 60000);
    const second = await cleanupTacticHistoryForEvent(id, later);
    assert(second.deletedRevisions >= 2, `grace-expired revisions were not cleaned ${JSON.stringify(second)}`);
    assert(!(await TacticRevision.exists({ _id: recentPending._id })), "stale orphaned pending revision was preserved forever");
    assert(!(await TacticRevision.exists({ _id: recentCommitted._id })), "stale pre-expiration committed revision was preserved forever");
    assert(await TacticRevision.exists({ _id: postExpiry._id }), "post-expiration late-edit revision did not survive");
    assert(await TacticRevision.exists({ _id: boundaryCrossing._id }), "boundary-crossing recovery revision did not survive");

    // Late-edit history is a new recovery generation, not indefinite growth:
    // after the same ten complete event-local calendar days from its creation
    // day, it becomes eligible and is removed automatically.
    const beforeLateExpiry = await cleanupTacticHistoryForEvent(id, new Date("2020-07-01T21:59:00Z"));
    assert(beforeLateExpiry.action === "deferred" && beforeLateExpiry.deletedRevisions === 0, `late-edit generation expired too early ${JSON.stringify(beforeLateExpiry)}`);
    assert(await TacticRevision.exists({ _id: postExpiry._id }), "late-edit revision was deleted before its event-local expiry");
    assert(await TacticRevision.exists({ _id: boundaryCrossing._id }), "boundary-crossing revision was deleted before its event-local expiry");
    const lateExpiryPass = new Date("2020-07-01T22:00:00Z");
    const lateCleanup = await cleanupTacticHistoryForEvent(id, lateExpiryPass);
    assert(lateCleanup.action === "expired" && lateCleanup.deletedRevisions >= 1, `late-edit generation was not expired ${JSON.stringify(lateCleanup)}`);
    assert(!(await TacticRevision.exists({ _id: postExpiry._id })), "late-edit revision was retained indefinitely");
    assert(!(await TacticRevision.exists({ _id: boundaryCrossing._id })), "boundary-crossing revision was retained indefinitely");
    assert((await TacticRevision.countDocuments({ eventId: id })) === 0, "fixture revisions remained after both retention generations expired");

    const purgedEvent = await Event.findById(id).lean();
    assert(purgedEvent.tacticHistoryPurgedAt, "successful purge was not recorded on the event");
    const list = await listTacticRevisions({ eventId: id, user: owner, query: {} });
    assert(list.retention.policy === "event-relative" && list.retention.expiresOn === "2020-06-21", `history API retention payload incorrect ${JSON.stringify(list.retention)}`);
    assert(list.retention.expired === true && list.retention.purgedAt, "history API did not expose expired/purged state");

    // A real edit after the event retention period still uses the protected
    // writer and creates a fresh recovery checkpoint. It is never deleted in
    // the same instant merely because the original event generation expired.
    const postPurgeDto = JSON.parse(JSON.stringify(await Event.findById(id).lean()));
    const postDay = postPurgeDto.tacticDays[0];
    const postMeta = withTacticScopeMeta(id, "tactic-day", tacticDayKey(postDay), postDay);
    const postWrite = await applyProtectedTacticWrite({
      eventId: id,
      user: owner,
      body: {
        tacticDays: [{ ...postMeta, rows: [{ ...row, photographer: "CC" }] }],
        tacticDayChanged: [String(postMeta._sid)],
        writeClientId: "retention-client",
        writeMutationId: "retention-mutation-post-purge",
      },
    });
    assert(postWrite.kind === "applied", `post-expiration protected write failed: ${postWrite.kind}`);
    const postPurgeRevision = await TacticRevision.findOne({ eventId: id, mutationId: "retention-mutation-post-purge", status: "committed" }).lean();
    assert(postPurgeRevision, "post-expiration edit did not create a recovery checkpoint");
    const postList = await listTacticRevisions({ eventId: id, user: owner, query: {} });
    assert(postList.revisions.some((r) => r.lateEdit && r.retentionExpiresOn), `late-edit revision expiration was not exposed ${JSON.stringify(postList.revisions)}`);
    const postPurgeEvent = await Event.findById(id).lean();
    assert(postPurgeEvent.tacticDays?.[0]?.rows?.[0]?.photographer === "CC", "post-expiration tactic content was not preserved");

    expect(true).toBe(true);
  }, 30000);

  it("revalidates reschedules/timezone uncertainty and keeps ongoing events", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    const ownerDoc = await User.create({ name: "Retention Reschedule", acronym: "RES", email: "retention-res@example.com", passwordHash: "x" });
    const mkEvent = async (overrides = {}) => Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "RES",
      name: "Retention reschedule fixture",
      type: "Triathlon",
      date: "2020-07-01",
      endDate: "2020-07-02",
      venue: { lat: 52.52, lng: 13.405 },
      ...overrides,
    });
    const snap = encodeTacticSnapshot({ rows: [], published: false });
    const oldDate = new Date("2020-07-05T00:00:00Z");
    const addOldRevision = async (eventId, tag) => {
      const doc = await TacticRevision.create({
        eventId,
        scopeType: "tactic-day",
        scopeKey: `scope-${tag}`,
        scopeLabel: "Fixture",
        schemaVersion: 1,
        reason: "edit",
        actorId: String(ownerDoc._id),
        actorAcronym: "RES",
        mutationId: `mutation-${tag}`,
        baseVersion: 0,
        resultVersion: 1,
        ...snap,
        status: "committed",
      });
      await TacticRevision.collection.updateOne({ _id: doc._id }, { $set: { createdAt: oldDate, updatedAt: oldDate } });
      return doc;
    };

    // Postponed event: even though the stored/check scan was due, revalidation
    // uses the new final day and does not delete.
    const postponed = await mkEvent({ name: "Postponed fixture" });
    const postponedRev = await addOldRevision(String(postponed._id), "postponed");
    await Event.updateOne({ _id: postponed._id }, { $set: { date: "2020-07-20", endDate: "2020-07-22" } });
    const postponeNow = new Date("2020-07-15T00:00:00Z");
    const postponedResult = await cleanupTacticHistoryForEvent(String(postponed._id), postponeNow);
    assert(postponedResult.action === "deferred", `postponed event cleanup was not deferred: ${JSON.stringify(postponedResult)}`);
    assert(await TacticRevision.exists({ _id: postponedRev._id }), "postponed event history was purged");

    // Extended event: the later endDate moves expiration accordingly. When the
    // event is then rescheduled back into the past, a fresh pass may expire it.
    await Event.updateOne({ _id: postponed._id }, { $set: { date: "2020-07-01", endDate: "2020-07-02" } });
    const expiredNow = new Date("2020-07-20T00:00:00Z");
    const expiredResult = await cleanupTacticHistoryForEvent(String(postponed._id), expiredNow);
    assert(expiredResult.action === "expired" && expiredResult.deletedRevisions === 1, `rescheduled-back cleanup incorrect ${JSON.stringify(expiredResult)}`);
    assert(!(await TacticRevision.exists({ _id: postponedRev._id })), "rescheduled-back eligible revision survived");

    // No reliable coordinates means no timezone certainty: never purge, even
    // when the nominal date is decades in the past.
    const uncertain = await mkEvent({ name: "Uncertain fixture", venue: {} });
    const uncertainRev = await addOldRevision(String(uncertain._id), "uncertain");
    const uncertainResult = await cleanupTacticHistoryForEvent(String(uncertain._id), new Date("2030-01-01T00:00:00Z"));
    assert(uncertainResult.action === "uncertain", `uncertain timezone cleanup action incorrect ${JSON.stringify(uncertainResult)}`);
    assert(await TacticRevision.exists({ _id: uncertainRev._id }), "uncertain-timezone history was purged");

    // Extended event: moving the final day later also moves expiration later.
    const extended = await mkEvent({ name: "Extended fixture" });
    const extendedRev = await addOldRevision(String(extended._id), "extended");
    await Event.updateOne({ _id: extended._id }, { $set: { endDate: "2020-07-05" } });
    const originalBoundary = await cleanupTacticHistoryForEvent(String(extended._id), new Date("2020-07-12T22:00:00Z"));
    assert(originalBoundary.action === "deferred" && originalBoundary.deletedRevisions === 0, `extension did not move expiration ${JSON.stringify(originalBoundary)}`);
    assert(await TacticRevision.exists({ _id: extendedRev._id }), "extended event history was purged at the original boundary");
    const beforeExtendedBoundary = await cleanupTacticHistoryForEvent(String(extended._id), new Date("2020-07-15T21:59:00Z"));
    assert(beforeExtendedBoundary.deletedRevisions === 0, "extended event expired before its event-local boundary");
    const extendedBoundary = await cleanupTacticHistoryForEvent(String(extended._id), new Date("2020-07-15T22:00:00Z"));
    assert(extendedBoundary.action === "expired" && extendedBoundary.deletedRevisions === 1, `extended event did not expire at its revised boundary ${JSON.stringify(extendedBoundary)}`);

    // Ongoing and invalid-schedule events are hard no-delete cases even if a
    // fixture artificially contains old revision timestamps.
    const ongoing = await mkEvent({ name: "Ongoing fixture", date: "2020-07-20", endDate: "2020-07-21" });
    const ongoingRev = await addOldRevision(String(ongoing._id), "ongoing");
    const ongoingResult = await cleanupTacticHistoryForEvent(String(ongoing._id), expiredNow);
    assert(ongoingResult.action === "deferred" && ongoingResult.deletedRevisions === 0, `ongoing event was cleaned ${JSON.stringify(ongoingResult)}`);
    assert(await TacticRevision.exists({ _id: ongoingRev._id }), "ongoing event history was purged");

    const invalidEnd = await mkEvent({ name: "Invalid end fixture" });
    const invalidRev = await addOldRevision(String(invalidEnd._id), "invalid-end");
    await Event.updateOne({ _id: invalidEnd._id }, { $set: { endDate: "2020-99-99" } });
    const invalidResult = await cleanupTacticHistoryForEvent(String(invalidEnd._id), new Date("2030-01-01T00:00:00Z"));
    assert(invalidResult.action === "uncertain" && invalidResult.deletedRevisions === 0, `invalid schedule was cleaned ${JSON.stringify(invalidResult)}`);
    assert(await TacticRevision.exists({ _id: invalidRev._id }), "invalid-schedule history was purged");

    // Concurrent cleaners can select the same batch, but the ID/predicate
    // deletion makes the overlap idempotent: exactly one execution deletes it.
    const concurrent = await mkEvent({ name: "Concurrent cleanup fixture" });
    const concurrentRev = await addOldRevision(String(concurrent._id), "concurrent");
    const [cc1, cc2] = await Promise.all([
      cleanupTacticHistoryForEvent(String(concurrent._id), expiredNow),
      cleanupTacticHistoryForEvent(String(concurrent._id), expiredNow),
    ]);
    assert(cc1.deletedRevisions + cc2.deletedRevisions === 1, `concurrent cleanup was not idempotent ${JSON.stringify([cc1, cc2])}`);
    assert(!(await TacticRevision.exists({ _id: concurrentRev._id })), "concurrent eligible revision survived");

    // Scheduled scan is bounded/idempotent, but destructive deletion requires
    // explicit operator approval. The default deployment posture scans nothing
    // and preserves even otherwise-eligible history.
    const scanFixture = await mkEvent({ name: "Scheduled scan fixture" });
    const scanRev = await addOldRevision(String(scanFixture._id), "scheduled-scan");
    delete process.env.TACTIC_HISTORY_CLEANUP_APPROVED;
    const disabled = await scanTacticHistoryRetention({ now: expiredNow, batch: 10 });
    assert(disabled.enabled === false && disabled.scanned === 0 && disabled.deletedRevisions === 0, `unapproved cleanup was not fully disabled ${JSON.stringify(disabled)}`);
    assert(await TacticRevision.exists({ _id: scanRev._id }), "unapproved scheduled scan deleted history");
    process.env.TACTIC_HISTORY_CLEANUP_APPROVED = "1";
    const scanned = await scanTacticHistoryRetention({ now: expiredNow, batch: 10 });
    assert(scanned.enabled === true && scanned.scanned <= 10, "approved retention scan missing or exceeded its batch bound");
    assert(!(await TacticRevision.exists({ _id: scanRev._id })), `approved scheduled scan did not remove eligible history ${JSON.stringify(scanned)}`);
    const repeat = await scanTacticHistoryRetention({ now: expiredNow, batch: 10 });
    assert(repeat.scanned === 0, `immediate scan repeat was not idempotent: ${JSON.stringify(repeat)}`);
    delete process.env.TACTIC_HISTORY_CLEANUP_APPROVED;
    expect(true).toBe(true);
  }, 30000);
});
