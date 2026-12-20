/**
 * Minute-bucket telemetry rollups — the bounded monitoring aggregation source.
 *
 * Why this exists: computing dashboard statistics by scanning raw request
 * samples costs linearly in telemetry volume. At hundreds of thousands of rows
 * per day that scan starves the database of CPU and inflates unrelated traffic.
 * Rollups invert the cost: exact counters and mergeable latency histograms are
 * incremented once per request at flush time, so the dashboard scans a number
 * of tiny documents proportional to minutes × route cardinality — never to
 * request volume.
 *
 * Correctness model:
 *  - Raw telemetry rows are the durable source of truth inside their retention
 *    window. They are written first with majority write concern; rollup
 *    increments are derivative and are written only after that raw write is
 *    acknowledged. A crash in between therefore loses at most the derivative
 *    increment, which reconciliation can rebuild — it cannot create a rollup
 *    count for a row that was never persisted.
 *  - Counts, sums, maxima, status distributions and histogram bin counts are
 *    exact for durably persisted raw rows once write-time increments or a
 *    later reconciliation pass complete. Telemetry accepted only in memory
 *    before a process crash or database outage is measurement loss, not
 *    corruption; this design does not falsely claim durability for it.
 *  - Write/reconcile epochs are allocated through one atomic database counter
 *    shared by all instances. Epoch fencing makes absolute reconciliation
 *    commute with concurrent increments: older writes can be superseded by a
 *    scan that provably includes them, while newer writes are never overwritten
 *    by a stale reconciliation pass. Repeated and concurrent passes converge
 *    instead of double-counting.
 *  - Percentiles are interpolated within histogram bins — approximate and
 *    labeled as such; they are never averages of other percentiles.
 *  - Delayed telemetry rows are absorbed automatically: increments are keyed
 *    by the row's own minute, and reconciliation trailing windows re-derive
 *    any minute that late rows landed in.
 */

// Fixed upper edges (ms). Slot i counts values in (edge[i-1], edge[i]];
// the final slot is the overflow bin above the last edge.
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

/** Stored histogram shape: object keys h0..h12 (see writeMinuteIncrements). */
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
  kind: "api" | "db";
  key: string;
  method: string;
  category: string;
}

export interface MinuteIncrement {
  minute: Date;
  kind: "api" | "db";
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
  kind: "api" | "db";
  bytes?: number;
  category?: string;
  reqId?: string;
  spans?: { kind: string; name: string; startOffsetMs: number; durMs: number; error?: boolean }[];
}

