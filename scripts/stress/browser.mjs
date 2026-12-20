import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "fs";
import path from "path";
import { stats } from "./lib.mjs";

const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";

function navTimingObject(t) {
  if (!t) return {};
  return {
    dnsMs: t.domainLookupEnd - t.domainLookupStart,
    connectMs: t.connectEnd - t.connectStart,
    ttfbMs: t.responseStart - t.requestStart,
    responseMs: t.responseEnd - t.responseStart,
    domContentLoadedMs: t.domContentLoadedEventEnd - t.startTime,
    loadMs: t.loadEventEnd - t.startTime,
    transferSize: t.transferSize || 0,
    encodedBodySize: t.encodedBodySize || 0,
    decodedBodySize: t.decodedBodySize || 0,
  };
}

async function perfSnapshot(page) {
  return page.evaluate(async () => {
    if (typeof window.gc === "function") {
      window.gc();
      window.gc();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const nav = performance.getEntriesByType("navigation")[0]?.toJSON?.() || performance.getEntriesByType("navigation")[0] || null;
    return {
      navigation: nav,
      longTasks: window.__stressPerf?.longTasks || 0,
      longTaskMs: window.__stressPerf?.longTaskMs || 0,
      maxLongTaskMs: window.__stressPerf?.maxLongTaskMs || 0,
      cls: window.__stressPerf?.cls || 0,
      heapBytes: performance.memory?.usedJSHeapSize || null,
      resources: performance.getEntriesByType("resource").length,
    };
  });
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
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__stressPerf.cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {}
  });
}

async function measureGoto(page, url) {
  const started = Date.now();
  const response = await page.goto(url, { waitUntil: "load", timeout: 30000 });
  const wallMs = Date.now() - started;
  await page.waitForTimeout(350);
  const perf = await perfSnapshot(page);
  return { url, status: response?.status() || 0, wallMs, navigation: navTimingObject(perf.navigation), perf };
}

async function twoFramesMs(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const t = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t)));
  }));
}

