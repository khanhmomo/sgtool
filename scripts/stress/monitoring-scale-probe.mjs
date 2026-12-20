#!/usr/bin/env node
// Reproducible scaling probe for the System & Analytics monitoring aggregation.
// Seeds N synthetic raw telemetry rows into an isolated mongodb-memory-server
// instance, builds minute rollups through the production reconciliation path,
// then measures getMonitoringData() wall time and payload size.
//
// Usage: npx tsx scripts/stress/monitoring-scale-probe.mjs [rows=100000] [repeats=3]
//
// "Cold" = first computation after rollup build (no application cache involved
// — this probe measures the aggregation itself, not the HTTP cache layer).
import { MongoMemoryServer } from 'mongodb-memory-server';

const rows = Number(process.argv[2] || 100000);
const repeats = Number(process.argv[3] || 3);

process.env.MONGODB_DB_NAME = 'sgtool-monitoring-scale-probe';
process.env.NODE_ENV = 'test';

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const mongoose = (await import('mongoose')).default;
await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME });

const { TelemetryRequest, TelemetryMinute } = await import('../../src/lib/models.ts');
const { TELEMETRY_ENV } = await import('../../src/lib/telemetry.ts');
const { reconcileTelemetryMinutes } = await import('../../src/lib/telemetry-rollup.ts');
await TelemetryRequest.createIndexes();
await TelemetryMinute.createIndexes();

console.log(`seeding ${rows} raw telemetry rows (env=${TELEMETRY_ENV})...`);
const t0 = performance.now();
const routes = ['/api/events/[id]', '/api/tactics/[id]/outdoor', '/api/admin/monitoring', '/e/public-event', '/api/admin/dashboard'];
const categories = ['photographer', 'team-leader', 'admin', 'team-leader', 'admin'];
const CHUNK = 5000;
let inserted = 0;
// rows spread over the trailing 23h so the 24h window covers them all
for (let start = 0; start < rows; start += CHUNK) {
  const docs = [];
  for (let i = 0; i < CHUNK && start + i < rows; i++) {
    const n = start + i;
    const ts = new Date(Date.now() - 60000 - Math.random() * 22.8 * 3600 * 1000);
    const durMs = 50 + Math.random() * 450;
    const spans = [];
    const spanCount = n % 3 === 0 ? 2 : n % 5 === 0 ? 4 : 1;
    for (let s = 0; s < spanCount; s++) {
      spans.push({
        kind: 'db',
        name: `${['events', 'tacticrevisions', 'users', 'pageviews'][s % 4]}.${['find', 'findOne', 'updateOne', 'aggregate'][s % 4]}`,
        startOffsetMs: s * 3,
        durMs: 2 + Math.random() * 30,
      });
    }
    docs.push({
      kind: 'api',
      route: routes[n % routes.length],
      method: 'GET',
      status: n % 97 === 0 ? 500 : 200,
      durMs,
      ts,
      env: TELEMETRY_ENV,
      category: categories[n % categories.length],
      spans,
    });
  }
  await TelemetryRequest.insertMany(docs, { ordered: false });
  inserted += docs.length;
  if (inserted % 100000 === 0) console.log(`  ${inserted}/${rows}`);
}
console.log(`seeded in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

// build rollups through the production reconciliation path — this doubles as
// the backfill cost measurement. Shift `now` so the newest minutes are covered
// (the fixture is static; production excludes them because rows may be in flight).
const r0 = performance.now();
const rec = await reconcileTelemetryMinutes(TELEMETRY_ENV, { lookbackMinutes: 24 * 60, now: Date.now() + 3 * 60000 });
const reconcileMs = performance.now() - r0;
const rollupDocs = await TelemetryMinute.countDocuments({});
console.log(`reconciliation built ${rollupDocs} rollup docs from ${rec.rows} raw rows in ${(reconcileMs / 1000).toFixed(1)}s`);

const { getMonitoringData } = await import('../../src/lib/monitoring.ts');

const timings = [];
for (let r = 0; r < repeats; r++) {
  const t = performance.now();
  const data = await getMonitoringData('24h');
  const wall = performance.now() - t;
  const payloadBytes = Buffer.byteLength(JSON.stringify(data));
  timings.push({ wallMs: Math.round(wall), payloadKB: Math.round(payloadBytes / 1024) });
  console.log(`${r === 0 ? 'cold' : 'warm'} run ${r + 1}: ${wall.toFixed(0)}ms wall, payload ${(payloadBytes / 1024).toFixed(1)}KB`);
  if (r === 0) {
    console.log(`correctness: endpoints=${data.endpoints?.length}, api count=${data.api?.count}, p50=${data.api?.p50}, p95=${data.api?.p95}, max=${data.api?.max}, db count=${data.db?.count}`);
  }
}

// memory sanity: no result array may scale with raw row count
const sample = await getMonitoringData('24h');
let maxArrayLen = 0;
const walk = (obj) => {
  if (Array.isArray(obj)) { maxArrayLen = Math.max(maxArrayLen, obj.length); obj.forEach(walk); return; }
  if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
};
walk(sample);
console.log(`largest array in monitoring payload: ${maxArrayLen} elements (must stay bounded regardless of row count)`);

console.log('RESULT ' + JSON.stringify({ rows, reconcileMs: Math.round(reconcileMs), rollupDocs, timings, maxArrayLen }));
await mongoose.disconnect();
await mongod.stop();
