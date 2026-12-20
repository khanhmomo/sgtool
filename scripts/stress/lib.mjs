import { performance } from "perf_hooks";
import { createWriteStream, mkdirSync, writeFileSync, readFileSync } from "fs";
import path from "path";
import crypto from "crypto";

export const ROOT = process.cwd();
export const ARTIFACT_ROOT = path.join(ROOT, ".stress-artifacts");

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const eq = a.indexOf("=");
    if (eq >= 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = true;
  }
  return out;
}

export function runId() {
  return `${new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${crypto.randomBytes(3).toString("hex")}`;
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; }
}
export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  writeFileSync(file, JSON.stringify(value, null, 2));
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function choice(rnd, arr) { return arr[Math.floor(rnd() * arr.length)]; }
export function int(rnd, min, max) { return min + Math.floor(rnd() * (max - min + 1)); }
export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function clone(v) { return JSON.parse(JSON.stringify(v)); }
export function uuid() { return crypto.randomUUID(); }

export function ymdLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + days);
  return ymdLocal(d);
}
export function dateRangeYmd(start, end, max = 60) {
  const out = [];
  for (let cur = start; cur <= end && out.length < max; cur = addDaysYmd(cur, 1)) out.push(cur);
  return out;
}

export function assertIsolatedMongoUri(uri) {
  let u;
  try { u = new URL(uri); } catch { throw new Error("Invalid MongoDB URI for isolated stress test"); }
  const host = u.hostname;
  const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error(`Refusing non-local stress MongoDB host ${host}`);
  }
  if (!/^sgstress-[a-z0-9-]+$/i.test(db)) {
    throw new Error(`Refusing stress database without sgstress-* name: ${db || "(none)"}`);
  }
  return { host, db, uri };
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function stats(values) {
  const arr = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b);
  return {
    count: arr.length,
    min: arr[0] ?? null,
    p50: percentile(arr, 50),
    p95: percentile(arr, 95),
    p99: percentile(arr, 99),
    max: arr[arr.length - 1] ?? null,
    avg: arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null,
  };
}

function createRequestAccumulator() {
  return {
    requests: 0,
    successful2xx3xx: 0,
    unexpected5xx: 0,
    timeouts: 0,
    expected409: 0,
    unexpected409: 0,
    expected429: 0,
    unexpected429: 0,
    bytes: 0,
    requestBytes: 0,
    durations: [],
    status: {},
    labels: new Map(),
  };
}

function addRequestSample(acc, s) {
  acc.requests += 1;
  acc.durations.push(s.durMs);
  const st = s.status || 0;
  acc.status[st] = (acc.status[st] || 0) + 1;
  if (st >= 200 && st < 400) acc.successful2xx3xx += 1;
  if (st >= 500 && !s.expect5xx) acc.unexpected5xx += 1;
  if (s.error && /timeout|abort/i.test(s.error)) acc.timeouts += 1;
  if (st === 409) { if (s.expect409) acc.expected409 += 1; else acc.unexpected409 += 1; }
  if (st === 429) { if (s.expect429) acc.expected429 += 1; else acc.unexpected429 += 1; }
  acc.bytes += s.bytes || 0;
  acc.requestBytes += s.requestBytes || 0;
  if (!acc.labels.has(s.label)) {
    acc.labels.set(s.label, { durations: [], ok: 0, s4xx: 0, s5xx: 0, errors: 0, bytes: 0, requestBytes: 0 });
  }
  const label = acc.labels.get(s.label);
  label.durations.push(s.durMs);
  if (st >= 200 && st < 400) label.ok += 1;
  if (st >= 400 && st < 500) label.s4xx += 1;
  if (st >= 500) label.s5xx += 1;
  if (s.error) label.errors += 1;
  label.bytes += s.bytes || 0;
  label.requestBytes += s.requestBytes || 0;
}

function finalizeRequestAccumulator(acc) {
  const labels = Object.fromEntries([...acc.labels.entries()].map(([name, row]) => [name, {
    ...stats(row.durations),
    ok: row.ok,
    s4xx: row.s4xx,
    s5xx: row.s5xx,
    errors: row.errors,
    bytes: row.bytes,
    requestBytes: row.requestBytes,
  }]));
  return {
    requests: acc.requests,
    successful2xx3xx: acc.successful2xx3xx,
    status: acc.status,
    unexpected5xx: acc.unexpected5xx,
    timeouts: acc.timeouts,
    expected409: acc.expected409,
    unexpected409: acc.unexpected409,
    expected429: acc.expected429,
    unexpected429: acc.unexpected429,
    latency: stats(acc.durations),
    bytes: acc.bytes,
    requestBytes: acc.requestBytes,
    labels,
  };
}

