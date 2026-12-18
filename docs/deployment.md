# Deployment

Production runs on Vercel with MongoDB Atlas and Cloudflare R2.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | yes | MongoDB Atlas connection string |
| `AUTH_SECRET` | yes | Auth.js secret — `npx auth secret` or `openssl rand -base64 32` |
| `AUTH_URL` | yes (prod) | canonical app URL, e.g. `https://sgtool.ktprod.com` |
| `CRON_SECRET` | yes (prod) | bearer token securing `/api/cron/lifecycle` — without it no automatic status transitions or health probes run |
| `R2_ACCOUNT_ID` `R2_ACCESS_KEY_ID` `R2_SECRET_ACCESS_KEY` `R2_BUCKET_NAME` `R2_PUBLIC_BASE_URL` | yes (prod) | Cloudflare R2 file storage. Unset locally → `public/uploads` fallback (dev only) |
| `GEMINI_API_KEY` | optional | camera-check AI validation; without it camera check returns a clear unavailable error |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | optional | welcome emails for new accounts — an app password, not the Gmail password. Account creation succeeds without them |
| `CAMERA_CHECK_TEST_ENABLED` | no | set to `1` to enable the camera-check test harness in production — burns real AI quota, see `src/lib/dev-tools.ts` |

Telemetry tuning vars are documented in `docs/monitoring.md`.

## Cron

`vercel.json` registers a per-minute cron hitting `GET /api/cron/lifecycle`.
Minute granularity requires Vercel Pro. On Hobby, point an external scheduler
(cron-job.org, GitHub Actions) at the endpoint every minute with header
`Authorization: Bearer <CRON_SECRET>` — the engine is correct-by-catch-up, so
missed runs reconcile rather than replay history. Details in
`docs/lifecycle.md`.

## First deploy

1. Create the Atlas cluster, database user, and network allowlist; copy the
   connection string.
2. Import the repository in Vercel, set the environment variables above, deploy.
3. Create the first admin account, with `MONGODB_URI` in `.env.local` pointing
   at the production database:
   ```bash
   node scripts/seed-admin.mjs <password>
   ```
4. Team Leader accounts are created by the admin in the UI — no public
   registration in production.
5. Run the lifecycle migration for pre-existing events:
   ```bash
   npx tsx scripts/lifecycle-migration.ts           # dry-run report first
   npx tsx scripts/lifecycle-migration.ts --apply
   ```
6. Verify one cron execution in System & Analytics → Technical health →
   Lifecycle engine.

## Operational notes

- A complete hosting outage is invisible to in-app probes — point an external
  monitor at `/api/health/db` for independent uptime detection.
- Do not seed demo data (`npm run seed`) into production; it creates demo
  accounts with published passwords.
- One-shot storage migration (Vercel Blob → R2): `scripts/migrate-blob-to-r2.mjs`.
