# Architecture

## Overview

Single Next.js (App Router) application. Server components render the shells;
interactive surfaces are client components talking to REST routes under
`src/app/api`. MongoDB (Mongoose) is the only database — including telemetry,
audit logs, and error groups. File binaries live in Cloudflare R2
(`src/lib/storage.ts`); metadata in the `filedocs` collection. Local dev falls
back to `public/uploads` when R2 env vars are unset.

```
Browser ──► server components / API routes ──► MongoDB
                                   └────────► R2 (files, camera-check photos)
API routes are wrapped in withTelemetry() — see docs/monitoring.md.
```

## Authentication & authorization

Auth.js credentials provider, JWT sessions (`src/auth.ts`,
`src/auth.config.ts`). `src/proxy.ts` protects `(app)` routes; `/e/[slug]` and
`/api/public/*` are intentionally public. Event access is owner-or-co-leader:
`ownerId` plus the `teamLeaders` array, enforced per query in every event API
route. Admin routes check `role: "admin"`. JWT revocation is backed by
`src/lib/auth-cache.ts` (short-cached user lookups — password changes and
disabling take effect within seconds without a database hit per request).

## Data model (`src/lib/models.ts`)

- **users** — team leaders; acronym is the operational identity used in
  tactics, camera checks, and GPS check-ins.
- **events** — one document per event with embedded sub-content (roster,
  positions, tactic days, HYROX days, checklist, course legs, location logs).
  Embedded arrays use client-generated ids so PATCH routes can replace whole
  arrays without `_id` bookkeeping. Type (`outdoor | hyrox | fitness-indoor`)
  decides which tactic structure the editor uses; switching type keeps data
  but changes interpretation.
- **templates** — bookshelf items (briefing, checklist, HYROX breaks).
- **filedocs** — file metadata; binaries in R2.
- **camerachecksubmissions** — photographer clock-sync submissions.
- Telemetry/audit collections: pageviews, activitylogs, apperrors,
  lifecycleruns + telemetry* — all TTL-bounded (see docs/monitoring.md).

## Event workspace editing model

`PATCH /api/events/[id]` is whitelist-based: only mutable top-level fields are
updatable. Clients autosave about a second after the last keystroke
(`src/components/workspace/autosave.ts`). Concurrent co-leader editing
merges at the granularity of the sent fields — last write wins per field; the
workspace re-fetches on a poll interval and focuses conflict surface on the
same field rather than whole documents. Lifecycle-relevant PATCHes trigger an
immediate lifecycle reevaluation inline.

## Course & position analysis

GPX upload parses tracks into course legs (`src/lib/gpx.ts`); KMZ import
extracts pinned spots. `analyzePosition()` (`src/lib/geo.ts`) matches a
photographer position against every track point within a distance threshold
and returns all candidates — on loop courses one physical spot corresponds to
multiple race distances, and the UI surfaces each match. The same analysis
classifies incoming photographer GPS check-ins (Send GPX) as on/off course.
Times and dates are fixed to the event, never the viewer — see the date
handling rules in `AGENTS.md`.

## Camera check

Photographers photograph a live clock screen (event timezone, rotating
five-character challenge code) with the camera being checked, plus the
camera's playback and settings screens. Submissions go through Gemini
validation (`src/lib/camera-check-ai.ts`): passing checks auto-accept, clear
failures auto-deny with reasons, ambiguous results queue for team-leader
review. The challenge code makes screenshots-of-screenshots impractical.
Test harnesses (`/camera-check-test`) are gated behind
`src/lib/dev-tools.ts` because they burn real AI quota.

## Event lifecycle

Automatic status engine (`planning → ready → live → completed`) driven by a
per-minute cron and inline reevaluation. Full rules, timezone doctrine,
manual-override semantics, and migration path: `docs/lifecycle.md`.

## Design system

Tokens in `src/lib/design.ts` (sports, statuses, file categories) and
`globals.css`; shared primitives in `src/components/ui.tsx` — including
`AnchoredPopover`, the portal-based popover used wherever a dropdown could be
clipped by scroll containers.
