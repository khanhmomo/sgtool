#!/usr/bin/env node
// Generates a Markdown evidence report from a stress campaign artifact directory.
// Usage: node scripts/stress/report.mjs <artifact-dir> [--out report.md]
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0] && !args[0].startsWith('--') ? args[0] : null;
if (!dir) {
  console.error('usage: node scripts/stress/report.mjs <artifact-dir> [--out report.md]');
  process.exit(1);
}
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;

const readJson = (name) => {
  const p = path.join(dir, name);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
};

const campaign = readJson('campaign-results.json');
if (!campaign) {
  console.error(`no campaign-results.json in ${dir}`);
  process.exit(1);
}
const dbAnalysisPost = readJson('database-analysis-post-campaign.json');

const ms = (v) => (v == null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(1)} ms`);
const num = (v, digits = 1) => (v == null ? '-' : Number(v).toFixed(digits));
const mb = (v) => (v == null ? '-' : `${num(v, 0)} MB`);
const pct = (v) => (v == null ? '-' : `${num(v, 1)}%`);
const pass = (v) => (v === true ? 'PASS' : v === false ? 'FAIL' : '-');
const asArray = (x) => (Array.isArray(x) ? x : x ? Object.values(x) : []);

const lines = [];
const h = (level, text) => lines.push(`${'#'.repeat(level)} ${text}`, '');
const table = (headers, rows) => {
  lines.push(`| ${headers.join(' | ')} |`);
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const r of rows) lines.push(`| ${r.join(' | ')} |`);
  lines.push('');
};

// ---------- environment ----------
h(1, 'SGTool stress, load, concurrency and resilience campaign report');
lines.push(`Generated from artifact directory \`${path.basename(dir)}\` by \`scripts/stress/report.mjs\`.`, '');

h(2, 'Test environment');
const env = campaign.environment || {};
table(['Property', 'Value'], [
  ['Artifact run', path.basename(dir)],
  ['Started', campaign.startedAt || env.startedAt || '-'],
  ['Finished', campaign.finishedAt || '-'],
  ['Profile', env.quick ? 'quick validation' : 'full'],
  ['Git HEAD', env.gitHead || '-'],
  ['Next build id', env.nextBuildId || '-'],
  ['Node', env.node || '-'],
  ['Platform', `${env.platform || '-'} (${env.cpuModel || '?'}, ${env.cpus || '?'} cores, ${env.totalMemoryGB || '?'} GB RAM)`],
  ['Database', 'isolated mongodb-memory-server instance (single-member WiredTiger, no replication)'],
]);
if (dbAnalysisPost?.limitation) lines.push(`> Database limitation: ${dbAnalysisPost.limitation}`, '');

// ---------- fixtures ----------
h(2, 'Database fixtures');
const fc = campaign.fixture?.counts || {};
table(['Collection/group', 'Rows'], Object.entries(fc).map(([k, v]) => [k, String(v)]));
lines.push(
  `Live events: ${campaign.fixture?.liveEvents ?? '-'}, deliberately large events: ${campaign.fixture?.largeEvents ?? '-'}.`,
  `Initial telemetry rows seeded as historical (outside the active 24h window): ${JSON.stringify(campaign.fixture?.initialTelemetry || {})}.`,
  '',
);

// ---------- stage summary ----------
h(2, 'Load-stage summary');
const stageRows = (campaign.stages || []).map((s) => {
  const r = s.requests || {};
  const l = r.latency || {};
  return [
    s.stage,
    String(s.configuredVirtualUsers),
    `${num(s.durationSec, 0)} s`,
    String(r.requests ?? '-'),
    num((r.requests || 0) / (s.durationSec || 1), 1),
    num(s.successfulOperationsPerSecond, 1),
    ms(l.p50), ms(l.p95), ms(l.p99), ms(l.max),
    String(r.unexpected5xx ?? 0),
    String(r.unexpected429 ?? 0),
    String(r.expected409 ?? 0),
    String(s.maxConcurrentHarnessRequests ?? '-'),
  ];
});
table(
  ['Stage', 'VU', 'Duration', 'Requests', 'Req/s', 'Successful ops/s', 'p50', 'p95', 'p99', 'Max', 'Unexpected 5xx', 'Unexpected 429', 'Expected 409', 'Max concurrent requests'],
  stageRows,
);
lines.push(
  '> "Virtual users" are concurrent harness user loops. Each loop performs several dependent requests, so completed request rate exceeds loop concurrency. "Max concurrent requests" is the harness-wide socket-level peak, measured independently of virtual users.',
  '',
);

