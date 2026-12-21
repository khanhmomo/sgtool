# Architecture

This is the current technical map of the repository. Operational configuration, cron recovery, retention activation, monitoring boundaries and backup/restore procedures are maintained in `docs/operations.md`; this document does not duplicate that runbook.

## Application shape

SGTool is one Next.js App Router application written in TypeScript. Server components render authenticated shells and public pages; client components call REST routes under `src/app/api`. MongoDB through Mongoose is the system of record. Cloudflare R2 stores uploaded file and camera-check binaries in production; metadata is stored in MongoDB. Local development may use the bounded `public/uploads` fallback, but production fails closed when R2 is incomplete.

```
Browser ──► Next.js server/client components ──► API routes ──► MongoDB
                                                   └──────────► R2 object storage
                                                   └──────────► Gemini / Gmail where configured
```

`src/proxy.ts` only handles the legacy-host redirect. Authentication is enforced in the Node runtime: `(app)/layout.tsx` redirects unauthenticated users, and every API route performs its own authorization check. `/e/[slug]` and `/api/public/*` are intentionally public capability surfaces keyed by the unguessable event share slug.

## Identity and authorization

Auth.js credentials authentication uses JWT sessions (`src/auth.ts`, `src/auth.config.ts`). The JWT establishes identity, while `requireUser()` revalidates active state, role, acronym and forced-password state through the short-lived database-backed cache in `src/lib/auth-cache.ts`. This bounds normal revocation latency without trusting mutable authorization facts embedded in the token.

Event access is owner-or-co-leader unless a route explicitly allows admin access: `ownerId` plus the `teamLeaders` array is part of the database query, not only a UI rule. Public DTOs are built separately in `src/lib/serialize.ts`; TL-only revision metadata, operational notes, hidden files, private location evidence and editor concurrency fields must not be added to public serializers.

## Core data model

`src/lib/models.ts` defines the persisted collections:

- **users** — team leaders/admins. The acronym is the operational identity used in rosters, assignments, camera checks and one-shot GPX labels.
- **events** — one document per event with embedded venue/hotel data, roster, positions, course geometry, outdoor/Fitness Indoor tactic days, HYROX day plans, private HYROX workload planning configuration, checklist, schedule, contacts and one-shot `locationLogs`. Event civil dates remain `YYYY-MM-DD` strings; schedule times remain literal strings.
- **tacticrevisions** — private, compressed, scoped before-state checkpoints for tactic recovery. They are not a public edit feed.
- **tacticwritelocks** — short-lived cross-instance serialization for protected tactic writes.
- **operationalnotes** — private day-scoped notes, issues and confirmations with author/server time and idempotent creation.
- **camerachecksubmissions** — photographer camera-check evidence, validation result and TL review state. Photo binaries are objects, not database blobs.
- **filedocs** — file metadata, category, visibility flag and object URL.
- **templates / preferences** — Bookshelf templates and curated public example references.
- **activitylogs, lifecycleruns, pageviews, telemetry*, incident*** — bounded operational audit, lifecycle, traffic and monitoring data.

Embedded arrays use stable client-generated IDs where rows, positions or scopes need durable references. This is especially important for Tactic Intelligence navigation, restoration comparison and GPX position matching.

## Event workspace and collaboration

`PATCH /api/events/[id]` is whitelist-based. Ordinary event fields autosave through the workspace queue; large embedded course geometry is omitted from routine event responses after the initial/loading decision and fetched through the course endpoint when Course & Positions is opened. Workspace polling first uses a cheap revision probe and refetches the full event only when the server revision changes.

Protected tactic writes are different from ordinary field autosave. `src/lib/tactic-write.ts` serializes them with a short database lock, validates scoped base versions and mutation IDs, preserves independent scopes, rejects stale same-scope writes with `409`, and commits bounded before-state checkpoints in the same recoverable protocol. Legacy flat tactics, outdoor `tacticDays` and HYROX day plans have scoped version metadata. Client lineage in `useLiveState.ts` keeps clean remote updates live while preserving dirty local scopes so a real conflict cannot become silent overwrite permission.

Restore, duplication and rotation generation are explicit server-side writes rather than client-side array replacement. They use version reconciliation/idempotency appropriate to the operation and never copy or mutate live operational evidence unintentionally.

## Lifecycle and readiness

`src/lib/lifecycle.ts` is the single source for readiness requirements and target status. Blocking readiness gates the pre-event `ready` state; course/GPX/location advisories do not block. The lifecycle engine uses trusted server time and event-local civil midnights. Timezone resolution is conservative: invalid schedules or uncertain coordinates preserve state and expose an explicit flag instead of guessing.

