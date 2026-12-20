<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Project conventions

### Fixed dates — never shift by viewer timezone

Event dates and times belong to the **event**, not the person viewing the page. Every viewer anywhere in the world must see identical calendar dates/times.

- **Dates** are stored and handled as `YYYY-MM-DD` strings. When parsing for display or date math, append `T00:00:00` (local midnight) or `T12:00:00` (safe noon) and read local date parts (`getFullYear`/`getMonth`/`getDate`).
- **NEVER** use `toISOString()`, `Date.UTC`, or bare `new Date("YYYY-MM-DD")` (UTC parse) on event dates — they shift the day for viewers on one side of UTC.
- Use `dateRangeYmd(start, end, max)` from `src/lib/utils.ts` for event day lists — do not reimplement date loops.
- Use `fmtDate` for rendering `YYYY-MM-DD` or instant timestamps.
- **Times** (`HH:MM`, schedule times, callTime) are literal strings — render as-is, never pass through `new Date()`.
- The only intentional timezone conversion is rendering *real instants* (createdAt/updatedAt) in local time, and the "camera check" clock which explicitly formats in the **event's** timezone (`tz-lookup` on event coords).
- Server components render at server TZ — the same rules apply; noon-parse keeps hydration output identical.

## Mobile-responsiveness rule

Mobile UI changes must not alter desktop behavior — add mobile handling via
`sm:`/`md:`/`-only` breakpoint classes (e.g. `hidden md:block` vs `md:hidden`
pairs, `flex-col md:flex-row`), never by modifying existing desktop classes or
shared component defaults that desktop relies on.

## Public photographer page

The mobile UI of `/e/[slug]` (`src/components/PublicEvent.tsx`, including the
embedded `HyroxPublicView` in `HyroxTactic.tsx`) is final — do not change its
markup or layout. Mobile/responsive work targets the team-leader editor
(`(app)` routes) only.


## Product boundaries

SGTool is an independent event-planning and race-day tool for Team Leaders (TLs). It is not an official Sportograf product. Work on the authenticated TL workspace and admin/system tooling. Do not introduce photographer accounts, profiles, rankings, payroll, invoicing, photo delivery, continuous GPS tracking, chat, or a new photographer portal.

The entire existing photographer experience is protected, desktop as well as mobile: `/e/[slug]`, `PublicEvent.tsx`, `HyroxPublicView`, Camera Check, Send GPX, links, PDF downloads, day selection, layout, copy and interactions. Preserve public DTOs, authorization and publication behavior. Changes to a shared component must not alter this surface. A necessary security fix that affects it requires an explicit review of the impact before proceeding.

The approved Command Center layout and System & Analytics navigation are also protected. Do not redesign them while adding TL features.

## Working agreement

- Read `TODO.md` and `docs/UI-SPEC.md` before work. Identify the actual current branch, HEAD, dirty files and relevant nested agent instructions. The repository wins over historical documentation for facts; these rules define the intended product.
- One task ID per session. Start with SG-00; later tasks require satisfied dependencies and an explicit assignment. Do not silently expand scope, replace existing workflows, or rewrite unrelated modules.
- Reuse existing components, design tokens, authorization, helpers, event IDs and data sources. Inspect current running UI and source before changing it. Avoid a parallel data model for existing facts.
- Preserve civil event dates and literal schedule times as stated above. Lifecycle calculations alone use explicit event-zone-to-UTC conversion through existing helpers. Use trusted server time for authoritative transitions; never the device clock. Preserve manual override, legacy manual documents and archived events.
- Keep TL-only data server-filtered from all public endpoints, including PDFs, examples, and telemetry. Check admin, owner, co-leader and unrelated-user access in every new API. Validate writes, scope database queries, bound storage, pagination and inputs; never log secrets or raw sensitive payloads.
- Preserve the existing serialized autosave/live polling contract. Multi-editor writes must not lose changes. For bulk, restore, duplicate or generated changes, use server-side version checks, atomic writes or a demonstrably recoverable transaction protocol; return a clear conflict rather than silently overwriting.
- Backward-compatible changes only unless a migration and rollback have been approved. Do not change existing production data, credentials, external services, paid plans, deployment settings or cron schedules without authorization. Use isolated fixtures/staging for destructive tests.
- Keep changes small. Do not add dependencies without explaining the need. No fabricated metrics, demo data in production UI, or false success states. Do not suppress checks just to make them pass.
- Use readable, straightforward naming and useful comments about non-obvious behavior. Keep documentation current and concise; no AI-session notes, invented claims, excessive commentary or secret values.

## Completion

Run applicable type checking, lint, tests and a production build; for visible changes run browser checks at the viewports in the UI spec, including public regression when the change can reach the public surface. Record actual results and untested items. If an environment or test credential is missing, mark the affected task blocked or ready for review with the limitation instead of claiming completion.

Update only the assigned row in TODO (plus new dependencies if explicitly agreed). Provide a concise diff summary, verification evidence, migration/rollback notes if relevant, and next task ID. Stop for review. Do not push, merge, deploy, or act on production until explicitly authorized. Keep existing user changes intact.
