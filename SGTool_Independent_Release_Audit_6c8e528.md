# SGTool — Independent pre-release audit
**Release:** `6c8e528783124a5a09e5a6e763d2a908f665c7ef`  
**Verdict: NO-GO for production until release blockers below are resolved.**  
**Date:** December 20, 2026

## 1. Scope and evidence

Reviewed the supplied `sgtool-release-6c8e528.zip`. The ZIP archive comment matches the commit above; SHA-256: `003f3c78379a85c63f2bd689d6be444f8367dd8747ac18be38ccc9b0ba6ef92d`. This identifies the supplied archive, not an independent verification of the remote Git repository.

The inventory contains 267 files under `src/` and 53 API route files. This review prioritizes source-level permission boundaries, persistence/recovery, scheduled maintenance, public submissions, performance and release runbook claims; it is not a formal exhaustive proof of every component. Project constraints from AGENTS.md, TODO.md and operational documentation apply. The previously reported test results are not independently reproduced here.

Evidence tiers:
- **Reproduced — isolated source probe:** executed actual TypeScript source using synthetic data and mocked I/O, or pure functions; no real MongoDB, R2, Gmail, Gemini or live application.
- **Confirmed — static:** directly visible source behavior or a concrete counterexample to its stated invariant; deterministic integration tests should establish the fix.
- **Operator / conditional:** production configuration or policy must be checked; not treated as an observed incident.

Attempted offline dependency installation in a disposable extraction. It failed with ENOTCACHED (zod-validation-error 4.0.2 tarball absent). Thus no independent full npm ci, build, Vitest, real MongoDB, browser, npm audit or load campaign was completed. No original source files were modified, no credentials used, and nothing committed, pushed or deployed. All line references refer to the supplied archive.

## 2. Release blockers (P0)

### IA-01 — Cross-event data disclosure in global search
**Severity:** Critical. **Evidence:** Reproduced (actual route with mocked DB, plus real serializer inspection).

- `src/app/api/search/route.ts:18–48, 76–80`
- `src/lib/serialize.ts:39–95, 102–133`

The non-admin scope is an object with a top-level `$or` for event owner/co-leaders. Every query spreads that scope and then defines a second `$or` for the search text. JavaScript replaces the first property, rather than performing a logical AND. The resulting query contains no ownership predicate. This affects events, templates, FileDoc records, and position search.

**Observed probe:** synthetic TL A searched a common synthetic term. The actual GET handler returned event B, template B and file B; inspection of all four actual filters established loss of the permission constraint. The mocked serializers returned fixtures unchanged; separately, the real internal serializers include confidential working content, contact-related data, share slugs, unpublished tactics, location logs and file metadata. The position query also lost authorization, although the chosen fixture did not produce position matches. No actual user's data was accessed.

**Required correction:** compose filter scope and search criteria with explicit `$and`. Use collection-specific permission policy for templates and files (not an event co-leader field on every collection). Ensure file membership follows the current authorized parent event / owned template, including owner/co-leader/admin behavior defined by the product. Return only search-result fields needed by the UI; omit full event geometry and private payloads when unnecessary. Apply query length limits. Review all other query composition for the same operator-overwrite pattern.

**Acceptance:** real isolated MongoDB fixtures with owner, co-leader, unrelated TL and admin, plus anonymous request. Each result type exercises both a matching authorized item and matching unauthorized item; direct API inspection proves non-authorized data cannot appear, even if IDs are known. Admin retains intended global scope. Check revoked co-leader and hidden/private file semantics. Do not rely on hiding a UI row.

### IA-02 — Mutable authorization claims bypassed by server-rendered pages
**Severity:** High, release-blocking. **Evidence:** Confirmed static.

- `src/auth.ts:52–82` and `src/lib/auth-cache.ts`: authoritative DB-backed authorization exists.
- `src/auth.config.ts:30–49`: role is copied into the JWT at login and used in session.
- `src/app/(app)/layout.tsx:7–24`: only checks auth() session, uses token-derived role, fetches avatar only.
- `src/app/(app)/events/[id]/page.tsx:19–28, 51–56`: queries using the token role and serializes internal event + files.
- Other protected pages directly use auth(): dashboard, events list, accounts, bookshelf, files, settings, preferences, event creation and separate station-fit route.
- `src/app/api/accounts/[id]/route.ts:76–88`: reset password changes hash and invalidates cache, but does not invalidate existing JWT identity.

