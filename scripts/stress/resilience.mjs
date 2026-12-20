import http from "http";
import path from "path";
import { writeFileSync, readFileSync } from "fs";
import mongoose from "mongoose";
import { sleep, stats } from "./lib.mjs";

function faultPath(env) { return path.join(env.outDir, "faults.json"); }
export function writeFaults(env, value) {
  writeFileSync(faultPath(env), JSON.stringify(value || {}, null, 2));
}
export function readFaults(env) {
  try { return JSON.parse(readFileSync(faultPath(env), "utf8")); } catch { return {}; }
}

/** Client-side network fault proxy. It is deliberately outside the app: the
 * application still sees ordinary HTTP, while the harness can inject latency
 * and hard connection failure without touching third-party infrastructure. */
export class HttpFaultProxy {
  constructor(targetBase) {
    this.target = new URL(targetBase);
    this.latencyMs = 0;
    this.dropRate = 0;
    this.server = null;
    this.port = 0;
  }
  async start() {
    this.server = http.createServer((req, res) => {
      (async () => {
        if (this.dropRate > 0 && Math.random() < this.dropRate) {
          req.socket.destroy();
          return;
        }
        if (this.latencyMs) await sleep(this.latencyMs);
        const headers = { ...req.headers, host: this.target.host };
        const upstream = http.request({
          hostname: this.target.hostname,
          port: this.target.port,
          path: req.url,
          method: req.method,
          headers,
        }, (up) => {
          res.writeHead(up.statusCode || 502, up.headers);
          up.pipe(res);
        });
        upstream.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end("upstream error");
        });
        req.pipe(upstream);
      })().catch(() => {
        if (!res.headersSent) res.writeHead(502);
        res.end("proxy error");
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.port = this.server.address().port;
    return `http://127.0.0.1:${this.port}`;
  }
  setFaults({ latencyMs = this.latencyMs, dropRate = this.dropRate } = {}) {
    this.latencyMs = latencyMs;
    this.dropRate = dropRate;
  }
  async close() {
    if (this.server) await new Promise((r) => this.server.close(() => r()));
  }
}

export class ResilienceHarness {
  constructor(runtime) {
    this.rt = runtime;
    this.env = runtime.env;
    this.results = [];
  }
  record(name, pass, details = {}) {
    this.results.push({ name, pass: !!pass, at: new Date().toISOString(), ...details });
    return pass;
  }
  clearFaults() { writeFaults(this.env, {}); }

  async slowDatabase() {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    writeFaults(this.env, { dbDelayMs: 150 });
    const rs = [];
    for (let i = 0; i < 8; i++) {
      rs.push(await this.rt.req(u, 300 + i, "fault.slow-db.probe", `/api/events/${ev.id}?probe=1`, { role: "tl" }));
    }
    this.clearFaults();
    const s = stats(rs.map((r) => r.durMs));
    return this.record("failure.slow-database-responses", rs.every((r) => r.status === 200) && (s.p95 || 0) >= 120, {
      statuses: rs.map((r) => r.status), latency: s, injectedMs: 150,
    });
  }

  async mongoOutage({ outageMs = 8000 } = {}) {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    this.env.proxy.setOffline(true);
    await sleep(400);
    const during = [];
    const end = Date.now() + Math.min(outageMs, 4000);
    while (Date.now() < end) {
      during.push(await this.rt.req(u, 310, "fault.mongo-outage.read", `/api/events/${ev.id}?probe=1`, { role: "tl", expect5xx: true }));
      await sleep(500);
    }
    await sleep(Math.max(0, outageMs - 4000));
    this.env.proxy.setOffline(false);
    const started = Date.now();
    let recovered = null;
    while (Date.now() - started < 25_000) {
      const r = await this.rt.req(u, 311, "fault.mongo-recovery.read", `/api/events/${ev.id}?probe=1`, { role: "tl" });
      if (r.status === 200) { recovered = r; break; }
      await sleep(500);
    }
    const recoveryMs = recovered ? Date.now() - started : null;
    const truthful = during.every((r) => r.status === 0 || r.status >= 500);
    return this.record("failure.mongodb-temporary-unavailability", !!recovered && truthful, {
      outageMs, duringStatuses: during.map((r) => r.status), recoveryMs,
      interpretation: "during a hard database outage reads must fail truthfully; after the breakpoint is restored normal reads must resume without process restart",
    });
  }

  async storageFailureAndRecovery() {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    const col = this.rt.db.collection("filedocs");
    const oid = new mongoose.Types.ObjectId(ev.id);
    const before = await col.countDocuments({ eventId: oid });
    const uploadProbe = async (name, vu, label) => {
      const fd = new FormData();
      fd.append("file", new File([Buffer.from("%PDF-1.4 stress")], name, { type: "application/pdf" }));
      fd.append("eventId", ev.id);
      fd.append("category", "other");
      return this.rt.req(u, vu, label, `/api/files`, { method: "POST", body: fd, role: "tl" });
    };

    writeFaults(this.env, { storage: "timeout" });
    const timeout = await uploadProbe("storage-timeout-probe.pdf", 320, "fault.storage.timeout-upload");
    const timeoutCount = await col.countDocuments({ eventId: oid });
    writeFaults(this.env, { storage: "error" });
    const bad = await uploadProbe("storage-failure-probe.pdf", 321, "fault.storage.error-upload");
    const duringCount = await col.countDocuments({ eventId: oid });
    this.clearFaults();
    const good = await uploadProbe("storage-recovery-probe.pdf", 322, "fault.storage.recovery-upload");
    const after = await col.countDocuments({ eventId: oid });
    const pass = timeout.status === 422 && bad.status === 422 && timeoutCount === before && duringCount === before && good.status === 201 && after === before + 1;
    return this.record("failure.storage-timeout-and-recovery", pass, {
      timeoutStatus: timeout.status, failureStatus: bad.status, recoveryStatus: good.status,
      metadataBefore: before, metadataAfterTimeout: timeoutCount, metadataDuring: duringCount, metadataAfter: after,
    });
  }

  async geminiFailuresAndRecovery() {
    const ev = this.rt.hyrox()[0];
    const roster = ev.photographers || [];
    if (roster.length < 4) return this.record("failure.gemini-dependency", false, { skipped: "insufficient roster" });
    const faultCases = [
      { fault: "timeout", acronym: roster[roster.length - 4]?.acronym, vu: 330, ip: "203.0.113.230" },
      { fault: "quota", acronym: roster[roster.length - 3]?.acronym, vu: 331, ip: "203.0.113.233" },
      { fault: "rate-limit", acronym: roster[roster.length - 2]?.acronym, vu: 332, ip: "203.0.113.234" },
    ];
    const failures = [];
    for (const test of faultCases) {
      writeFaults(this.env, { gemini: test.fault });
      const res = await this.rt.submitCameraCheck(ev, test.acronym, test.vu, test.ip);
      failures.push({
        fault: test.fault,
        status: res.res?.status,
        cameraError: (res.res?.json?.cameras?.[0]?.error || "").slice(0, 160),
      });
    }
    this.clearFaults();
    const good = await this.rt.submitCameraCheck(ev, roster[roster.length - 1]?.acronym, 333, "203.0.113.231");
    const goodAccepted = good.res?.json?.allDone === true;
    const pass = failures.every((x) => x.status === 200 && !!x.cameraError) && good.res?.status === 200 && goodAccepted;
    return this.record("failure.gemini-timeout-quota-rate-limit-and-recovery", pass, {
      failures, recoveryStatus: good.res?.status, recoveryAccepted: goodAccepted,
    });
  }

  async gmailFailureAndRecovery() {
    const ev = this.rt.hyrox()[1] || this.rt.hyrox()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    const acr = ev.photographers[Math.max(0, ev.photographers.length - 1)]?.acronym || ev.photographers[0]?.acronym;
    const sub = await this.rt.submitCameraCheck(ev, acr, 340, "203.0.113.232");
    if (!sub.res?.json?.submissionId) return this.record("failure.gmail-dependency", false, { skipped: `camera submission failed ${sub.res?.status}` });
    const submissionId = sub.res.json.submissionId;
    writeFaults(this.env, { smtp: "error" });
    const denyBody = JSON.stringify({ submissionId, action: "deny", reason: "Resilience harness denial probe" });
    const bad = await this.rt.req(u, 340, "fault.gmail.review-deny", `/api/events/${ev.id}/camera-check/review`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: denyBody,
    });
    this.clearFaults();
    // Re-accept and deny again with a healthy mocked transport.
    await this.rt.req(u, 341, "fault.gmail.reaccept", `/api/events/${ev.id}/camera-check/review`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ submissionId, action: "accept" }),
    });
    const good = await this.rt.req(u, 342, "fault.gmail.recovery-deny", `/api/events/${ev.id}/camera-check/review`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: denyBody,
    });
    return this.record("failure.smtp-and-recovery", bad.status === 200 && bad.json?.emailSent === false && !!bad.json?.emailError && good.status === 200 && good.json?.emailSent === true, {
      failure: { status: bad.status, emailSent: bad.json?.emailSent, emailError: bad.json?.emailError },
      recovery: { status: good.status, emailSent: good.json?.emailSent, emailError: good.json?.emailError },
    });
  }

  async networkLatencyAndDrops() {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    const proxy = new HttpFaultProxy(this.env.apps[0].base);
    const base = await proxy.start();
    try {
      proxy.setFaults({ latencyMs: 220, dropRate: 0 });
      const slow = [];
      for (let i = 0; i < 5; i++) slow.push(await this.rt.req(u, 350 + i, "fault.network-latency.probe", `/api/events/${ev.id}?probe=1`, { base, role: "tl" }));
      proxy.setFaults({ latencyMs: 0, dropRate: 0.45 });
      let attempts = 0;
      let recovered = null;
      while (attempts < 10 && !recovered) {
        attempts++;
        const r = await this.rt.req(u, 360 + attempts, "fault.network-drop.retry", `/api/events/${ev.id}?probe=1`, { base, role: "tl" });
        if (r.status === 200) recovered = r;
      }
      const s = stats(slow.map((r) => r.durMs));
      return this.record("failure.network-latency-and-intermittent-drops", slow.every((r) => r.status === 200) && (s.p95 || 0) >= 180 && !!recovered, {
        slowStatuses: slow.map((r) => r.status), slowLatency: s, dropRetryAttempts: attempts, recovered: !!recovered,
      });
    } finally {
      await proxy.close();
    }
  }

  async clientDisconnectRetry() {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    writeFaults(this.env, { dbDelayMs: 350 });
    const baseEvent = await this.rt.getEvent(u, ev, 370);
    const controller = new AbortController();
    const mid = this.rt.newMutation("abort");
    const promise = this.rt.patchOutdoorTactic(u, ev, 370, {
      baseEvent, dayIndex: 0, mutationId: mid, notePrefix: "client-disconnect", fetchOptions: { signal: controller.signal }, expect409: true,
    });
    setTimeout(() => controller.abort(), 35);
    const aborted = await promise;
    this.clearFaults();
    await sleep(600);
    const retry = await this.rt.patchOutdoorTactic(u, ev, 371, {
      dayIndex: 0, mutationId: mid, notePrefix: "client-disconnect", expect409: true,
    });
    const doc = await this.rt.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(ev.id) });
    const day = (doc.tacticDays || [])[0];
    const committed = JSON.stringify(day || {}).includes(mid);
    const ackCount = (doc.tacticMutationAcks || []).filter((x) => x === mid).length;
    return this.record("failure.client-disconnect-during-autosave-retry", aborted.res?.status === 0 && retry.res?.status === 200 && committed && ackCount === 1, {
      abortedStatus: aborted.res?.status, retryStatus: retry.res?.status, committed, ackCount,
    });
  }

  async appKillAndPendingRevisionRecovery() {
    const ev = this.rt.outdoor()[0];
    const [u] = this.rt.eventUsers.get(ev.id) || [];
    const baseEvent = await this.rt.getEvent(u, ev, 380);
    writeFaults(this.env, { dbDelayMs: 500 });
    const mid = this.rt.newMutation("killwrite");
    const writePromise = this.rt.patchOutdoorTactic(u, ev, 380, {
      baseEvent, dayIndex: 0, mutationId: mid, notePrefix: "process-kill", expect409: true,
    }).catch((e) => ({ res: { status: 0, error: e instanceof Error ? e.message : String(e) } }));
    await sleep(120);
    await this.env.killApp(0, "SIGKILL");
    const killed = await writePromise;
    this.clearFaults();
    await this.env.restartApp(0);
    const retry = await this.rt.patchOutdoorTactic(u, ev, 381, {
      dayIndex: 0, mutationId: mid, notePrefix: "process-kill", expect409: true,
    });
    const committedDoc = await this.rt.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(ev.id) });
    const committed = JSON.stringify((committedDoc.tacticDays || [])[0] || {}).includes(mid);

    // Deterministically exercise both pending-revision recovery paths: one
    // checkpoint with positive event mutation proof must become committed, and
    // one old unproven checkpoint must be removed as an orphan.
    const col = this.rt.db.collection("tacticrevisions");
    const template = await col.findOne({ eventId: new mongoose.Types.ObjectId(ev.id) });
    let pendingRecovery = { skipped: true };
    if (template) {
      const proofId = String(committedDoc.lastTacticMutationId || committedDoc.tacticMutationId || mid);
      const base = { ...template, scopeKey: `${template.scopeKey || "scope"}-recovery-probe` };
      delete base._id;
      const provenMid = this.rt.newMutation("proven");
      const orphanMid = this.rt.newMutation("orphan");
      await col.insertOne({ ...base, mutationId: provenMid, status: "pending", createdAt: new Date(Date.now() - 10 * 60_000), updatedAt: new Date(Date.now() - 10 * 60_000) });
      await col.insertOne({ ...base, mutationId: orphanMid, status: "pending", createdAt: new Date(Date.now() - 10 * 60_000), updatedAt: new Date(Date.now() - 10 * 60_000) });
      // Positive proof is the scope/ring mutation id. Use the committed event's
      // actual proof for one and leave the other unproven.
      await col.updateOne({ mutationId: provenMid }, { $set: { mutationId: proofId } });
      await this.rt.patchOutdoorTactic(u, ev, 382, { dayIndex: 0, notePrefix: "pending-recovery", expect409: true });
      const proven = await col.findOne({ eventId: new mongoose.Types.ObjectId(ev.id), mutationId: proofId, status: "committed" });
      const orphan = await col.findOne({ eventId: new mongoose.Types.ObjectId(ev.id), mutationId: orphanMid });
      pendingRecovery = { skipped: false, provenCommitted: !!proven, orphanRemoved: !orphan };
    }
    return this.record("failure.app-kill-restart-and-pending-revision-recovery", [0, 409, 200].includes(killed.res?.status) && retry.res?.status === 200 && committed && (pendingRecovery.skipped || (pendingRecovery.provenCommitted && pendingRecovery.orphanRemoved)), {
      killedRequestStatus: killed.res?.status, retryStatus: retry.res?.status, committedAfterRetry: committed, pendingRecovery,
    });
  }

  async delayedMaintenance() {
    // Simulate a missed scheduler tick by simply not running cron for one
    // interval, then execute two ticks back-to-back. Conditional transitions
    // make the catch-up idempotent rather than duplicating work.
    const r1 = await this.rt.req(null, 390, "fault.maintenance.catchup-1", `/api/cron/lifecycle`, { headers: { authorization: `Bearer ${this.env.cronSecret()}` }, role: "background" });
    const r2 = await this.rt.req(null, 391, "fault.maintenance.catchup-2", `/api/cron/lifecycle`, { headers: { authorization: `Bearer ${this.env.cronSecret()}` }, role: "background" });
    return this.record("failure.delayed-maintenance-catchup", r1.status === 200 && r2.status === 200, {
      statuses: [r1.status, r2.status], durationsMs: [r1.durMs, r2.durMs],
    });
  }

  async runAll({ outageMs = 8000 } = {}) {
    this.clearFaults();
    const tests = [
      ["slowDatabase", () => this.slowDatabase()],
      ["mongoOutage", () => this.mongoOutage({ outageMs })],
      ["storageFailureAndRecovery", () => this.storageFailureAndRecovery()],
      ["geminiFailuresAndRecovery", () => this.geminiFailuresAndRecovery()],
      ["gmailFailureAndRecovery", () => this.gmailFailureAndRecovery()],
      ["networkLatencyAndDrops", () => this.networkLatencyAndDrops()],
      ["clientDisconnectRetry", () => this.clientDisconnectRetry()],
      ["appKillAndPendingRevisionRecovery", () => this.appKillAndPendingRevisionRecovery()],
      ["delayedMaintenance", () => this.delayedMaintenance()],
    ];
    for (const [name, fn] of tests) {
      try { await fn(); }
      catch (e) { this.record(name, false, { harnessError: e instanceof Error ? e.message : String(e) }); }
      finally { this.clearFaults(); this.env.proxy.setOffline(false); }
    }
    this.env.proxy.setOffline(false);
    this.clearFaults();
    return this.results;
  }
}
