# Sportograf TL Tool

Internal web app for Sportograf Team Leaders — one place to prepare events and
share them with photographers: team roster, tactics, course positions, files,
checklists, camera checks, and a public photographer page per event.

## Getting started

```bash
npm install
cp .env.example .env.local   # set MONGODB_URI and AUTH_SECRET (npx auth secret)
npm run seed                 # demo users, event, course, templates
npm run dev
```

Demo logins after seeding: `akt@sportograf.com` / `demo1234`,
`gip@sportograf.com` / `demo1234`. Photographer demo page:
`http://localhost:3000/e/sh4ng2026`.

Useful commands: `npm test` (vitest), `npm run lint`, `npm run build`.

## What's inside

**Team Leader side** (authenticated):

- Dashboard and event list with lifecycle statuses
  (planning → ready → live → completed → archived, evaluated automatically —
  see `docs/lifecycle.md`).
- Event workspace: Briefing, Information (venue/hotels/rooms), Team (roster,
  CSV import), Tactic (outdoor spot tables, HYROX shift/station planning,
  Fitness Indoor), Course & Positions (GPX/KMZ upload, map, position editor,
  photographer GPS check-in log), Files, Checklist, Camera check, Settings.
- Bookshelf — reusable briefing/checklist/break templates.
- Global search across events, positions, templates, files.
- `/tutorial` — visual user guide inside the app.
- Admin: account management, Command Center, System & Analytics
  (see `docs/monitoring.md`).

**Photographer side** (no login): public event page `/e/[slug]` — briefing,
tactic, positions, files, hotel/room assignments, camera check upload, and
one-tap GPS check-in (Send GPX) on race day.

## Tech stack

Next.js (App Router, TypeScript), Tailwind CSS v4, MongoDB via Mongoose,
Auth.js credentials provider with JWT sessions, Cloudflare R2 for file
storage (local `public/uploads` fallback in dev), Leaflet for course maps,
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
docs/                architecture, deployment, lifecycle, monitoring
```

## Documentation

- `docs/architecture.md` — system design, data model, key algorithms
- `docs/deployment.md` — production deployment and environment variables
- `docs/lifecycle.md` — automatic event lifecycle engine
- `docs/monitoring.md` — observability, telemetry, incident detection
