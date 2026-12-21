import mongoose, { Schema } from "mongoose";
import { instrumentSchema } from "./db-instrument";

// ── User (Team Leader) ─────────────────────────────────────────────────────
const UserSchema = new Schema(
  {
    name: { type: String, required: true },
    acronym: { type: String, required: true, unique: true, uppercase: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    image: { type: String, default: "" },
    role: { type: String, enum: ["admin", "team_leader"], default: "team_leader" },
    mustChangePassword: { type: Boolean, default: false },
    // incremented on every password change/reset — JWTs issued at a lower
    // version are invalid even when still cryptographically unexpired (IA-02)
    passwordVersion: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    // release versions whose What's New tour this account has acknowledged —
    // keyed per version, so acknowledging one release never implies the next
    releaseAcks: { type: [String], default: [] },
    // Authenticated application theme. Absent on legacy accounts means light;
    // the server-side account record is authoritative across browsers/devices.
    theme: { type: String, enum: ["light", "dark"], default: undefined },
  },
  { timestamps: true }
);
instrumentSchema(UserSchema);

// ── Event ──────────────────────────────────────────────────────────────────
// Embedded sub-content is stored as Mixed objects (ids generated client-side)
// so PATCH routes can replace whole arrays without _id bookkeeping.
const EventSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    ownerAcronym: { type: String, default: "" },
    // Additional team leaders with the same access as the creator
    teamLeaders: { type: [Schema.Types.ObjectId], ref: "User", default: [], index: true },
    name: { type: String, required: true },
    type: { type: String, default: "Triathlon" },
    date: { type: String, default: "" }, // YYYY-MM-DD
    endDate: { type: String, default: "" },
    location: { type: String, default: "" },
    country: { type: String, default: "" },
    organizer: { type: String, default: "" },
    website: { type: String, default: "" },
    status: {
      type: String,
      enum: ["planning", "ready", "live", "completed", "archived"],
      default: "planning",
      index: true,
    },
    // ── lifecycle management ──
    // auto   — the lifecycle engine owns `status` (default for new events)
    // manual — a human pinned the status; the engine computes but never writes.
    // ABSENT on legacy pre-migration documents = treated as manual, so
    // existing events are never silently flipped before the migration review.
    statusMode: { type: String, enum: ["auto", "manual"], default: "auto" },
    statusOverrideBy: { type: String, default: "" },
    statusOverrideByAcronym: { type: String, default: "" },
    statusOverrideAt: { type: Date, default: null },
    statusOverrideReason: { type: String, default: "" },
    // why the engine cannot safely evaluate this event ("" = no problem):
    //   no-schedule | timezone-uncertain
    lifecycleFlag: { type: String, default: "" },
    lifecycleEvaluatedAt: { type: Date, default: null },
    shareSlug: { type: String, unique: true, sparse: true },
    // SG-09 duplication provenance/idempotency. The unique sparse mutation id
    // makes retries and double-clicks safe: a second insert with the same id
    // loses the race and the API returns the originally created event instead.
    duplicatedFrom: { type: Schema.Types.ObjectId, ref: "Event", default: null },
    duplicateMutationId: { type: String, unique: true, sparse: true },
    venue: { type: Schema.Types.Mixed, default: {} },
    hotel: { type: Schema.Types.Mixed, default: {} }, // legacy single hotel — migrated to hotels[]
    hotels: { type: [Schema.Types.Mixed], default: [] },
    bestof: { type: Schema.Types.Mixed, default: null },
    briefing: { type: String, default: "" },
    transport: { type: [Schema.Types.Mixed], default: [] },
    schedule: { type: [Schema.Types.Mixed], default: [] },
    contacts: { type: [Schema.Types.Mixed], default: [] },
    photographers: { type: [Schema.Types.Mixed], default: [] },
    positions: { type: [Schema.Types.Mixed], default: [] },
    // One-shot location fixes sent by photographers from the public page
    locationLogs: { type: [Schema.Types.Mixed], default: [] },
    preSpots: { type: [Schema.Types.Mixed], default: [] },
    tactic: { type: [Schema.Types.Mixed], default: [] },
    tacticPublished: { type: Boolean, default: false },
    tacticDays: { type: [Schema.Types.Mixed], default: [] },
    tacticManaged: { type: Boolean, default: false },
    // Legacy flat-tactic concurrency metadata. Multi-day scopes carry their
    // own bounded metadata inside the day object; public serializers strip it.
    tacticVersion: { type: Number, default: 0 },
    tacticWriter: { type: String, default: "" },
    tacticMutationId: { type: String, default: "" },
    // Batch-level acknowledgement for idempotent protected tactic writes.
    // Bounded ring of recent mutation ids — enough for retries without
    // introducing an unbounded array in the event document.
    lastTacticMutationId: { type: String, default: "" },
    tacticMutationAcks: { type: [String], default: [] },
    // Fencing counter for protected tactic read/merge/write batches. It is not
    // exposed in DTOs; the writer compares it in the atomic commit filter so a
    // stalled lock holder cannot overwrite a writer that legitimately took over.
    tacticWriteFence: { type: Number, default: 0 },
    // Private event-relative revision-retention maintenance metadata. These are
    // scheduler hints/audit facts only — deletion decisions are always recomputed
    // from the live date/endDate and event timezone before cleanup.
    tacticHistoryRetentionCheckedAt: { type: Date, default: null },
    tacticHistoryRetentionExpiresAt: { type: Date, default: null },
    tacticHistoryPurgedAt: { type: Date, default: null },
    hyrox: { type: Schema.Types.Mixed, default: null },
    hyroxWorkload: { type: Schema.Types.Mixed, default: null },
    course: { type: Schema.Types.Mixed, default: null },
    documents: { type: [Schema.Types.Mixed], default: [] },
    checklist: { type: [Schema.Types.Mixed], default: [] },
    cameraCheck: { type: Schema.Types.Mixed, default: {} },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);