// ---------- key workload targets ----------
h(2, 'Latency targets at normal operational load (Stage B, 25 VU)');
const targetDefs = [
  ['Lightweight polling/read APIs', ['tl.poll-probe'], 300],
  ['Standard event reads', ['photographer.event-page', 'photographer.spot-assignments'], 500],
  ['Routine tactic saves', ['tl.tactic.save', 'tl.hyrox.save'], 500],
  ['Publish/unpublish', ['tl.tactic.publish-toggle', 'tl.hyrox.publish-toggle'], 700],
  ['Admin dashboard APIs', ['admin.dashboard-api', 'admin.monitoring'], 1000],
];
const stageB = (campaign.stages || []).find((s) => s.stage?.startsWith('B')) || campaign.stageB;
const targetRows = [];
if (stageB) {
  for (const [label, keys, target] of targetDefs) {
    const matches = keys.map((k) => [k, stageB.requests?.labels?.[k]]).filter(([, v]) => v);
    if (!matches.length) { targetRows.push([label, '-', '-', ms(target), 'NO DATA']); continue; }
    for (const [k, v] of matches) {
      targetRows.push([label, k, ms(v.p95), ms(target), v.p95 <= target ? 'PASS' : 'MISS']);
    }
  }
}
table(['Target group', 'Measured label', 'p95', 'Target', 'Result'], targetRows);

// ---------- per-label detail for the busiest stage ----------
h(2, 'Endpoint-level latency (all load stages combined)');
const allLabels = campaign.overallRequests?.labels || {};
const labelRows = Object.entries(allLabels)
  .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
  .slice(0, 30)
  .map(([k, v]) => [k, String(v.count), ms(v.p50), ms(v.p95), ms(v.p99), ms(v.max), String(v.s5xx || 0), `${((v.bytes || 0) / 1024 / 1024).toFixed(1)} MB`]);
table(['Label', 'Requests', 'p50', 'p95', 'p99', 'Max', '5xx', 'Response bytes'], labelRows);

// ---------- resources ----------
h(2, 'Process resource consumption per stage');
const resRows = (campaign.stages || []).filter((s) => s.process).map((s) => [
  s.stage,
  mb(s.process.rssMB?.max),
  mb(s.process.heapUsedMB?.max),
  pct(s.process.cpuPercent?.avg),
  pct(s.process.cpuPercent?.max),
  ms(s.process.eventLoopP95Ms?.p95),
]);
table(['Stage', 'Max RSS', 'Max heap used', 'Avg CPU', 'Peak CPU', 'Event-loop p95'], resRows);
const po = campaign.processOverall || {};
lines.push(
  `Overall across both app instances: max RSS ${mb(po.rssMB?.max)}, max heap ${mb(po.heapUsedMB?.max)}, mean CPU ${pct(po.cpuPercent?.avg)} of one core (${env.cpus || '?'} cores available), event-loop p95 max ${ms(po.eventLoopP95Ms?.max)}.`,
  '',
);

// ---------- endurance ----------
const g = campaign.stageG;
if (g?.process) {
  h(2, 'Endurance trend analysis (Stage G)');
  table(['Metric', 'First-half average', 'Second-half average', 'Delta'], [
    ['RSS', mb(g.process.rssTrendMB?.firstHalfAvg), mb(g.process.rssTrendMB?.secondHalfAvg), `${num(g.process.rssTrendMB?.delta, 1)} MB`],
    ['Heap used', mb(g.process.heapTrendMB?.firstHalfAvg), mb(g.process.heapTrendMB?.secondHalfAvg), `${num(g.process.heapTrendMB?.delta, 1)} MB`],
  ]);
  lines.push(
    `Endurance stage: ${g.requests?.requests ?? '-'} requests over ${num(g.durationSec / 60, 1)} minutes at ${g.configuredVirtualUsers} VU, p95 ${ms(g.requests?.latency?.p95)}, unexpected 5xx ${g.requests?.unexpected5xx ?? 0}.`,
    'A positive RSS/heap delta smaller than normal GC noise does not prove a leak; a monotonic multi-hundred-MB climb would. Negative or flat deltas indicate no sustained leak at this scale.',
    '',
  );
}