After an admin is demoted, deleted or deactivated, API authorization may correctly reject the existing JWT after cache refresh while the private page loader still trusts the old session. In particular, a previously issued admin token selects events without event-level ACL. This bypasses the documented normal 60-second revocation behavior even while MongoDB is healthy. A password reset similarly does not invalidate an already-issued token, since the authoritative record has no session epoch/password version check. Client-supplied session update can alter the forced-password-change token flag.

**Required correction:** make authoritative account validity and role the server-side guard for every private data loader, not just middleware/layout or APIs. Check authorization before loading/rendering private data; keep public share flows intact. Implement meaningful invalidation for password reset/rotation and enforce forced-password remediation server-side; preserve the accepted normal cache TTL and explicitly documented outage behavior, but fail closed for sensitive access/mutations where policy requires. Never trust a client session update as proof of password change. Avoid adding photographer accounts.

**Acceptance:** keep a real logged-in browser cookie; demote/deactivate/delete/reset that account without logging out, wait beyond the supported cache window, then try direct page URLs, RSC navigation, API calls, and private downloads. Test former admin access to an unrelated event. No internal event data or admin access from an obsolete session. Repeat with DB available and document actual outage semantics. Verify owner/co-leader paths remain functional.

### IA-03 — Telemetry epoch protocol can double-count durable rows and miss late writes
**Severity:** High, release-blocking for the stated exact-monitoring requirement. **Evidence:** Reproduced (actual rollup code with a small in-memory model of relevant MongoDB predicates/operators).

- `src/lib/telemetry.ts:253–257`: persist raw rows, THEN allocate writer epoch, THEN increment.
- `src/lib/telemetry-rollup.ts:394–399, 414–435, 479–505`: epoch fences and absolute scan.
- `src/lib/telemetry-rollup.ts:602–605, 627–640`: durable cursor advances past each minute.

Counterexample:
1. Writer's raw row is committed; pause writer before allocating epoch.
2. Reconciler allocates epoch R, scans the already-durable row, writes count=1 and marks that minute complete.
3. Writer resumes, receives epoch R+1, and increments the same rollup because its epoch is newer than reconciledEpoch.
4. Raw count=1; rollup count=2. The next scheduled durable pass reports caught-up and does not revisit that minute.

**Observed:** exactly the above output, with the real functions invoked and synthetic models. The ordinal epoch proves allocation order, not what the raw scan already included. A second failure mode follows from the same cursor design: raw persistence after a minute was closed, followed by a crash before its increment, is never repaired by a forward-only cursor. A newer writer can also cause a replacement to be skipped despite earlier missing increments, after which the cursor still advances. These are accounting consistency defects, not harmless buffered telemetry loss.

**Required correction:** define a provable durable inclusion boundary: e.g. idempotent batch membership with a watermark/dirty-minute recovery protocol or a correctly serialized transaction/reconciliation scheme. Choose the smallest solution that fits existing infrastructure. Exact counters must not double-count or silently miss durable rows. If immediate accounting is not exact while recovery is pending, report pending/stale honestly. Late rows and partial failures must create durable repair work; cursor advancement must not hide such work.

**Acceptance:** deterministic barriers with real isolated MongoDB, not just probabilistic stress:
- Commit raw, pause before writer epoch, run reconciliation, resume increment.
- Pause after read but before reconciliation update; interleave new raw/derivative write and missing older increment.
- Commit late row to minute behind cursor, crash before increment; subsequent cron repairs.
- Multiple instances/retries and partial batch failures; raw count, status counts, sums, maximum and histogram counts converge precisely for the same environment/minute/identity. Test duplicate responses and no double-counting on retry.

### IA-04 — Backfill can corrupt historical rollups after raw-data expiry
**Severity:** High, release-blocking before the documented backfill is run. **Evidence:** Reproduced (actual reconciliation with synthetic models; plus boundary analysis).

