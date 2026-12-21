# Operations

This is the maintainer/operator runbook for production reliability. It describes the controls implemented in the repository and separates them from provider settings that must be verified by an operator. It does not assume access to production secrets.

## Required configuration

| Variable | Production requirement | Notes |
|---|---|---|
| `MONGODB_URI` | required | MongoDB Atlas connection string. Database users need only the application database permissions required for normal operation. |
| `AUTH_SECRET` | required | Auth.js JWT and camera-check link signing secret. Rotate only with a planned session/signing-key invalidation. |
| `AUTH_URL` | required | Canonical origin used in outbound email links, for example `https://sgtool.ktprod.com`. |
| `CRON_SECRET` | required | Bearer secret for `/api/cron/lifecycle` and operator access to `/api/health/db`; use a long random header-safe value with no whitespace. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_BASE_URL` | required | Cloudflare R2 object storage. If incomplete, production uploads fail closed; serverless local disk is not a fallback. |
| `GEMINI_API_KEY` | feature-dependent | Camera-check AI is unavailable without it. `GEMINI_MODEL` is optional and must be verified before rollout. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | feature-dependent | Gmail SMTP for account welcome and camera-check denial mail. Mail failure does not block the underlying account/review mutation. |
| `CAMERA_CHECK_TEST_ENABLED` | normally unset | Set to `1` only for an authorized production test. The harness consumes AI quota and storage. |
| `TACTIC_HISTORY_CLEANUP_APPROVED` | normally unset | Must be exactly `1` before event-relative cleanup may delete expired `TacticRevision` history. Set only after the staged verification and obsolete-TTL-index review below; every other value is preservation-only. |
| `TELEMETRY_*`, `LIFECYCLE_STALE_GRACE_MS` | optional | Sampling, retention and stale-threshold tuning. Defaults are documented in `.env.example`; changing an existing TTL retention value requires operator review of the corresponding MongoDB index. |

`AUTH_URL`, not `NEXTAUTH_URL`, is the canonical variable in this codebase. `VERCEL_URL` is only a preview fallback.

## Dependency checks

`npm audit` is expected to report zero known vulnerabilities for the current lockfile. `nodemailer` is pinned through an explicit npm override because the beta Auth.js optional peer range lags the patched release; SGTool uses credentials auth only, not the unused Auth.js email provider. Reassess that override if either package is upgraded or email-provider auth is introduced.

Use the read-only operator check after deployment or credential rotation:

```bash
node scripts/ops-check.mjs --env-file .env.production
```

The env-file argument is explicit so a local development file is not mistaken for production. The script prints no secret values and performs:

- MongoDB `ping`;
- signed R2 `HEAD` for a nonexistent object;
- Gmail SMTP `verify()` without sending a message;
- Gemini model metadata lookup without requesting generation.

Interpretation limits:

- R2 proves signing/reachability for the probe operation, not every write/delete permission.
- Gmail verify proves SMTP authentication/connectivity, not inbox delivery or remaining Google quota.
- Gemini metadata proves key/model reachability, not generation quota or image-analysis quality.
- `SKIP` means the check was not configured and must not be read as healthy.

Run this only with credentials and provider quota approved for testing. Do not send test email or Gemini generation as a routine probe.

## Lifecycle cron and recovery

`vercel.json` schedules `GET /api/cron/lifecycle` every minute. Vercel Cron Jobs are now a legacy Vercel feature, but this deployment still uses them. At the documented limits, Pro/Enterprise support per-minute Cron Jobs; Hobby permits at most once per day. Vercel Schedules have different jitter/limits, so do not migrate the configuration without a separate deployment decision. If the production plan does not support the configured cadence, use an approved external scheduler that sends:

```text
Authorization: Bearer <CRON_SECRET>
```

The endpoint also schedules co-hosted maintenance through durable cadence gates (`maintenancestates` collection, atomic claims — overlapping instances cannot duplicate a run, and missed ticks self-heal because a past-due gate fires immediately):

| Work | Cadence | Why |
|---|---|---|
| Lifecycle transitions | every tick | race-day status timing is minute-sensitive |
| Telemetry rollup reconciliation | 5 min (`TELEMETRY_RECONCILE_INTERVAL_MS`) | cursor-based exactness is frequency-independent; the interval only bounds dashboard staleness |
| Health probes | 5 min (`HEALTH_PROBE_INTERVAL_MS`) | availability sampling cadence; monitoring freshness thresholds read the same variable |
| Tactic-history retention scan | 6 h (`TACTIC_HISTORY_SCAN_INTERVAL_MS`) | eligibility is computed in whole event-local days |
| Orphan-file scan | 6 h (`ORPHAN_FILE_SCAN_INTERVAL_MS`) | the deletion age floor is 24 h |

It is idempotent: lifecycle transitions are conditional writes, so overlapping invocations may duplicate scan work but must not duplicate transitions. Manual admin execution is available at `/api/admin/lifecycle/run` and is intended for recovery verification, not routine operation.

Each execution writes a `LifecycleRun` when it starts and completes it when finished. Health classification treats a run with no `finishedAt` older than the cadence plus grace as failed; a missing or old completed run is stale, never green.

When lifecycle is stale or failing:

1. Confirm the latest deployment is running and `/api/cron/lifecycle` returns `401` without the bearer token.
2. With the bearer token, invoke it once and inspect the JSON error field.
3. Check System & Analytics → Infrastructure for probe state and recent run details.
4. If Vercel Cron is not running at the configured cadence, verify plan support and the project cron configuration. Do not change production cadence without approval.
5. After correction, run one manual lifecycle execution as an admin and verify a completed `LifecycleRun`.
6. If the platform scheduler remains unavailable, configure the approved external scheduler as a temporary measure and record its owner.

## Tactic revision retention

Tactic revision history uses an event-relative lifecycle policy, not a fixed revision-age TTL:

- History is retained before and throughout the event.
- The final event day ends at the next event-local midnight. Ten complete event-local calendar days are then retained. Example: if the final day is June 10, it ends at 00:00 local on June 11, the complete retention days are June 11–20, and eligible history first expires at 00:00 local on June 21.
- The event timezone is resolved only through the canonical event geography/location rules. History is never purged when the schedule is invalid, the timezone is uncertain, or the event is still inside the retention window.
- Revisions whose effective write time is before the event expiration boundary belong to the original event generation. A checkpoint first written after that boundary — or one whose committed/coalesced write crosses the boundary — belongs to a late-edit recovery generation and receives the same ten complete event-local calendar days from the effective edit day. This prevents immediate loss after a post-event edit without allowing indefinite accumulation.
- The cleaner leaves recently written checkpoints for a 15-minute write-recovery grace. That is much longer than the 10-second write lock. After the grace, stale pending artifacts are no longer useful recovery evidence and may expire with their generation.
- Existing count caps remain independent safeguards: 20 routine edits per scope, 50 milestones per scope and 200 checkpoints per event. Count-cap pruning can remove older checkpoints before calendar expiration.
- Only `TacticRevision` history is deleted. Current tactic content, publication flags, ownership, lifecycle fields, files and all other event data are outside the deletion query.

`GET /api/cron/lifecycle` includes the bounded scan with the existing lifecycle maintenance invocation, but the scan is inert unless `TACTIC_HISTORY_CLEANUP_APPROVED=1` is deliberately configured. Without that exact value it performs no candidate scan and no deletion, returning `enabled:false`. This prevents a mere deployment from activating destructive production cleanup.

After explicit approval, the scan considers at most 100 candidate events and deletes at most 500 eligible revisions per event per pass. The exact event schedule/timezone decision is recomputed from the live event immediately before deletion; stored expiration metadata is only a scheduler/audit hint. Rescheduling, postponement, extension or a location/timezone correction therefore aborts or changes the next decision rather than relying on stale metadata. Empty deletion batches, overlapping runs and retries are idempotent because deletion is by selected revision IDs with current safety predicates.

Private event metadata records the last scan time, currently computed expiration instant and latest completed purge time for operational auditing. These fields are not authoritative and are not exposed in public event DTOs.

### Obsolete TTL index transition

Earlier builds declared a MongoDB TTL index on `TacticRevision.createdAt` with `expireAfterSeconds` equal to 180 days. Removing the schema declaration does **not** remove an index that already exists in MongoDB. The likely auto-generated name is `createdAt_1`, but operators must verify the actual name and definition rather than assuming it.

Use this preservation-first transition; do not improvise a bulk deletion or drop the collection:

1. Verify the application build containing event-relative retention on staging/preview or an isolated database, including the `revisionRetention` cron counters.
2. Confirm the exact production index in a MongoDB shell or Atlas: `db.tacticrevisions.getIndexes()`.
3. In an approved low-traffic maintenance window, drop only the exact obsolete TTL index if its key is `{ createdAt: 1 }` and its TTL is `15552000` seconds. If the name or definition differs, stop and investigate. Example shape, not a command to run blindly: `db.tacticrevisions.dropIndex("createdAt_1")`.
4. Deploy the application build containing event-relative retention with `TACTIC_HISTORY_CLEANUP_APPROVED` unset or any value other than `1`. Dropping the index immediately before deployment briefly pauses age-based cleanup but cannot delete required history, and the application gate remains preservation-only.
5. Verify `db.tacticrevisions.getIndexes()` no longer contains that TTL index.
6. Invoke or observe `/api/cron/lifecycle` and inspect the `revisionRetention` response counters. Confirm `enabled:false`, no unexpected application errors and no unintended non-revision data changes.
7. Only after the operator explicitly approves activation, set `TACTIC_HISTORY_CLEANUP_APPROVED=1` through the normal deployment configuration process and redeploy/restart. Observe one cron pass, confirm `enabled:true`, expected bounded counters and no unexpected deletion beyond expired `TacticRevision` documents.

If the production deployment is aborted after the index drop, retention cleanup remains paused until a corrected deployment or an explicit operator-approved index restoration. Even a corrected deployment cannot delete through the event-relative cleaner until step 7 is approved. That pause is preservation-first; do not compensate with ad hoc bulk deletion.

Do not execute this transition from application code or as an automatic deployment side effect. It requires an operator-approved production maintenance window. No production index migration or history deletion was executed as part of the implementation.

## Monitoring and uptime boundaries

Application telemetry is stored in MongoDB with TTL retention. API route coverage is enforced by a regression test; `/api/telemetry/rum` is deliberately not self-instrumented and validates bounded input. Dynamic server-rendered event pages are measured separately from API routes as logical page requests.

Most database timings are spans inside sampled request waterfall rows. Independent `db` telemetry rows are therefore intentionally sparse: they represent uncorrelated cron/background work or overflow beyond the bounded per-request waterfall, not the total query count. Query-count and latency panels combine request spans with those independent rows.

**Minute rollups are the monitoring data source.** System & Analytics never scans raw telemetry rows for routine aggregates. Every durably flushed telemetry row is folded into `telemetryminutes` — one small document per (minute, kind, route/operation) holding exact counters (requests, status classes, errors, db slow-ops), exact sums/means/maxima and a fixed-width latency histogram. The persistence order is the correctness boundary: raw rows are written first with majority write concern, a shared database-monotonic epoch is allocated only after that write is acknowledged, and derivative increments are written last. A crash between those steps loses at most the derivative increment, which reconciliation rebuilds from durable raw truth — it can never create a count for a row that was never persisted. Reconciliation runs inside the lifecycle cron on every tick and is **durable and continuous** rather than a fixed wall-clock window: the newest fully-reconciled minute is persisted in MongoDB, so every invocation resumes exactly where the last one provably stopped. Scheduler jitter or missed invocations only delay coverage, never skip it; catch-up after outages is chunked at `TELEMETRY_RECONCILE_MAX_MINUTES_PER_PASS` (default 30) minutes per tick so recovery work never becomes one giant scan; progress is persisted after every minute, so an interrupted pass loses at most the minute in flight, which the next pass re-does idempotently; and an atomic lease ensures only one application instance reconciles at a time, with crashed holders recovered when the lease expires. Steady-state cost is one or two newly closed minutes per tick and the caught-up fast path is a single small indexed read. The recompute itself uses epoch-fenced absolute replacement rather than delete+insert or blind increments: there is no missing-document interval, repeated and concurrent passes converge instead of double-counting, stale in-flight writer increments are ignored once a newer reconciliation covers their rows, and keys absent from raw truth are zeroed rather than deleted. Reconciliation never recomputes minutes older than the raw retention window, so expired raw rows can never corrupt derivative rollup history and rollup history is preserved intact after raw records expire. Minutes written before the exact-counters redesign that are marked `rawIncomplete` are permanent measurement loss and are never overwritten with smaller sample-derived totals. Rows accepted only in memory before a process crash or database outage are measurement loss, not corruption — this system does not claim durability for them. Percentiles are interpolated from merged exact histograms — counts/rates/means/maxima are exact for durably persisted rows, percentiles are approximate within one histogram-bin width and labeled as such, and they are never averaged across endpoints or buckets. Dashboard reads are served through a shared MongoDB-backed cache with a computing lease, so concurrent instances never duplicate aggregation work: one instance recomputes while others serve the last payload marked with its computation time. After deploying this rollup migration, run `npx tsx scripts/backfill-telemetry-minutes.ts` once against production so pre-upgrade raw telemetry is folded into minutes; the script is idempotent and safe to interrupt and re-run.

**Raw rows are the durable source of truth, not samples.** Every API request row is persisted — there is no routine-row sampling or per-route-minute cap, because sampling raw truth would make exact rollup counters impossible by construction. Incident drilldown therefore always reflects what actually happened, including during error storms and slow-request events (those rows were previously the only ones exempt from sampling; now nothing is sampled). RUM remains statistically sampled (`TELEMETRY_RUM_SAMPLE_RATE`, default 0.5) — that is product-performance sampling, not request accounting, and no exactness claim depends on it. Raw rows expire after `TELEMETRY_REQUESTS_RETENTION_DAYS` (default 2); minute rollups are retained for `TELEMETRY_MINUTES_RETENTION_DAYS` (default 30) and preserve exact monitoring history beyond raw retention.

**Storage model (unsampled architecture, measured).** Because raw rows are never sampled, raw storage grows linearly with request volume inside the 2-day raw retention window; rollup storage is bounded by minutes x route cardinality and independent of request volume. Per-document costs measured with WiredTiger compression on production-shaped synthetic fixtures (20k raw rows / 43.2k rollup documents in an isolated mongodb-memory-server with the real application indexes, measured December 2026): raw rows average ~440 bytes uncompressed, ~78 bytes compressed plus ~68 bytes of indexes — **~146 bytes/row total**; rollup documents average ~405 bytes uncompressed, ~26 bytes compressed plus ~71 bytes of indexes (the six-field unique identity index dominates) — **~96 bytes/document total**.

Estimated retained telemetry storage at representative traffic levels, assuming ~15 hot API routes, 2-day raw retention and 30-day rollup retention:

| Traffic level | Raw rows (2 days, incl. indexes) | Rollups (30 days, incl. indexes) | Total |
|---|---|---|---|
| Quiet weekday, 20k req/day | ~6 MB | ~15-35 MB | ~20-40 MB |
| Normal day, 100k req/day | ~29 MB | ~15-35 MB | ~45-65 MB |
| Busy race weekend sustained, 500k/day | ~146 MB | ~15-35 MB | ~160-180 MB |
| Sustained extreme, 1M/day | ~292 MB | ~15-35 MB | ~310-330 MB |

Rollup range assumptions: routes are hot in 30-60% of minutes across the retention window and db-operation kinds add modest cardinality; a fully saturated worst case (every route+operation hot every minute) is ~2 MB/day and ~62 MB over 30 days. Error, RUM and health collections are small by comparison (RUM is statistically sampled, errors are fingerprint-grouped, health probes are few per minute) but share the same TTL discipline. If storage pressure ever requires reducing raw volume, the honest lever is shortening `TELEMETRY_REQUESTS_RETENTION_DAYS` (with the collMod procedure below), never re-introducing row sampling — sampling would silently void exact counters. The pageview collection is separate product analytics (~220 bytes/row uncompressed plus indexes, 90-day TTL): its per-row `slug` denormalization and daily-rotating `visitorId` high cardinality are deliberate design for per-event analytics and unique-visitor counting, not duplication waste.

A monitoring read is itself sampled application work, so during large incidents use narrower time ranges first and interpret missing/old samples as unknown rather than healthy.

In-app monitoring cannot observe a complete hosting or MongoDB outage independently. `/api/health/db` is protected because it exposes infrastructure diagnostics. External monitors must send the cron bearer header and treat HTTP `503` as down; an unauthenticated `403` only proves that authorization is enforced, not that the database is healthy.

Authentication health uses the database-backed account-validity cache. Account/role revocation normally propagates within the 60-second cache TTL per serverless instance and can be immediate on the instance where the admin mutation occurred. During a database outage an existing cached record may be used beyond the TTL; absence of a cached record fails closed. Do not describe this as guaranteed instantaneous or guaranteed 60-second fleet-wide revocation.

Sensitive mutations still require MongoDB after authorization, so a complete database outage cannot complete those writes merely because a stale cache entry passed authentication. The residual exposure is a partial outage or a non-database side effect before the write (for example an orphaned uploaded object), not durable privilege escalation after the database recovers: the next successful account refresh uses the revoked role/active state. Immediate fleet-wide revocation would require distributed session infrastructure and is intentionally not claimed.

Rate limiting is in-memory per serverless instance. It damps abuse on credential login, public camera check, GPX submission, weather/map proxying, the AI test harness and RUM ingestion. It is not a distributed security boundary. Distributed protection requires approved platform/WAF infrastructure; do not imply otherwise.

Client-IP keys use the first `x-forwarded-for` entry. This is appropriate only when the edge proxy overwrites client-supplied values; Vercel documents that behavior for direct Vercel traffic. If another CDN or reverse proxy is in front, the operator must verify whether it overwrites the header or supplies a trusted client-IP header. Otherwise limits can be spoofed, or many users can share one proxy/node address. The credential and RUM thresholds are sized for the small authenticated TL/admin population and loss of telemetry only; the public camera-check limit is stricter because each submission consumes storage and AI quota, so a large photographer group sharing one venue NAT remains an operational tradeoff to monitor.

## Telemetry rollup deployment sequence

The minute-rollup system introduces the `telemetryminutes` unique identity index (`env, minute, kind, key, method, category`), the `telemetryepochs` counter collection and the epoch-fenced reconciliation protocol. For the first production release these collections are empty, so index creation is trivial; the sequence below also covers later upgrades and preview/staging databases that already carry data.

1. **Backup prerequisite.** Confirm the Atlas backup state and restore-drill evidence required by the backup section before any data-affecting step. The telemetry migration itself is additive (new collections, new fields with defaults) and does not require a restore plan, but the backup verification is a release prerequisite.
2. **Index creation.** Mongoose `autoIndex` creates declared indexes when each application process first uses the models. On empty or small collections this is safe and no separate migration step is required. On a large pre-existing `telemetryminutes` collection (long-running preview/staging), create the unique index in a low-traffic window before deploying writers that depend on it, and verify with `db.telemetryminutes.getIndexes()`. If a duplicate-key error appears during index creation, the pre-upgrade data already violated identity uniqueness — stop and investigate rather than dropping data.
3. **Obsolete index identification.** No previous `telemetryminutes` index is obsolete in this design. If an older preview deployment created telemetry indexes that no longer appear in `src/lib/models.ts`, identify them with `getIndexes()` and drop only exact matches after verification — never drop the TTL index on `minute`, the unique identity index, or `telemetryrequests` TTL indexes.
4. **Idempotent backfill.** After deploying the new build, run `npx tsx scripts/backfill-telemetry-minutes.ts` once per environment against production/staging so pre-upgrade raw telemetry is folded into minutes with correct epochs. The script uses the same epoch-fenced absolute reconciliation as the cron, is idempotent, and is safe to interrupt and re-run. It only recomputes minutes inside the raw retention window; older minutes were never exactly reconstructable and remain derivative history.
5. **Retention-policy transition.** TTL values are baked into indexes at creation time. Changing `TELEMETRY_REQUESTS_RETENTION_DAYS` or `TELEMETRY_MINUTES_RETENTION_DAYS` after the indexes exist does nothing until an operator applies `collMod` (Atlas: modify the index TTL) or drops and recreates the TTL index in a maintenance window. Never raise the rollup TTL above what storage estimates support without review; never reintroduce raw-row sampling as a substitute.
6. **Post-deployment verification.** Within one hour of deploy: confirm rollup counts match raw counts for a sample minute (`db.telemetryrequests` count vs `db.telemetryminutes` sum for the same minute/route), confirm `telemetryepochs` has one document per environment with a monotonically increasing value, confirm the lifecycle cron reconciliation counters appear in `LifecycleRun` output without errors, and confirm System & Analytics renders traffic panels with current `generatedAt`.
7. **Rollback and mixed-version compatibility.** Rolling back is redeploying the previous Vercel deployment. Mixed-version operation is safe in both directions: documents written by the new build carry `writerEpoch`/`reconciledEpoch` fields that an old build ignores; documents written by an old build lack the fields and are treated as epoch-zero writes, so the new reconciliation can supersede them but never corrupts them. If the deployment is rolled back after the backfill ran, the old build sees additional absolute-valued rollup documents that are still correct counts — no data migration is needed in either direction. The epoch counter collection is inert for old builds.

## PDF render caching

Tactic and hotel PDF rendering (`@react-pdf/renderer`) is synchronous CPU-bound work inside the request-handling process. The load campaign showed uncached renders are the strongest latency amplifier under concurrency: at 250 concurrent users PDF exports queued tens of seconds and starved unrelated traffic, because every render blocked the event loop for hundreds of milliseconds.

All four PDF routes (authenticated and public, tactic and hotel) cache rendered bytes in per-instance memory keyed by a hash of the exact serialized input. Any content edit produces a new key and re-renders, so stale content is impossible by construction; publication state is part of the serialized input, so publish/unpublish changes always take effect. Modification timestamps are excluded from the hash because no PDF element renders them — embedded GPX submissions and other unrelated writes therefore do not bust the cache. The footer "generated" date truthfully reports when the cached content was rendered, not when it was downloaded.

Bounds: `PDF_CACHE_MAX_ENTRIES` (default 24) and `PDF_CACHE_MAX_BYTES` (default 16 MB) per instance with LRU eviction — memory-only, no infrastructure. The cache does not eliminate the first render cost of new content; if a future workload shows first-render CPU as a bottleneck, rendering would need to move out of the request process (worker thread or separate service), which is a reviewed architecture change rather than an operations tweak.

## Storage incidents

Deployed file storage must be Cloudflare R2. The local `public/uploads` fallback is limited to a developer machine; production and Vercel preview filesystems are ephemeral and fail closed when R2 is incomplete. If uploads fail with `File storage is not configured`, complete the R2 environment and redeploy/restart. Existing object URLs are unaffected by application deploys.

If R2 probes fail but the application remains up:

1. Run `scripts/ops-check.mjs` with the approved environment.
2. Check Cloudflare R2 service status, bucket name, token validity and token permissions.
3. Do not rotate or delete objects as a diagnostic action. Rotate credentials only through the normal secret-management process.
4. After recovery, upload one non-sensitive file in an isolated development event and verify it can be opened and deleted.

Camera-check photos and uploaded files are publicly addressable objects with unguessable keys. Treat URLs as capabilities and do not place them in tickets, logs or documentation.

**Public object URL policy (explicit product decision):** hiding a file from a page or revoking an event link does NOT revoke a previously known object URL — anyone who already copied the direct URL keeps access until the object itself is deleted. This is accepted for the current product because objects are unguessable-capability addressed, the content is operational rather than personal-payment-grade sensitive, and signed-expiry URLs would break the existing public photographer download flows. TLs must treat every uploaded document as potentially permanent once shared and must not upload genuinely confidential material; deletion of the file in the app deletes the object and is the only true revocation.

## Email and Gemini incidents

Email sending is intentionally best-effort around the underlying account/review write. A failed email must surface as `emailSent:false` with an error in the API response; it is not silently retried. For Gmail failures, verify the app password, Google account security state and SMTP reachability with the operator check. Delivery to inbox/spam requires provider evidence and is not covered by application health.

Gemini configuration requires `GEMINI_API_KEY`; `GEMINI_MODEL` must be a model available to the key/project. Image generation/analysis is not probed automatically because it consumes quota and processes test data. Use an isolated development fixture for end-to-end camera-check validation.

## Load-test environment isolation

The stress harness (`scripts/stress/`) must never reach production services. Isolation is enforced in `scripts/stress/env.mjs` and verified before any fixture mutation:

- MongoDB is a throwaway `mongodb-memory-server` instance; the harness asserts host `127.0.0.1` and the `sgstress-*` database name before seeding, and application instances connect through a fail-closed TCP proxy so fault injection cannot reroute them elsewhere.
- Gemini, Gmail/SMTP and R2 are mocked. Because Next.js automatically loads `.env.local` in spawned server processes, `appEnv()` explicitly blanks every `R2_*` variable; shell-inherited values lose to these entries. Do not remove the blanking or pass real provider credentials into harness processes.

Incident record (pre-SG-17 campaign): the first harness iteration set mock Gemini/Gmail/MongoDB variables but did not blank `R2_*`, so the first two quick validation runs may have written small synthetic test objects (random-byte PDFs and pixel PNG camera checks) to the developer machine's configured R2 bucket before the isolation was corrected. No production objects were read, listed, modified or deleted, no production data entered the fixtures, and no cleanup was attempted without approval. The definitive campaign ran entirely on the corrected isolation. Prevention is the explicit blanking above plus the isolated-identity verification gate; any future harness expansion must treat new external providers the same way.

## Backup and restore

MongoDB backups are provider-controlled; the repository does not store production backup credentials or claim a verified backup state. Before relying on production, an operator with MongoDB Atlas project access must verify and record:

- backup type enabled for the production cluster (continuous or scheduled snapshots);
- snapshot retention and point-in-time recovery window;
- who is authorized to restore;
- the date and result of the latest restore drill.

A restore drill must use an isolated cluster or database, never production:

1. Restore the selected snapshot in Atlas to an isolated target.
2. Create a temporary staging/development env file pointing at that target.
3. Run `node scripts/ops-check.mjs --env-file <file>` for the database check.
4. Start the application against the isolated target and verify representative event, file metadata, account and lifecycle data.
5. Compare expected collection counts or known fixture records with the source-of-truth inventory recorded before the drill.
6. Destroy or quarantine the temporary target according to the organization policy and remove temporary credentials.

Rollback after an application deployment is normally redeploying the previous Vercel deployment. Database rollback is not automatic and requires the Atlas restore procedure above. SG-01 introduces no database migration; backup/restore remains a prerequisite before any later destructive migration.

## Production release checklist (authoritative runbook)

This is the authoritative initial-release runbook. Execute steps in order; do not skip verification gates.

### 1. Atlas backup and restore verification (prerequisite)

- Confirm backup type (continuous or scheduled snapshots) and retention window for the production cluster; record who is authorized to restore.
- Confirm a restore drill has passed on an isolated target per the backup section above. If no drill has ever passed, treat this as the blocking operator item.

### 2. Index and retention transitions

- Telemetry indexes are additive: the first production release starts with empty telemetry collections and mongoose `autoIndex` creates the `telemetryminutes` unique identity index, all TTL indexes and the epoch/reconcile-state indexes at boot. Verify post-deploy with `db.telemetryminutes.getIndexes()`.
- Obsolete tactic-revision TTL index: follow the *Obsolete TTL index transition* section exactly — verify name/definition first, drop only an exact `{ createdAt: 1 }` / 15552000-second TTL match in an approved low-traffic window.
- Retention values are baked into TTL indexes at creation time; later changes require the documented `collMod` procedure. No changes are needed at initial deploy.
- Keep `TACTIC_HISTORY_CLEANUP_APPROVED` unset — destructive tactic-history cleanup remains disabled.

### 3. Telemetry backfill

- After the new build is deployed and verified serving, run `npx tsx scripts/backfill-telemetry-minutes.ts` once per environment. Idempotent and interrupt-safe; on a fresh production database it is a no-op but should still be run for verification.

### 4. Vercel cron support

- Confirm the project plan supports per-minute cron cadence. If unsupported, use the documented external-scheduler fallback sending `Authorization: Bearer <CRON_SECRET>`. Durable telemetry reconciliation tolerates any cadence, but lifecycle transitions depend on it.

### 5. Provider configuration

- Set `MONGODB_URI`, `AUTH_SECRET`, `AUTH_URL`, `CRON_SECRET`, all five `R2_*` variables, `GEMINI_API_KEY` and `GMAIL_USER`/`GMAIL_APP_PASSWORD` per the required-configuration table.
- After deploy, run `node scripts/ops-check.mjs --env-file .env.production`. `SKIP` must never be read as healthy.

### 6. Post-deployment smoke testing

- `/api/cron/lifecycle` returns `401` without the bearer token; with it, one invocation completes a `LifecycleRun` and shows `rollupReconciliation.outcome` of `reconciled` or `caught-up` with `pendingMinutes` trending to zero.
- System & Analytics renders with a current `generatedAt`; spot-check one minute: `telemetryrequests` count matches the `telemetryminutes` sum for the same minute/route.
- One TL login, event open, autosave edit and persistence verification; photographer link renders; one PDF export completes and the second identical export is visibly faster (cache).
- Camera-check test pages return `404` (harness disabled).
- External uptime monitoring sends the cron bearer header and alerts on `503`.

### 7. Rollback procedures

- Application rollback: redeploy the previous Vercel deployment. The telemetry schema is additive and backward-compatible in both directions; no data migration is needed either way.
- Database rollback: Atlas restore procedure only, never against production directly.
- If the obsolete TTL index was already dropped, retention cleanup simply stays paused (preservation-first); do not compensate with ad hoc deletion.

### 8. Outstanding R2 test-isolation incident

- Two early pre-isolation harness validation runs may have written small synthetic test objects (random-byte PDFs, pixel PNG camera checks) to the developer machine's configured R2 bucket. No production objects were read, listed, modified or deleted, and no cleanup was attempted without approval. Operator action: with bucket access, identify and remove objects matching synthetic test patterns if desired.

## Production verification checklist

These items cannot be proven from the local repository and must be checked by an operator after deployment:

- Vercel project plan actually supports the configured per-minute cron cadence.
- A completed `LifecycleRun` appears in production within the expected interval.
- R2, Gmail and Gemini operator checks pass with approved production credentials.
- External uptime monitoring sends the cron bearer header and alerts on `503`.
- The production proxy/CDN client-IP behavior is confirmed; trusted proxy configuration or WAF correction is required if the first `x-forwarded-for` entry is client-controlled or is only a shared proxy/node address.
- Atlas backups are enabled, retention is recorded, and a restore drill has passed in isolation.
- Camera-check test pages return 404 in production unless `CAMERA_CHECK_TEST_ENABLED=1` was deliberately approved.
