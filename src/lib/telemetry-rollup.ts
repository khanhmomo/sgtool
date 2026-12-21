/**
 * Minute-bucket telemetry rollups — the bounded monitoring aggregation source.
 *
 * Correctness model (IA-03 redesign — single-writer serialized reconciliation):
 *  - Raw telemetry rows are the durable source of truth inside their retention
 *    window. They are the ONLY thing the request flush path persists.
 *  - Minute rollups are written exclusively by reconciliation passes, using
 *    absolute-value replacement derived from raw scans. There is no write-time
 *    increment path at all: with exactly one logical writer role recomputing
 *    absolute truth, no flush/crash/retry/instance-thaw interleaving can
 *    double-count a durable row, and no derivative write can exist for a row
 *    that was never persisted.
 *  - Freshness: each scheduled pass reconciles (a) every closed minute behind
 *    the durable cursor it has not covered yet, (b) the trailing hot window —
 *    the two newest closed minutes plus the currently-open minute — on every
 *    tick, so dashboard data trails reality by roughly one cron interval, and
 *    (c) any minute for which late-arriving durable rows are detected
 *    (straggler repair via the writtenAt insert timestamp).
 *  - Recovery: the durable cursor persists the newest fully-covered minute, so
 *    scheduler jitter, missed invocations and process restarts only delay
 *    coverage, never skip it. Late durable rows for minutes the cursor already
 *    passed create repair work through the straggler scan rather than being
 *    silently lost; cursor advancement never hides unreconciled rows.
 *  - Reconciler-vs-reconciler convergence: passes allocate a monotonic epoch
 *    before scanning and write through epoch fences, so even overlapping
 *    passes (expired lease while a slow holder is still running) converge to
 *    the newer scan instead of regressing to stale data.
 *  - Retention safety: minutes at or beyond the raw-retention floor — anchored
 *    to real wall-clock time with a conservative margin for TTL granularity —
 *    are never rewritten or zeroed. Rollup history survives raw expiration
 *    intact; a minute whose completeness cannot be established keeps its
 *    existing derivative values.
 *  - Exactness claim, precisely: counts/sums/maxima/status distributions and
 *    histogram bin counts converge exactly to the set of durably persisted
 *    raw rows once the covering reconciliation pass completes. Telemetry
 *    accepted only in memory before a process crash or database outage is
 *    measurement loss, not corruption, and is never claimed durable.
 *  - Percentiles are interpolated within histogram bins — approximate and
 *    labeled as such; they are never averages of other percentiles.
 */

export const LATENCY_BIN_EDGES = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000];
export const HIST_SLOTS = LATENCY_BIN_EDGES.length + 1;

export function binIndex(durMs: number): number {
  for (let i = 0; i < LATENCY_BIN_EDGES.length; i++) {
    if (durMs <= LATENCY_BIN_EDGES[i]) return i;
  }
  return LATENCY_BIN_EDGES.length;
}

/**
 * Interpolate a percentile within a merged histogram. Returns milliseconds.
 * Assumes uniform distribution inside the hit bin; the overflow bin reports
 * its lower edge (a floor — the true value is higher, documented in output).
 */
export function histPercentile(hist: number[], p: number): number {
  const total = hist.reduce((a, b) => a + (b || 0), 0);
  if (!total) return 0;
  const rank = (p / 100) * total;
  let cum = 0;
  for (let i = 0; i < hist.length; i++) {
    const inBin = hist[i] || 0;
    if (inBin && cum + inBin >= rank) {
      const lower = i === 0 ? 0 : LATENCY_BIN_EDGES[i - 1];
      const upper = i < LATENCY_BIN_EDGES.length ? LATENCY_BIN_EDGES[i] : LATENCY_BIN_EDGES[LATENCY_BIN_EDGES.length - 1];
      const frac = (rank - cum) / inBin;
      return Math.round((lower + frac * (upper - lower)) * 100) / 100;
    }
    cum += inBin;
  }
  return LATENCY_BIN_EDGES[LATENCY_BIN_EDGES.length - 1];
}

export function minuteOf(d: Date | number): Date {
  const ms = typeof d === "number" ? d : d.getTime();
  return new Date(Math.floor(ms / 60000) * 60000);
}