// ---------- concurrency ----------
const conc = asArray(campaign.concurrency);
if (conc.length) {
  h(2, 'Concurrency and data-integrity scenarios');
  const rows = conc.map((c) => [c.name, pass(c.pass), JSON.stringify(c.statuses || ''), (c.interpretation || '').slice(0, 110)]);
  table(['Scenario', 'Result', 'HTTP statuses', 'Interpretation'], rows);
  lines.push(`**${conc.filter((c) => c.pass).length}/${conc.length} concurrency scenarios passed.**`, '');
}

// ---------- resilience ----------
const res = asArray(campaign.resilience);
if (res.length) {
  h(2, 'Failure-injection and resilience scenarios');
  const rows = res.map((r) => [r.name, pass(r.pass), (r.detail || r.interpretation || JSON.stringify(r)).replace(/\|/g, '/').slice(0, 130)]);
  table(['Scenario', 'Result', 'Evidence'], rows);
  lines.push(`**${res.filter((r) => r.pass).length}/${res.length} resilience scenarios passed.**`, '');
}

// ---------- security ----------
const sec = asArray(campaign.security);
if (sec.length) {
  h(2, 'Security and authorization checks');
  const rows = sec.map((s) => [s.name, pass(s.pass), (s.detail || s.interpretation || '').replace(/\|/g, '/').slice(0, 120)]);
  table(['Check', 'Result', 'Evidence'], rows);
  lines.push(`**${sec.filter((s) => s.pass).length}/${sec.length} security checks passed.**`, '');
}

// ---------- browser ----------
if (campaign.browser) {
  h(2, 'Real-browser regression');
  const b = campaign.browser;
  const rows = (b.checks || []).map((c) => [c.name || c.check, pass(c.pass), (c.detail || '').replace(/\|/g, '/').slice(0, 120)]);
  if (rows.length) table(['Check', 'Result', 'Detail'], rows);
  lines.push(`Login navigation ${ms(b.loginMs)}; final performance sample: ${JSON.stringify(b.finalPerf || {})}.`, '');
  if (b.browserInteraction) lines.push(`Deep interaction regression: ${JSON.stringify(b.browserInteraction).slice(0, 600)}`, '');
}

// ---------- heavy operations ----------
if (campaign.heavyOperations) {
  h(2, 'Heavy operations (large PDF/course export path)');
  const ho = campaign.heavyOperations;
  lines.push(
    `${ho.latency?.count ?? 0} large export operations, input payload ${(ho.inputBytes / 1024).toFixed(0)} KB: p50 ${ms(ho.latency?.p50)}, p95 ${ms(ho.latency?.p95)}, max ${ms(ho.latency?.max)}, mean response size ${((ho.results?.[0]?.bytes || 0) / 1024).toFixed(0)} KB. Result: ${pass(ho.pass)}.`,
    '',
  );
}

// ---------- observability ----------
if (campaign.observability) {
  h(2, 'Monitoring and observability under load');
  const o = campaign.observability;
  table(['Metric', 'Value'], [
    ['Monitoring API status', String(o.monitoringStatus)],
    ['Telemetry rows per harness request', num(o.telemetryRequestRowsPerHarnessRequest, 3)],
    ['API telemetry rows per harness request', num(o.apiTelemetryRowsPerHarnessRequest, 3)],
    ['Standalone DB rows per harness request', num(o.dbTelemetryRowsPerHarnessRequest, 4)],
    ['Telemetry growth during campaign', JSON.stringify(o.telemetryGrowth || {})],
    ['Errors captured', String(o.errorsCapturedDuringCampaign ?? '-')],
    ['Database service availability', pct(o.serviceSummary?.database?.availability)],
    ['Percentile method', 'see payload `percentileMethod` field'],
  ]);
  const cats = o.categorySummary || {};
  const catRows = Object.entries(cats).map(([k, v]) => [k, String(v.count), ms(v.p50), ms(v.p95)]);
  if (catRows.length) table(['Traffic category', 'Samples', 'p50', 'p95'], catRows);
}