instrumentSchema(EventSchema);

EventSchema.index({ name: "text", location: "text", type: "text", ownerAcronym: "text" });
EventSchema.index({ date: -1 });
// lifecycle reconciliation candidate selection: auto-managed, non-terminal,
// ordered by date — scans only events that can still transition
EventSchema.index({ statusMode: 1, status: 1, date: 1 });

// ── Bookshelf Template ─────────────────────────────────────────────────────
const TemplateSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, required: true },
    category: {
      type: String,
      enum: ["briefing", "tactic", "guide", "checklist", "note", "strategy", "hyrox_breaks", "other"],
      default: "other",
      index: true,
    },
    tags: { type: [String], default: [] },
    body: { type: String, default: "" },
    archived: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);
instrumentSchema(TemplateSchema);
TemplateSchema.index({ title: "text", body: "text", tags: "text" });

// ── File metadata (binary lives in Cloudflare R2 / local dev uploads) ────────────
const FileSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", index: true },
    templateId: { type: Schema.Types.ObjectId, ref: "Template", index: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    url: { type: String, required: true },
    filename: { type: String, required: true },
    mime: { type: String, default: "" },
    size: { type: Number, default: 0 },
    category: {
      type: String,
      enum: ["map", "briefing", "venue", "hotel", "scouting", "other"],
      default: "other",
    },
    description: { type: String, default: "" },
    hidden: { type: Boolean, default: false },
    uploadedBy: { type: String, default: "" },
  },
  { timestamps: true }
);
instrumentSchema(FileSchema);
FileSchema.index({ filename: "text", description: "text" });

const PreferenceSchema = new Schema(
  {
    // One document per event type — the curated "what good photos look like"
    // reference shown publicly at /example.
    type: { type: String, required: true, unique: true },
    description: { type: String, default: "" },
    // links[i]: { url, link, images[] } — images resolved at save time via fetchBestof
    links: { type: [Schema.Types.Mixed], default: [] },
  },
  { timestamps: true }
);
instrumentSchema(PreferenceSchema);



