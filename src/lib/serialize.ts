import type { EventDTO, FileDTO, TemplateDTO, UserDTO } from "@/types";
import { hyroxDayKey, stripTacticScopeMeta, tacticDayKey, withTacticScopeMeta } from "./tactic-meta";
import { stripHyroxSwitchSchedulingMetadata } from "./hyrox-switch";
import { normalizeTheme } from "./theme";

function j<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

const EMPTY_VENUE = {
  name: "", address: "", mapLink: "", entrance: "", parking: "",
  access: "", accreditation: "", meetingPoint: "", notes: "",
};
const EMPTY_HOTEL = {
  name: "", address: "", mapLink: "", checkIn: "", checkOut: "",
  bookingRef: "", rooms: "", roomAssign: [], breakfast: "", parking: "", notes: "",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeEvent(doc: any, opts: { includeCourse?: boolean } = {}): EventDTO {
  const includeCourse = opts.includeCourse !== false;
  const e = j(doc.toObject ? doc.toObject() : doc);
  const eventId = String(e._id);
  const hyroxDays = Array.isArray(e.hyrox)
    ? e.hyrox
    : e.hyrox && typeof e.hyrox === "object"
      ? [{ date: e.date || "", tactic: e.hyrox }]
      : [];
  return {
    id: eventId,
    ownerId: String(e.ownerId),
    ownerAcronym: e.ownerAcronym || "",
    teamLeaders: (e.teamLeaders || []).map((t: unknown) => (t && typeof t === "object" && "_id" in t ? String((t as { _id: unknown })._id) : String(t))),
    // Populated on the public page so it can credit all TLs
    teamLeaderInfos: (e.teamLeaders || [])
      .filter((t: unknown) => t && typeof t === "object" && "acronym" in t)
      .map((t: unknown) => {
        const u = t as { _id: unknown; acronym?: string; name?: string };
        return { id: String(u._id), acronym: u.acronym || "", name: u.name || "" };
      }),
    name: e.name || "",
    type: e.type || "",
    date: e.date || "",
    endDate: e.endDate || "",
    location: e.location || "",
    country: e.country || "",
    organizer: e.organizer || "",
    website: e.website || "",
    status: e.status || "planning",
    statusMode: e.statusMode || "manual",
    statusOverrideBy: e.statusOverrideBy || "",
    statusOverrideByAcronym: e.statusOverrideByAcronym || "",
    statusOverrideAt: e.statusOverrideAt ? new Date(e.statusOverrideAt).toISOString() : null,
    statusOverrideReason: e.statusOverrideReason || "",
    lifecycleFlag: e.lifecycleFlag || "",
    lifecycleEvaluatedAt: e.lifecycleEvaluatedAt ? new Date(e.lifecycleEvaluatedAt).toISOString() : null,
    shareSlug: e.shareSlug || null,
    venue: { ...EMPTY_VENUE, ...(e.venue || {}) },
    hotels: (
      Array.isArray(e.hotels) && e.hotels.length > 0
        ? e.hotels
        : e.hotel && typeof e.hotel === "object" && (e.hotel as { name?: string }).name
          ? [e.hotel]
          : []
    ).map((h: Record<string, unknown>) => ({ ...EMPTY_HOTEL, ...(h || {}) })),
    bestof:
      e.bestof && Array.isArray(e.bestof.images)
        ? { link: e.bestof.link || "", images: e.bestof.images }
        : null,
    briefing: e.briefing || "",
    transport: e.transport || [],
    schedule: e.schedule || [],
    contacts: e.contacts || [],
    photographers: e.photographers || [],
    positions: e.positions || [],
    locationLogs: e.locationLogs || [],
    preSpots: e.preSpots || [],
    tactic: e.tactic || [],
    tacticPublished: !!e.tacticPublished,
    tacticDays: (e.tacticDays || []).map((d: Record<string, unknown>) =>
      withTacticScopeMeta(eventId, "tactic-day", tacticDayKey(d), d)
    ),
    tacticManaged: !!e.tacticManaged,
    tacticVersion: Number(e.tacticVersion || 0),
    tacticWriter: e.tacticWriter || "",
    tacticMutationId: e.tacticMutationId || "",
    hyrox: hyroxDays.map((d: Record<string, unknown>) =>
      withTacticScopeMeta(eventId, "hyrox-day", hyroxDayKey(d), d)
    ),
    hyroxWorkload: e.hyroxWorkload && typeof e.hyroxWorkload === "object" ? e.hyroxWorkload : undefined,
    course: includeCourse ? e.course || null : null,
    courseOmitted: !includeCourse && !!e.course,
    courseUpdatedAt: e.course?.updatedAt || "",
    courseFileName: e.course?.fileName || "",
    documents: e.documents || [],
    checklist: e.checklist || [],
    cameraCheck: e.cameraCheck || {},
    notes: e.notes || "",
    createdAt: e.createdAt || "",
    updatedAt: e.updatedAt || "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeTemplate(doc: any): TemplateDTO {
  const t = j(doc.toObject ? doc.toObject() : doc);
  return {
    id: String(t._id),
    ownerId: String(t.ownerId),
    title: t.title || "",
    category: t.category || "other",
    tags: t.tags || [],
    body: t.body || "",
    archived: !!t.archived,
    createdAt: t.createdAt || "",
    updatedAt: t.updatedAt || "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeFile(doc: any): FileDTO {
  const f = j(doc.toObject ? doc.toObject() : doc);
  return {
    id: String(f._id),
    eventId: f.eventId ? String(f.eventId) : undefined,
    templateId: f.templateId ? String(f.templateId) : undefined,
    url: f.url,
    filename: f.filename,
    mime: f.mime || "",
    size: f.size || 0,
    category: f.category || "other",
    description: f.description || "",
    hidden: !!f.hidden,
    uploadedBy: f.uploadedBy || "",
    createdAt: f.createdAt || "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializeUser(doc: any): UserDTO {
  const u = j(doc.toObject ? doc.toObject() : doc);
  return {
    id: String(u._id),
    name: u.name || "",
    acronym: u.acronym || "",
    email: u.email || "",
    image: u.image || "",
    role: u.role || "team_leader",
    mustChangePassword: !!u.mustChangePassword,
    active: u.active !== false,
    theme: normalizeTheme(u.theme),
    createdAt: u.createdAt || "",
  };
}

function stripPublicTacticMeta<T>(value: T): T {
  return stripTacticScopeMeta(value);
}

/**
 * Public-share serialization — the share link IS the access control for the
 * photographer page, but that is no reason to ship internal data in the RSC
 * payload. Only fields the public page actually renders are included; the
 * internal event document carries much more (documents, checklist, contacts,
 * locationLogs, camera-check state, ownership internals, lifecycle internals).
 * Photographer emails are stripped — the roster visible to photographers
 * needs names/phones/roles, never email addresses.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function serializePublicEvent(doc: any): EventDTO {
  const full = serializeEvent(doc);
  const eventStart = (full.date || "").slice(0, 10);
  const eventEnd = (full.endDate || "").slice(0, 10);
  // Publication is a server-side authorization boundary, not merely a display
  // preference. The client still performs the same filtering for rendering, but
  // unpublished working copies must never be present in the HTML/RSC payload.
  const publicEvent: EventDTO = {
    ...full,
    tactic: full.tacticPublished ? full.tactic || [] : [],
    tacticDays: (full.tacticDays || []).filter((d) => d.published).map((d) => stripPublicTacticMeta(d)),
    hyrox: (full.hyrox || [])
      .filter((d) => d.published && (!eventStart || (d.date >= eventStart && (!eventEnd || d.date <= eventEnd))))
      .map((d) => {
        const stripped = stripPublicTacticMeta(d);
        // The daily jumper pool and generated dependency-stage metadata are TL
        // planning facts, not photographer-facing tactic content. Persisted
        // operational rows remain untouched inside the authenticated workspace.
        delete stripped.jumpers;
        if (stripped.tactic?.switchGroups) {
          stripped.tactic = {
            ...stripped.tactic,
            switchGroups: stripped.tactic.switchGroups.map(stripHyroxSwitchSchedulingMetadata),
          };
        }
        return stripped;
      }),
    // KMZ import candidates are TL working data until promoted to positions.
    preSpots: [],
    // ownership / lifecycle internals — never public
    ownerId: "",
    teamLeaders: [],
    statusMode: "manual",
    statusOverrideBy: "",
    statusOverrideByAcronym: "",
    statusOverrideAt: null,
    statusOverrideReason: "",
    lifecycleFlag: "",
    lifecycleEvaluatedAt: null,
    // internal working data — never public
    transport: [],
    schedule: [],
    contacts: [],
    locationLogs: [],
    documents: [],
    checklist: [],
    cameraCheck: {},
    // photographer emails stripped — everything else the public page renders stays
    photographers: (full.photographers || []).map((p) => ({ ...p, email: "" })),
  };
  delete publicEvent.hyroxWorkload;
  delete publicEvent.tacticVersion;
  delete publicEvent.tacticWriter;
  delete publicEvent.tacticMutationId;
  return publicEvent;
}