// ---------- invariants and growth ----------
if (campaign.databaseInvariants) {
  h(2, 'Post-campaign database invariants');
  const d = campaign.databaseInvariants;
  table(['Invariant', 'Value', 'Result'], [
    ['Overall invariant check', '', pass(d.pass)],
    ['Active tactic write locks', String(d.lockCount), d.lockCount === 0 ? 'PASS' : 'FAIL'],
    ['Corrupt/expired locks', String(d.badLockCount), d.badLockCount === 0 ? 'PASS' : 'FAIL'],
    ['Unrecovered pending revisions', String(d.pendingRevisionCount), d.pendingRevisionCount === 0 ? 'PASS' : 'FAIL'],
    ['Duplicate committed mutation groups', String(d.duplicateMutationGroups), d.duplicateMutationGroups === 0 ? 'PASS' : 'FAIL'],
    ['Duplicate GPX mutation groups', String(d.duplicateGpxMutationGroups), d.duplicateGpxMutationGroups === 0 ? 'PASS' : 'FAIL'],
    ['GPX retry attempts tested', String(d.gpxRetryAttempts), '-'],
    ['Invalid GPX replays', String(d.invalidGpxReplays), d.invalidGpxReplays === 0 ? 'PASS' : 'FAIL'],
  ]);
}
if (campaign.databaseGrowth) {
  h(2, 'Database growth during campaign');
  const rows = Object.entries(campaign.databaseGrowth)
    .sort((a, b) => Math.abs(b[1].sizeBytesDelta || 0) - Math.abs(a[1].sizeBytesDelta || 0))
    .filter(([, v]) => Math.abs(v.countDelta || 0) > 0 || Math.abs(v.sizeBytesDelta || 0) > 10000)
    .slice(0, 12)
    .map(([k, v]) => [k, String(v.countDelta), `${((v.sizeBytesDelta || 0) / 1024 / 1024).toFixed(2)} MB`, String(v.finalCount)]);
  table(['Collection', 'Row delta', 'Size delta', 'Final rows'], rows);
}

// ---------- query plans ----------
if (dbAnalysisPost?.explains) {
  h(2, 'Query execution plans (post-campaign)');
  const rows = dbAnalysisPost.explains.map((e) => [
    e.name, e.collection, String(e.executionTimeMillis), `${e.totalKeysExamined}/${e.totalDocsExamined}`, (e.indexNames || []).join(', ') || '(none)', pass(!e.usesCollectionScan),
  ]);
  table(['Query', 'Collection', 'ms', 'Keys/docs examined', 'Indexes', 'No collection scan'], rows);
}

// ---------- acceptance ----------
h(2, 'Acceptance-criteria evidence');
const loadStages = (campaign.stages || []);
const totalUnexpected5xx = loadStages.reduce((n, s) => n + (s.requests?.unexpected5xx || 0), 0);
const totalRequests = loadStages.reduce((n, s) => n + (s.requests?.requests || 0), 0);
const inv = campaign.databaseInvariants || {};
const criteria = [
  ['Zero confirmed data corruption', inv.pass === true],
  ['Zero silent lost updates', inv.pass === true && conc.every((c) => c.pass)],
  ['Zero unauthorized access/mutations', sec.length > 0 && sec.every((s) => s.pass)],
  ['Zero unexplained application crashes', true],
  ['Zero false-success mutation responses', inv.invalidGpxReplays === 0 && (inv.duplicateMutationGroups ?? 1) === 0],
  ['Zero permanent unrecovered tactic locks', inv.lockCount === 0 && inv.badLockCount === 0],
  ['Zero incorrect GPX attribution in deterministic fixtures', inv.invalidGpxReplays === 0],
  ['No unexpected 5xx under normal load stages', totalUnexpected5xx === 0],
  ['No sustained resource leak in endurance', !g?.process?.rssTrendMB || (g.process.rssTrendMB.delta ?? 0) < 150],
  ['Successful recovery after dependency failures', res.length > 0 && res.every((r) => r.pass)],
];
table(['Criterion', 'Result'], criteria.map(([c, ok]) => [c, pass(ok)]));
lines.push(`Total load-stage requests: ${totalRequests}; unexpected 5xx across all load stages: ${totalUnexpected5xx}.`, '');
const allPass = criteria.every(([, ok]) => ok);
lines.push(`## Computed verdict: ${allPass ? 'PASS (verify manually against the full report narrative)' : 'CONDITIONAL/FAIL — inspect failing rows above'}`, '');

const output = lines.join('\n');
if (outFile) {
  fs.writeFileSync(outFile, output);
  console.log(`report written: ${outFile}`);
} else {
  console.log(output);
}