// ── PageView — first-party traffic analytics for public event pages ────────
// One document per public-page visit: enough for per-event traffic, country
// breakdown and time-series charts without storing anything personally
// identifying (no IPs, no fingerprints).
const PageViewSchema = new Schema(
  {
    event: { type: Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    slug: { type: String, required: true },
    // photographer = public /e/[slug] page · team_leader = workspace page.
    // Rows written before this field existed are all photographer traffic —
    // only the public page was ever tracked, so the backfill is reliable.
    category: { type: String, enum: ["photographer", "team_leader"], default: "photographer", index: true },
    // Daily-rotating anonymous visitor hash: sha256(ip + ua + UTC date).
    // Enables daily unique-visitor counts without storing IPs or fingerprints;
    // the same person is a different visitorId on different days by design.
    visitorId: { type: String, default: "" },
    // Authenticated user id — only ever set for team_leader category views.
    userId: { type: String, default: "" },
    country: { type: String, default: "" }, // ISO 3166-1 alpha-2 from the edge, "" = unknown
    referrer: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
instrumentSchema(PageViewSchema);
PageViewSchema.index({ event: 1, createdAt: -1 });
PageViewSchema.index({ createdAt: -1 });
// traffic analytics beyond 90 days is display-irrelevant and unbounded otherwise
PageViewSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });


// ── ActivityLog — lightweight operational audit trail ──────────────────────
// Written at meaningful mutation chokepoints (event creation, status changes,
// ownership transfer, photographer check-ins, GPX sends). NOT a per-keystroke
// edit history — autosave PATCHes are far too noisy for that.
const ActivityLogSchema = new Schema(
  {
    actor: { type: String, default: "" }, // user id, or "public" for photographer actions
    actorAcronym: { type: String, default: "" },
    event: { type: Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    eventName: { type: String, default: "" }, // denormalized — feeds render without joins
    action: { type: String, required: true, index: true }, // created | status_changed | ownership_transferred | gpx_submitted | camera_checkin | deleted
    detail: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
instrumentSchema(ActivityLogSchema);
ActivityLogSchema.index({ createdAt: -1 });
ActivityLogSchema.index({ event: 1, createdAt: -1 });
// audit retention: one year of history, then rolling expiry — bounded growth
ActivityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86400 });

// ── AppError — lightweight server-side error capture ───────────────────────
// Written fire-and-forget from API route catch-blocks. Not a replacement for
// a real APM — it exists so the command center can show actual failures
// instead of a fabricated "all systems operational".
const AppErrorSchema = new Schema(
  {
    route: { type: String, required: true, index: true }, // e.g. "PATCH /api/events/[id]"
    message: { type: String, default: "" },
    signature: { type: String, required: true, index: true }, // route + normalized message — for grouping repeats
    status: { type: Number, default: 500 },
    eventId: { type: String, default: "", index: true },
    eventName: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
instrumentSchema(AppErrorSchema);
AppErrorSchema.index({ createdAt: -1 });
AppErrorSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });


// ── Tactic revision checkpoints ────────────────────────────────────────────
// Scoped restore points for tactic data only. Snapshots represent the scope
// BEFORE the mutation and are compressed; routine edits are coalesced by the
// writer helper rather than creating one document per autosave.
const TacticRevisionSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    scopeType: { type: String, enum: ["legacy", "tactic-day", "hyrox-day"], required: true },
    scopeKey: { type: String, required: true },
    scopeLabel: { type: String, default: "" },
    schemaVersion: { type: Number, default: 1 },
    reason: {
      type: String,
      enum: ["edit", "structure", "bulk", "destructive", "publish", "unpublish", "restore", "generate"],
      required: true,
    },
    actorId: { type: String, default: "" },
    actorAcronym: { type: String, default: "" },
    mutationId: { type: String, required: true },
    baseVersion: { type: Number, default: 0 },
    resultVersion: { type: Number, default: 0 },
    snapshot: { type: Schema.Types.Mixed, required: true },
    snapshotBytes: { type: Number, default: 0 },
    storedBytes: { type: Number, default: 0 },
    // Bounded structural summary (counts + a few labels), generated from
    // before/after at write time. Never required for old SG-02 revisions.
    changeSummary: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ["pending", "committed"], default: "pending", index: true },
  },
  { timestamps: { createdAt: true, updatedAt: true } }
);
instrumentSchema(TacticRevisionSchema);
TacticRevisionSchema.index({ eventId: 1, scopeType: 1, scopeKey: 1, createdAt: -1 });
TacticRevisionSchema.index({ eventId: 1, createdAt: -1 });
TacticRevisionSchema.index({ eventId: 1, mutationId: 1, scopeType: 1, scopeKey: 1 }, { unique: true });
// Bounded history is event-relative and enforced by the scheduled application
// retention cleaner. There is deliberately no createdAt TTL here: the old
// fixed 180-day policy could delete history too early for long-running event
// preparation or retain it long after the event-relative deadline. Existing
// deployments must remove the obsolete createdAt TTL index only through the
// documented preservation-first operator transition, never automatically.

