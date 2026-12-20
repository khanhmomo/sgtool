// Temporary/dev utility used for SG-16 visual validation. Requires a local dev
// server, Edge/Chromium with --remote-debugging-port and a token file created
// outside the repository. It writes screenshots/diagnostics but never mutates app data.
import { readFileSync, mkdirSync, writeFileSync } from "fs";

const port = Number(process.env.CDP_PORT || 9333);
const token = readFileSync("/tmp/sgtool-tutorial-session-token", "utf8").trim();
const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
const diagName = process.env.DIAG_NAME || "diagnostics.json";
const outDir = "docs/visual-baselines/sg16";
mkdirSync(outDir, { recursive: true });

async function json(path, init) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, init);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
const version = await json("/json/version");
const target = await json("/json/new?url=about%3Ablank", { method: "PUT" });
void version;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let seq = 0;
const pending = new Map();
const runtimeErrors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  } else if (msg.method === "Runtime.exceptionThrown") {
    runtimeErrors.push(msg.params.exceptionDetails?.text || "exception");
  } else if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error") {
    runtimeErrors.push(msg.params.entry.text);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "evaluation failed");
  return r.result.value;
}
async function waitForLoad() {
  for (let i = 0; i < 80; i++) {
    const state = await evaluate("document.readyState").catch(() => "loading");
    if (state === "complete") break;
    await sleep(250);
  }
  await sleep(1800); // let Next hydration, fonts and tutorial images settle
}
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.data, "base64"));
}
async function diagnostics(label) {
  const d = await evaluate(`(() => {
    const navLinks=[...document.querySelectorAll('nav[aria-label="Tutorial sections"] a[href^="#"], .lg\\\\:hidden a[href^="#"]')];
    const hrefs=[...new Set(navLinks.map(a=>a.getAttribute('href')).filter(Boolean))];
    const missing=hrefs.filter(h=>!document.getElementById(h.slice(1)));
    const imgs=[...document.images];
    return {
      title: document.title,
      viewport: innerWidth + 'x' + innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      sections: document.querySelectorAll('section[id]').length,
      navTargets: hrefs.length,
      missingNavTargets: missing,
      images: imgs.length,
      brokenImages: imgs.filter(i=>!i.complete || !i.naturalWidth).map(i=>i.getAttribute('src')),
      desktopNavVisible: !!document.querySelector('aside nav[aria-label="Tutorial sections"]')?.offsetParent,
      h1: document.querySelector('h1')?.textContent || '',
      textLength: document.body.innerText.length,
    };
  })()`);
  return { label, ...d, runtimeErrors: [...new Set(runtimeErrors)] };
}

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Network.enable");
await send("Network.setCookie", {
  name: "authjs.session-token",
  value: token,
  url: appUrl,
  path: "/",
  httpOnly: true,
});

const results = [];
const noShots = process.env.NO_SHOTS === "1";
async function runViewport(label, width, height, mobile, captures) {
  runtimeErrors.length = 0;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await send("Page.navigate", { url: `${appUrl}/tutorial` });
  await waitForLoad();
  // Scroll through the document once so lazy Next images are actually requested,
  // then return to the top before measuring and capturing anchor states.
  await evaluate(`(async()=>{for(let y=0;y<document.documentElement.scrollHeight;y+=Math.max(500,innerHeight*0.8)){scrollTo(0,y);await new Promise(r=>setTimeout(r,120))}scrollTo(0,0);await new Promise(r=>setTimeout(r,700))})()`);
  results.push(await diagnostics(label));
  for (const [suffix, hash] of captures) {
    await evaluate(`document.getElementById(${JSON.stringify(hash)})?.scrollIntoView(); undefined`);
    await sleep(500);
    await shot(`${label}-${suffix}-${width}x${height}`);
  }
}

await runViewport("desktop", 1440, 900, false, noShots ? [] : [["top", "start"], ["rotation", "rotation"], ["gpx", "send-gpx"]]);
await runViewport("desktop-compact", 1280, 720, false, []);
await runViewport("mobile", 390, 844, true, noShots ? [] : [["top", "start"], ["course", "course"], ["reference", "reference"]]);
await runViewport("mobile-narrow", 360, 800, true, []);

writeFileSync(`${outDir}/${diagName}`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
ws.close();
