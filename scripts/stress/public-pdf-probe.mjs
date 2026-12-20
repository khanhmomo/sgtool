// Focused race-morning PDF scenario: N concurrent photographer downloads of
// the same public event tactic PDF. Measures the cache behavior that matters
// in production — many simultaneous reads of un-edited content.
//
//   node --import tsx scripts/stress/public-pdf-probe.mjs <baseUrl> <slug> [concurrency] [rounds]
const [base, slug, concurrencyS, roundsS] = process.argv.slice(2);
const concurrency = Number(concurrencyS || 30);
const rounds = Number(roundsS || 3);
if (!base || !slug) throw new Error('usage: public-pdf-probe.mjs <baseUrl> <slug> [concurrency] [rounds]');

const url = `${base}/e/${slug}/tactic.pdf`;
// serial cold measurement first: one render, no concurrency — the honest
// first-render cost that caching cannot remove
{
  const t = performance.now();
  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  console.log(JSON.stringify({ phase: 'serial-cold', status: res.status, ms: Math.round(performance.now() - t), bytes: buf.byteLength }));
  if (res.status !== 200) { console.log('aborting — route not serving'); process.exit(1); }
}
for (let round = 0; round < rounds; round++) {
  const t0 = performance.now();
  const results = await Promise.all(Array.from({ length: concurrency }, async () => {
    const t = performance.now();
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    return { status: res.status, ms: performance.now() - t, bytes: buf.byteLength };
  }));
  const wall = performance.now() - t0;
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const ok = results.filter((r) => r.status === 200);
  console.log(JSON.stringify({
    round: round + 1,
    concurrency,
    wallMs: Math.round(wall),
    statuses: results.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {}),
    p50: Math.round(times[Math.floor(times.length / 2)]),
    max: Math.round(times[times.length - 1]),
    bytes: ok[0]?.bytes || 0,
  }));
}
