#!/usr/bin/env node
import fs from "fs";
import path from "path";
import os from "os";
import mongoose from "mongoose";
import { execSync, spawn } from "child_process";
import { StressEnvironment } from "./env.mjs";
import { StressRuntime, runLoadStage, spikeSchedule } from "./workloads.mjs";
import { ConcurrencyHarness } from "./concurrency.mjs";
import { ResilienceHarness } from "./resilience.mjs";
import { ProcessMonitor } from "./monitor.mjs";
import { runBrowserRegression } from "./browser.mjs";
import { analyzeDatabase, compareCollectionStats } from "./db-analysis.mjs";
import {
  ARTIFACT_ROOT, ensureDir, Metrics, parseArgs, runId, writeJson,
} from "./lib.mjs";

const args = parseArgs();
const quick = !!args.quick || args.profile === "quick";
const id = args.runId || runId();
const outDir = ensureDir(path.join(ARTIFACT_ROOT, `run-${id}`));

function buildInfo() {
  const buildId = fs.existsSync(".next/BUILD_ID") ? fs.readFileSync(".next/BUILD_ID", "utf8").trim() : "";
  let gitHead = "";
  try { gitHead = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch {}
  return {
    nextBuildId: buildId,
    gitHead,
    node: process.version,
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model || "",
    totalMemoryGB: Math.round(os.totalmem() / 1073741824),
    startedAt: new Date().toISOString(),
    quick,
  };
}

function stageConfig() {
  if (args.profile === "retest") {
    // Post-hardening retest: the three required load stages plus a 30-minute
    // endurance run, without re-measuring the already-mapped 300-500 VU
    // saturation envelope. Telemetry volume rows exercise monitoring at scale.
    return {
      warmup: { vus: 5, durationSec: 45 },
      baseline: { vus: 5, durationSec: 120 },
      normal: { vus: 25, durationSec: 600 },
      busy: { vus: 100, durationSec: 900 },
      peak: { vus: 250, durationSec: 900 },
      stress: [],
      spike: null,
      endurance: { vus: 100, durationSec: 1800 },
      outageMs: 12000,
      cronIntervalMs: 60_000,
    };
  }
  if (quick) {
    return {
      warmup: { vus: 3, durationSec: 8 },
      baseline: { vus: 5, durationSec: 12 },
      normal: { vus: 10, durationSec: 15 },
      busy: { vus: 20, durationSec: 15 },
      peak: { vus: 30, durationSec: 15 },
      stress: [{ vus: 40, durationSec: 10 }, { vus: 50, durationSec: 10 }],
      spike: { vus: 50, durationSec: 35, spikeAtSec: 8, spikeEndSec: 24 },
      endurance: { vus: 20, durationSec: 35 },
      outageMs: 3000,
      cronIntervalMs: 10_000,
    };
  }
  return {
    warmup: { vus: 5, durationSec: 45 },
    baseline: { vus: 5, durationSec: 300 },
    normal: { vus: 25, durationSec: 600 },
    busy: { vus: 100, durationSec: 900 },
    peak: { vus: 250, durationSec: 900 },
    stress: [
      { vus: 300, durationSec: 300 },
      { vus: 400, durationSec: 300 },
      { vus: 500, durationSec: 300 },
    ],
    spike: { vus: 500, durationSec: 360, spikeAtSec: 60, spikeEndSec: 210 },
    endurance: { vus: 100, durationSec: 3600 },
    outageMs: 12000,
    cronIntervalMs: 60_000,
  };
}

async function telemetryCounts(db) {
  const names = ["telemetryrequests", "telemetryerrors", "telemetryrums", "telemetryhealths"];
  return Object.fromEntries(await Promise.all(names.map(async (n) => [n, await db.collection(n).countDocuments().catch(() => 0)])));
}

async function telemetryRequestKindCounts(db, since) {
  const rows = await db.collection("telemetryrequests").aggregate([
    { $match: { ts: { $gte: since }, ver: { $ne: "stress-fixture" } } },
    {
      $project: {
        cls: {
          $switch: {
            branches: [
              { case: { $eq: ["$kind", "api"] }, then: "api" },
              { case: { $eq: ["$category", "span-overflow"] }, then: "dbSpanOverflow" },
              { case: { $eq: ["$reqId", ""] }, then: "dbStandalone" },
            ],
            default: "dbLegacyCorrelated",
          },
        },
      },
    },
    { $group: { _id: "$cls", count: { $sum: 1 } } },
  ]).toArray().catch(() => []);
  const out = Object.fromEntries(rows.map((r) => [r._id || "unknown", r.count]));
  out.db = (out.dbStandalone || 0) + (out.dbSpanOverflow || 0) + (out.dbLegacyCorrelated || 0);
  return out;
}

async function securityChecks(runtime) {
  const results = [];
  const ev = runtime.outdoor()[0];
  const unauth = await runtime.req(null, 700, "security.unauthenticated-event-api", `/api/events/${ev.id}?course=0`, { role: "security" });
  results.push({ name: "security.unauthenticated-event-api-denied", pass: unauth.status === 401, status: unauth.status });

  const adminUnauth = await runtime.req(null, 700, "security.unauthenticated-admin-api", `/api/admin/dashboard?range=24h`, { role: "security" });
  results.push({ name: "security.unauthenticated-admin-api-denied", pass: adminUnauth.status === 401 || adminUnauth.status === 403, status: adminUnauth.status });

  const sentinel = `UNAUTHORIZED-WRITE-${Date.now()}`;
  const mutationBody = JSON.stringify({ notes: sentinel });
  const beforeDoc = await runtime.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(ev.id) }, { projection: { notes: 1 } });
  const unauthWrite = await runtime.req(null, 700, "security.unauthenticated-event-write", `/api/events/${ev.id}?course=0`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: mutationBody, role: "security",
  });
  const afterUnauth = await runtime.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(ev.id) }, { projection: { notes: 1 } });
  results.push({
    name: "security.unauthenticated-event-write-denied",
    pass: unauthWrite.status === 401 && afterUnauth?.notes === beforeDoc?.notes,
    status: unauthWrite.status, committed: afterUnauth?.notes !== beforeDoc?.notes,
  });

  const ownerEmails = new Set(runtime.allLive().flatMap((e) => [e.ownerEmail, ...(e.coLeaderEmails || [])]));
  const unrelated = runtime.manifest.tls.find((t) => !ownerEmails.has(t.email));
  if (unrelated) {
    const { login } = await import("./lib.mjs");
    const cookie = await login(runtime.base(0), unrelated.email, runtime.manifest.password, null, "auth.login", "203.0.113.245");
    const res = await runtime.req({ cookie }, 701, "security.unrelated-tl-event-api", `/api/events/${ev.id}?course=0`, { role: "security" });
    results.push({ name: "security.unrelated-tl-event-api-denied", pass: res.status === 404 || res.status === 403, status: res.status });
    const unrelatedWrite = await runtime.req({ cookie }, 701, "security.unrelated-tl-event-write", `/api/events/${ev.id}?course=0`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: mutationBody, role: "security",
    });
    const afterUnrelated = await runtime.db.collection("events").findOne({ _id: new mongoose.Types.ObjectId(ev.id) }, { projection: { notes: 1 } });
    results.push({
      name: "security.unrelated-tl-event-write-denied",
      pass: (unrelatedWrite.status === 404 || unrelatedWrite.status === 403) && afterUnrelated?.notes === beforeDoc?.notes,
      status: unrelatedWrite.status, committed: afterUnrelated?.notes !== beforeDoc?.notes,
    });
    const tlAdmin = await runtime.req({ cookie }, 701, "security.nonadmin-admin-api", `/api/admin/dashboard?range=24h`, { role: "security" });
    results.push({ name: "security.nonadmin-admin-api-denied", pass: tlAdmin.status === 401 || tlAdmin.status === 403, status: tlAdmin.status });
  }

  const pub = await runtime.req(null, 702, "security.public-event-page", `/e/${ev.slug}`, { role: "security" });
  const owner = runtime.manifest.tls.find((t) => t.email === ev.ownerEmail);
  const leaks = [];
  if (owner?.email && pub.text.includes(owner.email)) leaks.push("owner-email");
  if (/"teamLeaders"\s*:\s*\[\s*"[^"]/.test(pub.text)) leaks.push("team-leader-ids");
  if (/"jumpers"\s*:\s*\[\s*"[^"]/.test(pub.text)) leaks.push("hyrox-jumper-pool");
  results.push({ name: "security.public-page-no-tl-only-fields", pass: pub.status === 200 && leaks.length === 0, status: pub.status, leaks });

  // Publication is enforced at the server serialization boundary. The mixed
  // fixture has one published and one unpublished outdoor day; the public HTML
  // may contain the published row but must not carry the private working copy
  // even though the client would filter it visually.
  const planning = await runtime.db.collection("events")
    .find({ status: { $in: ["planning", "ready"] }, shareSlug: { $type: "string" } })
    .project({ shareSlug: 1, tacticDays: 1 })
    .limit(40)
    .toArray();
  let mixed = null;
  for (const candidate of planning) {
    let publishedRow = null;
    let unpublishedRow = null;
    for (const day of candidate.tacticDays || []) {
      for (const row of day.rows || []) {
        if (day.published && !publishedRow) publishedRow = row;
        if (!day.published && !unpublishedRow) unpublishedRow = row;
      }
    }
    if (publishedRow?.id && unpublishedRow?.id) {
      mixed = { candidate, publishedRow, unpublishedRow };
      break;
    }
  }
  if (!mixed) {
    results.push({ name: "security.public-page-omits-unpublished-tactics", pass: false, error: "mixed-publication control fixture missing" });
  } else {
    const mixedPage = await runtime.req(null, 703, "security.public-mixed-publication-page", `/e/${mixed.candidate.shareSlug}`, { role: "security" });
    const hasPublished = mixedPage.text.includes(mixed.publishedRow.id);
    const hasUnpublished = mixedPage.text.includes(mixed.unpublishedRow.id);
    results.push({
      name: "security.public-page-omits-unpublished-tactics",
      pass: mixedPage.status === 200 && hasPublished && !hasUnpublished,
      status: mixedPage.status,
      publishedRowPresent: hasPublished,
      unpublishedRowPresent: hasUnpublished,
      eventNameProbe: "mixed-publication synthetic planning fixture",
    });
  }
  return results;
}