- `scripts/backfill-telemetry-minutes.ts:18–38`: lookback chunks use an artificially shifted historical now.
- `src/lib/telemetry-rollup.ts:448–452, 528–545, 592–594`: raw retention floor is calculated from the historical now or closed-minute cutoff.
- `src/lib/telemetry-rollup.ts:494–501`: absent raw keys are explicitly zeroed.

With 48h raw retention but 30d minute retention, backfill can scan older retained rollups after their raw sources have expired. Each chunk's local retention bound is not anchored to the real wall-clock time; the requested 72h lookback can erase older derivative-only history. The nominal 48h command also crosses the safety boundary: subtracting two minutes from the lookback and another two from the end cancels the intended margin; oldest partial minutes can have already lost rows. Default chunks are inclusive, so boundaries can overlap too.

**Observed:** seed a 72-hour-old rollup with count=100 and no retained raw rows, call the actual reconciliation with the historical now a backfill chunk would supply; count became 0. No real DB used. This directly contradicts the runbook's claim that rollup history survives raw expiry.

**Required correction:** separate real wall-clock retention floor from requested historical processing range. Clamp/validate explicit minute boundaries against actual effective TTL and a conservative safety margin before each destructive replacement. Preserve derivative history when completeness cannot be established. Skip out-of-range minutes (including partially expired edge minutes), log them as unavailable, and never zero unknown history. Require explicit target environment and verify database and retention configuration before backfill. The CLI currently defaults to development unless VERCEL_ENV/NODE_ENV sets production (`src/lib/telemetry.ts:22–23`); make the runbook and invocation unambiguous. Do not run the existing backfill in production before correction.

**Acceptance:** real DB integration with retained historical rollups, missing/partly expired raw rows, custom TTL, default and oversized lookback, interrupted/resumed backfill. Assert all out-of-range history remains exactly unchanged. Test target-environment selection and inspect planned range before mutation.

## 3. Important corrective work (P1)

### IA-05 — Reconciliation lease does not fence the progress cursor
**Evidence:** Confirmed static. `src/lib/telemetry-rollup.ts:553–556, 611–640, 643`.

The lease is 120 seconds. Progress writes and release filter only by env. An expired/stalled worker can resume after another acquires the lease, overwrite lastMinute with an older value, and clear the fresh holder's lease. Use unique lease token per acquisition, validate token on every progress update/release, monotonic progress and renewal or controlled stop near expiry. Re-evaluate this alongside IA-03, rather than layering more misleading epoch claims. Test two acquisitions with forced expiry and old holder resuming.

### IA-06 — Lifecycle manual status conflict check is not atomic
**Evidence:** Confirmed static. `src/app/api/events/[id]/route.ts:143–185, 215–227, 255–258`; `src/lib/lifecycle-engine.ts:115–129`.

The baseStatus is checked against a preceding read but not the update predicate. Two TL requests or a manual request racing cron can both pass the precheck and overwrite the fresher status. A PATCH requesting the same status as the read can bypass the stale check while still writing status. Protected tactic scope fencing does not itself guard lifecycle fields. The cron's conditional update checks status/mode, which is useful, but does not repair the inverse race.

Use a status/mode compare-and-set in the actual write, including combined protected tactic and status updates and explicit resume semantics; reconcile using fresh authoritative inputs. Test two simultaneous incompatible overrides, stale no-op status request, and cron/manual interleaving. The losing write must return 409; verify no unintended tactic or publication changes. Validate generic event PATCH inputs before persistence (null JSON, invalid arrays, dates/status, bounds; update validation alone is insufficient for mixed fields).

### IA-07 — Public GPX assignment/publication can change before the atomic submission
**Evidence:** Confirmed static. `src/app/api/public/spot-log/[slug]/route.ts:66–70, 184–203, 230–249, 374–423`.

The route reads the share slug, current published tactic, roster and positions, computes a matched assignment, then commits with a filter containing only event _id and optional mutation dedup. If the share link is revoked, day unpublished or assignment changed between validation and persistence, the old assignment can be accepted. Mutation replay identifies the existing submission by clientMutationId alone, not a matching request identity. Number(null) also normalizes a missing coordinate to zero, and aggregation pipeline values derived from arbitrary spot/name strings require literal-safe encoding (names beginning with '$' otherwise become expressions).