// ── Tactic write lock ──────────────────────────────────────────────────────
// One short-lived document per event serializes protected tactic writes across
// serverless instances. The lock expires even if the writer crashes; expired
// locks are re-acquired directly without waiting for the TTL sweeper.
const TacticWriteLockSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", required: true, unique: true },
    token: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false }
);
instrumentSchema(TacticWriteLockSchema);
TacticWriteLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ── Camera-check submission lock ───────────────────────────────────────────
// One short-lived document per (event, photographer-acronym) serializes public
// camera-check submissions. Without it, two concurrent requests both pass the
// recent-submission cooldown check before either persists, double-spending
// storage and AI analysis (IA-08). The lock expires even when the holder
// crashes mid-analysis; expired locks are re-acquired directly.
const CameraCheckLockSchema = new Schema(
  {
    source: { type: String, required: true },
    acronym: { type: String, required: true },
    token: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false }
);
instrumentSchema(CameraCheckLockSchema);
CameraCheckLockSchema.index({ source: 1, acronym: 1 }, { unique: true });
CameraCheckLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ── Operational notes ─────────────────────────────────────────────────────
// Private, append-oriented race-day facts recorded deliberately by authorized
// TLs. They are event/day scoped and independent from system observations; a
// confirmation never mutates the underlying plan or a one-shot GPX report.
const OperationalNoteSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    day: { type: String, required: true },
    kind: { type: String, enum: ["note", "issue", "confirmation"], required: true },
    text: { type: String, required: true, maxlength: 500 },
    targetType: { type: String, enum: ["none", "day", "schedule", "position", "station", "shift"], default: "none" },
    targetId: { type: String, default: "" },
    targetLabel: { type: String, default: "" },
    // Client-generated idempotency key for exact network/double-submit retries.
    // Sparse because notes written before this hardening have no key.
    mutationId: { type: String },
    authorId: { type: String, required: true },
    authorAcronym: { type: String, default: "" },
    status: { type: String, enum: ["open", "resolved", "closed"], default: "open", index: true },
    resolvedBy: { type: String, default: "" },
    resolvedByAcronym: { type: String, default: "" },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
instrumentSchema(OperationalNoteSchema);
OperationalNoteSchema.index({ eventId: 1, day: 1, createdAt: -1 });
OperationalNoteSchema.index({ eventId: 1, day: 1, kind: 1, status: 1 });
OperationalNoteSchema.index(
  { eventId: 1, mutationId: 1 },
  { unique: true, partialFilterExpression: { mutationId: { $type: "string" } } }
);

// Atomic allocation counter for the per-event/day note cap. This avoids a
// count-then-insert race across serverless instances without embedding an
// unbounded notes array in the Event document.
const OperationalNoteCounterSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", required: true },
    day: { type: String, required: true },
    count: { type: Number, default: 0 },
  },
  { timestamps: false }
);
instrumentSchema(OperationalNoteCounterSchema);
OperationalNoteCounterSchema.index({ eventId: 1, day: 1 }, { unique: true });

// ── Camera-check submission (photographer check-in log) ────────────────────
const CameraCheckSubmissionSchema = new Schema(
  {
    acronym: { type: String, required: true, uppercase: true, trim: true, index: true },
    // "test" for the standalone test pages, later the event id
    source: { type: String, default: "test", index: true },
    // cameras[i]: { brand, model, purpose: "hand"|"ls", photos: [{url,filename,mime,size}],
    //               analysis: CameraCheckAnalysis, coreDone: boolean, error?: string }
    cameras: { type: [Schema.Types.Mixed], default: [] },
    allDone: { type: Boolean, default: false },
    // Matched roster photographer id (by acronym) when submitted for a real event
    photographerId: { type: String, default: "", index: true },
    eventLocation: { type: String, default: "" },
    // TL review: pending until accepted/denied. Denied expects a resubmission.
    review: {
      type: {
        status: { type: String, enum: ["pending", "accepted", "denied"], default: "pending" },
        reason: { type: String, default: "" },
        by: { type: String, default: "" },
        at: { type: Number, default: 0 },
        // sticky once true — survives revoke, so a later deny knows this
        // photographer believes they are checked in and must be emailed
        wasAccepted: { type: Boolean, default: false },
      },
      default: { status: "pending", reason: "", by: "", at: 0 },
    },
  },
  { timestamps: true }
);
CameraCheckSubmissionSchema.index({ source: 1, createdAt: -1 });
instrumentSchema(CameraCheckSubmissionSchema);

