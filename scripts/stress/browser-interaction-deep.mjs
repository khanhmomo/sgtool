#!/usr/bin/env node
/** Supplemental real-browser interaction evidence for the stress campaign.
 * Runs against an already-running isolated harness while protocol load is active.
 * It measures client-side day/filter switching, editor input feedback, autosave
 * completion, Tactic Intelligence and Tactic History opening without changing
 * protected UI markup. */
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "fs";
import path from "path";

const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : null;
}).filter(Boolean));
const root = args.env ? path.dirname(path.resolve(args.env)) : path.resolve(".stress-artifacts/run-definitive-full");
const env = JSON.parse(readFileSync(args.env || path.join(root, "environment.json"), "utf8"));
const manifest = JSON.parse(readFileSync(env.manifest || path.join(root, "fixture-manifest.json"), "utf8"));
const outFile = path.join(root, "browser-interaction-results.json");
const base = env.apps?.[1]?.base || env.apps?.[0]?.base;
if (!base) throw new Error("no running isolated app in environment.json");

function fmtUs(ymd) {
  const d = new Date(`${ymd}T12:00:00`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function stats(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  const pick = (p) => a.length ? a[Math.min(a.length - 1, Math.ceil(a.length * p / 100) - 1)] : null;
  return { count: a.length, p50: pick(50), p95: pick(95), max: a[a.length - 1] ?? null };
}
async function installPerf(context) {
  await context.addInitScript(() => {
    window.__stressPerf = { longTasks: 0, longTaskMs: 0, maxLongTaskMs: 0, cls: 0 };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__stressPerf.longTasks++;
          window.__stressPerf.longTaskMs += e.duration;
          window.__stressPerf.maxLongTaskMs = Math.max(window.__stressPerf.maxLongTaskMs, e.duration);
        }
      }).observe({ type: "longtask", buffered: true });
    } catch {}
  });
}
async function perf(page) {
  return page.evaluate(() => window.__stressPerf || { longTasks: 0, longTaskMs: 0, maxLongTaskMs: 0 });
}
async function twoFramesMs(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const t = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t)));
  }));
}
async function blockThirdParty(context) {
  await context.route("**/*", async (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["127.0.0.1", "localhost"].includes(host) ? route.continue() : route.abort();
  });
}
async function signIn(page, email, password) {
  await page.goto(`${base}/login`, { waitUntil: "load" });
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/dashboard/, { timeout: 15000 });
}
async function clickMeasured(page, locator, waitMs = 250) {
  const before = await perf(page);
  const t0 = performance.now();
  await locator.click({ timeout: 8000 });
  const feedbackMs = await twoFramesMs(page);
  await page.waitForTimeout(waitMs);
  const after = await perf(page);
  return {
    feedbackMs,
    wallMs: performance.now() - t0,
    longTasksDelta: after.longTasks - before.longTasks,
    longTaskMsDelta: Math.round((after.longTaskMs - before.longTaskMs) * 100) / 100,
    maxLongTaskMs: after.maxLongTaskMs,
  };
}