Automatic writes are conditional and idempotent. A deliberate human status change pins manual mode; legacy documents without lifecycle mode are treated conservatively as manual/protected until reviewed. The scheduled cron is a fallback and reconciliation mechanism; lifecycle-relevant application writes also trigger immediate evaluation. Operational recovery details are in `docs/operations.md`.

## Tactic features

Outdoor and Fitness Indoor tactics use row/day scopes with optional categories. HYROX uses event-day, shift and station structures, including cover, LS, break and switch data where applicable. Publication is scope-aware and controls what the public serializer may emit.

Tactic revision history is private and scoped. Snapshots represent before-states; comparison is derived from stable row/cell identity where possible. Retention is event-relative and activation-gated as documented in the operations runbook.

Tactic Intelligence in `src/lib/tactic-issues.ts` is deterministic and advisory. It reports unknown acronyms, unstaffed rows, valid timing overlaps, zero-length/invalid windows, verified lens mismatches, unmanned required HYROX stations and same-shift duplicates. Missing evidence remains unknown; checks never mutate assignments or block publication by themselves.

HYROX rotation generation in `src/lib/hyrox-rotation.ts` produces a deterministic review proposal. Exact coverage, eligibility, availability, qualifications, locks, simultaneous-primary incompatibility and jumper exclusions are constraints; preferences influence the proposal without overriding hard facts. Farmers Carry and LS Arch remain outside generated primary rotation. Preview does not write. Apply is a separate validated write that preserves non-generated structures and publication flags.

SG-19 workload intelligence uses one shared pure engine, `src/lib/hyrox-workload.ts`, for generator scoring, Rotation Review, HYROX Analysis and manual tactic validation. The private event field `hyroxWorkload` stores normalized timing, station-difficulty, progression-profile, day-override, multiplier and preliminary-break-allowance inputs. It is whitelisted and size/shape-validated in the event PATCH boundary, included in the rotation-preview fingerprint, and removed from public event serialization. Existing events without the field normalize to documented defaults in memory; no migration is required.

Default photographer-operational difficulty is SkiErg 2, Sled Push 5, Sled Pull 5, Burpees 3, Rowing 3, Sandbag Lunges 1, Wall Ball 4, Finish Line 2 and Hero Wall 1. Farmers Carry and LS Arch are unscored by default because they are outside primary photographer rotation; the TL may explicitly rate their manual work, but they remain excluded from generated primaries. Unknown station variants are explicit incomplete data rather than silently scored. Default multipliers are 1.00/1.25/1.50/1.75/2.00 for difficulties 1–5 and are editable bounded planning weights. Workload points are net minutes multiplied by the difficulty multiplier and accumulated in integer centiminutes; they are planning weights, not hours, attendance, physiological fatigue or validated measurements.

Working-time estimates use literal event-local `HH:MM` values and explicit cross-midnight interval handling. Exact TL station coverage overrides win. Otherwise the disclosed, unvalidated progression profile estimates each station window from first-wave time, last-wave time (or expected finish minus slowest race duration when absent), fastest/slowest race duration and expected finish. Shift windows and handover configuration support one-shift and two-shift plans; day overrides replace event timing only for that date. The free-text event schedule is not parsed as authoritative wave data because its entries are not machine-typed coverage facts. Missing or estimated inputs are surfaced as incomplete/provisional rather than converted into false precision.

Break-aware net working time is calculated from photographer-specific structured tactic intervals. Applicable station rows, break matrices and explicit owner/cover rows are clipped to the assignment window, overlapping break intervals are merged before deduction, cover intervals count as work for the covering photographer rather than rest, and overlapping work is counted once using deterministic cover-before-primary-before-LS ordering. Unscheduled cover or jumper duty is incomplete rather than zero. Rostered LS assignments count in net working time using the same station coverage estimate, but those LS intervals themselves remain unscored because SG-19 difficulty ratings describe photography rather than lighting-system operation; ordinary primary photography assignments held by the same person are scored normally, and non-roster LS names are ignored. If no real break rows exist, net hours are provisional; an explicitly labelled preliminary per-shift allowance may be used and is replaced by real deductions when present. When a multi-person station has unnamed break rows, deterministic crew-order attribution is used and visibly labelled as inferred. Switch groups have no time or duration fields in the current tactic model, so their possible additional station exposure is disclosed as provisional context rather than invented.