export const User = mongoose.models.User || mongoose.model("User", UserSchema);
export const Event = mongoose.models.Event || mongoose.model("Event", EventSchema);
export const Template = mongoose.models.Template || mongoose.model("Template", TemplateSchema);
export const FileDoc = mongoose.models.FileDoc || mongoose.model("FileDoc", FileSchema);
export const Preference = mongoose.models.Preference || mongoose.model("Preference", PreferenceSchema);
export const CameraCheckSubmission =
  mongoose.models.CameraCheckSubmission ||
  mongoose.model("CameraCheckSubmission", CameraCheckSubmissionSchema);
export const PageView = mongoose.models.PageView || mongoose.model("PageView", PageViewSchema);
export const ActivityLog =
  mongoose.models.ActivityLog || mongoose.model("ActivityLog", ActivityLogSchema);
export const AppError = mongoose.models.AppError || mongoose.model("AppError", AppErrorSchema);
export const TacticRevision =
  mongoose.models.TacticRevision || mongoose.model("TacticRevision", TacticRevisionSchema);
export const TacticWriteLock =
  mongoose.models.TacticWriteLock || mongoose.model("TacticWriteLock", TacticWriteLockSchema);
export const CameraCheckLock =
  mongoose.models.CameraCheckLock || mongoose.model("CameraCheckLock", CameraCheckLockSchema);
export const OperationalNote =
  mongoose.models.OperationalNote || mongoose.model("OperationalNote", OperationalNoteSchema);
export const OperationalNoteCounter =
  mongoose.models.OperationalNoteCounter || mongoose.model("OperationalNoteCounter", OperationalNoteCounterSchema);

// ── LifecycleRun — one document per reconciliation execution ──────────────
// Health evidence for the lifecycle engine: when it ran, how long it took,
// what it did. The System & Analytics tab reads the latest of these; without
// them the engine is honestly "never run", not green.
const LifecycleRunSchema = new Schema(
  {
    source: { type: String, default: "cron" }, // cron | trigger | migration | manual
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: 0 },
    evaluated: { type: Number, default: 0 },
    transitioned: { type: Number, default: 0 },
    skippedManual: { type: Number, default: 0 },
    flagged: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    error: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
instrumentSchema(LifecycleRunSchema);
LifecycleRunSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });

export const LifecycleRun =
  mongoose.models.LifecycleRun || mongoose.model("LifecycleRun", LifecycleRunSchema);

// ── Telemetry collections — observability data, isolated from user-facing docs ──
// Retention is enforced by MongoDB TTL indexes (expireAfterSeconds). The
// telemetry layer writes these exclusively through the buffered flush in
// src/lib/telemetry.ts — never synchronously in a request critical path.

// Raw rows are diagnostic samples once minute rollups carry the exact aggregates,
// so their retention is intentionally shorter than the rollup retention.
const reqTTL = Math.max(1, Number(process.env.TELEMETRY_REQUESTS_RETENTION_DAYS ?? "2") || 2) * 86400;
const minuteTTL = Math.max(1, Number(process.env.TELEMETRY_MINUTES_RETENTION_DAYS ?? "30") || 30) * 86400;
const errTTL = Math.max(1, Number(process.env.TELEMETRY_ERRORS_RETENTION_DAYS ?? "30") || 30) * 86400;
const rumTTL = Math.max(1, Number(process.env.TELEMETRY_RUM_RETENTION_DAYS ?? "30") || 30) * 86400;
const healthTTL = Math.max(1, Number(process.env.TELEMETRY_HEALTH_RETENTION_DAYS ?? "30") || 30) * 86400;

// Real measured waterfall spans — auth, db operations with actual timings.
// Bounded per request; no child ObjectIds are needed because spans are never
// addressed independently.
const TelemetrySpanSchema = new Schema(
  {
    kind: { type: String },
    name: { type: String },
    startOffsetMs: { type: Number },
    durMs: { type: Number },
    error: { type: Boolean },
  },
  { _id: false }
);