Keep one-shot GPX and the existing public interface. Bind write/replay to validated event/slug and assignment revision/target, and reject changed conditions with the recoverable existing flow. Reject mismatched mutation replays; strictly validate actual numeric input and use literal-safe values. Preserve atomic sequence allocation, correct event-local assignment day, AKT1/AKT1LS1 naming, and table/map/Operations consistency. Test revocation/unpublish/reassignment paused immediately before commit, same-mutation conflicting payload, null coordinates and literal special-character spot names.

The current capability-link plus acronym scheme is an intentional product trade-off, not verified personal identity and not anti-spoofing. Do not create individual photographer accounts. Apply the existing bounded abuse protection and be explicit about evidence quality.

### IA-08 — Camera-check cooldown is not atomic; partial input may leave uploaded objects
**Evidence:** Confirmed static. `src/app/api/public/camera-check/[slug]/route.ts:50–75, 90–133, 186–194`.

Two requests can pass the recent-submission check before either creates a CameraCheckSubmission, then both consume uploads and Gemini calls. Per-camera upload/validation order can leave already uploaded files when a later camera fails validation. Fractional cameraCount is not rejected. Reserve a bounded, recoverable idempotent submission before expensive provider work; validate all form fields/files first, clean up only the attempt's own temporary objects, and keep existing legitimate resubmission/review behavior. Test concurrent same-acronym requests and invalid later-camera input using synthetic provider mocks. No real provider traffic.

### IA-09 — PDF singleflight ignores queued duplicate keys
**Evidence:** Reproduced (actual PDF cache module). `src/lib/pdf-cache.ts:90–116, 126–143`.

The inflight map is filled only when a render starts. Identical requests arriving while a distinct render occupies the worker are independently queued. Cache/inflight limits do not bound queued tasks. Synthetic probe with one blocked render and two same-key queued requests produced **two actual render calls, expected one**. Register the shared promise on enqueue; bound pending work, use controlled overload responses and clear failed entries. Revalidate output hashes, publication isolation, authorization, cancellation/error recovery, and both public/private PDFs. No new rendering provider.

### IA-10 — Request telemetry omits thrown errors from request statistics
**Evidence:** Confirmed static. `src/lib/api-telemetry.ts:39–50, 63–82`, `src/app/api/files/route.ts:78–82`.

A handler that throws records an incident but rethrows before bufferRequest, so an actual 500 can be absent from request/error-rate counters. Upload sub-operation timing is also recorded as kind=api on top of the API wrapper; prevent double-counting logical requests in totals. Check classification of public PDF route traffic and pageview vs API counts; do not conflate the two. Capture exactly one logical request on completion or throw and classify stage metrics separately. Preserve useful independent timing data. Verify 200/4xx/returned 5xx/thrown 5xx plus uploads, excluding telemetry's own ingestion as intended.

## 4. Smaller fixes / explicit policy checks (P2)

- **Malformed map links:** actual `extractCoords('%')` throws URIError (`src/lib/coords.ts:91–93`); return controlled invalid input instead, including server resolve/parse and editor usage.
- **File authority consistency:** `src/app/api/files/[id]/route.ts:10–16` grants original file uploader authority independently of current event ownership, and checks co-leaders but not event owner for other uploaders. Compare the intended event membership rules with file routes, search, and ownership transfers. Files page invokes orphan deletion on page read (`src/app/(app)/files/page.tsx:16–27`); prefer explicit maintenance with revalidation and safe detection, not a destructive read path. Verify mutually exclusive/authorized parent references when uploading. Make any changed deletion behavior deliberate and tested.
- **Uploads:** `src/lib/storage.ts:35–49, 122–137` checks extension/MIME pair and byte size; does not prove the content really is that file type. Do not claim byte-signature validation if it is only extension/MIME. Validate genuine formats and reject misleading bytes where required. Clarify public R2 URLs: hiding a file from a page is not equivalent to revoking a previously known object URL. Review whether TL-private documents and camera-check images need restricted object access; product policy decision, not proof of exposed production data.
- **Load-test mock safety:** `src/lib/loadtest-mocks.ts:17–18` checks SGTOOL_LOADTEST_MOCKS, including in production-mode builds intentionally used for QA. Reject this flag in real production deployments; ensure diagnostics endpoints are 404 and no mock directories can be reached. No actual production flag has been checked.
- **History retention:** destructive cleanup must stay disabled until operator approves. Re-reading schedule immediately before deletion narrows, but does not establish atomic reschedule-vs-purge exclusion. If cleanup is later enabled, test deletion after concurrent extension/postponement and retain the preservation-first guarantee. Do not change production indexes or delete history as part of this review.

