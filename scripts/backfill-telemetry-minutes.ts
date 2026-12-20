/**
 * One-shot backfill of minute-bucket telemetry rollups from existing raw rows.
 *
 * Run once after deploying the rollup migration so the System & Analytics
 * dashboard covers telemetry written before minute rollups existed:
 *
 *   npx tsx scripts/backfill-telemetry-minutes.ts [lookbackHours]
 *
 * Default lookback covers the full raw-row retention window (48h). The pass
 * is idempotent — minutes are recomputed with replace semantics — so it is
 * safe to re-run, interrupt and resume. Progress is reported per two hours.
 */
import { connectDB } from "../src/lib/db";
import { reconcileTelemetryMinutes } from "../src/lib/telemetry-rollup";
import { TELEMETRY_ENV } from "../src/lib/telemetry";
import mongoose from "mongoose";

const lookbackHours = Math.max(1, Number(process.argv[2] || "48") || 48);

async function main() {
  await connectDB();
  // Chunk the window so memory stays bounded on high-volume databases. Each
  // chunk is recomputed independently; chunks never overlap the two newest
  // minutes because reconcileTelemetryMinutes excludes them itself.
  const CHUNK_MINUTES = 120;
  let remaining = lookbackHours * 60;
  let offset = 0;
  let totalRows = 0;
  while (remaining > 0) {
    const span = Math.min(remaining, CHUNK_MINUTES);
    // process oldest chunks first; each call covers [now - offset - span, now - offset]
    const now = Date.now() - offset * 60000;
    const { minutes, rows } = await reconcileTelemetryMinutes(TELEMETRY_ENV, { lookbackMinutes: span, now });
    totalRows += rows;
    console.log(`backfilled ${span} minutes ending ${new Date(now).toISOString()} (${rows} raw rows)`);
    void minutes;
    remaining -= span;
    offset += span;
  }
  console.log(`done — ${totalRows} raw rows folded into minute rollups for env=${TELEMETRY_ENV}`);
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
