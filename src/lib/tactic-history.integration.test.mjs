import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** SG-03 isolated MongoDB integration regression. Requires the same throwaway
    localhost harness as SG-02; the suite drops its target database. */
const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
// Parallel vitest workers share the supplied host database when the raw URI is
// reused. Give every file its own throwaway database — still positively
// verified as a local sg02 database — so file ordering can never interfere.
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-tactic-history`;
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
let serializeEvent;
let serializePublicEvent;
let applyProtectedTacticWrite;
let listTacticRevisions;
let getTacticRevisionDetail;
let restoreTacticRevision;
let connectDB;

suite("SG-03 tactic history and restore (isolated MongoDB)", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    ({ Event, TacticRevision, User } = await import("./models"));
    ({ serializeEvent, serializePublicEvent } = await import("./serialize"));
    ({ applyProtectedTacticWrite } = await import("./tactic-write"));
    ({ listTacticRevisions, getTacticRevisionDetail, restoreTacticRevision } = await import("./tactic-history"));
    ({ connectDB } = await import("./db"));
    await connectDB();
    await mongoose.connection.db.dropDatabase();
  }, 20000);

  afterAll(async () => { if (mongoose) await mongoose.disconnect(); });

  it("lists, compares, restores, retries and protects scoped history", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    let seq = 0;
    const mid = (tag) => `mut-${tag}-${String(++seq).padStart(8, "0")}`;
    const ownerDoc = await User.create({ name: "Owner TL", acronym: "OWN", email: "h-own@example.com", passwordHash: "x" });
    const coDoc = await User.create({ name: "Co TL", acronym: "COL", email: "h-co@example.com", passwordHash: "x" });
    const adminDoc = await User.create({ name: "Admin", acronym: "ADM", email: "h-adm@example.com", passwordHash: "x", role: "admin" });
    const outDoc = await User.create({ name: "Outsider", acronym: "OUT", email: "h-out@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "OWN", role: "team_leader" };
    const coleader = { id: String(coDoc._id), acronym: "COL", role: "team_leader" };
    const admin = { id: String(adminDoc._id), acronym: "ADM", role: "admin" };
    const outsider = { id: String(outDoc._id), acronym: "OUT", role: "team_leader" };
    const clientA = "client-history-a";
    const clientB = "client-history-b";
    const dtoOf = async (id) => serializeEvent(await Event.findById(id));
    const writeDays = (eventId, user, days, changed, client, tag, extra = {}) =>
      applyProtectedTacticWrite({ eventId, user, body: { tacticDays: days, tacticDayChanged: changed, writeClientId: client, writeMutationId: mid(tag), ...extra } });

    const ev = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "OWN",
      teamLeaders: [coDoc._id],
      name: "History outdoor fixture",
      type: "Triathlon",
      date: "2026-06-20",
      endDate: "2026-06-21",
      tacticDays: [
        { date: "2026-06-20", rows: [{ id: "r1", spot: "Swim", photographer: "AA", ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "" }] },
        { date: "2026-06-21", rows: [{ id: "r2", spot: "Run", photographer: "CC", ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "" }] },
      ],
    });
    const id = String(ev._id);
    let now = await dtoOf(id);
    const day1 = () => now.tacticDays.find((d) => d.date === "2026-06-20");
    const day2 = () => now.tacticDays.find((d) => d.date === "2026-06-21");

    // v1 assignment edit (checkpoint contains AA), v2 routine note edit coalesced.
    let days = now.tacticDays.map((d) => d.date === "2026-06-20" ? { ...d, rows: [{ ...d.rows[0], photographer: "BB" }] } : d);
    assert((await writeDays(id, owner, days, [String(day1()._sid)], clientA, "h-edit")).kind === "applied");
    now = await dtoOf(id);
    days = now.tacticDays.map((d) => d.date === "2026-06-20" ? { ...d, note: "note after assignment" } : d);
    assert((await writeDays(id, owner, days, [String(day1()._sid)], clientA, "h-note")).kind === "applied");
    now = await dtoOf(id);

    // v3 publish checkpoint; v1/v2/v3 numbering is per scope.
    days = now.tacticDays.map((d) => d.date === "2026-06-20" ? { ...d, published: true } : d);
    assert((await writeDays(id, owner, days, [String(day1()._sid)], clientA, "h-publish")).kind === "applied");
    now = await dtoOf(id);
    assert(day1()._v === 3 && day1().published === true, "fixture publication/version incorrect");

    // Independent day edit is preserved through later restores.
    days = now.tacticDays.map((d) => d.date === "2026-06-21" ? { ...d, rows: [{ ...d.rows[0], photographer: "DD" }] } : d);
    assert((await writeDays(id, coleader, days, [String(day2()._sid)], clientB, "h-ind")).kind === "applied");
    now = await dtoOf(id);

    // List: permissions, filters, bounded pagination, scope options and no snapshots.
    const list = await listTacticRevisions({ eventId: id, user: owner, query: { limit: "2" } });
    assert(list.revisions.length === 2 && list.hasMore && list.nextCursor, "bounded first page incorrect");
    assert(list.scopes.some((s) => s.scopeType === "tactic-day" && s.scopeKey === day1()._sid && s.currentVersion === 3), "scope option/current version missing");
    assert(!list.revisions.some((r) => "snapshot" in r), "list leaks snapshots");
    const page2 = await listTacticRevisions({ eventId: id, user: owner, query: { limit: "2", cursor: list.nextCursor } });
    assert(page2.revisions.length >= 1 && !page2.revisions.some((r) => list.revisions.some((x) => x.id === r.id)), "cursor pagination duplicated entries");
    const filtered = await listTacticRevisions({ eventId: id, user: coleader, query: { scopeType: "tactic-day", scopeKey: day1()._sid, reason: "publish", limit: "10" } });
    assert(filtered.revisions.length === 1 && filtered.revisions[0].reason === "publish", "scope/reason filter incorrect");
    assert((await listTacticRevisions({ eventId: id, user: admin, query: {} })).revisions.length >= 2, "admin cannot list history");
    let denied = false;
    try { await listTacticRevisions({ eventId: id, user: outsider, query: {} }); } catch (e) { denied = e.status === 404; }
    assert(denied, "unrelated user listed history");

    // Detail and restore enforce the same owner/co-leader/admin boundary.
    const anyRevision = await TacticRevision.findOne({ eventId: id, status: "committed" }).lean();
    denied = false;
    try { await getTacticRevisionDetail({ eventId: id, user: outsider, revisionId: String(anyRevision._id) }); } catch (e) { denied = e.status === 404; }
    assert(denied, "unrelated user read revision detail");
    denied = false;
    try { await restoreTacticRevision({ eventId: id, user: outsider, revisionId: String(anyRevision._id), baseVersion: 0, writeClientId: clientB, writeMutationId: mid("denied-restore") }); } catch (e) { denied = e.status === 404; }
    assert(denied, "unrelated user invoked restore");

    // Detail compares checkpoint → current and exposes structured entries, not raw JSON.
    const editRev = filtered.revisions[0].reason === "publish"
      ? (await TacticRevision.findOne({ eventId: id, scopeKey: day1()._sid, reason: "edit" }).sort({ createdAt: 1 }).lean())
      : null;
    assert(editRev, "initial edit checkpoint missing");
    const detail = await getTacticRevisionDetail({ eventId: id, user: owner, revisionId: String(editRev._id) });
    assert(!("snapshot" in detail), "detail leaks raw snapshot JSON");
    const photogDiff = detail.diff.find((x) => x.label === "Swim" && x.field === "Photographer");
    assert(photogDiff?.before === "AA" && photogDiff?.after === "BB", `photographer diff incorrect ${JSON.stringify(photogDiff)}`);
    assert(detail.diff.some((x) => x.field === "Publication flag" || x.field === "Day note"), "meaningful config diff missing");
    assert(detail.current.published === true && detail.current.version === 3, "detail current metadata incorrect");

    // Stale restore is rejected before mutation.
    let stale = null;
    try {
      await restoreTacticRevision({ eventId: id, user: owner, revisionId: String(editRev._id), baseVersion: 2, writeClientId: clientA, writeMutationId: mid("stale-restore") });
    } catch (e) { stale = e; }
    assert(stale?.status === 409, `stale restore did not conflict: ${stale?.status}`);
    assert((await dtoOf(id)).tacticDays.find((d) => d.date === "2026-06-20")._v === 3, "stale restore mutated the scope");

    // Successful restore: checkpoint before-state returns, publication and independent day are preserved.
    const restored = await restoreTacticRevision({ eventId: id, user: owner, revisionId: String(editRev._id), baseVersion: 3, writeClientId: clientA, writeMutationId: mid("restore-one") });
    assert(restored.restored === true, "restore did not apply");
    now = await dtoOf(id);
    assert(day1().rows[0].photographer === "AA" && !day1().rows[0].note && day1().published === true, "restore content/publication incorrect");
    assert(day2().rows[0].photographer === "DD", "restore overwrote independent day");
    assert(day1()._v === 4 && day2()._v === 1, `restore versions wrong ${day1()._v}/${day2()._v}`);
    const restoreRev = await TacticRevision.findOne({ eventId: id, scopeKey: day1()._sid, reason: "restore", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(restoreRev, "restore revision missing");
    assert(restoreRev.changeSummary?.total > 0, "restore change summary missing");

    // Exact retry with the same mutation id is acknowledged without another version/revision.
    const retryRevisionId = String((await TacticRevision.findOne({ eventId: id, scopeKey: day1()._sid, reason: "publish" }).sort({ createdAt: -1 }).lean())._id);
    const retryMutation = mid("restore-retry");
    const retryBase = day1()._v;
    const first = await restoreTacticRevision({ eventId: id, user: owner, revisionId: retryRevisionId, baseVersion: retryBase, writeClientId: clientA, writeMutationId: retryMutation });
    assert(first.restored === true, "first retry restore did not apply");
    const afterFirst = await dtoOf(id);
    const versionAfterFirst = afterFirst.tacticDays.find((d) => d.date === "2026-06-20")._v;
    const countAfterFirst = await TacticRevision.countDocuments({ eventId: id, scopeKey: day1()._sid });
    const second = await restoreTacticRevision({ eventId: id, user: owner, revisionId: retryRevisionId, baseVersion: retryBase, writeClientId: clientA, writeMutationId: retryMutation });
    assert(second.duplicate === true, "exact restore retry was not deduplicated");
    now = await dtoOf(id);
    assert(day1()._v === versionAfterFirst, "restore retry advanced version");
    assert((await TacticRevision.countDocuments({ eventId: id, scopeKey: day1()._sid })) === countAfterFirst, "restore retry duplicated revision");

    // Deleted scopes: out-of-range re-add is rejected, in-range re-add returns hidden.
    now = await dtoOf(id);
    const victim = day2();
    const del = await writeDays(id, owner, now.tacticDays.filter((d) => d.date !== "2026-06-21"), [], clientA, "delete-day", {
      tacticDayDeletedScopes: [{ sid: victim._sid, key: victim._key, baseVersion: victim._v }],
    });
    assert(del.kind === "applied", `delete failed ${del.kind}`);
    const destructiveRev = await TacticRevision.findOne({ eventId: id, scopeKey: victim._sid, reason: "destructive", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(destructiveRev, "delete checkpoint missing");
    await Event.updateOne({ _id: id }, { $set: { endDate: "2026-06-20" } });
    let unsafeReadd = null;
    try {
      await restoreTacticRevision({ eventId: id, user: owner, revisionId: String(destructiveRev._id), baseVersion: 0, writeClientId: clientA, writeMutationId: mid("unsafe-readd") });
    } catch (e) { unsafeReadd = e; }
    assert(unsafeReadd?.status === 400, "out-of-range deleted day was re-added");
    await Event.updateOne({ _id: id }, { $set: { endDate: "2026-06-21" } });
    const readded = await restoreTacticRevision({ eventId: id, user: owner, revisionId: String(destructiveRev._id), baseVersion: 0, writeClientId: clientA, writeMutationId: mid("safe-readd") });
    assert(readded.restored === true, "safe deleted-day restore did not apply");
    now = await dtoOf(id);
    const readdedDay = now.tacticDays.find((d) => d.date === "2026-06-21");
    assert(readdedDay?.rows?.[0]?.photographer === "DD" && readdedDay.published === false && readdedDay._v === 1, "re-added day content/visibility/version incorrect");

    // HYROX history detail and restore use the same scoped infrastructure.
    const hx = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "OWN",
      teamLeaders: [coDoc._id],
      name: "History HYROX fixture",
      type: "HYROX",
      date: "2026-07-04",
      hyrox: [{ date: "2026-07-04", callTime: "", published: false, tactic: { shifts: [[{ station: "SkiErg", photographers: ["AA"], ls: [], cover: [], breaks: [] }]], switchGroups: [], breaks: [] } }],
    });
    const hxid = String(hx._id);
    let hxNow = await dtoOf(hxid);
    const hxDay = () => hxNow.hyrox[0];
    const hxDays = [{ ...hxDay(), note: "hyrox note" }];
    const hxWrite = await applyProtectedTacticWrite({ eventId: hxid, user: owner, body: { hyrox: hxDays, hyroxChanged: [String(hxDay()._sid)], writeClientId: clientA, writeMutationId: mid("hx-edit") } });
    assert(hxWrite.kind === "applied", "HYROX edit failed");
    const hxRev = await TacticRevision.findOne({ eventId: hxid, scopeType: "hyrox-day", status: "committed" }).lean();
    assert(hxRev, "HYROX revision missing");
    const hxDetail = await getTacticRevisionDetail({ eventId: hxid, user: owner, revisionId: String(hxRev._id) });
    assert(hxDetail.diff.some((x) => x.field === "Day note"), "HYROX day-note diff missing");
    hxNow = await dtoOf(hxid);
    const hxRestore = await restoreTacticRevision({ eventId: hxid, user: owner, revisionId: String(hxRev._id), baseVersion: hxDay()._v, writeClientId: clientA, writeMutationId: mid("hx-restore") });
    assert(hxRestore.restored === true, "HYROX restore failed");
    assert((await dtoOf(hxid)).hyrox[0].note !== "hyrox note", "HYROX restore content incorrect");

    // Legacy events: empty history first, then protected flat restore; publication remains current.
    const flat = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "OWN",
      name: "History legacy fixture",
      type: "Triathlon",
      date: "2026-08-01",
      tactic: [{ id: "fr1", spot: "Bike", photographer: "AA", ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "" }],
    });
    const fid = String(flat._id);
    const emptyList = await listTacticRevisions({ eventId: fid, user: owner, query: {} });
    assert(emptyList.revisions.length === 0 && emptyList.scopes.some((s) => s.scopeType === "legacy" && s.revisionCount === 0), "legacy empty state incorrect");
    const flatRows = [{ id: "fr1", spot: "Bike", photographer: "BB", ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "" }];
    assert((await applyProtectedTacticWrite({ eventId: fid, user: owner, body: { tactic: flatRows, tacticBaseVersion: 0, writeClientId: clientA, writeMutationId: mid("flat-edit") } })).kind === "applied");
    assert((await applyProtectedTacticWrite({ eventId: fid, user: owner, body: { tacticPublished: true, tacticBaseVersion: 1, writeClientId: clientA, writeMutationId: mid("flat-pub") } })).kind === "applied");
    const flatRev = await TacticRevision.findOne({ eventId: fid, scopeType: "legacy", reason: "edit", status: "committed" }).lean();
    const flatRestore = await restoreTacticRevision({ eventId: fid, user: owner, revisionId: String(flatRev._id), baseVersion: 2, writeClientId: clientA, writeMutationId: mid("flat-restore") });
    assert(flatRestore.restored === true, "legacy restore failed");
    const flatNow = await dtoOf(fid);
    assert(flatNow.tactic[0].photographer === "AA" && flatNow.tacticPublished === true, "legacy restore content/publication incorrect");

    // No private metadata appears in public DTOs after history/restore operations.
    const publicJson = JSON.stringify(serializePublicEvent(await Event.findById(id)));
    for (const token of ['"_sid"', '"_key"', '"_v"', '"_w"', '"_m"', "tacticWriter", "tacticMutationId"]) {
      assert(!publicJson.includes(token), `public DTO leaks ${token}`);
    }

    expect(true).toBe(true);
  }, 30000);


  it("keeps newly created and coalesced outdoor/HYROX change summaries accurate", async () => {
    const assert = (x, msg) => { if (!x) throw new Error(msg); };
    let seq = 10000;
    const mid = (tag) => `mut-sum-${tag}-${String(++seq).padStart(8, "0")}`;
    const ownerDoc = await User.create({ name: "Summary Owner", acronym: "SUM", email: "summary-owner@example.com", passwordHash: "x" });
    const owner = { id: String(ownerDoc._id), acronym: "SUM", role: "team_leader" };
    const client = "client-summary-regression";
    const dtoOf = async (id) => serializeEvent(await Event.findById(id));
    const row = (id, spot, photographer = "", extra = {}) => ({
      id, spot, photographer, ls: "", lens: "", arrival: "", finish: "", mapLink: "", note: "", color: "", ...extra,
    });

    // Outdoor: assignment + note edits coalesce into one checkpoint, and the
    // checkpoint summary is the exact cumulative diff from its immutable
    // before-state rather than only the first keystroke/autosave.
    const outdoor = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "SUM",
      name: "Summary outdoor fixture",
      type: "Triathlon",
      date: "2026-09-05",
      endDate: "2026-09-05",
      tacticDays: [{ date: "2026-09-05", rows: [row("or1", "Swim", "AA")] }],
    });
    const oid = String(outdoor._id);
    let now = await dtoOf(oid);
    const oday = () => now.tacticDays[0];
    const writeOutdoor = (days, tag, extra = {}) => applyProtectedTacticWrite({
      eventId: oid,
      user: owner,
      body: {
        tacticDays: days,
        tacticDayChanged: [String(days[0]._sid)],
        writeClientId: client,
        writeMutationId: mid(tag),
        ...extra,
      },
    });

    let days = now.tacticDays.map((d) => ({ ...d, rows: [{ ...d.rows[0], photographer: "BB" }] }));
    assert((await writeOutdoor(days, "out-assignment")).kind === "applied", "outdoor assignment write failed");
    now = await dtoOf(oid);
    days = now.tacticDays.map((d) => ({ ...d, note: "seeded note" }));
    assert((await writeOutdoor(days, "out-note")).kind === "applied", "outdoor note write failed");
    now = await dtoOf(oid);
    let editRevisions = await TacticRevision.find({ eventId: oid, scopeKey: oday()._sid, reason: "edit", status: "committed" }).lean();
    assert(editRevisions.length === 1, `outdoor routine edits did not coalesce into one checkpoint (${editRevisions.length})`);
    const outdoorEdit = editRevisions[0];
    assert(outdoorEdit.resultVersion === 2, `coalesced outdoor resultVersion not advanced: ${outdoorEdit.resultVersion}`);
    assert(outdoorEdit.changeSummary?.total === 2, `cumulative outdoor summary incorrect ${JSON.stringify(outdoorEdit.changeSummary)}`);
    assert(outdoorEdit.changeSummary.changed === 2, "outdoor assignment/note changes missing from summary");
    assert(outdoorEdit.changeSummary.highlights.some((h) => h.includes("Swim") && h.includes("Photographer")), "outdoor assignment highlight missing");
    assert(outdoorEdit.changeSummary.highlights.some((h) => h.includes("Day note")), "outdoor note highlight missing");

    // Structural and publication writes are meaningful boundaries and carry
    // their own concise summaries rather than hiding inside the routine edit.
    days = now.tacticDays.map((d) => ({
      ...d,
      categories: [{ id: "cat-kids", name: "Kids race", rows: [row("or2", "Kids finish", "CC")] }],
    }));
    assert((await writeOutdoor(days, "out-structure")).kind === "applied", "outdoor structural write failed");
    now = await dtoOf(oid);
    const structureRev = await TacticRevision.findOne({ eventId: oid, scopeKey: oday()._sid, reason: "structure", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(structureRev?.changeSummary?.structure >= 1 && structureRev.changeSummary.total >= 1, `outdoor structural summary missing ${JSON.stringify(structureRev?.changeSummary)}`);
    days = now.tacticDays.map((d) => ({ ...d, published: true }));
    assert((await writeOutdoor(days, "out-publish")).kind === "applied", "outdoor publish write failed");
    now = await dtoOf(oid);
    const publishRev = await TacticRevision.findOne({ eventId: oid, scopeKey: oday()._sid, reason: "publish", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(publishRev?.changeSummary?.changed >= 1 && publishRev.changeSummary.highlights.some((h) => h.includes("Publication flag")), `outdoor publication summary missing ${JSON.stringify(publishRev?.changeSummary)}`);
    const outdoorList = await listTacticRevisions({ eventId: oid, user: owner, query: { scopeType: "tactic-day", scopeKey: oday()._sid, limit: "10" } });
    assert(outdoorList.revisions.length === 3 && outdoorList.revisions.every((r) => r.changeSummary && r.changeSummary.total > 0), `history API did not serialize outdoor summaries ${JSON.stringify(outdoorList.revisions.map((r) => r.changeSummary))}`);

    // Legacy flat outdoor tactics use the same coalesced cumulative repair path.
    const flat = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "SUM",
      name: "Summary legacy outdoor fixture",
      type: "Triathlon",
      date: "2026-09-06",
      tactic: [row("lr1", "Bike", "AA")],
    });
    const fid = String(flat._id);
    const writeFlat = (rows, baseVersion, tag, extra = {}) => applyProtectedTacticWrite({
      eventId: fid,
      user: owner,
      body: { tactic: rows, tacticBaseVersion: baseVersion, writeClientId: client, writeMutationId: mid(tag), ...extra },
    });
    assert((await writeFlat([row("lr1", "Bike", "BB")], 0, "flat-assignment")).kind === "applied", "legacy assignment write failed");
    assert((await writeFlat([row("lr1", "Bike", "BB", { note: "legacy note" })], 1, "flat-note")).kind === "applied", "legacy note write failed");
    const flatEdits = await TacticRevision.find({ eventId: fid, scopeType: "legacy", reason: "edit", status: "committed" }).lean();
    assert(flatEdits.length === 1 && flatEdits[0].resultVersion === 2, `legacy edits did not coalesce correctly ${flatEdits.length}/${flatEdits[0]?.resultVersion}`);
    assert(flatEdits[0].changeSummary?.total === 2 && flatEdits[0].changeSummary.highlights.some((h) => h.includes("Note")), `legacy cumulative summary incorrect ${JSON.stringify(flatEdits[0].changeSummary)}`);
    assert((await applyProtectedTacticWrite({
      eventId: fid,
      user: owner,
      body: { tacticPublished: true, tacticBaseVersion: 2, writeClientId: client, writeMutationId: mid("flat-publish") },
    })).kind === "applied", "legacy publication write failed");
    const flatPublish = await TacticRevision.findOne({ eventId: fid, scopeType: "legacy", reason: "publish", status: "committed" }).lean();
    assert(flatPublish?.changeSummary?.changed >= 1 && flatPublish.changeSummary.highlights.some((h) => h.includes("Publication flag")), `legacy publication summary missing ${JSON.stringify(flatPublish?.changeSummary)}`);

    // HYROX: reproduce the observed SG-02 → SG-03 coalescing regression by
    // removing the first checkpoint summary (the old persisted shape), then
    // applying a new same-actor edit inside the coalescing window. The write
    // must repair that checkpoint with an exact cumulative diff; it must not
    // fabricate summaries for untouched historical checkpoints.
    const hx = await Event.create({
      ownerId: ownerDoc._id,
      ownerAcronym: "SUM",
      name: "Summary HYROX fixture",
      type: "HYROX",
      date: "2026-09-12",
      endDate: "2026-09-12",
      hyrox: [{
        date: "2026-09-12",
        callTime: "",
        published: false,
        tactic: {
          shifts: [[{ station: "SkiErg", photographers: ["AA"], ls: [], cover: [], breaks: [] }]],
          switchGroups: [],
          breaks: [],
        },
      }],
    });
    const hid = String(hx._id);
    let hxNow = await dtoOf(hid);
    const hxDay = () => hxNow.hyrox[0];
    const writeHx = (day, tag) => applyProtectedTacticWrite({
      eventId: hid,
      user: owner,
      body: { hyrox: [day], hyroxChanged: [String(day._sid)], writeClientId: client, writeMutationId: mid(tag) },
    });

    let day = JSON.parse(JSON.stringify(hxDay()));
    day.tactic.shifts[0][0].photographers = ["BB"];
    assert((await writeHx(day, "hx-assignment")).kind === "applied", "HYROX assignment write failed");
    hxNow = await dtoOf(hid);
    const firstHxRev = await TacticRevision.findOne({ eventId: hid, scopeKey: hxDay()._sid, reason: "edit", status: "committed" }).lean();
    assert(firstHxRev?.changeSummary?.total === 1, "initial HYROX assignment summary missing");
    await TacticRevision.updateOne({ _id: firstHxRev._id }, { $set: { changeSummary: null } });

    day = JSON.parse(JSON.stringify(hxDay()));
    day.note = "updated HYROX note";
    assert((await writeHx(day, "hx-note")).kind === "applied", "HYROX note write failed");
    hxNow = await dtoOf(hid);
    const hxEditRevisions = await TacticRevision.find({ eventId: hid, scopeKey: hxDay()._sid, reason: "edit", status: "committed" }).lean();
    assert(hxEditRevisions.length === 1, `HYROX edits did not coalesce into one checkpoint (${hxEditRevisions.length})`);
    const repaired = hxEditRevisions[0];
    assert(String(repaired._id) === String(firstHxRev._id), "HYROX coalescing created an unexpected duplicate checkpoint");
    assert(repaired.resultVersion === 2, `coalesced HYROX resultVersion not advanced: ${repaired.resultVersion}`);
    assert(repaired.changeSummary?.total === 2, `repaired cumulative HYROX summary incorrect ${JSON.stringify(repaired.changeSummary)}`);
    assert(repaired.changeSummary.highlights.some((h) => h.includes("Photographers")), "HYROX assignment highlight missing after coalescing");
    assert(repaired.changeSummary.highlights.some((h) => h.includes("Day note")), "HYROX note highlight missing after coalescing");

    // HYROX structural and publication milestones receive their own summaries.
    day = JSON.parse(JSON.stringify(hxDay()));
    day.tactic.shifts.push([{ station: "SkiErg", photographers: ["CC"], ls: [], cover: [], breaks: [] }]);
    assert((await writeHx(day, "hx-structure")).kind === "applied", "HYROX structural write failed");
    hxNow = await dtoOf(hid);
    const hxStructureRev = await TacticRevision.findOne({ eventId: hid, scopeKey: hxDay()._sid, reason: "structure", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(hxStructureRev?.changeSummary?.structure >= 1, `HYROX structural summary missing ${JSON.stringify(hxStructureRev?.changeSummary)}`);
    day = JSON.parse(JSON.stringify(hxDay()));
    day.published = true;
    assert((await writeHx(day, "hx-publish")).kind === "applied", "HYROX publish write failed");
    hxNow = await dtoOf(hid);
    const hxPublishRev = await TacticRevision.findOne({ eventId: hid, scopeKey: hxDay()._sid, reason: "publish", status: "committed" }).sort({ createdAt: -1 }).lean();
    assert(hxPublishRev?.changeSummary?.changed >= 1 && hxPublishRev.changeSummary.highlights.some((h) => h.includes("Publication flag")), `HYROX publication summary missing ${JSON.stringify(hxPublishRev?.changeSummary)}`);

    // The list API serializes the same bounded summaries consumed by the drawer.
    const list = await listTacticRevisions({ eventId: hid, user: owner, query: { scopeType: "hyrox-day", scopeKey: hxDay()._sid, limit: "10" } });
    assert(list.revisions.length >= 3 && list.revisions.every((r) => r.changeSummary && r.changeSummary.total > 0), `history API did not serialize HYROX summaries ${JSON.stringify(list.revisions.map((r) => r.changeSummary))}`);

    // An untouched old checkpoint remains honestly unavailable; unrelated
    // writes never invent a summary for it.
    const untouched = await TacticRevision.create({
      eventId: hid,
      scopeType: "hyrox-day",
      scopeKey: "untouched-old-scope",
      scopeLabel: "Old checkpoint",
      schemaVersion: 1,
      reason: "edit",
      actorId: owner.id,
      actorAcronym: "SUM",
      mutationId: mid("untouched-old"),
      baseVersion: 0,
      resultVersion: 1,
      snapshot: firstHxRev.snapshot,
      snapshotBytes: firstHxRev.snapshotBytes,
      storedBytes: firstHxRev.storedBytes,
      changeSummary: null,
      status: "committed",
    });
    day = JSON.parse(JSON.stringify(hxDay()));
    day.note = "another newer note";
    assert((await writeHx(day, "hx-unrelated")).kind === "applied", "unrelated HYROX write failed");
    const untouchedAfter = await TacticRevision.findById(untouched._id).lean();
    assert(untouchedAfter.changeSummary === null, "an untouched historical checkpoint was fabricated/backfilled");

    expect(true).toBe(true);
  }, 30000);
});
