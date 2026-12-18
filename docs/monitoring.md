# Observability & Technical Monitoring

Self-hosted, MongoDB-backed observability. No third-party APM. The design
constraint hierarchy: (1) monitoring never breaks or slows the application,
(2) never fabricate health, (3) correlate failures across layers.

## Architecture

```
API routes ──withTelemetry()──┐
mongoose middleware ──────────┤   in-memory buffer    after()     MongoDB TTL collections
RUM beacon (browser) ─────────┤ ───────────────────► flush ────►  telemetryrequests (7d)
health probes (per-min cron) ─┘   (~0.1µs/req cost)   serverless- telemetryerrors   (30d)
instrumentation.ts onRequestError                     safe        telemetryrums     (30d)
                                                                  telemetryhealths  (30d)
```

- **Flush mechanism**: Next.js `after()` — runs after the response completes,
  supported on serverless (unlike raw fire-and-forget promises, which the
  platform may freeze before completion).
- **No recursion**: `/api/telemetry/*` is not instrumented; telemetry-owned
  collections are excluded from query middleware; telemetry models can't
  self-amplify.
- **Failure independence**: every write path is try/catched; if MongoDB is
  down, telemetry drops silently and the application is unaffected.

## Instrumentation coverage

| Layer | Mechanism | What is captured |
|---|---|---|
| API routes (36 files) | `withTelemetry()` wrapper | normalized route, method, status, duration (perf.now), reqId, eventId |
| Server errors escaping handlers | `instrumentation.ts → onRequestError` | fingerprinted error groups |
| Database queries | mongoose schema middleware (`db-instrument.ts`) | collection.op, duration incl. network, failures |
| Frontend | `RumBeacon` + web-vitals | LCP/FCP/INP/CLS/TTFB, click→paint navigation, js errors, device/browser |
| Uploads | inline in `/api/files` POST | success/failure, processing duration, bytes |
| Dependencies | `health-probes.ts` on the per-minute cron tick | database ping, storage HEAD, auth queryability |
| Lifecycle engine | existing `LifecycleRun` + staleness logic | every execution, scheduling delay, consecutive failures |

## Error tracking

Errors are grouped by a stable fingerprint (normalized message + first app
stack frame + route). Each group carries count, first/last occurrence,
severity, category, route, event correlation, version, and resolution state.
Resolving a group that reappears automatically reopens it and increments
`regressions`. Ack/resolve/reopen via `PATCH /api/admin/errors` (admin only).

## Health classification

`operational | degraded | critical | stale | unknown` per service, computed
from probe samples only: consecutive tail failures, window failure rate,
sample recency vs. the expected probe interval (1min × grace 3). Zero
samples = `unknown`, never green.

## Incident detection

Threshold rules with minimum sample counts: elevated 5xx rate, API/DB
latency degradation, dependency probe failures, lifecycle overdue/failing,
repeated upload failures, errors touching live events (prioritized).
Deduplicated by nature of being state-derived; recovery is automatic when
measurements normalize.

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `TELEMETRY_SAMPLE_RATE` | `1` | API/db sample retention 0..1 |
| `TELEMETRY_RUM_SAMPLE_RATE` | `0.5` | RUM sampling (client mirrors at 0.5) |
| `TELEMETRY_REQUESTS_RETENTION_DAYS` | `7` | TTL for request samples |
| `TELEMETRY_ERRORS_RETENTION_DAYS` | `30` | TTL for resolved error groups (unresolved persist) |
| `TELEMETRY_RUM_RETENTION_DAYS` | `30` | TTL for RUM samples |
| `TELEMETRY_HEALTH_RETENTION_DAYS` | `30` | TTL for probe samples |
| `LIFECYCLE_STALE_GRACE_MS` | `180000` | grace beyond the 1min expected interval |
| `VERCEL_ENV` / `VERCEL_GIT_COMMIT_SHA` / `VERCEL_REGION` | platform | env/version/region tagging — set automatically on Vercel |

## Deployment

1. No additional infrastructure — telemetry lives in the existing MongoDB.
   TTL indexes are created automatically on first use.
2. The health probes ride the existing per-minute lifecycle cron. If cron is
   daily (Vercel Hobby), probe granularity degrades proportionally — the UI
   shows `stale` honestly rather than interpolating. Per-minute external
   scheduler recommended (see `docs/lifecycle.md`).
3. **Known blind spot**: a complete hosting outage is invisible to in-app
   probes. For independent uptime detection, point an external monitor
   (cron-job.org, UptimeRobot free tier) at `/api/health/db` — its results
   are external evidence, not part of in-app statistics.

## Privacy

Never captured: passwords, tokens, cookies, auth headers, request bodies,
query parameters, database documents, keystrokes, page contents. RUM sends
only coarse device/browser class and normalized routes (ids/slugs collapsed).
Stack traces are sanitized (query strings stripped, object ids redacted).
The monitoring API is admin-only.

## Scaling path

Raw samples are the exact-percentile source — correct at current volume
(tens of req/min). If traffic grows 10×+, the documented path is minute-bucket
histograms: aggregate in `flushTelemetry`, keep raw samples only for errors.
The collections and query layer isolate this change.
