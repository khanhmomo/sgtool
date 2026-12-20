/**
 * One-shot backfill of minute-bucket telemetry rollups from existing raw rows.
 *
 * Run once after deploying the rollup migration so the System & Analytics
 * dashboard covers telemetry written before minute rollups existed:
 *
 *   MONGODB_URI=<target> VERCEL_ENV=production npx tsx scripts/backfill-telemetry-minutes.ts [lookbackHours]
 *
 * REQUIRED OPERATOR PRECAUTIONS (IA-04):
 *  - Verify you are targeting the intended database: the script prints the
 *    environment and the computed processing window BEFORE writing. Minutes
 *    whose raw rows may have (partially) expired — anything at or beyond the
 *    real-time raw-retention floor — are refused and reported as unavailable,
 *    never zeroed: derivative rollup history there is preserved exactly.
 *  - The environment label comes from VERCEL_ENV / NODE_ENV exactly like the
 *    application. When running against a production database from a local
 *    shell you MUST pass VERCEL_ENV=production explicitly — a bare local
 *    invocation would write `development` rollups into the production
 *    database or, worse, reconcile the wrong environment.
 *  - Default lookback covers the nominal raw-row retention window (48h);
 *    the effective window is clamped to the real-time retention floor minus
 *    the safety margin, so the tail of any lookback may legitimately process
 *    fewer minutes than requested. The pass is idempotent — minutes are
 *    recomputed with absolute-replace semantics — safe to interrupt/resume.
 */
import { connectDB } from "../src/lib/db";
import { reconcileTelemetryMinutes, rawRetentionWindowMinutes, RETENTION_SAFETY_MARGIN_MINUTES } from "../src/lib/telemetry-rollup";
import { TELEMETRY_ENV } from "../src/lib/telemetry";
import mongoose from "mongoose";

const lookbackHours = Math.max(1, Number(process.argv[2] || "48") || 48);

async function main() {
  const dbName = mongoose.connection?.name;
  await connectDB();
  const safeHours = (rawRetentionWindowMinutes() / 60).toFixed(1);
  console.log(`target env=${TELEMETRY_ENV} db=${mongoose.connection.name || dbName}`);
  console.log(
    `requested lookback ${lookbackHours}h — effective maximum safe depth is ${safeHours}h ` +
    `(raw retention minus ${RETENTION_SAFETY_MARGIN_MINUTES}m safety margin, anchored to real time)`
  );
  if (Number(process.argv[2] || "48") * 60 > rawRetentionWindowMinutes()) {
    console.log("note: requested lookback exceeds the safe depth — minutes beyond the floor will be skipped and reported, never zeroed");
  }

  // Chunk the window so memory stays bounded on high-volume databases. Chunks
  // are disjoint half-open minute ranges; each is recomputed independently and
  // every chunk re-validates the real-time floor internally before writing.
  const CHUNK_MINUTES = 120;
  let remaining = lookbackHours * 60;
  let offset = 0;
  let totalRows = 0;
  let totalSkipped = 0;
  while (remaining > 0) {
    const span = Math.min(remaining, CHUNK_MINUTES);
    const now = Date.now() - offset * 60000;
    // half-open chunk: (now - span - 1m, now - 1m] — no overlap between chunks
    const { rows, skippedOutOfRange } = await reconcileTelemetryMinutes(TELEMETRY_ENV, { lookbackMinutes: span - 1, now });
    totalRows += rows;
    totalSkipped += skippedOutOfRange || 0;
    console.log(`backfilled up to ${span - 1} minutes ending ${new Date(now).toISOString()} (${rows} raw rows${skippedOutOfRange ? `, ${skippedOutOfRange} out-of-range minutes skipped` : ""})`);
    remaining -= span;
    offset += span;
    // once out-of-range minutes dominate, further chunks can only be older — stop early
    if ((skippedOutOfRange || 0) >= span - 1) {
      console.log("reached the retention floor — remaining history is derivative-only and preserved unchanged");
      break;
    }
  }
  console.log(`done — ${totalRows} raw rows folded into minute rollups for env=${TELEMETRY_ENV}${totalSkipped ? `; ${totalSkipped} minutes unavailable (raw rows expired), history preserved` : ""}`);
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