async function databaseInvariantChecks(runtime) {
  const db = runtime.db;
  const locks = await db.collection("tacticwritelocks").find({}).toArray();
  const now = Date.now();
  const badLocks = locks.filter((l) => !l.expiresAt || new Date(l.expiresAt).getTime() < now || new Date(l.expiresAt).getTime() > now + 20_000);
  const pending = await db.collection("tacticrevisions").countDocuments({ status: "pending" });
  const duplicateMutationEvents = await db.collection("events").aggregate([
    { $match: { duplicateMutationId: { $exists: true, $ne: null } } },
    { $group: { _id: "$duplicateMutationId", count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: "count" },
  ]).toArray();
  const duplicateGpxMutations = await db.collection("events").aggregate([
    { $unwind: "$locationLogs" },
    { $match: { "locationLogs.clientMutationId": { $exists: true, $ne: null } } },
    { $group: { _id: { event: "$_id", mutation: "$locationLogs.clientMutationId" }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $count: "count" },
  ]).toArray();
  const counts = Object.fromEntries(await Promise.all([
    "events", "tacticrevisions", "operationalnotes", "camerachecksubmissions", "filedocs", "pageviews", "telemetryrequests", "telemetryerrors", "telemetryhealths",
  ].map(async (n) => [n, await db.collection(n).countDocuments().catch(() => 0)])));
  return {
    pass: badLocks.length === 0 && pending === 0
      && (duplicateMutationEvents[0]?.count || 0) === 0
      && (duplicateGpxMutations[0]?.count || 0) === 0
      && runtime.invalidGpxReplays === 0,
    lockCount: locks.length,
    badLockCount: badLocks.length,
    pendingRevisionCount: pending,
    duplicateMutationGroups: duplicateMutationEvents[0]?.count || 0,
    duplicateGpxMutationGroups: duplicateGpxMutations[0]?.count || 0,
    gpxRetryAttempts: runtime.gpxRetryAttempts,
    invalidGpxReplays: runtime.invalidGpxReplays,
    counts,
  };
}

function requestStageSummary(metrics, monitor, stage) {
  return {
    requests: metrics.summary(stage),
    maxConcurrentHarnessRequests: metrics.maxInFlight(stage),
    process: monitor.summary(stage),
  };
}

async function saveStep(file, value) {
  writeJson(path.join(outDir, file), value);
}

async function main() {
  const cfg = stageConfig();
  const info = buildInfo();
  if (!info.nextBuildId) throw new Error("production .next build is missing; run npm run build first");
  writeJson(path.join(outDir, "environment-spec.json"), {
    ...info,
    isolation: "mongodb-memory-server on localhost, sgstress-* database, synthetic fixtures, mock-only Gemini/Gmail/storage fault hooks",
    artifactRoot: outDir,
  });
  console.log(`[stress] artifacts ${outDir}`);

  const env = new StressEnvironment({ outDir, appCount: 2, basePort: Number(args.basePort || 4400) });
  const metrics = new Metrics(outDir);
  const monitor = new ProcessMonitor({ env, outDir, intervalMs: quick ? 1000 : 2000 });
  const campaign = { stages: [], environment: info, startedAt: new Date().toISOString() };
  writeJson(path.join(outDir, "campaign-partial.json"), campaign);

  let runtime = null;
  try {
    await env.start();
    console.log(`[stress] isolated DB verified: ${env.identity.dbName}; apps ${env.apps.map((a) => a.port).join(",")}`);
    monitor.start();
    runtime = await new StressRuntime({ env, manifest: env.manifest, metrics }).init();
    runtime.measurementEvidenceSince = new Date();
    const initialTelemetry = await telemetryCounts(runtime.db);
    campaign.fixture = {
      counts: env.manifest.counts,
      liveEvents: runtime.allLive().length,
      largeEvents: env.manifest.groups.largeEvents.length,
      initialTelemetry,
    };
    await saveStep("fixture-summary.json", campaign.fixture);
    campaign.databaseBefore = await analyzeDatabase(runtime, { label: "fixture", since: runtime.measurementEvidenceSince });
    await saveStep("database-analysis-fixture.json", campaign.databaseBefore);

    // Deterministic integrity races are run before the noisy load stages. They
    // intentionally span both independent Next.js server processes.
    metrics.setStage("concurrency");
    monitor.setStage("concurrency");
    console.log("[stress] deterministic concurrency scenarios");
    campaign.concurrency = await new ConcurrencyHarness(runtime).runAll();
    await saveStep("concurrency-results.json", campaign.concurrency);

    // Retest only: pre-seed high-volume telemetry through the production
    // backfill path so every load stage measures monitoring and critical-path
    // behavior at realistic stored volume (~1M raw rows + rollups).
    if (args.profile === "retest") {
      console.log("[stress] seeding high-volume telemetry history");
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [
          "--import", "tsx", "scripts/stress/seed-telemetry-volume.mjs",
          `--uri=${env.identity.directUri}`,
          "--rows=1000000",
        ], { cwd: process.cwd(), stdio: ["ignore", "inherit", "inherit"] });
        child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`telemetry volume seeding exited ${code}`)));
      });
      await saveStep("telemetry-volume-seeded.json", { rows: 1000000, at: new Date().toISOString() });
    }

    // Warm production routes/caches without treating warm-up numbers as evidence.
    metrics.setStage("warmup");
    monitor.setStage("warmup");
    await runLoadStage(runtime, { name: "warmup", ...cfg.warmup, thinkMinMs: 250, thinkMaxMs: 900 });

    runtime.startBackground({ cronIntervalMs: cfg.cronIntervalMs, includeManual: true });
    const runMeasured = async (key, label, opts, extra = {}) => {
      metrics.setStage(label);
      monitor.setStage(label);
      console.log(`[stress] stage ${label}: ${opts.vus} virtual users for ${opts.durationSec}s`);
      const result = await runLoadStage(runtime, { name: label, ...opts });
      const measured = requestStageSummary(metrics, monitor, label);
      const summary = {
        ...result, ...extra,
        ...measured,
        completedOperationsPerSecond: measured.requests.requests / result.durationSec,
        successfulOperationsPerSecond: measured.requests.successful2xx3xx / result.durationSec,
      };
      campaign.stages.push(summary);
      await saveStep(`stage-${key}.json`, summary);
      writeJson(path.join(outDir, "campaign-partial.json"), campaign);
      return summary;
    };

    campaign.stageA = await runMeasured("a-baseline", "A-baseline", cfg.baseline);
    campaign.stageB = await runMeasured("b-normal", "B-normal", cfg.normal);
    campaign.stageC = await runMeasured("c-busy", "C-busy-weekend", cfg.busy);

    // Browser evidence is intentionally collected while protocol-level peak
    // traffic is already running, not in an idle application.
    metrics.setStage("D-peak");
    monitor.setStage("D-peak");
    console.log(`[stress] stage D-peak: ${cfg.peak.vus} virtual users for ${cfg.peak.durationSec}s + browser`);
    const browserEvent = runtime.outdoor().find((e) => e.large) || runtime.outdoor()[0];
    const browserOwner = browserEvent.ownerEmail;
    const peakPromise = runLoadStage(runtime, { name: "D-peak", ...cfg.peak });
    const browserPromise = (async () => {
      await new Promise((r) => setTimeout(r, quick ? 1500 : 10000));
      return runBrowserRegression({
        base: env.apps[1]?.base || env.apps[0].base,
        event: browserEvent,
        ownerEmail: browserOwner,
        password: env.manifest.password,
        adminEmail: env.manifest.admins[0].email,
        outDir,
      });
    })();
    const heavyEvent = runtime.outdoor().find((e) => e.large && e.id !== browserEvent.id) || browserEvent;
    const heavyPromise = (async () => {
      await new Promise((r) => setTimeout(r, quick ? 800 : 5000));
      return runtime.heavyCourseUploadProbe(heavyEvent);
    })();
    const [peakResult, browserResult, heavyOperations] = await Promise.all([peakPromise, browserPromise, heavyPromise]);
    campaign.browser = browserResult;
    campaign.heavyOperations = heavyOperations;
    await saveStep("browser-results-copy.json", browserResult);
    await saveStep("heavy-operations.json", heavyOperations);
    const peakMeasured = requestStageSummary(metrics, monitor, "D-peak");
    campaign.stageD = {
      ...peakResult,
      ...peakMeasured,
      completedOperationsPerSecond: peakMeasured.requests.requests / peakResult.durationSec,
      successfulOperationsPerSecond: peakMeasured.requests.successful2xx3xx / peakResult.durationSec,
    };
    campaign.stages.push(campaign.stageD);
    await saveStep("stage-d-peak.json", campaign.stageD);

    campaign.stageE = [];
    for (const [i, sub] of cfg.stress.entries()) {
      campaign.stageE.push(await runMeasured(`e-stress-${i + 1}`, `E-stress-${sub.vus}`, sub, { stressStep: i + 1 }));
    }

    if (cfg.spike) campaign.stageF = await runMeasured("f-spike", "F-spike", {
      vus: cfg.spike.vus,
      durationSec: cfg.spike.durationSec,
      activeSchedule: spikeSchedule(cfg.spike.spikeAtSec, cfg.spike.spikeEndSec),
      thinkMinMs: 250,
      thinkMaxMs: 1000,
    }, { spikeAtSec: cfg.spike.spikeAtSec, spikeEndSec: cfg.spike.spikeEndSec, baselineActiveVus: 10, spikeActiveVus: cfg.spike.vus });

    campaign.stageG = await runMeasured("g-endurance", "G-endurance", {
      ...cfg.endurance,
      thinkMinMs: 500,
      thinkMaxMs: 1800,
    });

    await runtime.haltBackground();

    metrics.setStage("resilience");
    monitor.setStage("resilience");
    console.log("[stress] failure injection and recovery scenarios");
    campaign.resilience = await new ResilienceHarness(runtime).runAll({ outageMs: cfg.outageMs });
    await saveStep("resilience-results.json", campaign.resilience);

    metrics.setStage("security-invariants");
    monitor.setStage("security-invariants");
    campaign.security = await securityChecks(runtime);
    campaign.databaseInvariants = await databaseInvariantChecks(runtime);
    campaign.databaseAfter = await analyzeDatabase(runtime, { label: "post-campaign", since: runtime.measurementEvidenceSince });
    campaign.databaseGrowth = compareCollectionStats(campaign.databaseBefore, campaign.databaseAfter);
    await saveStep("database-analysis-post-campaign.json", campaign.databaseAfter);
    await saveStep("database-growth.json", campaign.databaseGrowth);
    await saveStep("security-results.json", campaign.security);
    await saveStep("database-invariants.json", campaign.databaseInvariants);

    // Observability evidence: live admin reads plus collection growth compared
    // with the harness's exact completed HTTP operation count.
    metrics.setStage("observability");
    monitor.setStage("observability");
    const admin = runtime.admins[0];
    const monitoring = await runtime.req(admin, 800, "observability.admin-monitoring", `/api/admin/monitoring?range=24h`, { role: "admin" });
    const samples = await runtime.req(admin, 801, "observability.admin-samples", `/api/admin/monitoring/samples?endpoint=${encodeURIComponent("GET /api/events/[id]")}&range=24h`, { role: "admin" });
    const finalTelemetry = await telemetryCounts(runtime.db);
    const totalHarnessRequests = metrics.count();
    const telemetryGrowth = Object.fromEntries(Object.entries(finalTelemetry).map(([k, v]) => [k, v - (initialTelemetry[k] || 0)]));
    const telemetryKinds = await telemetryRequestKindCounts(runtime.db, runtime.measurementEvidenceSince);
    const mon = monitoring.json || {};
    const serviceSummary = Object.fromEntries((mon.services || []).map((svc) => [svc.service, {
      state: svc.state, samples: svc.samples, availability: svc.availability,
      failureRate: svc.failureRate, lastSample: svc.lastSample, detail: svc.detail,
    }]));
    const categorySummary = Object.fromEntries((mon.api?.composition || []).map((c) => [c.category, {
      count: c.count, p50: c.p50, p95: c.p95, errors: c.errors, errorRate: c.errorRate,
    }]));
    const coverageByState = {};
    for (const row of mon.coverage || []) coverageByState[row.state] = (coverageByState[row.state] || 0) + 1;
    const apiTelemetryRows = telemetryKinds.api || 0;
    const dbTelemetryRows = telemetryKinds.db || 0;
    const errorsDelta = telemetryGrowth.telemetryerrors || 0;
    const observabilityChecks = [
      { name: "observability.monitoring-api-readable", pass: monitoring.status === 200 && Array.isArray(mon.endpoints) && Array.isArray(mon.coverage) },
      { name: "observability.sample-drilldown-readable", pass: samples.status === 200 && (samples.json?.samples?.length || 0) > 0 },
      { name: "observability.traffic-classification-present", pass: ["photographer", "team-leader", "admin"].every((c) => (categorySummary[c]?.count || 0) > 0) },
      { name: "observability.database-operations-measured", pass: (mon.db?.count || 0) > 0 && (samples.json?.samples || []).some((sample) => (sample.spans || []).some((span) => span.kind === "db")) },
      { name: "observability.health-probes-current", pass: ["database", "storage", "auth"].every((svc) => (serviceSummary[svc]?.samples || 0) > 0 && !["unknown", "stale"].includes(serviceSummary[svc]?.state)) },
      { name: "observability.lifecycle-visibility-current", pass: !!mon.lifecycle && !["unknown", "stale"].includes(mon.lifecycle.state) },
      { name: "observability.error-fingerprinting-captured-injected-failures", pass: errorsDelta > 0 && (mon.errors || []).length > 0 },
      { name: "observability.incident-resolution-history-visible", pass: (mon.resolvedIncidents || []).length > 0 },
      { name: "observability.coverage-honestly-includes-gaps", pass: (mon.coverage || []).some((c) => c.metric === "Connection pool statistics" && c.state === "partial") && (mon.coverage || []).some((c) => c.state === "blocked") },
    ];
    campaign.observability = {
      monitoringStatus: monitoring.status,
      monitoringKeys: monitoring.json ? Object.keys(monitoring.json).sort() : [],
      samplesStatus: samples.status,
      sampleCount: samples.json?.samples?.length ?? null,
      telemetryGrowth,
      telemetryKindsSinceMeasurementStart: telemetryKinds,
      totalHarnessRequests,
      telemetryRequestRowsPerHarnessRequest: totalHarnessRequests ? (telemetryGrowth.telemetryrequests || 0) / totalHarnessRequests : null,
      apiTelemetryRowsPerHarnessRequest: totalHarnessRequests ? apiTelemetryRows / totalHarnessRequests : null,
      dbTelemetryRowsPerHarnessRequest: totalHarnessRequests ? dbTelemetryRows / totalHarnessRequests : null,
      errorsCapturedDuringCampaign: errorsDelta,
      totalErrorRowsIncludingFixture: finalTelemetry.telemetryerrors || 0,
      serviceSummary,
      categorySummary,
      lifecycle: mon.lifecycle ? {
        state: mon.lifecycle.state, lastRun: mon.lifecycle.lastRun, ageMs: mon.lifecycle.ageMs,
        consecutiveFailures: mon.lifecycle.consecutiveFailures, unfinishedRuns: mon.lifecycle.unfinishedRuns,
        avgDurationMs: mon.lifecycle.avgDurationMs,
      } : null,
      incidentsActive: (mon.incidents || []).map((i) => ({ key: i.key, severity: i.severity, service: i.service, title: i.title, detail: i.detail })),
      resolvedIncidents: (mon.resolvedIncidents || []).slice(0, 10).map((i) => ({ key: i.key, service: i.service, title: i.title, durationMs: i.durationMs, resolvedAt: i.resolvedAt })),
      errorGroups: (mon.errors || []).slice(0, 20).map((e) => ({ fingerprint: e.fingerprint, category: e.category, severity: e.severity, route: e.route, count: e.count, status: e.status, affectsLiveEvent: e.affectsLiveEvent })),
      coverageByState,
      coverageGaps: (mon.coverage || []).filter((c) => c.state !== "instrumented").map((c) => ({ metric: c.metric, state: c.state, note: c.note })),
      api: mon.api ? {
        total: mon.api.total, rpm: mon.api.rpm, distribution: mon.api.distribution,
        p50: mon.api.p50, p95: mon.api.p95, p99: mon.api.p99, errorRate: mon.api.errorRate,
        userFacing: mon.api.userFacing,
      } : null,
      db: mon.db ? { count: mon.db.count, p50: mon.db.p50, p95: mon.db.p95, p99: mon.db.p99, errors: mon.db.errors, slowCount: mon.db.slowCount, qpm: mon.db.qpm } : null,
      uploads: mon.uploads || null,
      checks: observabilityChecks,
      checksPass: observabilityChecks.every((c) => c.pass),
    };
    await saveStep("observability-results.json", campaign.observability);

    campaign.overallRequests = metrics.summary();
    campaign.processOverall = monitor.summary();
    campaign.maxConcurrentHarnessRequests = metrics.maxInFlight();
    campaign.finishedAt = new Date().toISOString();
    writeJson(path.join(outDir, "campaign-results.json"), campaign);
    console.log(`[stress] campaign complete: ${outDir}`);
  } finally {
    try { await runtime?.haltBackground(); } catch {}
    try { await runtime?.close(); } catch {}
    try { await monitor.stop(); } catch {}
    try { metrics.close(); } catch {}
    try { await env.stop(); } catch {}
    // Uploaded binary bytes are operational evidence only as aggregate size;
    // retain scripts/manifests/metrics but not bulky generated files.
    try {
      let bytes = 0;
      for (const dir of fs.readdirSync(outDir).filter((x) => x.startsWith("storage-"))) {
        const full = path.join(outDir, dir);
        const walk = (p) => {
          for (const f of fs.readdirSync(p)) {
            const fp = path.join(p, f);
            const st = fs.statSync(fp);
            if (st.isDirectory()) walk(fp); else bytes += st.size;
          }
        };
        walk(full);
        fs.rmSync(full, { recursive: true, force: true });
      }
      writeJson(path.join(outDir, "storage-artifacts.json"), { uploadedBytesDiscardedAfterMeasurement: bytes });
    } catch {}
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
