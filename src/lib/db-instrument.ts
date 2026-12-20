/**
 * Mongoose query instrumentation — measures real application query duration
 * with high-resolution monotonic timers, covering the full round trip to
 * MongoDB including network latency. Implemented as schema middleware so it
 * sees exact operation names. Records ONLY collection/operation names and
 * durations — never filters, parameters, or documents. Telemetry-owned
 * collections are excluded so monitoring does not observe itself.
 */
import type { Schema } from "mongoose";
import { bufferDbOp, captureError } from "./telemetry";
import { getRequestContext, recordSpan } from "./request-context";

const QUERY_OPS = [
  "find", "findOne", "findOneAndUpdate", "findOneAndDelete",
  "updateOne", "updateMany", "deleteOne", "deleteMany",
  "countDocuments", "distinct",
] as const;

const START = Symbol("telemetry-start");
const TELEMETRY_PREFIX = "telemetry";

function record(coll: string | undefined, op: string, startVal: number, err?: unknown) {
  try {
    if (!coll || coll.startsWith(TELEMETRY_PREFIX)) return;
    const durMs = performance.now() - startVal;
    const reqCtx = getRequestContext();
    const spanRecorded = reqCtx
      ? recordSpan("db", `${coll}.${op}`, performance.now() - durMs - reqCtx.startTime, durMs, !!err)
      : false;
    // Request-scoped operations live in the parent API sample's waterfall.
    // Writing each of them again as an independent telemetry row multiplies
    // collection/index writes several-fold under load. A standalone row is
    // still emitted for truly uncorrelated work (cron/background execution)
    // and as a lossless fallback when the bounded waterfall is full.
    if (!spanRecorded) {
      bufferDbOp({
        ts: new Date(),
        route: `db:${coll}.${op}`,
        method: op,
        status: err ? 500 : 200,
        durMs,
        ok: !err,
        kind: "db",
        op: `${coll}.${op}`,
        reqId: reqCtx?.reqId || "",
        ...(reqCtx ? { category: "span-overflow" } : {}),
      } as Parameters<typeof bufferDbOp>[0]);
    }
    if (err) {
      captureError({
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
        category: "db",
        severity: "error",
        route: `db:${coll}.${op}`,
      });
    }
  } catch {
    // instrumentation must never break queries
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function collOf(ctx: any): string | undefined {
  // Query → mongooseCollection; Aggregate → model().collection; Document → collection
  return (
    ctx?.mongooseCollection?.name ||
    ctx?._model?.collection?.name ||
    (typeof ctx?.model === "function" ? ctx.model()?.collection?.name : undefined) ||
    ctx?.collection?.name ||
    ctx?.constructor?.collection?.name
  );
}

/** Apply timing middleware to a schema. Call once per schema at definition time. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function instrumentSchema(schema: Schema<any>) {
  const preFn = function (this: object) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this as any)[START] = performance.now();
  };
  for (const op of [...QUERY_OPS, "aggregate"] as const) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    schema.pre(op as any, preFn);
    // success + error in one middleware — mongoose passes error as first arg
    // to error-middleware; we register both shapes.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    schema.post(op as any, function (this: any) {
      record(collOf(this), op, this[START] ?? performance.now());
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    schema.post(op as any, function (this: any, error: any, _res: any, next: (e?: any) => void) {
      record(collOf(this), op, this[START] ?? performance.now(), error);
      next(error);
    });
  }
  schema.pre("save", preFn);
  schema.post("save", function () {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    record(collOf(this), "save", (this as any)[START] ?? performance.now());
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schema.post("save", function (error: any, _doc: any, next: (e?: any) => void) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    record(collOf(this), "save", (this as any)[START] ?? performance.now(), error);
    next(error);
  });
  // insertMany is model-level, not schema-level — covered through the
  // aggregate/write concern at driver level; documented as partial coverage.
}