/** Stored histogram shape: object keys h0..h12 (positional array paths cannot upsert-increment). */
export function histObject(hist: number[]): Record<string, number> {
  const obj: Record<string, number> = {};
  hist.forEach((n, i) => {
    if (n) obj[`h${i}`] = n;
  });
  return obj;
}

/** Convert either stored shape back to a slot array for percentile math. */
export function histArray(stored: unknown): number[] {
  if (Array.isArray(stored)) return stored.map((n) => Number(n) || 0);
  const out = new Array(HIST_SLOTS).fill(0);
  if (stored && typeof stored === "object") {
    for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
      const m = k.match(/^h(\d+)$/);
      if (m) out[Number(m[1])] = Number(v) || 0;
    }
  }
  return out;
}

export interface RollupKey {
  minute: number; // epoch ms of minute start
  kind: "api" | "db" | "stage";
  key: string;
  method: string;
  category: string;
}

export interface MinuteIncrement {
  minute: Date;
  kind: "api" | "db" | "stage";
  key: string;
  method: string;
  category: string;
  count: number;
  errorCount: number;
  clientErrors: number;
  s2xx: number;
  s3xx: number;
  s4xx: number;
  s5xx: number;
  opFail: number;
  slowCount: number;
  sumMs: number;
  maxMs: number;
  bytes: number;
  hist: number[];
  first5xxTs: Date | null;
  lastTs: Date;
}

interface RollupRowLike {
  ts: Date;
  route: string;
  method?: string;
  status?: number;
  durMs: number;
  ok?: boolean;
  kind: "api" | "db" | "stage";
  bytes?: number;
  category?: string;
  reqId?: string;
  spans?: { kind: string; name: string; startOffsetMs: number; durMs: number; error?: boolean }[];
}

function emptyInc(minute: Date, kind: "api" | "db" | "stage", key: string, method: string, category: string): MinuteIncrement {
  return {
    minute, kind, key, method, category,
    count: 0, errorCount: 0, clientErrors: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0,
    opFail: 0, slowCount: 0, sumMs: 0, maxMs: 0, bytes: 0,
    hist: new Array(HIST_SLOTS).fill(0), first5xxTs: null, lastTs: new Date(0),
  };
}

