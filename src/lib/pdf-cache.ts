/**
 * Bounded content-hash cache for server-rendered PDFs.
 *
 * `@react-pdf/renderer` rendering is pure-CPU work in the request-handling
 * process — a few hundred milliseconds to seconds per large event. The load
 * campaign showed this is the single most dangerous latency amplifier in the
 * app: at 250 concurrent users PDF exports queued tens of seconds behind each
 * other and starved unrelated traffic, and the public `/e/[slug]/tactic.pdf`
 * route lets every photographer trigger a fresh render (race-morning spike).
 *
 * The output is a pure function of the serialized input — same event content,
 * same PDF. The cache key is therefore a hash of the exact input object: any
 * edit changes the key and forces a re-render, so correctness never depends on
 * understanding which mutations matter. The footer's "generated" date then
 * truthfully reports when the content was rendered. Bounded by entry count and
 * total bytes; per-instance memory only, no infrastructure.
 */
import { createHash } from "crypto";

interface Entry { buf: Buffer; bytes: number; at: number }
const MAX_ENTRIES = Math.max(1, Number(process.env.PDF_CACHE_MAX_ENTRIES ?? "24") || 24);
const MAX_BYTES = Math.max(1, Number(process.env.PDF_CACHE_MAX_BYTES ?? String(16 * 1024 * 1024)) || 16 * 1024 * 1024);

const MAX_IN_FLIGHT = Math.max(1, Number(process.env.PDF_CACHE_MAX_IN_FLIGHT ?? "1") || 1);
// Pending renders waiting for a worker slot. Without a bound a burst of
// distinct keys (e.g. many different events exported at once) queues
// unboundedly behind the single worker — memory growth plus unbounded
// latency. Excess requests get a controlled overload response instead.
const MAX_QUEUE = Math.max(0, Number(process.env.PDF_CACHE_MAX_QUEUE ?? "8") || 8);

/** Controlled overload signal — routes map this to 503/Retry-After. */
export class PdfOverloadError extends Error {
  constructor() {
    super("PDF render queue is full — retry shortly");
    this.name = "PdfOverloadError";
  }
}

type RenderTask = {
  key: string;
  render: () => Promise<Buffer>;
  resolve: (buf: Buffer) => void;
  reject: (err: unknown) => void;
};
const g = globalThis as unknown as {
  _pdfCache?: Map<string, Entry>;
  _pdfCacheBytes?: number;
  _pdfCacheInflight?: Map<string, Promise<Buffer>>;
  _pdfCacheQueue?: RenderTask[];
  _pdfCacheActive?: number;
};

function cacheStore() {
  if (!g._pdfCache) g._pdfCache = new Map();
  return g._pdfCache;
}

// Fields excluded from the content hash because they are volatile operational
// metadata that no PDF element renders: modification timestamps (bumped by
// every write), the embedded GPX location stream and camera-check state
// (written continuously during race day — exactly when photographer download
// spikes need the cache most) and lifecycle evaluation timestamps (written by
// cron). Including them would degenerate the cache to near-zero hit rate
// during the exact scenario it exists for. Correctness guard: a regression
// test scans both PDF templates and fails if any excluded field is ever
// rendered — the failure mode of a template change is therefore a broken
// test, never a stale PDF.
export const PDF_HASH_EXCLUDED_FIELDS = [
  "updatedAt", "createdAt", "courseUpdatedAt",
  "locationLogs", "cameraCheck", "lifecycleEvaluatedAt",
];

export function pdfCacheKey(template: string, input: unknown): string {
  const clone = JSON.parse(JSON.stringify(input));
  const ev = clone && typeof clone === "object" ? (clone as Record<string, unknown>).event : null;
  if (ev && typeof ev === "object") {
    for (const k of PDF_HASH_EXCLUDED_FIELDS) delete (ev as Record<string, unknown>)[k];
  }
  const json = JSON.stringify(clone);
  return `${template}:${createHash("sha256").update(json).digest("hex").slice(0, 32)}`;
}

function storeRendered(key: string, buf: Buffer) {
  const cache = cacheStore();
  const bytes = buf.byteLength;
  // Replacing a same-key entry must not double-count bytes. Keys normally do
  // not change representation while in flight, but eviction/reuse can make
  // this happen in a long-running process.
  const previous = cache.get(key);
  if (previous) g._pdfCacheBytes = Math.max(0, (g._pdfCacheBytes || 0) - previous.bytes);
  cache.set(key, { buf, bytes, at: Date.now() });
  g._pdfCacheBytes = (g._pdfCacheBytes || 0) + bytes;
  while (cache.size > MAX_ENTRIES || (g._pdfCacheBytes || 0) > MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = cache.get(oldest);
    cache.delete(oldest);
    g._pdfCacheBytes = Math.max(0, (g._pdfCacheBytes || 0) - (evicted?.bytes || 0));
    if (cache.size === 0) break;
  }
}

function pumpPdfQueue() {
  if (!g._pdfCacheInflight) g._pdfCacheInflight = new Map();
  if (!g._pdfCacheQueue) g._pdfCacheQueue = [];
  while ((g._pdfCacheActive || 0) < MAX_IN_FLIGHT && g._pdfCacheQueue.length) {
    const task = g._pdfCacheQueue.shift()!;
    g._pdfCacheActive = (g._pdfCacheActive || 0) + 1;
    // The shared inflight promise was registered at enqueue time; the worker
    // simply settles it. Failure clears the inflight entry without caching
    // anything, so a later request retries cleanly.
    (async () => {
      try {
        const buf = await task.render();
        storeRendered(task.key, buf);
        task.resolve(buf);
      } catch (err) {
        task.reject(err);
      } finally {
        g._pdfCacheActive = Math.max(0, (g._pdfCacheActive || 0) - 1);
        g._pdfCacheInflight?.delete(task.key);
        pumpPdfQueue();
      }
    })();
  }
}

/**
 * Render through the bounded cache. Concurrent requests for identical content
 * share one in-flight render; different-content renders are additionally
 * bounded by PDF_CACHE_MAX_IN_FLIGHT. Rendering is still CPU-bound inside this
 * process — the bound prevents memory amplification and thundering herds; it
 * does not claim to remove first-render latency.
 */
export async function renderPdfCached(key: string, render: () => Promise<Buffer>): Promise<Buffer> {
  const cache = cacheStore();
  const hit = cache.get(key);
  if (hit) {
    // refresh recency for LRU eviction
    hit.at = Date.now();
    cache.delete(key);
    cache.set(key, hit);
    return hit.buf;
  }
  const existing = g._pdfCacheInflight?.get(key);
  if (existing) return existing;
  if (!g._pdfCacheQueue) g._pdfCacheQueue = [];
  if (!g._pdfCacheInflight) g._pdfCacheInflight = new Map();
  if (g._pdfCacheQueue.length >= MAX_QUEUE) {
    throw new PdfOverloadError();
  }
  // Register the shared promise AT ENQUEUE TIME (IA-09): identical requests
  // arriving while the worker is busy with an unrelated render must join this
  // one task, not queue duplicates. The entry lives until the render settles.
  const promise = new Promise<Buffer>((resolve, reject) => {
    g._pdfCacheQueue!.push({ key, render, resolve, reject });
  });
  // Attach a no-op error handler so a failed render with multiple waiters
  // cannot surface as an unhandled rejection; every waiter still rejects.
  promise.catch(() => null);
  g._pdfCacheInflight.set(key, promise);
  pumpPdfQueue();
  return promise;
}