// Sampled API + independent DB operation timings — the raw percentile source.
const TelemetryRequestSchema = new Schema(
  {
    ts: { type: Date, required: true },
    // Single-field indexes were removed from this insert-heavy collection:
    // nothing queries bare route/kind/env/reqId/category (sample drilldowns use
    // env+kind+route+ts, reconciliation uses env+ts), and each index multiplied
    // per-insert write cost at volume. The compound indexes below cover all
    // actual query shapes.
    route: { type: String, required: true }, // normalized: /api/events/[id] or db op name
    method: { type: String, default: "" },
    status: { type: Number, default: 0 },
    durMs: { type: Number, required: true },
    ok: { type: Boolean, default: true },
    kind: { type: String, enum: ["api", "db", "stage"], required: true },
    bytes: { type: Number, default: 0 },
    op: { type: String, default: "" },
    env: { type: String, default: "" },
    ver: { type: String, default: "" },
    reqId: { type: String, default: "" },
    eventId: { type: String, default: "" },
    category: { type: String, default: "" }, // photographer / team-leader / admin / internal / cron / auth / other
    spans: [TelemetrySpanSchema],
    // Server wall-clock insert time. Reconciliation uses it to detect rows
    // that were persisted late for minutes already processed (thawed or
    // retried writes) and schedule their repair — ts alone cannot distinguish
    // a late write from an old one.
    writtenAt: { type: Date, default: null },
  },
  { timestamps: false }
);
instrumentSchema(TelemetryRequestSchema);
TelemetryRequestSchema.index({ ts: -1 });
TelemetryRequestSchema.index({ ts: 1 }, { expireAfterSeconds: reqTTL });
TelemetryRequestSchema.index({ kind: 1, route: 1, ts: -1 });
TelemetryRequestSchema.index({ env: 1, kind: 1, ts: -1 });
// Minute reconciliation scans exactly this shape one closed minute at a time.
// Without the env+ts compound index every hourly pass degrades into a broad
// timestamp scan across environments.
TelemetryRequestSchema.index({ env: 1, ts: 1 });
TelemetryRequestSchema.index({ kind: 1, category: 1, ts: -1 });
// Straggler detection: rows inserted recently for already-processed minutes.
TelemetryRequestSchema.index({ env: 1, writtenAt: 1 });

// Pre-aggregated per-minute histogram buckets — the bounded monitoring source.
// Written incrementally at telemetry flush time and repaired by reconciliation
// passes; the dashboard never scans raw rows for routine aggregates. One small
// document per (minute, kind, route/op) so document count scales with time and
// route cardinality, never with request volume.
const TelemetryMinuteSchema = new Schema(
  {
    env: { type: String, required: true },
    minute: { type: Date, required: true }, // minute-truncated bucket start
    kind: { type: String, enum: ["api", "db", "stage"], required: true },
    key: { type: String, required: true },  // api: normalized route · db: operation name
    method: { type: String, default: "" },  // api only
    category: { type: String, default: "" }, // api only
    count: { type: Number, default: 0 },
    errorCount: { type: Number, default: 0 },    // api: status >= 500 · db: failed operation — named errorCount because `errors` is a reserved Mongoose document path
    clientErrors: { type: Number, default: 0 },  // api: 400-499
    s2xx: { type: Number, default: 0 },
    s3xx: { type: Number, default: 0 },
    s4xx: { type: Number, default: 0 },
    s5xx: { type: Number, default: 0 },
    opFail: { type: Number, default: 0 },        // rows with ok === false regardless of status (uploads)
    slowCount: { type: Number, default: 0 },     // db operations >= 500ms
    sumMs: { type: Number, default: 0 },
    maxMs: { type: Number, default: 0 },
    bytes: { type: Number, default: 0 },
    hist: { type: Schema.Types.Mixed, default: {} }, // object keys h0..h12 — object paths are atomically $inc-able, positional array paths are not
    first5xxTs: { type: Date, default: null },
    lastTs: { type: Date, default: null },
    // Legacy pre-release marker: a short-lived diagnostic sampling design marked
    // minutes whose raw rows were incomplete. Those minutes can never be
    // re-derived exactly, so reconciliation still refuses to replace them.
    // New ingestion does not sample routine rows and never sets this flag.
    rawIncomplete: { type: Boolean, default: false },
    // Monotonic write/reconcile fencing epochs. Raw rows are persisted before
    // their epoch is allocated; reconciliation allocates a later epoch before
    // scanning. A replacement may supersede only writes from earlier epochs,
    // while a write is ignored when the minute was already reconciled at a
    // later-or-equal epoch. This makes recompute-and-repair converge without
    // delete/insert races across independent application instances.
    writerEpoch: { type: Number, default: 0 },
    reconciledEpoch: { type: Number, default: 0 },
  },
  { timestamps: false }
);
TelemetryMinuteSchema.index({ env: 1, minute: 1, kind: 1, key: 1, method: 1, category: 1 }, { unique: true });
TelemetryMinuteSchema.index({ env: 1, kind: 1, minute: 1 });
TelemetryMinuteSchema.index({ minute: 1 }, { expireAfterSeconds: minuteTTL });

