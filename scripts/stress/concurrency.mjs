import mongoose from "mongoose";
import path from "path";
import { existsSync, readFileSync, rmSync } from "fs";
import { addDaysYmd, clone, login, sleep, stats, ymdLocal } from "./lib.mjs";
import { HttpFaultProxy, writeFaults } from "./resilience.mjs";

function statusOf(x) { return x?.res?.status ?? x?.status ?? 0; }
function statuses(xs) { return xs.map(statusOf).sort((a, b) => a - b); }
function dayHasMarker(day, marker) {
  return JSON.stringify(day || {}).includes(marker);
}
function eventDay(doc, type, date) {
  const arr = type === "hyrox" ? doc.hyrox : doc.tacticDays;
  return (arr || []).find((d) => d.date === date);
}

export class ConcurrencyHarness {
  constructor(runtime) {
    this.rt = runtime;
    this.results = [];
  }
  record(name, pass, details = {}) {
    this.results.push({ name, pass: !!pass, at: new Date().toISOString(), ...details });
    return pass;
  }
  eventUsers(ev) {
    const users = this.rt.eventUsers.get(ev.id) || [];
    if (users.length < 2) throw new Error(`event ${ev.id} lacks two TL sessions`);
    return users;
  }
  async doc(id) {
    return this.rt.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(id) });
  }
  pickOutdoorMultiDay() {
    return this.rt.outdoor().find((e) => e.endDate && e.endDate > e.date) || this.rt.outdoor()[0];
  }
  pickHyrox() { return this.rt.hyrox()[0]; }

  async sameScopeOutdoor() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const base = await this.rt.getEvent(u1, ev, 100);
    const midA = this.rt.newMutation("same-a");
    const midB = this.rt.newMutation("same-b");
    const [a, b] = await Promise.all([
      this.rt.patchOutdoorTactic(u1, ev, 100, { baseEvent: clone(base), dayIndex: 0, mutationId: midA, notePrefix: "race-same-a", expect409: true }),
      this.rt.patchOutdoorTactic(u2, ev, 101, { baseEvent: clone(base), dayIndex: 0, mutationId: midB, notePrefix: "race-same-b", expect409: true }),
    ]);
    const doc = await this.doc(ev.id);
    const day = eventDay(doc, "outdoor", base.tacticDays[0].date);
    const hasA = dayHasMarker(day, midA), hasB = dayHasMarker(day, midB);
    const okCount = [a, b].filter((x) => statusOf(x) >= 200 && statusOf(x) < 300).length;
    const falseSuccess = (statusOf(a) < 300 && statusOf(a) >= 200 && !hasA) || (statusOf(b) < 300 && statusOf(b) >= 200 && !hasB);
    return this.record("outdoor.same-scope.two-instances", okCount === 1 && hasA !== hasB && !falseSuccess, {
      statuses: statuses([a, b]), markerA: hasA, markerB: hasB, okCount,
      interpretation: "same day scope is CAS-protected; exactly one writer may commit and the other receives an explicit conflict/lock response",
    });
  }


  async repeatedSameScopeMatrix() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const rounds = [];
    for (let round = 0; round < 10; round++) {
      const base = await this.rt.getEvent(u1, ev, 430 + round * 2);
      const midA = this.rt.newMutation(`matrix-a-${round}`);
      const midB = this.rt.newMutation(`matrix-b-${round}`);
      const delayA = Math.floor(this.rt.rnd() * 3);
      const delayB = Math.floor(this.rt.rnd() * 3);
      const writeA = async () => { await sleep(delayA); return this.rt.patchOutdoorTactic(u1, ev, 430 + round * 2, { baseEvent: clone(base), dayIndex: 0, mutationId: midA, notePrefix: "matrix-a", expect409: true }); };
      const writeB = async () => { await sleep(delayB); return this.rt.patchOutdoorTactic(u2, ev, 431 + round * 2, { baseEvent: clone(base), dayIndex: 0, mutationId: midB, notePrefix: "matrix-b", expect409: true }); };
      const [a, b] = await Promise.all([writeA(), writeB()]);
      const doc = await this.doc(ev.id);
      const day = eventDay(doc, "outdoor", base.tacticDays[0].date);
      const hasA = dayHasMarker(day, midA), hasB = dayHasMarker(day, midB);
      const pair = [statusOf(a), statusOf(b)];
      const falseSuccess = (statusOf(a) === 200 && !hasA) || (statusOf(b) === 200 && !hasB);
      rounds.push({
        statuses: pair.sort((x, y) => x - y), delayA, delayB, hasA, hasB,
        pass: pair.filter((x) => x === 200).length === 1 && pair.filter((x) => x === 409).length === 1 && hasA !== hasB && !falseSuccess,
      });
    }
    return this.record("outdoor.same-scope.repeated-two-instance-matrix", rounds.every((r) => r.pass), {
      rounds: rounds.length, passed: rounds.filter((r) => r.pass).length, details: rounds,
      interpretation: "ten synchronized same-scope races are repeated across both independent application instances with database verification after every round; this is evidence beyond a single lucky rerun, though no finite test can prove absence of all races",
    });
  }

  async differentDaysOutdoor() {
    const ev = this.pickOutdoorMultiDay();
    if (!(ev.endDate > ev.date)) return this.record("outdoor.different-days", false, { skipped: "fixture has one day" });
    const [u1, u2] = this.eventUsers(ev);
    const base = await this.rt.getEvent(u1, ev, 102);
    const midA = this.rt.newMutation("diff-a");
    const midB = this.rt.newMutation("diff-b");
    const [a, b] = await Promise.all([
      this.rt.patchOutdoorTactic(u1, ev, 102, { baseEvent: clone(base), dayIndex: 0, mutationId: midA, notePrefix: "race-diff-a", expect409: true }),
      this.rt.patchOutdoorTactic(u2, ev, 103, { baseEvent: clone(base), dayIndex: 1, mutationId: midB, notePrefix: "race-diff-b", expect409: true }),
    ]);
    const doc = await this.doc(ev.id);
    const day0 = eventDay(doc, "outdoor", base.tacticDays[0].date);
    const day1 = eventDay(doc, "outdoor", base.tacticDays[1].date);
    const pass = statusOf(a) === 200 && statusOf(b) === 200 && dayHasMarker(day0, midA) && dayHasMarker(day1, midB);
    return this.record("outdoor.different-days.two-instances", pass, { statuses: statuses([a, b]) });
  }

  async sameScopeThreeEditors() {
    const ev = this.pickOutdoorMultiDay();
    const users = this.eventUsers(ev).slice(0, 3);
    const base = await this.rt.getEvent(users[0], ev, 110);
    const mids = users.map(() => this.rt.newMutation("multi"));
    const rs = await Promise.all(users.map((u, i) =>
      this.rt.patchOutdoorTactic(u, ev, 110 + i, { baseEvent: clone(base), dayIndex: 0, mutationId: mids[i], notePrefix: `race-multi-${i}`, expect409: true })
    ));
    const doc = await this.doc(ev.id);
    const day = eventDay(doc, "outdoor", base.tacticDays[0].date);
    const present = mids.map((mid) => dayHasMarker(day, mid));
    const success = rs.filter((r) => statusOf(r) === 200).length;
    return this.record("outdoor.same-scope.three-editors", success === 1 && present.filter(Boolean).length === 1, {
      statuses: statuses(rs), success, present,
    });
  }

  async duplicateMutationRetry() {
    const ev = this.pickOutdoorMultiDay();
    const [u1] = this.eventUsers(ev);
    const base = await this.rt.getEvent(u1, ev, 120);
    const mid = this.rt.newMutation("dupretry");
    const [a, b] = await Promise.all([
      this.rt.patchOutdoorTactic(u1, ev, 120, { baseEvent: clone(base), dayIndex: 0, mutationId: mid, notePrefix: "duplicate-retry", expect409: true }),
      this.rt.patchOutdoorTactic(u1, ev, 121, { baseEvent: clone(base), dayIndex: 0, mutationId: mid, notePrefix: "duplicate-retry", expect409: true }),
    ]);
    await sleep(200);
    const doc = await this.doc(ev.id);
    const day = eventDay(doc, "outdoor", base.tacticDays[0].date);
    const revCount = await this.rt.db.collection("tacticrevisions").countDocuments({ eventId: new mongoose.Types.ObjectId(ev.id), mutationId: mid });
    const acks = (doc.tacticMutationAcks || []).filter((x) => x === mid).length;
    return this.record("outdoor.duplicate-mutation-retry", statusOf(a) === 200 && statusOf(b) === 200 && dayHasMarker(day, mid) && acks === 1 && revCount <= 1, {
      statuses: statuses([a, b]), revisionDocumentsForMutation: revCount, ackCount: acks,
    });
  }

  async autosaveVersusPublish() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const base = await this.rt.getEvent(u1, ev, 130);
    const midA = this.rt.newMutation("autosave");
    const midB = this.rt.newMutation("publish");
    const [edit, publish] = await Promise.all([
      this.rt.patchOutdoorTactic(u1, ev, 130, { baseEvent: clone(base), dayIndex: 0, mutationId: midA, notePrefix: "autosave-race", expect409: true }),
      this.rt.patchOutdoorTactic(u2, ev, 131, { baseEvent: clone(base), dayIndex: 0, mutationId: midB, publish: true, expect409: true }),
    ]);
    const success = [edit, publish].filter((r) => statusOf(r) === 200).length;
    return this.record("outdoor.autosave-vs-publication", success === 1 && [edit, publish].every((r) => statusOf(r) !== 500), {
      statuses: statuses([edit, publish]), success,
    });
  }

  async rapidPublishSequence() {
    const ev = this.pickOutdoorMultiDay();
    const [u1] = this.eventUsers(ev);
    const durations = [];
    const failures = [];
    for (let i = 0; i < 10; i++) {
      const r = await this.rt.patchOutdoorTactic(u1, ev, 140, { dayIndex: 0, publish: true, expect409: true });
      if (r.res) durations.push(r.res.durMs);
      if (r.res?.status !== 200) failures.push(r.res?.status || 0);
    }
    const s = stats(durations);
    const regression = durations.length > 4 && durations[durations.length - 1] > Math.max(1000, durations[0] * 4);
    return this.record("outdoor.rapid-publish-unpublish.sequence", failures.length === 0 && !regression, {
      statuses: failures, latency: s, firstMs: durations[0], lastMs: durations[durations.length - 1],
    });
  }

  async hyroxSameDayShiftRace() {
    let ev = null;
    let base = null;
    const candidates = [...this.rt.hyrox()].sort((a, b) => Number(!!b.large) - Number(!!a.large));
    for (const candidate of candidates) {
      const [probeUser] = this.eventUsers(candidate);
      if (!probeUser) continue;
      const probe = await this.rt.getEvent(probeUser, candidate, 150);
      if ((probe.hyrox?.[0]?.tactic?.shifts || []).length >= 2) {
        ev = candidate;
        base = probe;
        break;
      }
    }
    if (!ev || !base) return this.record("hyrox.same-day.shift-race", false, { skipped: "fixture lacks two shifts" });
    const [u1, u2] = this.eventUsers(ev);
    const midA = this.rt.newMutation("shift-a");
    const midB = this.rt.newMutation("shift-b");
    const [a, b] = await Promise.all([
      this.rt.patchHyroxTactic(u1, ev, 150, { baseEvent: clone(base), dayIndex: 0, shiftIndex: 0, mutationId: midA, notePrefix: "shift-one", expect409: true }),
      this.rt.patchHyroxTactic(u2, ev, 151, { baseEvent: clone(base), dayIndex: 0, shiftIndex: 1, mutationId: midB, notePrefix: "shift-two", expect409: true }),
    ]);
    const success = [a, b].filter((r) => statusOf(r) === 200).length;
    return this.record("hyrox.same-day.shift1-vs-shift2", success === 1, {
      statuses: statuses([a, b]), success,
      interpretation: "the persisted concurrency scope is one HYROX day, so edits to different shifts in that same day are explicitly serialized/conflicted rather than silently merged",
    });
  }


  async rotationApplyVersusJumperEdit() {
    const ev = this.rt.hyrox().find((x) => x.photographerCount >= 10) || this.rt.hyrox()[0];
    const [u1, u2] = this.eventUsers(ev);
    const prep = await this.rt.rotation(u1, ev, 155, { apply: false });
    if (!prep.preview?.ok) {
      return this.record("hyrox.rotation-apply-vs-jumper-pool", false, { previewStatus: prep.preview?.status, error: prep.preview?.text?.slice(0, 200) });
    }
    const jumpers = new Set((prep.config.jumpers || []).flatMap((j) => j.photographers || []));
    const generatedAssignments = (prep.preview.json?.generation?.cells || []).flatMap((c) => c.after || []);
    const generatedJumperAssignments = generatedAssignments.filter((tag) => jumpers.has(tag));
    const mutationId = this.rt.newMutation("rotrace");
    const applyBody = JSON.stringify({
      action: "apply",
      config: prep.config,
      previewKey: prep.preview.json.previewKey,
      resultKey: prep.preview.json.generation.resultFingerprint,
      writeClientId: u1.writeClientId,
      writeMutationId: mutationId,
    });
    const jumperMid = this.rt.newMutation("jumprace");
    const [apply, jumper] = await Promise.all([
      this.rt.req(u1, 155, "test.rotation-apply-race", `/api/events/${ev.id}/hyrox-rotation`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: applyBody, expect409: true,
      }),
      this.rt.patchHyroxTactic(u2, ev, 156, { baseEvent: clone(prep.event), dayIndex: 0, jumper: true, mutationId: jumperMid, expect409: true }),
    ]);
    const applyStatus = apply.status;
    const jumperStatus = jumper.res?.status || 0;
    const explicit = [200, 409].includes(applyStatus) && [200, 409].includes(jumperStatus);
    const exactlyOne = [applyStatus, jumperStatus].filter((s) => s === 200).length === 1;
    return this.record("hyrox.rotation-apply-vs-jumper-pool", explicit && exactlyOne && generatedJumperAssignments.length === 0, {
      statuses: [applyStatus, jumperStatus], exactlyOne,
      generatedJumperAssignments: generatedJumperAssignments.slice(0, 10),
      applyError: apply.json?.error || "", jumperError: jumper.res?.json?.error || "",
    });
  }

  async concurrentOperationalResolve() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const mutationId = this.rt.newMutation("opissue");
    const created = await this.rt.req(u1, 160, "test.operations-create", `/api/events/${ev.id}/operations`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day: ev.date, kind: "issue", text: `Concurrent resolution probe ${mutationId}`, targetType: "none", targetId: "", targetLabel: "", mutationId }),
    });
    if (!created.ok) return this.record("operations.concurrent-resolve", false, { createStatus: created.status, error: created.text.slice(0, 200) });
    const noteId = created.json.note.id;
    const [a, b] = await Promise.all([
      this.rt.req(u1, 160, "test.operations-resolve-a", `/api/events/${ev.id}/operations`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "resolve", noteId }), expect409: true }),
      this.rt.req(u2, 161, "test.operations-resolve-b", `/api/events/${ev.id}/operations`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "resolve", noteId }), expect409: true }),
    ]);
    const final = await this.rt.db.collection("operationalnotes").findOne({ _id: new mongoose.Types.ObjectId(noteId) });
    const success = [a, b].filter((r) => r.status === 200).length;
    return this.record("operations.concurrent-resolve", success === 1 && final?.status === "resolved", {
      statuses: statuses([a, b]), success, finalStatus: final?.status,
    });
  }

  async concurrentDuplicateEvent() {
    const ev = this.pickOutdoorMultiDay();
    const [u1] = this.eventUsers(ev);
    const mutationId = this.rt.newMutation("dupevt");
    const body = JSON.stringify({
      name: `SGSTRESS duplicate race ${mutationId}`,
      date: ev.date, endDate: ev.endDate || ev.date,
      sections: { info: true, briefing: true, roster: true, equipment: true, tactic: true, schedule: true, course: true, checklist: true },
      mutationId,
    });
    const [a, b] = await Promise.all([
      this.rt.req(u1, 170, "test.event-duplicate-a", `/api/events/${ev.id}/duplicate`, { method: "POST", headers: { "Content-Type": "application/json" }, body, expect409: true }),
      this.rt.req(u1, 171, "test.event-duplicate-b", `/api/events/${ev.id}/duplicate`, { method: "POST", headers: { "Content-Type": "application/json" }, body, expect409: true }),
    ]);
    const count = await this.rt.db.collection("events").countDocuments({ duplicateMutationId: mutationId });
    return this.record("events.concurrent-duplication-same-mutation", count === 1 && [a, b].every((r) => r.status === 200 || r.status === 201), {
      statuses: statuses([a, b]), createdCount: count,
    });
  }


  async retentionCleanupVersusReschedule() {
    const eventsCol = this.rt.db.collection("events");
    const revisionsCol = this.rt.db.collection("tacticrevisions");
    const today = ymdLocal(new Date());
    const sufficientlyEnded = addDaysYmd(today, -13);
    const oldRevisionBefore = new Date(Date.now() - 16 * 86400000);
    const grouped = await revisionsCol.aggregate([
      { $match: { status: "committed", createdAt: { $lt: oldRevisionBefore } } },
      { $group: { _id: "$eventId", oldCommitted: { $sum: 1 } } },
      { $sort: { oldCommitted: -1 } },
      { $limit: 30 },
    ]).toArray();
    const candidates = [];
    for (const row of grouped) {
      const ev = await eventsCol.findOne({ _id: row._id, largeFixture: true, status: "completed" });
      if (!ev) continue;
      const end = ev.endDate || ev.date;
      if (end && end <= sufficientlyEnded) candidates.push({ ev, oldCommitted: row.oldCommitted });
      if (candidates.length >= 2) break;
    }
    if (candidates.length < 2) {
      return this.record("retention.cleanup-races-event-reschedule", false, { skipped: "need two expired large events with old committed revisions", candidates: candidates.length });
    }
    const [target, control] = candidates;
    const targetId = String(target.ev._id);
    const owner = await this.rt.db.collection("users").findOne({ _id: target.ev.ownerId }, { projection: { email: 1 } });
    if (!owner?.email) return this.record("retention.cleanup-races-event-reschedule", false, { skipped: "target owner missing" });
    const cookie = await login(this.rt.base(182), owner.email, this.rt.manifest.password, null, "auth.login", "203.0.113.246");
    const user = { email: owner.email, cookie };

    const beforeTarget = await revisionsCol.countDocuments({ eventId: target.ev._id });
    const beforeControl = await revisionsCol.countDocuments({ eventId: control.ev._id });
    const markOnly = async (ev) => {
      const checkedAt = new Date();
      await eventsCol.updateMany({}, { $set: { tacticHistoryRetentionCheckedAt: checkedAt } });
      await eventsCol.updateOne({ _id: ev._id }, { $set: { tacticHistoryRetentionCheckedAt: null } });
    };

    const signalFile = path.join(this.rt.env.outDir, "retention-pause.json");
    try { rmSync(signalFile, { force: true }); } catch {}
    await markOnly(target.ev);
    writeFaults(this.rt.env, { retentionPauseBeforeRevalidateMs: 1800 });
    const cronPromise = this.rt.req(null, 182, "test.retention-cleanup-race-cron", `/api/cron/lifecycle`, {
      headers: { authorization: `Bearer ${this.rt.env.cronSecret()}` }, role: "background",
    });
    let signaled = false;
    for (let i = 0; i < 100 && !signaled; i++) {
      try {
        if (existsSync(signalFile)) {
          const parsed = JSON.parse(readFileSync(signalFile, "utf8"));
          signaled = parsed.eventId === targetId;
        }
      } catch {}
      if (!signaled) await sleep(50);
    }
    const futureDay = addDaysYmd(today, 45);
    const patch = signaled ? await this.rt.req(user, 183, "test.retention-concurrent-reschedule", `/api/events/${targetId}?course=0`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: futureDay, endDate: futureDay }), role: "tl",
    }) : { status: 0, error: "retention pause signal not observed" };
    const cron = await cronPromise;
    writeFaults(this.rt.env, {});
    const afterTarget = await revisionsCol.countDocuments({ eventId: target.ev._id });

    await markOnly(control.ev);
    const controlCron = await this.rt.req(null, 184, "test.retention-cleanup-control", `/api/cron/lifecycle`, {
      headers: { authorization: `Bearer ${this.rt.env.cronSecret()}` }, role: "background",
    });
    const afterControl = await revisionsCol.countDocuments({ eventId: control.ev._id });
    const targetRetention = cron.json?.revisionRetention || {};
    const controlRetention = controlCron.json?.revisionRetention || {};
    const pass = signaled && patch.status === 200 && cron.status === 200
      && targetRetention.enabled === true && (targetRetention.deletedRevisions || 0) === 0
      && afterTarget === beforeTarget
      && controlCron.status === 200 && (controlRetention.deletedRevisions || 0) > 0
      && afterControl < beforeControl;
    return this.record("retention.cleanup-races-event-reschedule", pass, {
      signaled, patchStatus: patch.status, cronStatus: cron.status,
      target: {
        eventId: targetId, before: beforeTarget, after: afterTarget,
        oldCommittedRevisions: target.oldCommitted,
        retention: targetRetention,
      },
      control: {
        eventId: String(control.ev._id), before: beforeControl, after: afterControl,
        oldCommittedRevisions: control.oldCommitted,
        retention: controlRetention,
      },
      interpretation: "the synchronized pause is after eligibility selection and immediately before the retention revalidation/delete boundary; a reschedule landing in that window must abort deletion, while the unrescheduled control proves the same fixture is genuinely cleanup-eligible",
    });
  }

  async lifecycleDuringTacticWrite() {
    const ev = this.pickOutdoorMultiDay();
    const [u1] = this.eventUsers(ev);
    const cron = this.rt.req(null, 180, "test.cron-during-write", `/api/cron/lifecycle`, {
      headers: { authorization: `Bearer ${this.rt.env.cronSecret()}` }, role: "background",
    });
    const write = await Promise.all([
      cron,
      this.rt.patchOutdoorTactic(u1, ev, 180, { dayIndex: 0, notePrefix: "cron-race", expect409: true }),
    ]);
    return this.record("lifecycle.cron-during-active-write", write[0].status === 200 && [200, 409].includes(write[1].res?.status), {
      statuses: statuses(write.map((x) => x.res || x)),
    });
  }



  async restoreVersusConcurrentEdit() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const setupMid = this.rt.newMutation("restorebase");
    const setup = await this.rt.patchOutdoorTactic(u1, ev, 410, { dayIndex: 0, mutationId: setupMid, notePrefix: "restore-setup", expect409: true });
    if (setup.res?.status !== 200) return this.record("outdoor.restore-vs-concurrent-edit", false, { setupStatus: setup.res?.status });
    await sleep(250);
    const base = await this.rt.getEvent(u1, ev, 410);
    const day = base.tacticDays?.[0];
    const sid = String(day?._sid || "");
    const baseVersion = Number(day?._v || 0);
    const history = await this.rt.req(u1, 410, "test.restore-history", `/api/events/${ev.id}/tactic-revisions?limit=5&scopeType=tactic-day&scopeKey=${encodeURIComponent(sid)}`, { role: "tl" });
    const revision = (history.json?.revisions || [])[0];
    if (!revision?.id) return this.record("outdoor.restore-vs-concurrent-edit", false, { skipped: "setup write produced no restorable committed revision", historyStatus: history.status });
    const restoreMid = this.rt.newMutation("restorewrite");
    const editMid = this.rt.newMutation("restoreedit");
    const restoreBody = JSON.stringify({
      confirm: true, baseVersion,
      writeClientId: u1.writeClientId,
      writeMutationId: restoreMid,
    });
    const [restore, edit] = await Promise.all([
      this.rt.req(u1, 411, "test.restore-race", `/api/events/${ev.id}/tactic-revisions/${revision.id}/restore`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: restoreBody, expect409: true,
      }),
      this.rt.patchOutdoorTactic(u2, ev, 412, { baseEvent: clone(base), dayIndex: 0, mutationId: editMid, notePrefix: "restore-race-edit", expect409: true }),
    ]);
    const doc = await this.doc(ev.id);
    const finalDay = eventDay(doc, "outdoor", day.date);
    const hasSetup = dayHasMarker(finalDay, setupMid);
    const hasEdit = dayHasMarker(finalDay, editMid);
    const statusesPair = [restore.status, edit.res?.status || 0];
    const successCount = statusesPair.filter((x) => x === 200).length;
    const explicit = statusesPair.every((x) => [200, 409].includes(x));
    const restoreWon = restore.status === 200 && !hasSetup && !hasEdit;
    const editWon = edit.res?.status === 200 && hasSetup && hasEdit;
    return this.record("outdoor.restore-vs-concurrent-edit", explicit && successCount === 1 && (restoreWon || editWon), {
      statuses: statuses(statusesPair.map((x) => ({ status: x }))), successCount,
      restoreWon, editWon, hasSetup, hasEdit, revisionId: revision.id,
      interpretation: "restore and an in-flight same-scope edit use the same protected write path; exactly one may commit and the loser must receive an explicit conflict",
    });
  }

  async outOfOrderStaleWrite() {
    const ev = this.pickOutdoorMultiDay();
    const [u1, u2] = this.eventUsers(ev);
    const base = await this.rt.getEvent(u1, ev, 420);
    const proxy = new HttpFaultProxy(this.env?.apps?.[0]?.base || this.rt.env.apps[0].base);
    const proxyBase = await proxy.start();
    try {
      proxy.setFaults({ latencyMs: 350, dropRate: 0 });
      const staleMid = this.rt.newMutation("staleorder");
      const newerMid = this.rt.newMutation("newerorder");
      const stalePromise = this.rt.patchOutdoorTactic(u1, ev, 420, {
        baseEvent: clone(base), dayIndex: 0, mutationId: staleMid, notePrefix: "out-of-order-stale", expect409: true,
        fetchOptions: { base: proxyBase },
      });
      await sleep(40);
      const newer = await this.rt.patchOutdoorTactic(u2, ev, 421, {
        baseEvent: clone(base), dayIndex: 0, mutationId: newerMid, notePrefix: "out-of-order-newer", expect409: true,
      });
      const stale = await stalePromise;
      const doc = await this.doc(ev.id);
      const finalDay = eventDay(doc, "outdoor", base.tacticDays[0].date);
      const hasStale = dayHasMarker(finalDay, staleMid);
      const hasNewer = dayHasMarker(finalDay, newerMid);
      return this.record("outdoor.out-of-order-stale-write-rejected", newer.res?.status === 200 && stale.res?.status === 409 && hasNewer && !hasStale, {
        statuses: [newer.res?.status || 0, stale.res?.status || 0], hasNewer, hasStale,
        interpretation: "a delayed request carrying an older scope version may finish after a newer write, but its stale content must not overwrite the newer committed state",
      });
    } finally {
      await proxy.close();
    }
  }

  async sharedVenueNatCameraCheckBurst() {
    const ev = [...this.rt.hyrox()].sort((a, b) => (b.photographerCount || 0) - (a.photographerCount || 0))[0];
    const count = Math.min(30, ev?.photographerCount || 0);
    if (!ev || count < 24) return this.record("camera-check.shared-venue-nat-burst", false, { skipped: "fixture lacks a 24+ photographer HYROX event" });
    const photographers = ev.photographers.slice(-count);
    const natIp = "198.51.100.240";
    const rs = await Promise.all(photographers.map((p, i) =>
      this.rt.submitCameraCheck(ev, p.acronym, 200 + i, natIp).then((x) => x.res)
    ));
    const successes = rs.filter((r) => r?.status === 200).length;
    const rateLimited = rs.filter((r) => r?.status === 429).length;
    const created = await this.rt.db.collection("camerachecksubmissions").countDocuments({
      source: ev.id, acronym: { $in: photographers.map((p) => p.acronym) },
    });
    return this.record("camera-check.shared-venue-nat-burst", successes === count && rateLimited === 0 && created >= count, {
      photographers: count, statuses: statuses(rs), successes, rateLimited, persistedSubmissions: created,
      interpretation: "photographers at one venue commonly share one public IP; first-time per-roster check-ins must not be treated as an IP abuse burst",
    });
  }


  async cameraCheckCooldownExpected() {
    const ev = [...this.rt.hyrox()].sort((a, b) => (b.photographerCount || 0) - (a.photographerCount || 0))[0];
    const acronym = ev?.photographers?.[ev.photographers.length - 1]?.acronym;
    if (!ev || !acronym) return this.record("camera-check.immediate-duplicate-cooldown", false, { skipped: "missing HYROX roster" });
    const col = this.rt.db.collection("camerachecksubmissions");
    const before = await col.countDocuments({ source: ev.id, acronym });
    const retry = await this.rt.submitCameraCheck(ev, acronym, 240, "198.51.100.240", { expectedLimited: true });
    const after = await col.countDocuments({ source: ev.id, acronym });
    return this.record("camera-check.immediate-duplicate-cooldown", retry.res?.status === 429 && after === before, {
      status: retry.res?.status, persistedBefore: before, persistedAfter: after,
      interpretation: "an immediate same-photographer resubmission is an expected bounded 429 and must not create a duplicate review item; interrupted-response retries remain covered by GPX idempotency and protected tactic mutation ids",
    });
  }

  async simultaneousGpxSamePosition() {
    let ev = null, acr = "", target = null;
    for (const candidate of this.rt.outdoor()) {
      for (const p of candidate.photographers || []) {
        const t = this.rt.gpx.get(candidate.id)?.byAcronym.get(p.acronym);
        if (t && (t.nearestOtherAssignmentM || 0) >= 160) {
          ev = candidate; acr = p.acronym; target = t;
          break;
        }
      }
      if (target) break;
    }
    if (!ev && this.rt.outdoor()[0]) {
      ev = this.rt.outdoor()[0];
      acr = ev.photographers[0]?.acronym;
      target = this.rt.gpx.get(ev.id)?.byAcronym.get(acr);
    }
    if (!ev || !acr || !target) return this.record("gpx.concurrent-same-position", false, { skipped: "no deterministic target" });
    const [setupUser] = this.eventUsers(ev);
    const setupEvent = await this.rt.getEvent(setupUser, ev, 188);
    const setupDays = clone(setupEvent.tacticDays || []);
    const setupDay = setupDays.find((d) => d.date === target.day);
    if (!setupDay) return this.record("gpx.concurrent-same-position-attribution", false, { skipped: "target day missing from current event" });
    if (!setupDay.published) {
      setupDay.published = true;
      const publish = await this.rt.req(setupUser, 188, "test.gpx-concurrent-setup-publish", `/api/events/${ev.id}?course=0`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tacticDays: setupDays,
          tacticDayChanged: [setupDay._sid],
          writeClientId: setupUser.writeClientId,
          writeMutationId: this.rt.newMutation("gpxpub"),
        }),
      });
      if (publish.status !== 200) {
        return this.record("gpx.concurrent-same-position-attribution", false, { setupPublishStatus: publish.status, error: publish.text?.slice(0, 200) });
      }
    }
    const before = (await this.doc(ev.id)).locationLogs?.filter((l) => l.acronym === acr && l.tacticRowId === target.rowId).length || 0;
    const baseBody = { acronym: acr, type: "camera", lat: target.lat, lng: target.lng, accuracy: 10 };
    // First perform the same automatic probe a real client performs. Dense
    // tactics may legitimately require one confirmation; subsequent retried
    // submissions then carry that explicit row confirmation.
    const probe = await this.rt.req(null, 189, "test.gpx-concurrent-probe", `/api/public/spot-log/${ev.slug}`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.19" }, body: JSON.stringify(baseBody), expect409: true,
    });
    const confirmBody = JSON.stringify({ ...baseBody, confirmRowId: target.rowId });
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      this.rt.req(null, 190 + i, "test.gpx-concurrent", `/api/public/spot-log/${ev.slug}`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": `198.51.100.${20 + i}` }, body: confirmBody,
      })
    ));
    const doc = await this.doc(ev.id);
    const logs = (doc.locationLogs || []).filter((l) => l.acronym === acr && l.tacticRowId === target.rowId);
    const added = logs.length - before;
    const seqs = logs.map((l) => `${l.day}|${l.tacticRowId}|${l.type}|${l.seq}`);
    const uniqueSeqs = new Set(seqs).size;
    const successful = rs.filter((r) => r.status === 200).length;
    const probeSuccess = probe.status === 200 ? 1 : 0;
    const distinctPass = successful === rs.length && added === successful + probeSuccess && uniqueSeqs === seqs.length;

    // A real photographer client preserves one mutation id across retries. Race
    // that exact retry shape across both application processes: every response
    // may be successful, but the database must contain exactly one entry and it
    // must be attributed to the confirmed row.
    const retryMutationId = this.rt.newMutation("gpxrace");
    const retryBody = JSON.stringify({ ...baseBody, confirmRowId: target.rowId, clientMutationId: retryMutationId });
    const retryRs = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      this.rt.req(null, 210 + i, "test.gpx-concurrent-idempotent-retry", `/api/public/spot-log/${ev.slug}`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": `198.51.100.${40 + i}` }, body: retryBody,
      })
    ));
    const retryDoc = await this.doc(ev.id);
    const retryLogs = (retryDoc.locationLogs || []).filter((l) => l.clientMutationId === retryMutationId);
    const retryStatuses = statuses(retryRs);
    const replayCount = retryRs.filter((r) => r.json?.idempotentReplay === true).length;
    const retryPass = retryStatuses.every((s) => s === 200) && retryLogs.length === 1
      && retryLogs[0]?.acronym === acr && retryLogs[0]?.tacticRowId === target.rowId && retryLogs[0]?.day === target.day;
    return this.record("gpx.concurrent-same-position-attribution", distinctPass && retryPass, {
      probeStatus: probe.status, statuses: statuses(rs), before, after: logs.length, successful,
      duplicateLogicalSequences: seqs.length - uniqueSeqs,
      sampleLabels: logs.slice(-8).map((l) => l.label),
      idempotentRetryStatuses: retryStatuses, idempotentReplayResponses: replayCount,
      idempotentRetryCommittedRows: retryLogs.length,
      idempotentRetryAttribution: retryLogs[0] ? {
        acronym: retryLogs[0].acronym, day: retryLogs[0].day, tacticRowId: retryLogs[0].tacticRowId,
        positionId: retryLogs[0].positionId, label: retryLogs[0].label,
      } : null,
      expectedAttribution: { acronym: acr, day: target.day, tacticRowId: target.rowId, positionId: target.positionId },
    });
  }

  async postScenarioInvariants() {
    await sleep(1000);
    const locks = await this.rt.db.collection("tacticwritelocks").find({}).toArray();
    const now = Date.now();
    const badLocks = locks.filter((l) => !l.expiresAt || new Date(l.expiresAt).getTime() < now || new Date(l.expiresAt).getTime() > now + 20_000);
    const pending = await this.rt.db.collection("tacticrevisions").countDocuments({ status: "pending" });
    return this.record("invariants.locks-and-pending-revisions", badLocks.length === 0 && pending === 0, {
      lockCount: locks.length, badLocks: badLocks.length, pendingRevisionCount: pending,
    });
  }

  async runAll() {
    const tests = [
      ["sameScopeOutdoor", () => this.sameScopeOutdoor()],
      ["repeatedSameScopeMatrix", () => this.repeatedSameScopeMatrix()],
      ["differentDaysOutdoor", () => this.differentDaysOutdoor()],
      ["sameScopeThreeEditors", () => this.sameScopeThreeEditors()],
      ["duplicateMutationRetry", () => this.duplicateMutationRetry()],
      ["autosaveVersusPublish", () => this.autosaveVersusPublish()],
      ["rapidPublishSequence", () => this.rapidPublishSequence()],
      ["hyroxSameDayShiftRace", () => this.hyroxSameDayShiftRace()],
      ["rotationApplyVersusJumperEdit", () => this.rotationApplyVersusJumperEdit()],
      ["concurrentOperationalResolve", () => this.concurrentOperationalResolve()],
      ["concurrentDuplicateEvent", () => this.concurrentDuplicateEvent()],
      ["retentionCleanupVersusReschedule", () => this.retentionCleanupVersusReschedule()],
      ["lifecycleDuringTacticWrite", () => this.lifecycleDuringTacticWrite()],
      ["restoreVersusConcurrentEdit", () => this.restoreVersusConcurrentEdit()],
      ["outOfOrderStaleWrite", () => this.outOfOrderStaleWrite()],
      ["sharedVenueNatCameraCheckBurst", () => this.sharedVenueNatCameraCheckBurst()],
      ["cameraCheckCooldownExpected", () => this.cameraCheckCooldownExpected()],
      ["simultaneousGpxSamePosition", () => this.simultaneousGpxSamePosition()],
    ];
    for (const [name, fn] of tests) {
      try { await fn(); }
      catch (e) { this.record(name, false, { harnessError: e instanceof Error ? e.message : String(e) }); }
    }
    await this.postScenarioInvariants();
    return this.results;
  }
}
