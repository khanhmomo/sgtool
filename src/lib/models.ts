import mongoose, { Schema } from "mongoose";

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
    requests: { type: [Schema.Types.Mixed], default: [] },
    cameraCheck: { type: Schema.Types.Mixed, default: {} },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

EventSchema.index({ name: "text", location: "text", type: "text", ownerAcronym: "text" });
EventSchema.index({ date: -1 });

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

export const User = mongoose.models.User || mongoose.model("User", UserSchema);
export const Event = mongoose.models.Event || mongoose.model("Event", EventSchema);
export const Template = mongoose.models.Template || mongoose.model("Template", TemplateSchema);
export const FileDoc = mongoose.models.FileDoc || mongoose.model("FileDoc", FileSchema);
export const Preference = mongoose.models.Preference || mongoose.model("Preference", PreferenceSchema);
export const CameraCheckSubmission =
  mongoose.models.CameraCheckSubmission ||
  mongoose.model("CameraCheckSubmission", CameraCheckSubmissionSchema);