## 5. Existing implementation choices worth preserving

The release contains valuable foundations. Preserve:
- The canonical lifecycle/readiness logic and event-local calendar model, with uncertainty explicit rather than guessed.
- Per-day protected tactic versions, meaningful checkpoints, conflict/restore machinery and bounded history. The fixes above are not a recommendation to rewrite the tactic editors.
- Lazy course geometry retrieval and lightweight polling. Keep map/audit GPX matching consistent.
- Private per-day HYROX jumper pool, preview/apply generator semantics, existing public DTO publication filtering and deliberate omission of private tactic metadata.
- Compact TL workflows; no unnecessary Operations expansion for HYROX, no photographer accounts, no live tracking, no reconstruction of skipped roadmap work.
- Preserved layout of Command Center and photographer pages. Avoid cosmetic churn merely to address back-end correctness.
- Tests, deployment runbook, isolation discipline and reversible/additive schema approach where correct. Existing coverage is substantial but does not establish the above missing interleavings.

## 6. One bounded follow-up task for Devin

**Task label: SG-17 independent release audit remediation.** Work on the committed release baseline. Treat IA-01–IA-04 as hard release gates; fix IA-05–IA-10 in the same narrowly scoped corrective pass where possible. Resolve P2 items that are direct, low-risk regressions; document explicit accepted tradeoffs and defer unrelated refactors. Do not restart SG-01…SG-17 or add new product features.

1. Read this audit, AGENTS.md, TODO.md, current architecture/runbook, and actual referenced implementation. Reproduce each finding on a disposable database before modifying it. If a finding is disputed, provide concrete source + deterministic test evidence, not counts of existing passing tests.
2. Prioritize access control, then telemetry exactness/history preservation, then lifecycle/public-write integrity and bounded PDF/cache behavior. Design corrections that satisfy the existing product boundaries. Add targeted failing-first regressions for each concrete interleaving and rerun after fixes. Do not fake provider health or production verification.
3. Run clean npm ci, typecheck, lint, unit tests, all relevant gated MongoDB integration tests, production build and focused browser regression. Exercise the revoked JWT using the same existing session. Verify both outdoor and HYROX publish, tactic editing, history and public serialization; GPS map/table, generate/apply, PDF output and relevant admin counts. Use synthetic data/credentials and mock providers, with explicit isolated DB verification. Include deterministic proof of raw-vs-rollup accounting and expired-minute preservation.
4. Keep destructive history cleanup disabled. Do not execute backfill, TTL/index changes, provider calls, production deployment or any other production mutations. Correct the runbook claims and CLI environment instructions; document operator actions honestly.
5. Report findings individually with corrected files/diffs, reproduction, regression results, residual risks and GO/NO-GO. No unrelated UI redesign, no individual photographer accounts, no reintroduction of removed/skipped tasks. Stop at READY_FOR_REVIEW. No push/merge/deploy without Mo's explicit approval.

## 7. Final acceptance gates

- IA-01/IA-02 verified authorization across real APIs and private server-rendered pages.
- IA-03/IA-04 exactness and retention proof, including deterministic pause/restart cases, before any telemetry backfill.
- P1 integrity/reliability fixes tested or their release risk explicitly accepted by owner with evidence.
- Existing product regression and clean production build pass, not merely a new stress-test count.
- Atlas backup/isolated restore drill; cron cadence; production provider credentials/connectivity; proxy-client IP semantics; safe index transition and corrected backfill; production smoke check remain separate operator requirements.
- Only reviewed corrective commit may be approved for deployment. The current release, as supplied, is **NO-GO** due to concrete security and accounting defects.