// Mirrors the capture-time route classification so rows written before the
// category field existed roll up the same way they would have been classified live.
export function classifyRoute(route: string): string {
  if (/^\/api\/cron/.test(route)) return "cron";
  if (/^\/api\/telemetry/.test(route)) return "internal";
  if (/^\/api\/admin/.test(route)) return "admin";
  if (/^\/api\/public/.test(route) || /^\/api\/e\//.test(route) || /^\/e\//.test(route)) return "photographer";
  if (/^\/api\/auth/.test(route) || route === "/api/register") return "auth";
  if (/^\/events\//.test(route) || /^\/dashboard/.test(route) || /^upload:/.test(route)) return "team-leader";
  if (/^\/api\//.test(route)) return "team-leader";
  return "other";
}

/**
 * Fold a batch of raw telemetry rows (api request samples and standalone db
 * rows, with embedded waterfall spans) into per-minute increment batches.
 * Pure function — unit-tested directly, reused by both the live flush path
 * and reconciliation recomputation.
 */
export function computeMinuteIncrements(rows: RollupRowLike[]): MinuteIncrement[] {
  const acc = new Map<string, MinuteIncrement>();
  const get = (minute: Date, kind: "api" | "db" | "stage", key: string, method: string, category: string) => {
    const id = `${minute.getTime()}|${kind}|${key}|${method}|${category}`;
    let inc = acc.get(id);
    if (!inc) {
      inc = emptyInc(minute, kind, key, method, category);
      acc.set(id, inc);
    }
    return inc;
  };
  const bump = (inc: MinuteIncrement, durMs: number, ts: Date) => {
    inc.count += 1;
    inc.sumMs += durMs;
    inc.maxMs = Math.max(inc.maxMs, durMs);
    inc.hist[binIndex(durMs)] += 1;
    inc.lastTs = ts > inc.lastTs ? ts : inc.lastTs;
  };

  for (const row of rows) {
    if (row.kind === "stage") {
      // Sub-operation stage metrics (e.g. the storage write inside an upload
      // request): preserved as independent timing data under their own kind so
      // logical request totals count exactly one row per request (IA-10).
      const minute = minuteOf(row.ts);
      const sInc = get(minute, "stage" as never, row.route, row.method || "", row.category || "");
      bump(sInc, row.durMs, row.ts);
      if (row.ok === false) sInc.opFail += 1;
      sInc.bytes += row.bytes || 0;
    } else if (row.kind === "api") {
      const minute = minuteOf(row.ts);
      const category = row.category || classifyRoute(row.route);
      const inc = get(minute, "api", row.route, row.method || "", category);
      bump(inc, row.durMs, row.ts);
      const st = row.status || 0;
      if (st >= 200 && st < 300) inc.s2xx += 1;
      else if (st >= 300 && st < 400) inc.s3xx += 1;
      else if (st >= 400 && st < 500) { inc.s4xx += 1; inc.clientErrors += 1; }
      else if (st >= 500) {
        inc.s5xx += 1;
        inc.errorCount += 1;
        if (!inc.first5xxTs || row.ts < inc.first5xxTs) inc.first5xxTs = row.ts;
      }
      if (row.ok === false) inc.opFail += 1;
      inc.bytes += row.bytes || 0;
      // Waterfall spans roll up as db operations in the request's minute.
      // Attributing spans to their own start-offset minute would let a span
      // spill across a minute boundary, which minute-at-a-time recomputation
      // could never reconstruct consistently — the request minute keeps the
      // write path and reconciliation identical. Sub-minute placement is not
      // operationally meaningful at minute granularity.
      for (const span of row.spans || []) {
        if (span.kind !== "db") continue;
        const dInc = get(minute, "db", span.name, "", "");
        bump(dInc, span.durMs, row.ts);
        if (span.error) dInc.errorCount += 1;
        if (span.durMs >= 500) dInc.slowCount += 1;
      }
    } else {
      // Standalone db rows: only uncorrelated background work and waterfall
      // overflow rows belong in the rollup — legacy request-correlated rows
      // duplicate spans already counted above and are excluded here exactly
      // like the raw-scan aggregation excluded them.
      if (row.reqId && row.category !== "span-overflow") continue;
      const minute = minuteOf(row.ts);
      const op = row.route.startsWith("db:") ? row.route.slice(3) : row.route;
      const dInc = get(minute, "db", op, "", "");
      bump(dInc, row.durMs, row.ts);
      if (row.ok === false) dInc.errorCount += 1;
      if (row.durMs >= 500) dInc.slowCount += 1;
    }
  }
  return [...acc.values()];
}

/** Allocate the next database-monotonic telemetry epoch for an environment. */
export async function nextTelemetryEpoch(env: string): Promise<number> {
  const { TelemetryEpoch } = await import("./models");
  // Concurrent first-use upserts can lose the unique-key race even though each
  // operation itself is atomic. Retry the same atomic increment; whichever
  // writer wins, every returned value is unique and monotonic.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const doc = await TelemetryEpoch.findOneAndUpdate(
        { env },
        { $inc: { epoch: 1 }, $setOnInsert: { env } },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, writeConcern: { w: "majority" } }
      ).lean();
      const epoch = Number((doc as { epoch?: number } | null)?.epoch || 0);
      if (epoch > 0) return epoch;
    } catch (err) {
      lastError = err;
      const code = (err as { code?: number })?.code;
      if (code !== 11000) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("unable to allocate telemetry epoch");
}


interface MinuteWriteOp {
  updateOne: {
    filter: Record<string, unknown>;
    update: Record<string, unknown>;
    upsert: boolean;
  };
}

/** Extract (index, code) pairs from a MongoDB bulk-write error across driver shapes. */
function writeErrorEntries(err: unknown): { index: number; code: number }[] {
  const e = err as { writeErrors?: unknown[]; result?: { result?: { writeErrors?: unknown[] } } };
  const raw = (Array.isArray(e?.writeErrors) && e.writeErrors.length ? e.writeErrors : e?.result?.result?.writeErrors) || [];
  return (raw as { index?: number; code?: number; err?: { index?: number; code?: number } }[]).map((w) => ({
    index: typeof w?.index === "number" ? w.index : typeof w?.err?.index === "number" ? w.err.index : -1,
    code: typeof w?.code === "number" ? w.code : typeof w?.err?.code === "number" ? w.err.code : 0,
  }));
}

/**
 * Apply one minute upsert with duplicate-key race resolution.
 *
 * A duplicate key arises in two legitimate situations:
 *  1. Two writers (or a writer and a reconciliation pass) race to create the
 *     same previously-missing rollup key — the loser must merge into the
 *     winner's document, never error out and never double-count.
 *  2. The epoch fence intentionally excludes the document (a completed
 *     reconciliation is newer than this write) — the upsert filter does not
 *     match, MongoDB attempts the insert half of the upsert, and the unique
 *     index rejects it. That is a correct no-op, not a failure.
 */
async function applySingleMinuteOp(
  model: { updateOne: (f: unknown, u: unknown, o: unknown) => Promise<{ matchedCount: number }>; findOne: (f: unknown) => { select: (s: unknown) => { lean: () => Promise<unknown> } } },
  op: MinuteWriteOp,
  epoch: number
): Promise<void> {
  const { filter, update } = op.updateOne;
  const wc = { writeConcern: { w: "majority" } };
  const identity: Record<string, unknown> = {};
  for (const k of ["env", "minute", "kind", "key", "method", "category"]) identity[k] = filter[k];
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await model.updateOne(filter, update, { ...wc, upsert: true });
      return;
    } catch (err) {
      if ((err as { code?: number })?.code !== 11000) throw err;
      lastError = err;
      // The unique key now exists. A plain update either merges through the
      // epoch fence or proves the document is protected.
      const res = await model.updateOne(filter, update, { ...wc, upsert: false });
      if (res.matchedCount > 0) return;
      const existing = (await model.findOne(identity).select({ reconciledEpoch: 1 }).lean()) as { reconciledEpoch?: number } | null;
      if (existing && Number(existing.reconciledEpoch || 0) >= epoch) return; // correctly fenced no-op
      // The winning insert is not majority-visible yet, or a newer writer is
      // mid-update; loop and re-evaluate.
    }
  }
  throw lastError instanceof Error ? lastError : new Error("telemetry minute upsert race did not resolve");
}