// Single monotonically increasing epoch counter per environment. The atomic
// increment is the distributed ordering primitive shared by independent
// application instances; it is not a logical clock or a timestamp.
const TelemetryEpochSchema = new Schema(
  {
    env: { type: String, required: true, unique: true },
    epoch: { type: Number, required: true, default: 0 },
  },
  { timestamps: false }
);


// Durable telemetry-reconciliation progress and lease — one small document per
// environment. `lastMinute` is the newest minute known to be fully reconciled;
// persisting it makes recovery after scheduler misses, jitter and process
// restarts a resume rather than a fixed-window guess. The lease coordinates
// concurrent application instances so only one reconciles at a time; a crashed
// holder is recovered when the lease expires.
const TelemetryReconcileStateSchema = new Schema(
  {
    env: { type: String, required: true, unique: true },
    lastMinute: { type: Date, default: null },
    leaseUntil: { type: Date, default: null },
    leaseOwner: { type: String, default: "" },
    updatedAt: { type: Date, default: null },
  },
  { timestamps: false }
);

// Shared cross-instance cache of the rendered monitoring payload — prevents
// duplicate aggregation work when several application instances serve the same
// dashboard. Single-flight is coordinated with the computing lease.
const MonitoringCacheSchema = new Schema(
  {
    key: { type: String, required: true, unique: true }, // env + range
    payload: { type: Schema.Types.Mixed, default: null },
    computedAt: { type: Date, default: null },
    computing: { type: Boolean, default: false },
    leaseUntil: { type: Date, default: null },
  },
  { timestamps: false }
);

// Fingerprint-grouped error records — one document per distinct error.
const TelemetryErrorSchema = new Schema(
  {
    fingerprint: { type: String, required: true },
    category: { type: String, required: true, index: true },
    severity: { type: String, enum: ["info", "warning", "error", "critical"], default: "error", index: true },
    message: { type: String, default: "" },
    stack: { type: String, default: "" },
    route: { type: String, default: "", index: true },
    eventId: { type: String, default: "", index: true },
    env: { type: String, default: "", index: true },
    ver: { type: String, default: "" },
    reqId: { type: String, default: "" },
    count: { type: Number, default: 1 },
    first: { type: Date, required: true },
    last: { type: Date, required: true },
    resolvedAt: { type: Date, default: null },
    ackedAt: { type: Date, default: null },
    regressions: { type: Number, default: 0 },
  },
  { timestamps: false }
);
instrumentSchema(TelemetryErrorSchema);
TelemetryErrorSchema.index({ fingerprint: 1, env: 1 }, { unique: true });
TelemetryErrorSchema.index({ last: -1 });
// Resolved errors expire so the store cannot grow unboundedly; unresolved
// groups are operational state and persist past the raw retention window.
TelemetryErrorSchema.index({ last: 1 }, { expireAfterSeconds: errTTL, partialFilterExpression: { resolvedAt: { $type: "date" } } });

// Real-user monitoring samples — web vitals, navigation timings, js errors.
const TelemetryRumSchema = new Schema(
  {
    ts: { type: Date, required: true },
    type: { type: String, required: true, index: true },
    name: { type: String, required: true },
    value: { type: Number, required: true },
    route: { type: String, default: "", index: true },
    device: { type: String, default: "" },
    browser: { type: String, default: "" },
    navType: { type: String, default: "" },
    env: { type: String, default: "", index: true },
    ver: { type: String, default: "" },
  },
  { timestamps: false }
);
instrumentSchema(TelemetryRumSchema);
TelemetryRumSchema.index({ ts: -1 });
TelemetryRumSchema.index({ ts: 1 }, { expireAfterSeconds: rumTTL });

