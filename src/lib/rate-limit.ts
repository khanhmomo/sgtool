/**
 * Lightweight in-memory rate limiter — fixed window per key.
 *
 * Honest scope: per serverless instance, best-effort abuse damping, not a
 * hard security boundary (instances scale horizontally and memory resets on
 * cold start). For this app's traffic profile — a handful of public-write
 * endpoints with real cost per hit (AI analysis, storage) — it converts
 * unlimited abuse into bounded abuse without adding infrastructure.
 */

const buckets = new Map<string, { count: number; resetAt: number }>();
// bound memory: keys are ip+route shaped; sweep lazily on access
const MAX_KEYS = 5000;

function sweep(now: number) {
  if (buckets.size < MAX_KEYS) return;
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
  // still too large (all active windows) — drop oldest arbitrary entries
  if (buckets.size >= MAX_KEYS) {
    const excess = buckets.size - MAX_KEYS;
    let i = 0;
    for (const k of buckets.keys()) {
      if (i++ >= excess) break;
      buckets.delete(k);
    }
  }
}

/**
 * Returns true when the request is allowed, false when the caller exceeded
 * `limit` requests inside `windowMs` for `key`.
 */
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  sweep(now);
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count += 1;
  return b.count <= limit;
}

/** Best-effort client IP from proxy headers — keyed limiting, never identity. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for") || "";
  return xff.split(",")[0].trim() || "unknown";
}
