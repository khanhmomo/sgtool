# Sportograf TL Tool

Current release: **v2.2027.01** — see `docs/release-notes-v2.2027.01.md`.

Independent web app for Sportograf Team Leaders — one place to prepare outdoor,
HYROX and indoor fitness events, coordinate race-day operations and share the
approved photographer briefing page. SGTool is not an official Sportograf
product, photographer portal, payroll system or post-event reporting system.

## Getting started

```bash
npm install
cp .env.example .env.local   # set MONGODB_URI and AUTH_SECRET (npx auth secret)
npm run seed                 # demo users, event, course, templates
npm run dev
```

The seed script prints local-only demo credentials and the photographer demo path when it completes. These accounts are development fixtures, not real accounts.

Useful commands: `npm test` (Vitest), `npm run lint`, `npm run build`.

## Main capabilities

**Team Leader workspace** (authenticated):

- Dashboard, event list and global search; events can be duplicated selectively
  without copying publication state, live activity, camera checks, GPX logs,
  notes or revision history.
- Event lifecycle automation (planning → ready → live → completed) with manual
  override protection and an Event Readiness panel linking directly to missing
  blocking or advisory requirements.
- Workspace tabs for Briefing, Information, Team and equipment, Tactic,
  Operations (outdoor only), Course & Positions, Files, Checklist, Camera
  check, HYROX Analysis and Settings.
- Outdoor row/day tactics and HYROX shift/station tactics, including multi-day
  workflows, Fitness Indoor row tactics, publication per operational day,
  templated skeletons, copying and PDF export.
- Private scoped tactic revision history, field-level comparison, guarded
  restore and concurrent-edit conflict recovery.
- Tactic Intelligence checks with direct navigation to affected rows.
- HYROX rotation generation as a deterministic reviewable proposal with exact
  coverage constraints, availability/eligibility controls, locks, jumper-pool
  exclusions, workload preview and explicit apply.
- Outdoor Operations: selected-day schedule, assignment status, one-shot GPX
  evidence, camera-check and operational issue triage, TL confirmations and
  private timestamped notes.
- Course & Positions for outdoor events: GPX/KMZ import, map layers, position
  editing, day/submission filters, one-shot hand-camera and LS evidence, audit
  history, TXT/CSV position-list export and authorized GPX/KML map export.
- File management with photographer visibility controls, previews and PDF
  exports; checklist grouping and inline editing.
- Camera-check review with automatic validation, manual exception handling and
  denial/resubmission workflow.
- Bookshelf templates, co-leaders and owner-controlled photographer share-link
  enable/rotate/revoke.
- `/tutorial` — workflow reference guide inside the app.
- Admin: account management, Command Center, System & Analytics.

**Photographer page** (no login): public `/e/[slug]` event briefing with the
published tactic days, positions/course information, team/hotel details and
visible files supported by that event. It also includes camera check and the
outdoor Send GPX one-shot location-report workflow. Send GPX is not continuous
tracking: a submission is a single location fix matched server-side against
the photographer's published assignment sequence. Private logs, operational
notes, revision history and TL-only data are not exposed publicly.

## Tech stack

Next.js (App Router, TypeScript), Tailwind CSS v4, MongoDB via Mongoose,
Auth.js credentials provider with JWT sessions, Cloudflare R2 for file storage
(local `public/uploads` fallback in development), Leaflet for course maps and
Gemini for camera-check validation.

## Project structure

```
src/
  app/(app)/         authenticated shell (dashboard, events, bookshelf, …)
  app/(auth)/        login / register
  app/e/[slug]/      public photographer page
  app/api/           REST routes
  components/        shared UI + workspace tabs
  lib/               models, lifecycle, geo/gpx, telemetry, storage, …
scripts/             seed, migrations, operational tooling
docs/                architecture, operational runbook and UI specification
```

## Documentation

- `TODO.md` — roadmap state and verification evidence
- `docs/architecture.md` — current technical architecture and data/write-safety model
- `docs/operations.md` — production configuration, monitoring boundaries,
  incident recovery, backup/restore and operator verification
- `docs/UI-SPEC.md` — interface and responsive-design constraints