/**
 * Bulk-write minute operations, resolving unique-key upsert races per failed
 * operation. Unordered bulk writes apply every non-failing operation exactly
 * once, so retrying only the duplicate-key failures can never double-count
 * operations that already succeeded.
 */
async function applyMinuteOps(
  model: {
    bulkWrite: (ops: unknown[], opts: unknown) => Promise<unknown>;
    updateOne: (f: unknown, u: unknown, o: unknown) => Promise<{ matchedCount: number }>;
    findOne: (f: unknown) => { select: (s: unknown) => { lean: () => Promise<unknown> } };
  },
  ops: MinuteWriteOp[],
  epoch: number
): Promise<void> {
  try {
    await model.bulkWrite(ops, { ordered: false, writeConcern: { w: "majority" } });
    return;
  } catch (err) {
    const failures = writeErrorEntries(err);
    const onlyDuplicates = failures.length > 0 && failures.every((f) => f.code === 11000 && f.index >= 0 && f.index < ops.length);
    if (!onlyDuplicates) throw err;
    for (const failure of failures) {
      await applySingleMinuteOp(model, ops[failure.index], epoch);
    }
  }
}

function rollupIdentity(inc: Pick<MinuteIncrement, "minute" | "kind" | "key" | "method" | "category">): string {
  return [inc.minute.getTime(), inc.kind, inc.key, inc.method, inc.category].join("|");
}

function absoluteUpdate(inc: MinuteIncrement, env: string, epoch: number, upsert: boolean) {
  return {
    updateOne: {
      filter: {
        env, minute: inc.minute, kind: inc.kind, key: inc.key, method: inc.method, category: inc.category,
        // Never overwrite evidence of a newer writer or a newer reconciliation.
        // Missing epoch fields are pre-migration documents and are eligible.
        $and: [
          { $or: [{ writerEpoch: { $lt: epoch } }, { writerEpoch: { $exists: false } }] },
          { $or: [{ reconciledEpoch: { $lt: epoch } }, { reconciledEpoch: { $exists: false } }] },
          { rawIncomplete: { $ne: true } },
        ],
      },
      update: {
        $set: {
          count: inc.count, errorCount: inc.errorCount, clientErrors: inc.clientErrors,
          s2xx: inc.s2xx, s3xx: inc.s3xx, s4xx: inc.s4xx, s5xx: inc.s5xx,
          opFail: inc.opFail, slowCount: inc.slowCount,
          sumMs: Math.round(inc.sumMs * 100) / 100, maxMs: inc.maxMs, bytes: inc.bytes,
          hist: histObject(inc.hist), first5xxTs: inc.first5xxTs, lastTs: inc.lastTs,
          writerEpoch: epoch, reconciledEpoch: epoch, rawIncomplete: false,
        },
      },
      upsert,
    },
  };
}