const result = { startedAt: new Date().toISOString(), base, checks: [], errors: [] };
let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-dev-shm-usage"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await installPerf(context);
  await blockThirdParty(context);
  const page = await context.newPage();
  page.on("pageerror", (e) => result.errors.push({ type: "pageerror", message: e.message }));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !/^Failed to load resource:/.test(msg.text())) {
      result.errors.push({ type: "console", message: msg.text().slice(0, 500) });
    }
  });

  const outdoor = [...manifest.liveOutdoor].sort((a, b) => (b.photographers?.length || 0) - (a.photographers?.length || 0))[0];
  const hyrox = [...manifest.liveHyrox].sort((a, b) => (b.photographers?.length || 0) - (a.photographers?.length || 0))[0];

  // Public photographer interactions on the heaviest outdoor event: day switch,
  // photographer filtering and sort changes are pure client-side work over the
  // already-delivered published tactic, so they directly exercise main-thread cost.
  await page.goto(`${base}/e/${outdoor.slug}`, { waitUntil: "load", timeout: 30000 });
  await page.waitForTimeout(800);
  const outdoorEnd = fmtUs(String(outdoor.endDate || outdoor.date).slice(0, 10));
  const dateButtonRe = /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4}/;
  const outdoorDayButtons = page.locator("button:visible").filter({ hasText: dateButtonRe });
  const outdoorDayCount = await outdoorDayButtons.count();
  const outdoorDayButton = outdoorDayButtons.nth(Math.max(0, outdoorDayCount - 1));
  result.publicOutdoor = { eventId: outdoor.id, roster: outdoor.photographers?.length || 0, endDateLabel: outdoorEnd };
  if (await outdoorDayButton.count()) {
    result.publicOutdoor.daySwitch = await clickMeasured(page, outdoorDayButton, 350);
  } else {
    result.publicOutdoor.daySwitch = { skipped: "end-date public day button not found" };
  }
  const filter = page.locator("select").first();
  if (await filter.count()) {
    const options = await filter.locator("option").evaluateAll((xs) => xs.map((x) => x.value).filter(Boolean));
    if (options.length) {
      const before = await perf(page);
      const t0 = performance.now();
      await filter.selectOption(options[0]);
      const feedbackMs = await twoFramesMs(page);
      await page.waitForTimeout(300);
      const after = await perf(page);
      result.publicOutdoor.photographerFilter = { feedbackMs, wallMs: performance.now() - t0, longTasksDelta: after.longTasks - before.longTasks, longTaskMsDelta: after.longTaskMs - before.longTaskMs };
    }
  }

  // Public HYROX interactions: day switching and per-shift station filtering on
  // a large roster. Shift cards themselves are simultaneously visible on desktop;
  // station filtering is the meaningful shift-table interaction there.
  if (hyrox) {
    await page.goto(`${base}/e/${hyrox.slug}`, { waitUntil: "load", timeout: 30000 });
    await page.waitForTimeout(800);
    const hyroxEnd = fmtUs(String(hyrox.endDate || hyrox.date).slice(0, 10));
    const hyroxDayButtons = page.locator("button:visible").filter({ hasText: dateButtonRe });
    const hyroxDayCount = await hyroxDayButtons.count();
    const hyroxDayButton = hyroxDayButtons.nth(Math.max(0, hyroxDayCount - 1));
    result.publicHyrox = { eventId: hyrox.id, roster: hyrox.photographers?.length || 0, endDateLabel: hyroxEnd };
    if (await hyroxDayButton.count()) result.publicHyrox.daySwitch = await clickMeasured(page, hyroxDayButton, 350);
    const stationSelect = page.locator("select:visible").first();
    if (await stationSelect.count()) {
      const values = await stationSelect.locator("option").evaluateAll((xs) => xs.map((x) => x.value).filter((v) => v && v !== "ALL"));
      if (values.length) {
        const before = await perf(page);
        const t0 = performance.now();
        await stationSelect.selectOption(values[0]);
        const feedbackMs = await twoFramesMs(page);
        await page.waitForTimeout(300);
        const after = await perf(page);
        result.publicHyrox.stationFilter = { feedbackMs, wallMs: performance.now() - t0, longTasksDelta: after.longTasks - before.longTasks, longTaskMsDelta: after.longTaskMs - before.longTaskMs };
      }
    }
  }

  // Authenticated editor evidence on the same heavy outdoor event.
  await signIn(page, outdoor.ownerEmail, manifest.password);
  await page.goto(`${base}/events/${outdoor.id}`, { waitUntil: "load", timeout: 30000 });
  await page.waitForTimeout(1000);
  result.workspace = { eventId: outdoor.id };

  result.workspace.tacticTabOpen = await clickMeasured(page, page.getByRole("button", { name: /^Tactic/i }).first(), 800);
  const issuesButton = page.getByRole("button", { name: /Issues/i }).first();
  if (await issuesButton.count()) {
    const before = await perf(page);
    const t0 = performance.now();
    await issuesButton.click();
    const feedbackMs = await twoFramesMs(page);
    await page.getByRole("dialog").waitFor({ timeout: 5000 });
    const wallMs = performance.now() - t0;
    const after = await perf(page);
    const text = await page.getByRole("dialog").textContent();
    result.workspace.tacticIssuesOpen = { feedbackMs, wallMs, longTasksDelta: after.longTasks - before.longTasks, longTaskMsDelta: after.longTaskMs - before.longTaskMs, dialogVisible: true, issueSummaryText: (text || "").slice(0, 180) };
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  } else {
    result.workspace.tacticIssuesOpen = { skipped: "Issues button not found" };
  }

  const historyButton = page.getByRole("button", { name: /^History$/i }).first();
  if (await historyButton.count()) {
    const responsePromise = page.waitForResponse((res) => res.url().includes(`/api/events/${outdoor.id}/tactic-revisions`) && res.request().method() === "GET", { timeout: 8000 }).catch(() => null);
    const before = await perf(page);
    const t0 = performance.now();
    await historyButton.click();
    const feedbackMs = await twoFramesMs(page);
    await page.getByRole("dialog").waitFor({ timeout: 5000 });
    const response = await responsePromise;
    const wallMs = performance.now() - t0;
    const after = await perf(page);
    result.workspace.tacticHistoryOpen = { feedbackMs, wallMs, apiStatus: response?.status() || null, longTasksDelta: after.longTasks - before.longTasks, longTaskMsDelta: after.longTaskMs - before.longTaskMs, dialogVisible: true };
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  } else {
    result.workspace.tacticHistoryOpen = { skipped: "History button not found" };
  }

  await page.getByRole("button", { name: /^Info/i }).first().click();
  await page.waitForTimeout(500);
  const venueInput = page.locator("label", { hasText: "Venue name" }).locator("input").first();
  if (await venueInput.count()) {
    const original = await venueInput.inputValue();
    const marker = `s${Date.now().toString(36)}`;
    const frames = [];
    let patchPromise = null;
    let lastKeyAt = 0;
    for (let i = 0; i < marker.length; i++) {
      if (i === marker.length - 1) {
        patchPromise = page.waitForResponse((res) => {
          const req = res.request();
          return req.method() === "PATCH" && res.url().includes(`/api/events/${outdoor.id}`) && (req.postData() || "").includes(marker);
        }, { timeout: 12000 }).catch(() => null);
      }
      lastKeyAt = performance.now();
      await venueInput.press(marker[i]);
      frames.push(await twoFramesMs(page));
    }
    const response = await patchPromise;
    const headersMs = response ? performance.now() - lastKeyAt : null;
    if (response) await response.finished().catch(() => {});
    const completeMs = response ? performance.now() - lastKeyAt : null;
    result.workspace.autosave = {
      inputFrameMs: stats(frames),
      characters: marker.length,
      patchStatus: response?.status() || null,
      timeFromLastKeyToHeadersMs: headersMs,
      timeFromLastKeyToBodyCompleteMs: completeMs,
      includesDebounceMs: 800,
    };
    // Restore the original synthetic venue name. The save queue serializes this
    // as the next workspace PATCH; exact content filtering is unnecessary here.
    const restorePromise = page.waitForResponse((res) => res.request().method() === "PATCH" && res.url().includes(`/api/events/${outdoor.id}`), { timeout: 12000 }).catch(() => null);
    await venueInput.fill(original);
    const restore = await restorePromise;
    if (restore) await restore.finished().catch(() => {});
    result.workspace.autosave.restoreStatus = restore?.status() || null;
  } else {
    result.workspace.autosave = { skipped: "Venue name input not found" };
  }

  const switchStats = [
    result.publicOutdoor?.daySwitch?.feedbackMs,
    result.publicOutdoor?.photographerFilter?.feedbackMs,
    result.publicHyrox?.daySwitch?.feedbackMs,
    result.publicHyrox?.stationFilter?.feedbackMs,
  ].filter((x) => Number.isFinite(x));
  result.checks.push({ name: "browser-interaction.public-day-filter-feedback", pass: switchStats.length > 0 && Math.max(...switchStats) < 150, measurements: switchStats });
  result.checks.push({ name: "browser-interaction.tactic-intelligence-opens", pass: !!result.workspace.tacticIssuesOpen?.dialogVisible, wallMs: result.workspace.tacticIssuesOpen?.wallMs ?? null });
  result.checks.push({ name: "browser-interaction.tactic-history-opens", pass: !!result.workspace.tacticHistoryOpen?.dialogVisible && [200, 304].includes(result.workspace.tacticHistoryOpen?.apiStatus), wallMs: result.workspace.tacticHistoryOpen?.wallMs ?? null, apiStatus: result.workspace.tacticHistoryOpen?.apiStatus ?? null });
  result.checks.push({ name: "browser-interaction.input-responsive-and-autosave-committed", pass: result.workspace.autosave?.patchStatus === 200 && (result.workspace.autosave?.inputFrameMs?.p95 ?? 999) < 150, autosave: result.workspace.autosave });
  await context.close();
} catch (e) {
  result.harnessError = e instanceof Error ? e.message : String(e);
} finally {
  if (browser) await browser.close().catch(() => {});
}
result.finishedAt = new Date().toISOString();
result.checks.push({ name: "browser-interaction.no-page-errors", pass: result.errors.length === 0, errorCount: result.errors.length });
writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ outFile, checks: result.checks, harnessError: result.harnessError || null }, null, 2));