export async function runBrowserRegression({ base, event, ownerEmail, password, adminEmail, outDir }) {
  mkdirSync(outDir, { recursive: true });
  const result = { startedAt: new Date().toISOString(), base, checks: [], errors: [] };
  let browser;
  try {
    browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-dev-shm-usage", "--js-flags=--expose-gc"] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, ignoreHTTPSErrors: false });
    await installPerf(context);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const local = ["127.0.0.1", "localhost"].includes(url.hostname);
      if (local) return route.continue();
      // The harness must not even casually load-test map tiles, fonts, analytics
      // or other third-party infrastructure. Browser rendering remains testable;
      // external media simply stays absent.
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => result.errors.push({ type: "pageerror", message: e.message }));
    result.resourceFailures = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text().slice(0, 500);
      if (/^Failed to load resource:/.test(text)) result.resourceFailures.push({ type: "console-resource", message: text });
      else result.errors.push({ type: "console", message: text });
    });
    page.on("requestfailed", (req) => {
      result.resourceFailures.push({ url: req.url(), error: req.failure()?.errorText || "failed" });
    });
    page.on("response", (res) => {
      if (res.status() >= 400) result.resourceFailures.push({ url: res.url(), status: res.status() });
    });

    // Public photographer surface.
    result.publicPage = await measureGoto(page, `${base}/e/${event.slug}`);
    result.checks.push({ name: "browser.public-page.status", pass: result.publicPage.status === 200, status: result.publicPage.status });

    // Real login flow, then TL workspace navigation.
    await page.goto(`${base}/login`, { waitUntil: "load" });
    await page.getByLabel(/email/i).fill(ownerEmail);
    await page.getByLabel(/password/i).fill(password);
    const loginStart = Date.now();
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/dashboard/, { timeout: 15000 });
    result.loginMs = Date.now() - loginStart;

    result.workspace = await measureGoto(page, `${base}/events/${event.id}`);
    result.checks.push({ name: "browser.workspace.status", pass: result.workspace.status === 200, status: result.workspace.status });
    await page.waitForTimeout(1200);

    const tabNames = ["Info", "Team", "Tactic", "Operations", "Course & Positions", "Files"];
    const switches = [];
    const markerCounts = [];
    const heapSeries = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      for (const name of tabNames) {
        const btn = page.getByRole("button", { name: new RegExp(`^${name.replace(/[<&]/g, "\\$&")}`, "i") }).first();
        if (!(await btn.count())) continue;
        const t0 = performance.now();
        await btn.click({ timeout: 5000 }).catch(() => {});
        const feedbackMs = await twoFramesMs(page);
        await page.waitForTimeout(name === "Course & Positions" ? 500 : 180);
        const wallMs = performance.now() - t0;
        const snap = await perfSnapshot(page);
        switches.push({ tab: name, cycle, feedbackMs, wallMs, longTasks: snap.longTasks, heapBytes: snap.heapBytes });
        heapSeries.push(snap.heapBytes);
        if (name === "Course & Positions") {
          markerCounts.push(await page.locator(".leaflet-marker-icon").count());
        }
      }
    }
    result.tabSwitches = switches;
    result.browserInteraction = {
      feedbackMs: stats(switches.map((x) => x.feedbackMs)),
      heapStartBytes: heapSeries[0] || null,
      heapEndBytes: heapSeries[heapSeries.length - 1] || null,
      heapGrowthBytes: heapSeries.length > 1 ? heapSeries[heapSeries.length - 1] - heapSeries[0] : null,
      warmCycleHeapGrowthBytes: heapSeries.length >= 18 ? heapSeries[17] - heapSeries[11] : null,
      heapSeries,
      mapMarkerCounts: markerCounts,
      mapMarkersStable: markerCounts.length > 1 && markerCounts.every((n) => n > 0) && markerCounts.every((n, i) => i === 0 || n >= markerCounts[i - 1]),
    };
    result.checks.push({ name: "browser.map-markers-remain-visible-across-tabs", pass: result.browserInteraction.mapMarkersStable, markerCounts, interpretation: "markers must never disappear during tab navigation; increases are legitimate because protocol-level GPX load runs concurrently" });

    // Publication feedback is a protected UX regression: pending copy must be
    // visible immediately even though the server mutation is asynchronous. The
    // control lives only in the Tactic tab, so activate that tab explicitly.
    await page.getByRole("button", { name: /^Tactic/i }).first().click().catch(() => {});
    await page.waitForTimeout(500);
    const tacticButton = page.locator('button[title="Visible on the photographer link — click to hide"], button[title="Hidden from photographers — click to publish"]').first();
    if (await tacticButton.count()) {
      const controlText = async () => ((await tacticButton.evaluate((el) => el.parentElement?.textContent || "").catch(() => "")) || "").trim();
      const beforeText = await controlText();
      await tacticButton.click();
      const synchronousText = await controlText();
      const feedbackFramesMs = await twoFramesMs(page);
      const immediateText = await controlText();
      const synchronousPendingVisible = /ing…/.test(synchronousText);
      const immediatePendingVisible = /ing…/.test(immediateText);
      result.publishFeedback = { beforeText, synchronousText, feedbackFramesMs, immediateText, synchronousPendingVisible, immediatePendingVisible, pendingFeedbackVisible: synchronousPendingVisible || immediatePendingVisible };
      // Restore the original publication state once the mutation settles.
      await page.waitForTimeout(1200);
      const settleText = await controlText();
      if (settleText && settleText !== beforeText && !/ing…/.test(settleText)) await tacticButton.click().catch(() => {});
      await page.waitForTimeout(700);
    } else {
      result.publishFeedback = { skipped: true };
    }
    result.checks.push({ name: "browser.publish-immediate-pending-feedback", pass: !!result.publishFeedback.pendingFeedbackVisible, synchronousText: result.publishFeedback.synchronousText || "", immediateText: result.publishFeedback.immediateText || "" });

    // Command Center and lazy System & Analytics mount.
    if (adminEmail) {
      const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 } });
      await installPerf(adminContext);
      await adminContext.route("**/*", async (route) => {
        const host = new URL(route.request().url()).hostname;
        return ["127.0.0.1", "localhost"].includes(host) ? route.continue() : route.abort();
      });
      const adminPage = await adminContext.newPage();
      adminPage.on("pageerror", (e) => result.errors.push({ type: "admin-pageerror", message: e.message }));
      await adminPage.goto(`${base}/login`, { waitUntil: "load" });
      await adminPage.getByLabel(/email/i).fill(adminEmail);
      await adminPage.getByLabel(/password/i).fill(password);
      await adminPage.getByRole("button", { name: /sign in/i }).click();
      await adminPage.waitForURL(/dashboard/, { timeout: 15000 });
      result.commandCenter = await measureGoto(adminPage, `${base}/dashboard`);
      await adminPage.waitForTimeout(1000);
      const sysStart = performance.now();
      await adminPage.getByRole("button", { name: /System & Analytics/i }).click().catch(() => {});
      const sysFeedback = await twoFramesMs(adminPage);
      await adminPage.waitForTimeout(1200);
      const sysPerf = await perfSnapshot(adminPage);
      result.systemAnalytics = {
        clickFeedbackMs: sysFeedback,
        wallMeasuredMs: performance.now() - sysStart,
        perf: sysPerf,
      };
      await adminContext.close();
    }

    result.finalPerf = await perfSnapshot(page);
    result.finishedAt = new Date().toISOString();
    await context.close();
  } catch (e) {
    result.harnessError = e instanceof Error ? e.message : String(e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    writeFileSync(path.join(outDir, "browser-results.json"), JSON.stringify(result, null, 2));
  }
  result.checks.push({ name: "browser.no-page-errors", pass: result.errors.length === 0, errorCount: result.errors.length });
  writeFileSync(path.join(outDir, "browser-results.json"), JSON.stringify(result, null, 2));
  return result;
}


