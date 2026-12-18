# Automatic Event Lifecycle Engine

Centralized, backend-driven event status management: `planning → ready → live → completed`.

## Lifecycle rules

| Rule | Behavior |
|---|---|
| Protected statuses | `archived` is never auto-transitioned |
| Invalid schedule | no valid start date → status preserved, `lifecycleFlag: "no-schedule"` |
| End boundary reached | → `completed` (00:00 local after the final day) |
| Start reached, not ended | → `live` — regardless of readiness (warnings persist) |
| Not started + all blocking requirements met | → `ready` |
| Otherwise | → `planning` |

Multi-boundary catch-up: a missed execution doesn't replay intermediate states — the next run applies the correct CURRENT status directly.

## Readiness requirements (single source: `src/lib/lifecycle.ts`)

**Blocking** (gate the `ready` state): team leader assigned · photographer roster non-empty · all tactic positions staffed · tactic published (per-day for HYROX).
**Advisory** (surfaced, never blocking): course file + GPX positions — outdoor events only; never applicable to HYROX/indoor.

The same `readinessChecklist()` feeds the engine, the Command Center cards, and the migration report — there is no second calculation.

## Timezone doctrine

- Boundaries are civil midnights in the **event's** timezone (`tz-lookup` on event coordinates; cascade: positions → course → venue → Google-Maps-link coordinates).
- Events **without coordinates are never guessed**: transitions only occur when the schedule phase is provable in EVERY timezone (UTC−12…+14). Inside the ±14h uncertainty window of a boundary the status is preserved and `lifecycleFlag: "timezone-uncertain"` is set — surfaced in Action Required and the event settings.

## Manual override

- Any deliberate human status change pins the event into `manual` mode (actor, timestamp, optional reason recorded).
- The engine keeps evaluating and reporting conflicts, but never writes over a manual status.
- **Resume automatic** in event settings re-evaluates immediately and corrects the status.
- New events are born `auto`. Legacy pre-migration documents (no `statusMode`) are treated as manual until the migration runs.

## Scheduling mechanism

`vercel.json` registers a per-minute Vercel Cron hitting `GET /api/cron/lifecycle`, secured by the `CRON_SECRET` bearer token (Vercel sends it automatically when the env var is set).

**Hosting limitation**: Vercel Hobby plan crons run at most once per day — minute granularity requires Pro. Free alternatives that work on Hobby: an external scheduler (cron-job.org, GitHub Actions cron) hitting the same endpoint every minute with the bearer header. Regardless of interval, the engine is correct-by-catch-up: missed runs reconcile to the right current status, never replay history.

Immediate reevaluation also fires inline after any lifecycle-relevant PATCH (dates, positions, roster, tactic, publication, team leaders) and at event creation — the cron is the fallback, not the primary latency path.

## Database additions

Event fields: `statusMode` (`auto`/`manual`), `statusOverrideBy/ByAcronym/At/Reason`, `lifecycleFlag`, `lifecycleEvaluatedAt`.
Index: `{ statusMode: 1, status: 1, date: 1 }` — candidate selection never scans archived or long-completed events.
New collection: `lifecycleruns` — per-run telemetry (source, duration, evaluated/transitioned/failed/flagged, error) read by System & Analytics.

## Migration

```
npx tsx scripts/lifecycle-migration.ts           # dry-run report — read this first
npx tsx scripts/lifecycle-migration.ts --apply   # perform the migration
```

Never touches `archived`; never touches events the engine can't safely evaluate; writes are conditional on no concurrent modification; transitions are audit-logged as `auto (migration)`.

## Concurrency & idempotency

Every automatic transition is an atomic conditional update filtered on the observed status AND `statusMode: "auto"` — a simultaneous manual override makes the write match nothing. Duplicate or overlapping cron executions are no-ops. No audit rows are written when nothing changes.

## Tests

`npm test` — 27 unit tests covering boundaries, DST, international timezones, multi-day overnight spans, month crossings, readiness regression, HYROX phantom days, timezone uncertainty, and override semantics. Engine behavior additionally verified end-to-end against the production database (transitions, idempotency, manual-override respect, catch-up).

## Deployment checklist

1. Set `CRON_SECRET` in Vercel environment variables (locally already in `.env.local`).
2. Deploy — `vercel.json` registers the cron automatically.
3. Hobby plan: point an external per-minute scheduler at the endpoint instead.
4. Run the migration dry-run, review, then `--apply`.
5. Verify one cron execution in System & Analytics → Technical health → Lifecycle engine.
