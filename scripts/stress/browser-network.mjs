#!/usr/bin/env node
import { chromium } from "playwright-core";
import fs from "fs";
import path from "path";
import { parseArgs, readJson } from "./lib.mjs";

const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const args = parseArgs();
const outDir = args.out || ".stress-artifacts/run-definitive-full-fixed";
const base = args.base || "http://127.0.0.1:4401";
const manifest = readJson(path.join(outDir, "fixture-manifest.json"));
if (!manifest) throw new Error(`fixture manifest not found in ${outDir}`);

// Prefer a large completed outdoor event: the protocol campaign never edits it,
// so unchanged-polling evidence is not contaminated by background workload writes.
async function selectEvent() {
  if (args.eventId && args.ownerEmail) return { id: args.eventId, ownerEmail: args.ownerEmail };
  const env = readJson(path.join(outDir, "environment.json"));
  const mongoose = (await import("mongoose")).default;
  await mongoose.connect(env.mongo.directUri, { bufferCommands: false });
  try {
    const db = mongoose.connection.db;
    const ids = [...(manifest.groups?.largeEvents || []), ...(manifest.groups?.historicalOutdoor || [])];
    for (const id of ids) {
      const event = await db.collection("events").findOne(
        { _id: new mongoose.Types.ObjectId(String(id)) },
        { projection: { type: 1, status: 1, ownerId: 1, course: 1 } }
      );
      const pointCount = (event?.course?.legs || []).reduce((a, leg) => a + (leg.points || []).length, 0);
      if (!event || /hyrox|indoor/i.test(event.type || "") || pointCount < 100) continue;
      const owner = await db.collection("users").findOne({ _id: event.ownerId }, { projection: { email: 1 } });
      if (owner?.email) return { id: String(id), ownerEmail: owner.email, pointCount, status: event.status };
    }
    throw new Error("no suitable large outdoor event found");
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

function classify(url, method, eventId) {
  if (url.pathname === `/api/events/${eventId}/course`) return "lazy-course";
  if (url.pathname !== `/api/events/${eventId}`) return null;
  if (url.searchParams.get("probe") === "1") return "probe";
  if (url.searchParams.get("course") === "0") return method === "GET" ? "full-event-no-course" : "mutation-no-course";
  return method === "GET" ? "full-event-with-course" : "mutation-with-course";
}
const countKinds = (rows) => rows.reduce((m, row) => {
  m[row.kind] = (m[row.kind] || 0) + 1;
  return m;
}, {});

const event = await selectEvent();
const result = { startedAt: new Date().toISOString(), base, eventId: event.id, event, checks: [], errors: [] };
let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-dev-shm-usage"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await context.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["127.0.0.1", "localhost"].includes(host) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  const all = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    const kind = classify(url, req.method(), event.id);
    if (kind) all.push({ at: new Date().toISOString(), method: req.method(), kind, url: url.pathname + url.search });
  });
  page.on("pageerror", (e) => result.errors.push(e.message));

  await page.goto(`${base}/login`, { waitUntil: "load" });
  await page.getByLabel(/email/i).fill(event.ownerEmail);
  await page.getByLabel(/password/i).fill(manifest.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/dashboard/, { timeout: 15000 });
  await page.goto(`${base}/events/${event.id}`, { waitUntil: "load", timeout: 30000 });
  await page.waitForTimeout(2500);
  const initial = all.splice(0);

  await page.waitForTimeout(10500);
  const unchanged = all.splice(0);

  await page.getByRole("button", { name: /^Course & Positions/i }).first().click();
  await page.waitForTimeout(3500);
  const courseOpen = all.splice(0);

  const repeat = [];
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: /^Info/i }).first().click().catch(() => {});
    await page.waitForTimeout(250);
    await page.getByRole("button", { name: /^Course & Positions/i }).first().click().catch(() => {});
    await page.waitForTimeout(900);
    repeat.push(...all.splice(0));
  }

  result.initialLoadCounts = countKinds(initial);
  result.unchangedCounts = countKinds(unchanged);
  result.courseOpenCounts = countKinds(courseOpen);
  result.courseRepeatCounts = countKinds(repeat);
  result.requests = { initial, unchanged, courseOpen, repeat };
  const ic = result.initialLoadCounts;
  const uc = result.unchangedCounts;
  const co = result.courseOpenCounts;
  result.checks.push({
    name: "browser-network.unchanged-event-uses-probe-without-full-refetch",
    pass: (uc.probe || 0) >= 2 && !uc["full-event-no-course"] && !uc["full-event-with-course"] && !uc["lazy-course"],
    counts: uc,
    windowMs: 10500,
  });
  result.checks.push({
    name: "browser-network.course-geometry-loaded-only-after-course-tab",
    pass: !ic["lazy-course"] && !uc["lazy-course"] && (co["lazy-course"] || 0) >= 1,
    initial: ic,
    unchanged: uc,
    courseOpen: co,
  });
  result.checks.push({ name: "browser-network.no-page-errors", pass: result.errors.length === 0, errorCount: result.errors.length });
  await context.close();
} catch (e) {
  result.harnessError = e instanceof Error ? e.message : String(e);
} finally {
  if (browser) await browser.close().catch(() => {});
}
result.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outDir, "browser-network-regression.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  checks: result.checks,
  event: result.event,
  initialLoadCounts: result.initialLoadCounts,
  unchangedCounts: result.unchangedCounts,
  courseOpenCounts: result.courseOpenCounts,
  courseRepeatCounts: result.courseRepeatCounts,
  harnessError: result.harnessError || null,
}, null, 2));
process.exitCode = result.checks.every((c) => c.pass) ? 0 : 1;