// Service health probe samples — written by scheduled probes, not by traffic.
const TelemetryHealthSchema = new Schema(
  {
    ts: { type: Date, required: true },
    service: { type: String, required: true, index: true },
    ok: { type: Boolean, required: true },
    durMs: { type: Number, default: 0 },
    detail: { type: String, default: "" },
    env: { type: String, default: "", index: true },
  },
  { timestamps: false }
);
instrumentSchema(TelemetryHealthSchema);
TelemetryHealthSchema.index({ service: 1, ts: -1 });
TelemetryHealthSchema.index({ ts: 1 }, { expireAfterSeconds: healthTTL });

export const TelemetryRequest =
  mongoose.models.TelemetryRequest || mongoose.model("TelemetryRequest", TelemetryRequestSchema);
export const TelemetryError =
  mongoose.models.TelemetryError || mongoose.model("TelemetryError", TelemetryErrorSchema);
export const TelemetryRum =
  mongoose.models.TelemetryRum || mongoose.model("TelemetryRum", TelemetryRumSchema);
export const TelemetryHealth =
  mongoose.models.TelemetryHealth || mongoose.model("TelemetryHealth", TelemetryHealthSchema);
export const TelemetryMinute =
  mongoose.models.TelemetryMinute || mongoose.model("TelemetryMinute", TelemetryMinuteSchema);
export const TelemetryEpoch =
  mongoose.models.TelemetryEpoch || mongoose.model("TelemetryEpoch", TelemetryEpochSchema);
export const TelemetryReconcileState =
  mongoose.models.TelemetryReconcileState || mongoose.model("TelemetryReconcileState", TelemetryReconcileStateSchema);
export const MonitoringCache =
  mongoose.models.MonitoringCache || mongoose.model("MonitoringCache", MonitoringCacheSchema);

// ── maintenance cadence gates ──
// The per-minute cron tick hosts maintenance work with very different genuine
// frequency requirements (day-granularity retention vs minute-granularity
// lifecycle). Each non-minute stage claims its run atomically here, so the
// cadence survives missed invocations (a past-due gate fires immediately) and
// overlapping scheduler instances cannot duplicate the work.
const MaintenanceStateSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    nextDueAt: { type: Date, required: true },
    lastRunAt: { type: Date, default: null },
    lastOutcome: { type: String, default: "" },
  },
  { timestamps: false }
);
export const MaintenanceState =
  mongoose.models.MaintenanceState || mongoose.model("MaintenanceState", MaintenanceStateSchema);

// ── incident acknowledgements ──
// Incidents are DERIVED from telemetry — they don't have their own documents.
// Acknowledgements therefore key off the stable incident identity
// (service|title) so they persist across re-aggregation while the underlying
// condition stays active. Resolution is never manual here: an incident
// resolves when the measured condition clears — ack means "investigating",
// never "fixed".
const IncidentAckSchema = new Schema(
  {
    key: { type: String, required: true }, // `${service}|${title}`
    env: { type: String, required: true },
    ackedAt: { type: Date, required: true },
    ackedBy: { type: String, default: "" },
    note: { type: String, default: "" },
  },
  { timestamps: false }
);
IncidentAckSchema.index({ key: 1, env: 1 }, { unique: true });
export const IncidentAck = mongoose.models.IncidentAck || mongoose.model("IncidentAck", IncidentAckSchema);

// ── incident observation records ──
// Incidents are derived from telemetry at read time, but resolution history
// must survive the condition clearing. Each aggregation upserts active
// incidents (firstSeen preserved, lastSeen bumped) and marks anything no
// longer detected as resolved. This is an observation log — resolution is
// always the measured condition clearing, never a manual button.
const IncidentRecordSchema = new Schema(
  {
    key: { type: String, required: true },
    env: { type: String, required: true },
    title: { type: String, default: "" },
    service: { type: String, default: "" },
    severity: { type: String, default: "warning" },
    detail: { type: String, default: "" },
    firstSeen: { type: Date, required: true },
    lastSeen: { type: Date, required: true },
    active: { type: Boolean, default: true },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: false }
);
IncidentRecordSchema.index({ key: 1, env: 1 }, { unique: true });
IncidentRecordSchema.index({ env: 1, active: 1, lastSeen: -1 });
export const IncidentRecord = mongoose.models.IncidentRecord || mongoose.model("IncidentRecord", IncidentRecordSchema);