async function blockThirdParty(context) {
  await context.route("**/*", async (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["127.0.0.1", "localhost"].includes(host) ? route.continue() : route.abort();
  });
}

async function signIn(page, base, email, password) {
  await page.goto(`${base}/login`, { waitUntil: "load" });
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/dashboard/, { timeout: 15000 });
}

/** Focused state-preservation regression evidence. Unlike the broad browser
 * smoke run, this deliberately changes the Leaflet viewport and then forces a
 * server-visible event refresh while protocol load is already running. */
export async function runBrowserStateRegression({ base, event, ownerEmail, password, adminEmail, outDir }) {
  const result = { startedAt: new Date().toISOString(), base, eventId: event.id, checks: [], errors: [] };
  let browser;
  try {
    browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await installPerf(context);
    await blockThirdParty(context);
    const page = await context.newPage();
    page.on("pageerror", (e) => result.errors.push({ type: "pageerror", message: e.message }));
    await signIn(page, base, ownerEmail, password);
    await page.goto(`${base}/events/${event.id}`, { waitUntil: "load", timeout: 30000 });
    await page.getByRole("button", { name: /^Course & Positions/i }).first().click();
    await page.locator(".leaflet-container").first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(1000);

    const positionMarkerPoints = () => page.evaluate(() =>
      [...document.querySelectorAll(".pos-marker")].slice(0, 10).map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: el.textContent || "" };
      })
    );
    const initialPoints = await positionMarkerPoints();
    const mapBox = await page.locator(".leaflet-container").first().boundingBox();
    if (mapBox) {
      const cx = mapBox.x + mapBox.width * 0.52;
      const cy = mapBox.y + mapBox.height * 0.52;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 170, cy + 95, { steps: 12 });
      await page.mouse.up();
    }
    const zoomIn = page.locator(".leaflet-control-zoom-in").first();
    if (await zoomIn.count()) await zoomIn.click().catch(() => {});
    await page.waitForTimeout(1000);
    const viewportPoints = await positionMarkerPoints();
    const panDelta = initialPoints.length && viewportPoints.length
      ? Math.hypot(viewportPoints[0].x - initialPoints[0].x, viewportPoints[0].y - initialPoints[0].y)
      : 0;

    const fullEventFetchCount = () => page.evaluate((eventId) =>
      performance.getEntriesByType("resource")
        .filter((e) => e.name.includes(`/api/events/${eventId}?`) && !e.name.includes("probe=1"))
        .length
    , event.id);
    const fetchesBefore = await fullEventFetchCount();
    const marker = `browser-viewport-probe-${Date.now()}`;
    const writeStatus = await page.evaluate(async ({ eventId, marker }) => {
      const res = await fetch(`/api/events/${eventId}?course=0`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: marker }),
      });
      return res.status;
    }, { eventId: event.id, marker });
    await page.waitForTimeout(8500);
    const fetchesAfter = await fullEventFetchCount();
    const afterPoints = await positionMarkerPoints();
    const comparable = Math.min(viewportPoints.length, afterPoints.length);
    const deltas = [];
    for (let i = 0; i < comparable; i++) {
      if (viewportPoints[i].label !== afterPoints[i].label) continue;
      deltas.push(Math.hypot(afterPoints[i].x - viewportPoints[i].x, afterPoints[i].y - viewportPoints[i].y));
    }
    const maxDriftPx = deltas.length ? Math.max(...deltas) : null;
    const refreshObserved = fetchesAfter > fetchesBefore;
    result.courseViewport = {
      writeStatus,
      panDeltaPx: Math.round(panDelta * 10) / 10,
      refreshObserved,
      fullEventFetchesBefore: fetchesBefore,
      fullEventFetchesAfter: fetchesAfter,
      comparedMarkers: deltas.length,
      maxDriftPx,
      markerSampleBefore: viewportPoints.slice(0, 4),
      markerSampleAfter: afterPoints.slice(0, 4),
    };
    result.checks.push({
      name: "browser.course-map-viewport-survives-background-refresh",
      pass: writeStatus === 200 && panDelta > 30 && refreshObserved && maxDriftPx !== null && maxDriftPx <= 3,
      writeStatus, panDeltaPx: result.courseViewport.panDeltaPx, refreshObserved, comparedMarkers: deltas.length, maxDriftPx,
    });

    if (adminEmail) {
      const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 } });
      await blockThirdParty(adminContext);
      const adminPage = await adminContext.newPage();
      adminPage.on("pageerror", (e) => result.errors.push({ type: "admin-pageerror", message: e.message }));
      await signIn(adminPage, base, adminEmail, password);
      await adminPage.goto(`${base}/dashboard`, { waitUntil: "load", timeout: 30000 });
      const mapSelector = 'svg[aria-label="World map with event locations"]';
      await adminPage.locator(mapSelector).first().waitFor({ timeout: 10000 });
      await adminPage.evaluate((selector) => { window.__stressCommandMapNode = document.querySelector(selector); }, mapSelector);
      const dashboardResponse = adminPage.waitForResponse((res) => res.url().includes("/api/admin/dashboard") && res.request().method() === "GET", { timeout: 12000 }).catch(() => null);
      await adminPage.getByRole("button", { name: /^Refresh/i }).first().click();
      const refreshResponse = await dashboardResponse;
      await adminPage.waitForTimeout(700);
      const sameAfterRefresh = await adminPage.evaluate((selector) => window.__stressCommandMapNode === document.querySelector(selector), mapSelector);
      await adminPage.getByRole("button", { name: /System & Analytics/i }).first().click();
      await adminPage.waitForTimeout(700);
      await adminPage.getByRole("button", { name: /Command Center/i }).first().click();
      await adminPage.waitForTimeout(700);
      const tabRoundTripSameNode = await adminPage.evaluate((selector) => window.__stressCommandMapNode === document.querySelector(selector), mapSelector);
      result.commandCenterMap = {
        refreshResponseStatus: refreshResponse?.status() || null,
        sameNodeAfterRefresh: sameAfterRefresh,
        sameNodeAfterTabRoundTrip: tabRoundTripSameNode,
      };
      result.checks.push({
        name: "browser.command-center-map-not-remounted-by-refresh-or-tabs",
        pass: !!(refreshResponse && refreshResponse.ok()) && sameAfterRefresh === true && tabRoundTripSameNode === true,
        refreshResponseStatus: result.commandCenterMap.refreshResponseStatus,
        sameAfterRefresh,
        sameAfterTabRoundTrip: tabRoundTripSameNode,
      });
      await adminContext.close();
    }
    await context.close();
  } catch (e) {
    result.harnessError = e instanceof Error ? e.message : String(e);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  result.finishedAt = new Date().toISOString();
  result.checks.push({ name: "browser-state.no-page-errors", pass: result.errors.length === 0, errorCount: result.errors.length });
  if (outDir) writeFileSync(path.join(outDir, "browser-state-results.json"), JSON.stringify(result, null, 2));
  return result;
}