// Minutes of safety margin beyond nominal raw retention. Must comfortably
// exceed: the spread of expiration times inside one minute (rows expire by
// their own ts), MongoDB TTL monitor granularity/lag, and clock skew. A
// minute older than retention-minus-margin is NEVER destructively rewritten:
// its raw rows may have partially expired, so completeness is unprovable and
// existing derivative history must be preserved exactly as it is (IA-04).
export const RETENTION_SAFETY_MARGIN_MINUTES = 10;

/**
 * Raw-row source-of-truth retention in minutes, minus the safety margin.
 * This is a duration only — callers must anchor it to REAL wall-clock time,
 * never to a backfill-shifted or requested historical window.
 */
export function rawRetentionWindowMinutes(): number {
  return Math.max(
    3,
    (Number(process.env.TELEMETRY_REQUESTS_RETENTION_DAYS ?? "2") || 2) * 24 * 60 - RETENTION_SAFETY_MARGIN_MINUTES
  );
}

/** Oldest minute that may be destructively recomputed, anchored to the real
    wall clock. Minutes below this floor are derivative-only history. */
export function rawRetentionFloorMs(realNow: number = Date.now()): number {
  return minuteOf(realNow).getTime() - rawRetentionWindowMinutes() * 60000;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type MinuteModels = any;

const minuteSelect = { spans: 1, ts: 1, route: 1, method: 1, status: 1, durMs: 1, ok: 1, kind: 1, bytes: 1, category: 1, reqId: 1 };

/**
 * Recompute one minute of rollups from durable raw rows using epoch-fenced
 * absolute replacement. Returns the number of raw rows scanned. Idempotent
 * and convergent under repetition/concurrency — see the design header.
 */
// reconcileOneMinute outcomes: >= 0 raw rows scanned; -1 legacy-incomplete minute
// skipped; -2 minute below the retention floor — destructive recomputation refused.
export const RECONCILE_SKIPPED_INCOMPLETE = -1;
export const RECONCILE_REFUSED_FLOOR = -2;

async function reconcileOneMinute(
  env: string,
  m: number,
  epoch: number,
  TelemetryMinute: MinuteModels,
  TelemetryRequest: MinuteModels,
  floorMs?: number
): Promise<number> {
  // Defense in depth: even if a caller mis-computes its range, a minute at or
  // beyond the raw-retention floor is never rewritten. Its raw rows may have
  // partially expired, so a scan cannot establish completeness — the existing
  // derivative values are the best truth available and are preserved (IA-04).
  if (floorMs !== undefined && m < floorMs) return RECONCILE_REFUSED_FLOOR;
  const mStart = new Date(m);
  const mEnd = new Date(m + 60000);
  // Legacy pre-release diagnostic sampling could make raw truth incomplete.
  // Those minutes are permanently marked measurement loss; do not replace
  // their write-time counters with a smaller sample-derived total.
  // The three reads are independent point-in-time queries — issuing them
  // concurrently cuts two network round trips per reconciled minute, which
  // dominates cost at production database latency. Correctness is unchanged:
  // the lease serializes passes, and epoch fencing converges any crash overlap
  // regardless of read ordering.
  const [capped, rowsRaw, existing] = await Promise.all([
    TelemetryMinute.exists({ env, minute: mStart, rawIncomplete: true }),
    TelemetryRequest.find({ env, ts: { $gte: mStart, $lt: mEnd } })
      .select(minuteSelect)
      .readConcern("majority")
      .lean(),
    TelemetryMinute.find({ env, minute: mStart })
      .readConcern("majority")
      .select({ kind: 1, key: 1, method: 1, category: 1 })
      .lean(),
  ]);
  if (capped) return RECONCILE_SKIPPED_INCOMPLETE;
  const rows = rowsRaw as unknown as RollupRowLike[];
  const incs = computeMinuteIncrements(rows).filter((inc) => inc.minute.getTime() === m);
  const expected = new Map(incs.map((inc) => [rollupIdentity(inc), inc]));
  const existingKeys = existing as unknown as Pick<MinuteIncrement, "kind" | "key" | "method" | "category">[];
  const existingIds = new Set(
    existingKeys.map((row) => [m, row.kind, row.key, row.method || "", row.category || ""].join("|"))
  );
  const ops: ReturnType<typeof absoluteUpdate>[] = [];
  for (const inc of incs) ops.push(absoluteUpdate(inc, env, epoch, true));
  // Keys that no longer appear in raw truth become explicit zeroes rather
  // than being deleted. Zeroing is race-safe (there is no missing-document
  // interval) and TTL still expires the whole minute at the retention boundary.
  for (const id of existingIds) {
    if (expected.has(id)) continue;
    const row = existingKeys.find((x) => [m, x.kind, x.key, x.method || "", x.category || ""].join("|"))!;
    ops.push(absoluteUpdate(emptyInc(mStart, row.kind, row.key, row.method || "", row.category || ""), env, epoch, false));
  }
  for (let i = 0; i < ops.length; i += 500) {
    await applyMinuteOps(TelemetryMinute, ops.slice(i, i + 500), epoch);
  }
  return rows.length;
}

/**
 * Recompute rollups for a trailing window ending now, derived entirely from
 * durable raw rows. Reconciliation uses absolute replacement rather than
 * delete+insert: there is no missing-document window, repeated passes are
 * idempotent, concurrent passes converge at the newer epoch, and concurrent
 * write increments are fenced by the epoch ordering described above. Minutes
 * are processed one at a time so memory stays bounded regardless of volume.
 *
 * This fixed-window variant exists for the operator backfill script and
 * deterministic tests. The scheduled production path is the durable variant
 * below, which cannot leave gaps after scheduler jitter or missed invocations.
 */
export async function reconcileTelemetryMinutes(
  env: string,
  { lookbackMinutes = 120, now = Date.now() }: { lookbackMinutes?: number; now?: number } = {}
): Promise<{ minutes: number; rows: number; skippedIncomplete?: number; skippedOutOfRange?: number }> {
  const { connectDB } = await import("./db");
  const { TelemetryRequest, TelemetryMinute } = await import("./models");
  await connectDB();
  const boundedLookback = Math.max(1, lookbackMinutes);
  // The two newest minutes are excluded here: they are covered continuously
  // by the scheduled durable pass; this variant exists for operator backfill
  // and deterministic tests.
  const endMinute = new Date(minuteOf(now).getTime() - 2 * 60000);
  const requestedStart = endMinute.getTime() - boundedLookback * 60000;
  // IA-04: the destructive-recomputation floor is anchored to REAL wall-clock
  // time — never to the caller-supplied historical `now`. A backfill chunk
  // processing an old shifted window must not be able to rewrite minutes whose
  // raw rows have already expired in real time.
  const floorMs = rawRetentionFloorMs(Date.now());
  const startMinute = Math.max(requestedStart, floorMs);
  const epoch = await nextTelemetryEpoch(env);
  let minutes = 0;
  let totalRows = 0;
  let skippedIncomplete = 0;
  let skippedOutOfRange = 0;
  // Requested minutes below the floor are reported as unavailable, never zeroed.
  if (requestedStart < floorMs) {
    skippedOutOfRange += Math.max(0, Math.floor((Math.min(endMinute.getTime(), floorMs) - requestedStart) / 60000)) + 1;
  }
  for (let m = startMinute; m <= endMinute.getTime(); m += 60000) {
    const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest, floorMs);
    if (scanned === RECONCILE_SKIPPED_INCOMPLETE) skippedIncomplete += 1;
    else if (scanned === RECONCILE_REFUSED_FLOOR) skippedOutOfRange += 1;
    else totalRows += scanned;
    minutes += 1;
  }
  return { minutes, rows: totalRows, skippedIncomplete, skippedOutOfRange };
}