The generator still begins with the deterministic constraint solver. Initial flow costs use the shared resolver's assignment windows as marginal estimates; after a complete initial plan exists, exact shared workload analysis supplies event-wide context and a bounded deterministic local refinement phase tries valid moves/swaps across shifts and days. Refinement preserves hard constraints, locks, jumpers, availability, qualifications and coverage; is limited to 900 evaluations and 24 accepted changes; and accepts only strict combined multi-objective improvements that include separate minute/weighted fairness, repeat-quality, equipment and preservation penalties. Break effects seeded into mutable position estimates are exact for the initial owner and normally exact for single-owner stations, but inferred multi-owner attribution can make refinement ownership changes approximate; the final Review/Analysis table is always recalculated exactly from the resulting tactic. Event-wide context includes existing assignments outside selected scopes for evaluation, while unselected primary day/shift scopes remain unmodified. Because the jumper pool is a day-level input rather than shift-cell content, explicit TL jumper edits inside the event range may synchronize on Apply even for an otherwise unselected day; those edits are review-listed and never create primary assignments. The UI reports evaluations/accepted changes and honestly states that this is not a proof of global optimality. `scripts/hyrox-workload-benchmark.ts` reproduces the synthetic comparative fixtures used for SG-19 performance/fairness evidence.

Current synthetic benchmark evidence (median of three deterministic local generations; SG-10 legacy means the same solver with SG-19 objectives disabled): small 1-day net spread 543→382 minutes and weighted spread 16.9→8.1 points at 2.0→7.7 ms; medium 4-day 472→352 minutes and 17.8→7.8 points at 6.3→179.6 ms; large 6-day 445→339 minutes and 19.2→8.6 points at 12.0→243.5 ms. Coverage remained exact in all three fixtures; same-day and consecutive-day repeats stayed at zero, while the medium fixture's separated repeats improved from four to one. Hard-count spread fell from two to one in each fixture and equipment-fit distribution was unchanged. Nonzero incomplete counts in medium/large fixtures are deliberate unscheduled-jumper honesty cases. These fixtures measure solver cost only, not page-load latency.

The daily jumper pool is day-scoped TL planning data stored as `jumpers` on each HYROX day scope. The editor panel and the rotation generator share this single authoritative store: generator edits remain unapplied proposal state until Apply writes them atomically with the generated tactic, and the editor adopts the applied server scopes through the same scoped-merge path as any save echo. Jumpers stay normal roster members — manual cover and LS assignments are unaffected, existing primary assignments are never removed silently, and the public serializer strips the pool because it is not photographer-facing content.

## Course, positions and Send GPX

GPX/KMZ import and course geometry live in the outdoor Course & Positions workflow. Position analysis uses geographic distance and course geometry; straight-line offsets are never represented as road distance, travel time or continuous tracking.

Send GPX is a one-shot public submission workflow for outdoor events. After acronym identification, the server resolves the relevant event-zone day, derives the photographer's individual ordered assignment sequence from published tactic rows, filters by hand-camera/LS eligibility, and matches only assigned positions using planned coordinates, accuracy, straight-line distance and conservative ambiguity rules. Ambiguity requires explicit confirmation; insufficient evidence fails without a write. Historical labels and assignment day/submission timestamp metadata are preserved as separate facts.

## Camera check and email

The public camera-check flow stores photos first, then validates them with Gemini synchronously enough for immediate photographer feedback. Fully clean submissions can auto-accept, clear failures can auto-deny with on-screen correction instructions, and ambiguous cases remain pending for TL review. TLs can accept, deny or revoke. A denial email is sent only when denying a submission that had previously been accepted; email failure does not roll back the review mutation.

## Release tour

The What's New tour is a release-announcement surface, not a product workflow: content lives in the centralized typed configuration `src/lib/release.ts` (version, slides, composition frames, tutorial destination) and is rendered by the release-agnostic `src/components/WhatsNewTour.tsx` through a portal inside the authenticated shell. Acknowledgement is version-keyed per account in `User.releaseAcks` via PATCH `/api/me`; the authoritative read rides the existing `(app)` layout user fetch, so no additional client request or flash is possible. It never renders on public surfaces or before forced-password remediation.

## Files and public sharing

File uploads validate extension and content type together, verify binary magic bytes (PDF/JPEG/PNG/WEBP/GIF) or XML text sanity (GPX/XML) against the declared type, and store canonical safe MIME types — a renamed executable or script is rejected even with an innocent filename. Hidden files are server-filtered from public event data. The share slug is a capability: enable/rotate/revoke are owner-only actions. Published tactic scopes and visible files are the only tactic/file content eligible for the public photographer page.