function emptyInc(minute: Date, kind: "api" | "db", key: string, method: string, category: string): MinuteIncrement {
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
  const get = (minute: Date, kind: "api" | "db", key: string, method: string, category: string) => {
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
    if (row.kind === "api") {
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

/**
 * Apply increment batches with atomic upsert semantics. Concurrent writer
 * epochs are allowed to merge normally; only an increment older than an
 * already-completed reconciliation of the same rollup key is ignored. That
 * fence is what prevents a stale in-flight write from double-counting a row
 * after reconciliation has replaced the minute with absolute raw truth.
 */
export async function writeMinuteIncrements(
  incs: MinuteIncrement[],
  env: string,
  { epoch }: { epoch?: number } = {}
): Promise<number> {
  if (!incs.length) return 0;
  const writeEpoch = epoch ?? await nextTelemetryEpoch(env);
  const { TelemetryMinute } = await import("./models");
  const ops = incs.map((inc) => {
    // Histogram slots are stored as object keys (hist.h0..h12), never as an
    // array: MongoDB cannot $inc a positional array path on upsert — it would
    // create a object-with-numeric-keys corruption — while object paths
    // increment atomically on both insert and update. Slots merge by addition
    // exactly like array bins; consumers convert back to arrays in JS.
    const histInc: Record<string, number> = {};
    inc.hist.forEach((n, i) => {
      if (n) histInc[`hist.h${i}`] = n;
    });
    const update: Record<string, unknown> = {
      $inc: {
        count: inc.count, errorCount: inc.errorCount, clientErrors: inc.clientErrors,
        s2xx: inc.s2xx, s3xx: inc.s3xx, s4xx: inc.s4xx, s5xx: inc.s5xx,
        opFail: inc.opFail, slowCount: inc.slowCount,
        sumMs: Math.round(inc.sumMs * 100) / 100, bytes: inc.bytes,
        ...histInc,
      },
      $max: { maxMs: inc.maxMs, lastTs: inc.lastTs, writerEpoch: writeEpoch },
      $setOnInsert: { reconciledEpoch: 0 },
    };
    if (inc.first5xxTs) update.$min = { first5xxTs: inc.first5xxTs };
    if ((inc as { rawIncomplete?: boolean }).rawIncomplete) {
      update.$set = { ...(update.$set as Record<string, unknown> | undefined), rawIncomplete: true };
    }
    return {
      updateOne: {
        filter: {
          env, minute: inc.minute, kind: inc.kind, key: inc.key, method: inc.method, category: inc.category,
          $or: [
            { reconciledEpoch: { $lt: writeEpoch } },
            { reconciledEpoch: { $exists: false } },
          ],
        },
        update,
        upsert: true,
      },
    };
  });
  await applyMinuteOps(TelemetryMinute as never, ops, writeEpoch);
  return ops.length;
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

/**
 * Raw-row source-of-truth retention in minutes, with the two-minute safety
 * margin for TTL granularity and scheduler jitter. Rollups older than this
 * must already be derivative history, never a target for destructive
 * reconstruction from expired raw rows.
 */
export function rawRetentionWindowMinutes(): number {
  return Math.max(
    3,
    (Number(process.env.TELEMETRY_REQUESTS_RETENTION_DAYS ?? "2") || 2) * 24 * 60 - 2
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type MinuteModels = any;

const minuteSelect = { spans: 1, ts: 1, route: 1, method: 1, status: 1, durMs: 1, ok: 1, kind: 1, bytes: 1, category: 1, reqId: 1 };

/**
 * Recompute one minute of rollups from durable raw rows using epoch-fenced
 * absolute replacement. Returns the number of raw rows scanned. Idempotent
 * and convergent under repetition/concurrency — see the design header.
 */
async function reconcileOneMinute(
  env: string,
  m: number,
  epoch: number,
  TelemetryMinute: MinuteModels,
  TelemetryRequest: MinuteModels
): Promise<number> {
  const mStart = new Date(m);
  const mEnd = new Date(m + 60000);
  // Legacy pre-release diagnostic sampling could make raw truth incomplete.
  // Those minutes are permanently marked measurement loss; do not replace
  // their write-time counters with a smaller sample-derived total.
  const capped = await TelemetryMinute.exists({ env, minute: mStart, rawIncomplete: true });
  if (capped) return -1;
  const rows = (await TelemetryRequest.find({ env, ts: { $gte: mStart, $lt: mEnd } })
    .select(minuteSelect)
    .readConcern("majority")
    .lean()) as unknown as RollupRowLike[];
  const incs = computeMinuteIncrements(rows).filter((inc) => inc.minute.getTime() === m);
  const expected = new Map(incs.map((inc) => [rollupIdentity(inc), inc]));
  const existing = (await TelemetryMinute.find({ env, minute: mStart })
    .readConcern("majority")
    .select({ kind: 1, key: 1, method: 1, category: 1 })
    .lean()) as unknown as Pick<MinuteIncrement, "kind" | "key" | "method" | "category">[];
  const existingIds = new Set(
    existing.map((row) => [m, row.kind, row.key, row.method || "", row.category || ""].join("|"))
  );
  const ops: ReturnType<typeof absoluteUpdate>[] = [];
  for (const inc of incs) ops.push(absoluteUpdate(inc, env, epoch, true));
  // Keys that no longer appear in raw truth become explicit zeroes rather
  // than being deleted. Zeroing is race-safe (there is no missing-document
  // interval) and TTL still expires the whole minute at the retention boundary.
  for (const id of existingIds) {
    if (expected.has(id)) continue;
    const row = existing.find((x) => [m, x.kind, x.key, x.method || "", x.category || ""].join("|"))!;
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
): Promise<{ minutes: number; rows: number; skippedIncomplete?: number }> {
  const { connectDB } = await import("./db");
  const { TelemetryRequest, TelemetryMinute } = await import("./models");
  await connectDB();
  const rawRetentionMinutes = rawRetentionWindowMinutes();
  const boundedLookback = Math.max(1, Math.min(lookbackMinutes, rawRetentionMinutes));
  // The two newest minutes are never recomputed: rows for them may still be
  // buffered in application memory. Two minutes is orders of magnitude beyond
  // the normal post-response flush delay; delayed durable rows are picked up
  // once their minute is closed.
  const endMinute = new Date(minuteOf(now).getTime() - 2 * 60000);
  const startMinute = new Date(endMinute.getTime() - boundedLookback * 60000);
  // Allocate the fencing epoch BEFORE scanning. Raw inserts are acknowledged
  // before their writer epoch is allocated, so any writer with an epoch lower
  // than this value has a majority-visible raw row in the scans below. Writers
  // with newer epochs protect their documents through writerEpoch and are left
  // for the next pass rather than being overwritten by a stale scan.
  const epoch = await nextTelemetryEpoch(env);
  let minutes = 0;
  let totalRows = 0;
  let skippedIncomplete = 0;
  for (let m = startMinute.getTime(); m <= endMinute.getTime(); m += 60000) {
    const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest);
    if (scanned === -1) skippedIncomplete += 1;
    else totalRows += scanned;
    minutes += 1;
  }
  return { minutes, rows: totalRows, skippedIncomplete };
}

const RECONCILE_LEASE_MS = 120000;
// A small unique token per process so lease ownership is diagnosable in the
// state document; correctness never depends on it.
const instanceToken = crypto.randomUUID();

/**
 * Durable continuous reconciliation — the scheduled production path.
 *
 * Why this exists: a fixed trailing window anchored to wall-clock execution
 * time leaves unreconciled gaps whenever the scheduler is delayed, jittered
 * or miss-fired, and a minute-0-only gate can skip a whole hour. Instead the
 * newest fully-reconciled minute is persisted in MongoDB (`lastMinute`), so
 * every invocation simply resumes where the last one provably stopped:
 * jitter only changes when work happens, never whether it happens; missed or
 * crashed invocations are recovered by later ones; and minutes are covered
 * contiguously back to the raw-retention floor. Progress is persisted after
 * every minute, so an interrupted pass loses at most the minute it was in
 * the middle of — which the next pass re-does idempotently.
 *
 * Safety properties:
 *  - multi-instance: an atomic lease ensures only one instance reconciles at
 *    a time; a crashed holder is recovered when the lease expires. Even if
 *    two passes ever overlap (expired lease while the holder is still slow),
 *    epoch-fenced absolute writes converge rather than double-counting.
 *  - bounded: at most `maxMinutesPerPass` minutes per invocation, so catch-up
 *    after a long outage is spread across invocations instead of one giant
 *    scan; steady-state passes cover the one or two minutes that closed since
 *    the previous tick.
 *  - retention-safe: minutes older than the raw-retention floor are never
 *    rewritten, so rollup history survives raw-record expiration intact.
 *  - cheap when idle: the fast path is one small indexed read per cron tick.
 */
export async function reconcileTelemetryDurable(
  env: string,
  { now = Date.now(), maxMinutesPerPass }: { now?: number; maxMinutesPerPass?: number } = {}
): Promise<{ minutes: number; rows: number; skippedIncomplete: number; pendingMinutes: number; outcome: string }> {
  const { connectDB } = await import("./db");
  const { TelemetryRequest, TelemetryMinute, TelemetryReconcileState } = await import("./models");
  await connectDB();
  const cap = Math.max(1, Math.min(500, maxMinutesPerPass ?? (Number(process.env.TELEMETRY_RECONCILE_MAX_MINUTES_PER_PASS ?? "30") || 30)));
  const endMs = minuteOf(now).getTime() - 2 * 60000;
  const floorMs = minuteOf(endMs - rawRetentionWindowMinutes() * 60000).getTime();

  // Ensure the state document exists (duplicate-key on concurrent creation is fine).
  let state = (await TelemetryReconcileState.findOne({ env }).lean()) as { lastMinute?: Date | null } | null;
  if (!state) {
    await TelemetryReconcileState.create({ env, lastMinute: null, leaseUntil: null }).catch(() => null);
    state = (await TelemetryReconcileState.findOne({ env }).lean()) as { lastMinute?: Date | null } | null;
  }
  const lastMs = state?.lastMinute ? new Date(state.lastMinute).getTime() : null;
  const startMs = lastMs === null ? floorMs : Math.max(lastMs + 60000, floorMs);
  if (startMs > endMs) {
    return { minutes: 0, rows: 0, skippedIncomplete: 0, pendingMinutes: 0, outcome: "caught-up" };
  }

  // Acquire the lease atomically. Only a pass whose filter matched the expired/
  // absent lease proceeds; everyone else skips this tick — the work is
  // idempotent, so skipping is always safe.
  const nowDate = new Date(now);
  const leaseUntil = new Date(now + RECONCILE_LEASE_MS);
  const acquired = await TelemetryReconcileState.findOneAndUpdate(
    { env, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: nowDate } }, { leaseUntil: { $exists: false } }] },
    { $set: { leaseUntil, leaseOwner: instanceToken, updatedAt: nowDate } },
    { returnDocument: "after" }
  ).catch(() => null);
  if (!acquired) {
    return { minutes: 0, rows: 0, skippedIncomplete: 0, pendingMinutes: Math.ceil((endMs - startMs) / 60000) + 1, outcome: "lease-held" };
  }

  const passEndMs = Math.min(endMs, startMs + (cap - 1) * 60000);
  let minutes = 0;
  let totalRows = 0;
  let skippedIncomplete = 0;
  let lastDoneMs = 0;
  try {
    const epoch = await nextTelemetryEpoch(env);
    for (let m = startMs; m <= passEndMs; m += 60000) {
      const scanned = await reconcileOneMinute(env, m, epoch, TelemetryMinute, TelemetryRequest);
      if (scanned === -1) skippedIncomplete += 1;
      else totalRows += scanned;
      minutes += 1;
      lastDoneMs = m;
      // Persist progress after every minute: an interruption resumes exactly
      // after the newest fully-reconciled minute rather than restarting.
      await TelemetryReconcileState.updateOne(
        { env },
        { $set: { lastMinute: new Date(m), updatedAt: new Date() } }
      );
    }
  } finally {
    await TelemetryReconcileState.updateOne({ env }, { $set: { leaseUntil: null, leaseOwner: "" } }).catch(() => null);
  }
  const pendingMinutes = lastDoneMs >= endMs ? 0 : Math.floor((endMs - lastDoneMs) / 60000);
  return { minutes, rows: totalRows, skippedIncomplete, pendingMinutes, outcome: pendingMinutes ? "partial" : "reconciled" };
}