const RECONCILE_LEASE_MS = 120000;
// Rows inserted within this trailing window are examined for straggler repair.
// Overlapping windows across ticks make a scan crash self-healing on the next.
const STRAGGLER_SCAN_WINDOW_MS = 6 * 60000;
// Hot window: the minutes re-reconciled on every pass so dashboard data stays
// within roughly one cron interval of reality. Covers the two newest closed
// minutes (excluded from cursor advancement to avoid churn) plus the
// currently-open minute.
const HOT_WINDOW_MINUTES = 3;

/**
 * Durable continuous reconciliation — the scheduled production path and the
 * ONLY writer of minute rollups.
 *
 * Why this design is exact (IA-03): there is no write-time increment path.
 * Every rollup value is produced here by absolute replacement from raw scans,
 * so the flush/crash/retry interleavings that plagued the epoch-increment
 * protocol cannot exist. Late durable rows — the one remaining hole — are
 * detected through their `writtenAt` insert timestamp and repaired explicitly:
 *
 *  - cursor coverage: minutes up to `now - 2min` are reconciled contiguously
 *    and `lastMinute` advances only over minutes actually processed;
 *  - hot window: the minutes between the cursor horizon and now (including
 *    the open minute) are recomputed every pass, absorbing rows that flush
 *    a few seconds after their response;
 *  - straggler repair: rows inserted recently whose ts-minute lies at or
 *    behind the cursor (e.g. written by a thawed instance) trigger
 *    re-reconciliation of exactly those minutes, bounded by the retention
 *    floor — cursor advancement never hides them.
 *
 * Multi-instance safety (IA-05): the lease is acquired with a unique token
 * per acquisition; every progress write and the release are filtered by that
 * token, so a stalled holder resuming after lease expiry can neither move the
 * cursor backwards nor clear the fresh holder's lease. Overlapping absolute
 * writes are epoch-fenced and converge to the newer scan.
 */
