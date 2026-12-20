// Standalone race-morning scenario: fresh isolated db + one production app
// instance + fixture seed, then concurrent public PDF downloads measure the
// cache benefit end-to-end. Uses the campaign harness machinery for isolation.
import { StressEnvironment } from './env.mjs';
import { MongoClient } from 'mongodb';
import path from 'path';
import fs from 'fs';

const outDir = path.join('.stress-artifacts', 'run-pdf-probe');
fs.mkdirSync(outDir, { recursive: true });
const env = new StressEnvironment({ outDir, appCount: 1, basePort: 4500 });
await env.start();
console.log('environment up — publishing fixture tactics directly in isolated db');
const client = new MongoClient(env.identity.directUri);
await client.connect();
const db = client.db();
// publish tactic content for live outdoor events so the public route renders
// real PDFs — fixture setup only, not a behavior under test
const ev = (env.manifest.liveOutdoor || [])[0];
if (!ev) throw new Error('no live outdoor fixture event');
const doc = await db.collection('events').findOne({ _id: new (await import('mongodb')).ObjectId(ev.id) });
const days = (doc.tacticDays || []).map((d) => ({ ...d, published: true }));
await db.collection('events').updateOne(
  { _id: doc._id },
  { $set: { tacticPublished: true, tacticDays: days.length ? days : doc.tacticDays } }
);
await client.close();
// async spawn is mandatory: the fail-closed Mongo TCP proxy runs on THIS
// process's event loop — spawnSync would freeze it and starve the app of mongo
const { spawn } = await import('child_process');
const probe = await new Promise((resolve) => {
  const child = spawn(process.execPath, ['scripts/stress/public-pdf-probe.mjs', env.apps[0].base, ev.slug, '30', '4'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('exit', () => resolve(out));
});
process.stdout.write(probe);
await env.stop();
process.exit(0);
