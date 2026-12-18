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
    active: { type: Boolean, default: true },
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
    hyrox: { type: Schema.Types.Mixed, default: null },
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

// ── File metadata (binary lives in Vercel Blob / local uploads) ────────────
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

const reqTTL = Math.max(1, Number(process.env.TELEMETRY_REQUESTS_RETENTION_DAYS ?? "7") || 7) * 86400;
const errTTL = Math.max(1, Number(process.env.TELEMETRY_ERRORS_RETENTION_DAYS ?? "30") || 30) * 86400;
const rumTTL = Math.max(1, Number(process.env.TELEMETRY_RUM_RETENTION_DAYS ?? "30") || 30) * 86400;
const healthTTL = Math.max(1, Number(process.env.TELEMETRY_HEALTH_RETENTION_DAYS ?? "30") || 30) * 86400;

// Sampled API + DB request timings — the exact-percentile source.
const TelemetryRequestSchema = new Schema(
  {
    ts: { type: Date, required: true },
    route: { type: String, required: true, index: true }, // normalized: /api/events/[id] or db op name
    method: { type: String, default: "" },
    status: { type: Number, default: 0 },
    durMs: { type: Number, required: true },
    ok: { type: Boolean, default: true },
    kind: { type: String, enum: ["api", "db"], required: true, index: true },
    bytes: { type: Number, default: 0 },
    op: { type: String, default: "" },
    env: { type: String, default: "", index: true },
    ver: { type: String, default: "" },
    reqId: { type: String, default: "", index: true },
    eventId: { type: String, default: "" },
    category: { type: String, default: "", index: true }, // photographer / team-leader / admin / internal / cron / auth / other
    // real measured waterfall spans — auth, db operations with actual timings. Bounded to 40 per sample.
    spans: [{
      kind: { type: String },
      name: { type: String },
      startOffsetMs: { type: Number },
      durMs: { type: Number },
      error: { type: Boolean },
    }],
  },
  { timestamps: false }
);
instrumentSchema(TelemetryRequestSchema);
TelemetryRequestSchema.index({ ts: -1 });
TelemetryRequestSchema.index({ ts: 1 }, { expireAfterSeconds: reqTTL });
TelemetryRequestSchema.index({ kind: 1, route: 1, ts: -1 });
TelemetryRequestSchema.index({ env: 1, kind: 1, ts: -1 });
TelemetryRequestSchema.index({ kind: 1, category: 1, ts: -1 });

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
TelemetryErrorSchema.index({ last: 1 }, { expireAfterSeconds: errTTL, partialFilterExpression: { resolvedAt: { $ne: null } } });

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