export async function reconcileTelemetryDurable(
  env: string,
  { now = Date.now(), maxMinutesPerPass }: { now?: number; maxMinutesPerPass?: number } = {}
): Promise<{ minutes: number; rows: number; skippedIncomplete: number; pendingMinutes: number; outcome: string; stragglerMinutes?: number }> {
  const { connectDB } = await import("./db");
  const { TelemetryRequest, TelemetryMinute, TelemetryReconcileState } = await import("./models");
  await connectDB();
  const cap = Math.max(1, Math.min(500, maxMinutesPerPass ?? (Number(process.env.TELEMETRY_RECONCILE_MAX_MINUTES_PER_PASS ?? "30") || 30)));
  const endMs = minuteOf(now).getTime() - 2 * 60000;
  // IA-04: the floor is anchored to REAL wall-clock time, not to `now` — tests
  // and operator tooling may pass shifted windows, but destructive recomputation
  // of minutes whose raw rows expired in real time is never allowed.
  const floorMs = rawRetentionFloorMs(Date.now());

  // Ensure the state document exists (duplicate-key on concurrent creation is fine).
  let state = (await TelemetryReconcileState.findOne({ env }).lean()) as { lastMinute?: Date | null } | null;
  if (!state) {
    await TelemetryReconcileState.create({ env, lastMinute: null, leaseUntil: null }).catch(() => null);
    state = (await TelemetryReconcileState.findOne({ env }).lean()) as { lastMinute?: Date | null } | null;
  }
  const lastMs = state?.lastMinute ? new Date(state.lastMinute).getTime() : null;
  const startMs = lastMs === null ? floorMs : Math.max(lastMs + 60000, floorMs);

  // Acquire the lease atomically with a UNIQUE TOKEN PER ACQUISITION. Every
  // later state write is filtered by this token: a stalled holder resuming
  // after the lease expired and was re-acquired cannot overwrite the fresh
  // holder's progress or release their lease (IA-05).
  const nowDate = new Date(now);
  const leaseToken = crypto.randomUUID();
  const leaseUntil = new Date(now + RECONCILE_LEASE_MS);
  const acquired = await TelemetryReconcileState.findOneAndUpdate(
    { env, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: nowDate } }, { leaseUntil: { $exists: false } }] },
    { $set: { leaseUntil, leaseOwner: leaseToken, updatedAt: nowDate } },
    { returnDocument: "after" }
  ).catch(() => null);
  if (!acquired) {
    const pending = startMs > endMs ? 0 : Math.ceil((endMs - startMs) / 60000) + 1;
    return { minutes: 0, rows: 0, skippedIncomplete: 0, pendingMinutes: pending, outcome: startMs > endMs ? "caught-up" : "lease-held" };
  }

  /** Progress write guarded by the lease token. Returns false when the lease
      was lost — the pass must stop rather than do untracked work. */
  async function persistProgress(minuteMs: number): Promise<boolean> {
    const res = await TelemetryReconcileState.updateOne(
      { env, leaseOwner: leaseToken },
      { $max: { lastMinute: new Date(minuteMs) }, $set: { updatedAt: new Date() } }
    );
    return res.matchedCount > 0 || res.modifiedCount > 0;
  }

  let minutes = 0;
  let totalRows = 0;
  let skippedIncomplete = 0;
  let lastDoneMs = 0;
  let stragglerMinutes = 0;
  try {
    const epoch = await nextTelemetryEpoch(env);

    if (startMs <= endMs) {
      const passEndMs = Math.min(endMs, startMs + (cap - 1) * 60000);
      for (let m = startMs; m <= passEndMs; m += 60000) {
        const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest, floorMs);
        if (scanned === RECONCILE_SKIPPED_INCOMPLETE) skippedIncomplete += 1;
        else if (scanned === RECONCILE_REFUSED_FLOOR) {
          // Minute below the real-time floor: it is derivative-only history.
          // Still advance the cursor past it — otherwise the pass would stall
          // forever on minutes that can never be recomputed. Existing values
          // are untouched.
        } else totalRows += scanned;
        minutes += 1;
        lastDoneMs = m;
        // Persist progress after every minute: an interruption resumes exactly
        // after the newest fully-covered minute rather than restarting.
        const ok = await persistProgress(m);
        if (!ok) {
          return { minutes, rows: totalRows, skippedIncomplete, pendingMinutes: Math.max(0, Math.floor((endMs - m) / 60000)), outcome: "lease-lost", stragglerMinutes };
        }
      }
    }

    // Hot window — recompute the newest minutes on every pass, including the
    // currently-open one. Absolute replacement makes this self-correcting as
    // rows flush; there is no increment to double-count.
    const hotStartMs = endMs + 60000;
    const currentOpenMs = minuteOf(now).getTime();
    for (let m = hotStartMs; m <= currentOpenMs && m <= hotStartMs + (HOT_WINDOW_MINUTES - 1) * 60000; m += 60000) {
      if (m < floorMs) continue;
      const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest, floorMs);
      if (scanned >= 0) totalRows += scanned;
      minutes += 1;
    }

    // Straggler repair — rows inserted recently whose minute is already behind
    // the cursor. Normal rows land within seconds of their minute; a hit here
    // means a thawed/retried write, and its minute must be re-reconciled or the
    // cursor would permanently hide the row.
    const stragglerScanSince = new Date(now - STRAGGLER_SCAN_WINDOW_MS);
    const cursorBoundary = new Date((lastDoneMs || (lastMs ?? 0) || 0) + 60000);
    if (cursorBoundary.getTime() > floorMs) {
      const strays = (await TelemetryRequest.find({
        env,
        writtenAt: { $gte: stragglerScanSince },
        ts: { $gte: new Date(floorMs), $lt: cursorBoundary },
      }).select({ ts: 1 }).lean()) as unknown as { ts: Date }[];
      const strayMinutes = [...new Set(strays.map((r) => minuteOf(r.ts).getTime()))].sort();
      for (const m of strayMinutes.slice(0, 20)) {
        const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest, floorMs);
        if (scanned >= 0) { totalRows += scanned; stragglerMinutes += 1; minutes += 1; }
      }
    }
  } finally {
    // Release filtered by the token — a stalled holder must never clear the
    // fresh holder's lease.
    await TelemetryReconcileState.updateOne(
      { env, leaseOwner: leaseToken },
      { $set: { leaseUntil: null, leaseOwner: "" } }
    ).catch(() => null);
  }
  const pendingMinutes = lastDoneMs >= endMs ? 0 : Math.floor((endMs - (lastDoneMs || startMs - 60000)) / 60000);
  const outcome = pendingMinutes ? "partial" : startMs > endMs && lastDoneMs === 0 ? "caught-up" : "reconciled";
  return { minutes, rows: totalRows, skippedIncomplete, pendingMinutes, outcome, stragglerMinutes };
}