export class Metrics {
  constructor(outDir) {
    this.outDir = ensureDir(outDir);
    this.file = path.join(this.outDir, "requests.jsonl");
    this.stream = createWriteStream(this.file, { flags: "a" });
    this.stage = "unstaged";
    this.started = performance.now();
    this.inFlight = 0;
    this.maxInFlightOverall = 0;
    this.maxInFlightByStage = new Map();
    this.overallAccumulator = createRequestAccumulator();
    this.stageAccumulators = new Map();
  }
  setStage(stage) { this.stage = stage; }
  begin() {
    this.inFlight += 1;
    this.maxInFlightOverall = Math.max(this.maxInFlightOverall, this.inFlight);
    this.maxInFlightByStage.set(this.stage, Math.max(this.maxInFlightByStage.get(this.stage) || 0, this.inFlight));
  }
  end() { this.inFlight = Math.max(0, this.inFlight - 1); }
  maxInFlight(stage = null) {
    return stage ? (this.maxInFlightByStage.get(stage) || 0) : this.maxInFlightOverall;
  }
  record(sample) {
    const row = {
      t: new Date().toISOString(),
      stage: this.stage,
      ...sample,
    };
    addRequestSample(this.overallAccumulator, row);
    if (!this.stageAccumulators.has(row.stage)) this.stageAccumulators.set(row.stage, createRequestAccumulator());
    addRequestSample(this.stageAccumulators.get(row.stage), row);
    this.stream.write(JSON.stringify(row) + "\n");
  }
  close() { this.stream.end(); }
  count() { return this.overallAccumulator.requests; }
  summary(stage = null) {
    const acc = stage ? this.stageAccumulators.get(stage) : this.overallAccumulator;
    return finalizeRequestAccumulator(acc || createRequestAccumulator());
  }
}

export function summarizeRequests(samples, stage = null) {
  const acc = createRequestAccumulator();
  for (const s of samples) {
    if ((!stage || s.stage === stage) && !s.excluded) addRequestSample(acc, s);
  }
  return finalizeRequestAccumulator(acc);
}


function estimateRequestBytes(body) {
  if (!body) return 0;
  if (typeof body === "string") return Buffer.byteLength(body);
  if (body instanceof URLSearchParams) return Buffer.byteLength(body.toString());
  if (Buffer.isBuffer(body)) return body.length;
  if (body instanceof FormData) {
    let bytes = 0;
    for (const [name, value] of body.entries()) {
      bytes += Buffer.byteLength(name) + 80;
      if (typeof value === "string") bytes += Buffer.byteLength(value);
      else if (value && typeof value.size === "number") bytes += value.size + Buffer.byteLength(value.name || "") + Buffer.byteLength(value.type || "");
    }
    return bytes;
  }
  if (typeof body.byteLength === "number") return body.byteLength;
  return 0;
}

export async function timedFetch(metrics, label, url, options = {}) {
  metrics?.begin();
  try {
    const started = performance.now();
    const method = options.method || "GET";
    const requestBytes = estimateRequestBytes(options.body);
    try {
      const res = await fetch(url, options);
      const text = await res.text();
      const durMs = performance.now() - started;
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {}
      const sample = {
        label, method, url: redactUrl(url), status: res.status, durMs, bytes: Buffer.byteLength(text), requestBytes,
        expect409: !!options.expect409, expect429: !!options.expect429, expect5xx: !!options.expect5xx,
        role: options.role || "", vu: options.vu ?? null,
      };
      if (res.status >= 400) sample.responseSnippet = text.slice(0, 220);
      metrics?.record(sample);
      return { ok: res.ok, status: res.status, headers: res.headers, text, json, bytes: sample.bytes, durMs };
    } catch (e) {
      const durMs = performance.now() - started;
      metrics?.record({
        label, method, url: redactUrl(url), status: 0, durMs, bytes: 0, requestBytes,
        error: e instanceof Error ? e.message : String(e),
        expect409: !!options.expect409, expect429: !!options.expect429, expect5xx: !!options.expect5xx,
        role: options.role || "", vu: options.vu ?? null,
      });
      return { ok: false, status: 0, headers: new Headers(), text: "", json: null, bytes: 0, durMs, error: e instanceof Error ? e.message : String(e) };
    }
  } finally {
    metrics?.end();
  }
}

function redactUrl(url) {
  try {
    const u = new URL(url);
    u.search = "";
    return u.pathname;
  } catch { return String(url).split("?")[0]; }
}

export async function login(base, email, password, metrics = null, label = "auth.login", clientIp = "") {
  const ipHeaders = clientIp ? { "x-forwarded-for": clientIp } : {};
  const csrfRes = await timedFetch(metrics, `${label}.csrf`, `${base}/api/auth/csrf`, { headers: ipHeaders });
  if (!csrfRes.ok) throw new Error(`CSRF failed for ${email}: ${csrfRes.status}`);
  const { csrfToken } = csrfRes.json || {};
  const csrfCookies = csrfRes.headers.getSetCookie?.() || [];
  const cookieHeader = csrfCookies.map((c) => c.split(";")[0]).join("; ");
  const res = await fetch(`${base}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookieHeader, ...ipHeaders },
    body: new URLSearchParams({ csrfToken, email, password }),
    redirect: "manual",
  });
  await res.arrayBuffer();
  const all = [...csrfCookies, ...(res.headers.getSetCookie?.() || [])];
  const session = all.map((c) => c.split(";")[0]).filter((c) => c.includes("session-token"));
  if (!session.length) throw new Error(`login failed for ${email}: no session cookie (status ${res.status})`);
  metrics?.record({ label, method: "POST", url: "/api/auth/callback/credentials", status: res.status, durMs: 0, bytes: 0, role: "auth" });
  return session.join("; ");
}

export async function runPool(size, worker) {
  const workers = Array.from({ length: size }, (_, i) => worker(i));
  return Promise.all(workers);
}

export function authHeaders(cookie, extra = {}) {
  return cookie ? { ...extra, Cookie: cookie } : { ...extra };
}

export function nowMs() { return performance.now(); }

export function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function appendCsvRow(stream, row) {
  stream.write(row.map(csvEscape).join(",") + "\n");
}
