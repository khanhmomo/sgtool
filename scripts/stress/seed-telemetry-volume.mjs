// Seeds high-volume raw telemetry rows into the isolated stress database and
// builds minute rollups through the production backfill path, so load stages
// measure monitoring and telemetry behavior at realistic stored volume.
//
//   node --import tsx scripts/stress/seed-telemetry-volume.mjs --uri=... --rows=1000000
import mongoose from "mongoose";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)=(.*)$/);
  return m ? [m[1], m[2]] : [a.replace(/^--/, ""), true];
}));
const uri = args.uri;
const rows = Number(args.rows || 1000000);
if (!uri) throw new Error("--uri is required");

// The seeder must write rows for the same telemetry environment the production
// stress apps report (NODE_ENV=production → env "production"), and connectDB()
// inside the rollup library owns the mongoose connection — configure through
// the environment rather than connecting twice.
process.env.NODE_ENV = "production";
process.env.MONGODB_URI = uri;
delete process.env.VERCEL_ENV;
const { connectDB } = await import("../../src/lib/db.ts");
await connectDB();
const { TelemetryRequest, TelemetryMinute } = await import("../../src/lib/models.ts");
const { TELEMETRY_ENV } = await import("../../src/lib/telemetry.ts");
const { reconcileTelemetryMinutes } = await import("../../src/lib/telemetry-rollup.ts");
await TelemetryRequest.createIndexes();
await TelemetryMinute.createIndexes();

const routes = [
  ["/api/events/[id]", "team-leader", 0.30],
  ["/api/public/events/[slug]", "photographer", 0.22],
  ["/e/[slug]", "photographer", 0.12],
  ["/api/events/[id]/operations", "team-leader", 0.08],
  ["/api/tactics/[id]/outdoor", "team-leader", 0.08],
  ["/api/public/spot-log/[slug]", "photographer", 0.06],
  ["/api/files", "team-leader", 0.05],
  ["/api/admin/dashboard", "admin", 0.03],
  ["/api/admin/monitoring", "admin", 0.02],
  ["/api/events/[id]/tactic-pdf", "team-leader", 0.02],
  ["/api/auth/session", "auth", 0.02],
];
const pick = (r) => {
  let x = r();
  for (const [route, cat, w] of routes) { x -= w; if (x <= 0) return [route, cat]; }
  return [routes[0][0], routes[0][1]];
};

console.log(`seeding ${rows} raw telemetry rows (env=${TELEMETRY_ENV})...`);
const t0 = performance.now();
const CHUNK = 5000;
let inserted = 0;
for (let start = 0; start < rows; start += CHUNK) {
  const docs = [];
  for (let i = 0; i < CHUNK && start + i < rows; i++) {
    const n = start + i;
    const [route, category] = pick(Math.random);
    const spans = [];
    const spanCount = n % 3 === 0 ? 2 : n % 5 === 0 ? 4 : 1;
    for (let s = 0; s < spanCount; s++) {
      spans.push({
        kind: "db",
        name: `${["events", "tacticrevisions", "users", "operationalnotes"][s % 4]}.${["find", "findOne", "updateOne", "aggregate"][s % 4]}`,
        startOffsetMs: s * 3,
        durMs: 2 + Math.random() * 30,
      });
    }
    docs.push({
      kind: "api",
      route,
      method: "GET",
      status: n % 211 === 0 ? 500 : 200,
      durMs: 20 + Math.random() * 380,
      ts: new Date(Date.now() - 180000 - Math.random() * 19.5 * 3600 * 1000),
      env: TELEMETRY_ENV,
      ver: "stress-fixture",
      category,
      spans,
    });
  }
  await TelemetryRequest.insertMany(docs, { ordered: false });
  inserted += docs.length;
  if (inserted % 200000 === 0) console.log(`  ${inserted}/${rows}`);
}
console.log(`seeded in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

// Production backfill path, chunked as in scripts/backfill-telemetry-minutes.ts.
const r0 = performance.now();
const CHUNK_MINUTES = 120;
let remaining = 20 * 60;
let offset = 0;
let totalRows = 0;
while (remaining > 0) {
  const span = Math.min(remaining, CHUNK_MINUTES);
  const now = Date.now() - offset * 60000;
  const { rows: chunkRows } = await reconcileTelemetryMinutes(TELEMETRY_ENV, { lookbackMinutes: span, now });
  totalRows += chunkRows;
  remaining -= span;
  offset += span;
}
const rollupDocs = await TelemetryMinute.countDocuments({});
console.log(`backfill folded ${totalRows} raw rows into ${rollupDocs} rollup docs in ${((performance.now() - r0) / 1000).toFixed(1)}s`);
await mongoose.disconnect();