## Observability

API routes use `withTelemetry()`; dynamic server-rendered event pages use `withPageTelemetry()` so their auth/data-loading phase is measured as a logical request. Request-scoped database operations are embedded as bounded waterfall spans in the parent telemetry sample rather than duplicated as independent rows. Standalone database rows remain only for uncorrelated cron/background work or rare waterfall overflow, so telemetry write volume stays close to one request sample per measured request while preserving visibility into unattributed database activity. Database probes, lifecycle runs, RUM and error groups are stored in bounded MongoDB telemetry collections. Telemetry is best-effort and must never break user-facing writes. System & Analytics aggregates pre-computed per-minute rollup documents (`telemetryminutes`: exact counters, sums/maxima and mergeable fixed-width latency histograms written incrementally at flush time and repaired by epoch-fenced cron reconciliation) rather than scanning raw telemetry, so dashboard cost is proportional to minutes × route cardinality instead of request volume. Raw rows are the unsampled durable source of truth inside their retention window — written before their derivative increments with majority write concern — and are retained for incident drilldown; exact aggregates always come from rollups, which reconciliation recomputes only inside the raw retention window so expired raw truth can never corrupt derivative history. Dashboard reads are served through a shared MongoDB-backed cache with a computing lease so multiple instances never duplicate aggregation work. Monitoring privacy rules, known blind spots, rate-limit boundaries and operator interpretation are documented in `docs/operations.md`.

## Design system and responsive constraints

Shared primitives live in `src/components/ui.tsx`, design tokens in `src/lib/design.ts` and global styles in `src/app/globals.css`. The protected photographer page and approved admin/Command Center layouts have strict regression constraints in `AGENTS.md` and `docs/UI-SPEC.md`. Mobile TLWorkspace adaptations must use breakpoint-specific classes without changing desktop behavior.

Authenticated application theming is account-scoped and shell-scoped. `(app)/layout.tsx` reads the optional `User.theme` field with the existing authoritative user fetch and passes it to `AppShell`; missing or malformed legacy values normalize to light. `AppShell` renders the authenticated tree as `.sg-app` with `data-theme="light" or "dark"` and provides the header toggle. Toggling is optimistic and presentational: the shell does not reload the page, remount the workspace intentionally, mutate event data or trigger event autosave. A small coalesced writer in `src/lib/theme-write.ts` debounces rapid changes, serializes `/api/me` PATCHes, persists only the newest target and reports a bounded failure state instead of retrying indefinitely. There is no separate preference collection and no operating-system following.

Theme values are centralized as `--sg-*` semantic CSS custom properties in `src/app/globals.css`. The light block preserves the approved interface; the dark block defines intentional operational surfaces, text, borders, semantic status colors, charts and map chrome. The long legacy Tailwind utility compatibility section exists only to adapt approved pre-theming components without copying components or rewriting every screen. New authenticated components should consume semantic tokens directly (or use existing primitives that do); do not add more one-off hardcoded colors. User-selected tactic highlight colors remain stored data and are never rewritten; dark mode applies only a restrained overlay/adaptation so those rows stay identifiable and readable.

Sticky workspace navigation docks beneath the header through a measured `--sg-header-height` custom property: `AppShell` publishes the real header height with a ResizeObserver (it varies by breakpoint and font metrics), and the workspace tab bar consumes it instead of a fixed pixel offset, so the two levels never overlap or separate at any zoom or viewport. The tab bar also negates the `<main>` content padding (`-mt-3 md:-mt-6`, mirroring its existing horizontal bleed) so header and workspace navigation form a contiguous two-level header at rest, not only once stuck. In dark mode the tab bar surface is opaque: the light theme's translucency is intentional over a white page, but in dark mode it let scrolling content (including light tactic highlight rows) bleed through and shift the perceived color with scroll position.

React portals are a theme boundary risk. Authenticated dialogs, menus, popovers and tours should use `appPortalTarget()` from `src/lib/portal.ts`, which targets `#sg-app-portal-root` inside `.sg-app`. Do not portal authenticated UI directly to `document.body` unless the component is proven not to need theme inheritance. Conversely, public photographer pages, authentication pages, PDFs and print output must never render inside `.sg-app` or consume application theme state. All dark compatibility selectors must remain prefixed by `.sg-app[data-theme="dark"]`; do not add global inversion, `prefers-color-scheme` behavior, or a theme control to photographer surfaces.
