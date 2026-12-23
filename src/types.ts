// Shared DTO types used by server components, client components and API routes.
// These are plain JSON shapes — Mongoose documents are serialized into these.

export type EventStatus = "planning" | "ready" | "live" | "completed" | "archived";
export type Sport = "swim" | "bike" | "run" | "other";
export type DocCategory = "briefing" | "tactic" | "guide" | "checklist" | "note" | "other";
export type FileCategory = "map" | "briefing" | "venue" | "hotel" | "scouting" | "other";
export type PositionStatus = "draft" | "confirmed";

export interface VenueInfo {
  name: string;
  address: string;
  mapLink: string;
  entrance: string;
  parking: string;
  access: string;
  accreditation: string;
  meetingPoint: string;
  notes: string;
}

export interface RoomAssignment {
  id: string;
  room: string; // e.g. "101", "Room 2"
  members: string[]; // photographer acronyms
}

export interface BestofInfo {
  link: string;   // sportograf event URL
  images: string[]; // full-size CDN URLs (thumbs derived via /images/ → /thumbs/)
}

export interface HotelInfo {
  name: string;
  address: string;
  mapLink: string;
  checkIn: string;
  checkOut: string;
  bookingRef: string;
  rooms: string;
  roomAssign: RoomAssignment[];
  breakfast: string;
  parking: string;
  notes: string;
}

export interface Transport {
  id: string;
  kind: "airport-hotel" | "hotel-venue" | "venue-hotel" | "other";
  label: string;
  date: string;
  time: string;
  pickup: string;
  destination: string;
  driver: string;
  vehicle: string;
  mapLink: string;
  notes: string;
}

export interface ScheduleItem {
  id: string;
  day: string; // e.g. "Race day" / "Oct 18"
  time: string;
  title: string;
  detail: string;
}

export interface Contact {
  id: string;
  role: string; // "Event Manager" | "Sportograf Contact" | "Emergency" | custom
  name: string;
  phone: string;
  email: string;
}

export interface Photographer {
  id: string;
  acronym: string;
  /** true when the acronym was auto-derived (non-Sportograf teams) — hide it in
   *  the UI; it's only an internal assignment key until a real acronym is typed */
  acronymAuto?: boolean;
  name: string;
  phone: string;
  email: string;
  role: string; // e.g. "Photographer", "Team Leader", "Drone"
  vehicle: string;
  notes: string;
  /** Equipment from CSV import — comma-separated lists, e.g. "A9III, A1" */
  cameras?: string;
  lenses?: string;
  flashes?: string;
  /** CSV "Has remote camera" — "yes"/"no"/truthy text */
  remoteCamera?: string;
}

export interface Position {
  id: string;
  photographer: string; // acronym
  sport: Sport;
  section: string; // optional sub-section e.g. "Lap 2", "Exit"
  distances: number[]; // km along course — multiple for loops
  lat: number | null;
  lng: number | null;
  mapLink: string;
  notes: string;
  status: PositionStatus;
  /** Scouting photo URLs (uploaded via Files, hidden from the public page) */
  images?: string[];
}

export interface PreSpot {
  id: string;
  name: string;
  lat: number;
  lng: number;
  added?: boolean; // already imported into positions
}

export interface TacticRow {
  id: string;
  spot: string; // e.g. "Swim In", "Bike 1", "Finish Line"
  photographer: string; // acronym(s) from event.photographers, comma-separated
  ls: string; // light-system crew assigned to this spot — comma-separated acronyms
  lens: string; // preferred camera lens, e.g. "70-200"
  arrival: string; // e.g. "7:00 AM"
  finish?: string; // e.g. "9:30 AM" — when the spot is done, time to move on
  mapLink: string; // GPS / map location link
  note: string; // e.g. "Setup LS if available…"
  color: string; // row background color, hex e.g. "#fef3c7"
}

/** A named sub-table inside a date tactic — e.g. "Kids race" alongside the main race */
export interface TacticCategory {
  id: string;
  name: string;
  rows: TacticRow[];
}

/** One event day with its own spot-assignment tactic (multi-day events) */
export interface TacticDay {
  /** SG-02 private concurrency metadata — present only in authenticated DTOs */
  _sid?: string;
  _key?: string;
  _v?: number;
  _w?: string;
  _m?: string;
  date: string; // YYYY-MM-DD
  /** End date — only used on named (category) tabs spanning multiple days */
  endDate?: string; // YYYY-MM-DD
  /** Custom tab name for race categories etc. (e.g. "100K") — overrides date display */
  label?: string;
  rows: TacticRow[];
  /** Display name for the main `rows` table (default "Race") — shown publicly */
  mainName?: string;
  /** Extra named spot tables (race categories) alongside the main `rows` table */
  categories?: TacticCategory[];
  callTime?: string; // "HH:MM" — crew call time for this day
  note?: string; // general note for this day's tactic (markdown-lite)
  /** Only published days appear on the public photographer page */
  published?: boolean;
}

export interface CoursePoint {
  lat: number;
  lng: number;
  d: number; // cumulative km from leg start
  ele?: number; // meters above sea level, if the GPX provided it
}

export interface CourseLeg {
  name: string;
  sport: Sport;
  points: CoursePoint[];
  distanceKm: number;
  color?: string; // custom polyline color override
  source?: string; // e.g. "kmz" for legs imported from a KMZ file
}

export interface Course {
  legs: CourseLeg[];
  fileName: string;
  updatedAt: string;
}

export interface EventDoc {
  id: string;
  title: string;
  category: DocCategory;
  body: string; // lightweight markdown
  sourceTemplateId?: string;
  updatedAt: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface ChecklistGroup {
  id: string;
  title: string;
  items: ChecklistItem[];
}

// ── HYROX tactic ────────────────────────────────────────────────────────────
export interface HyroxBreakRange {
  start: string; // "HH:MM"
  end: string;
}

export interface HyroxStationPlan {
  station: string; // fixed station name
  photographers: string[];
  ls: string[]; // local/external crew assigned via LS drop zone
  breaks: HyroxBreakRange[]; // jumper-covered break windows
  cover: string[]; // jumper(s) covering this station
  note?: string; // free-text note for this station
}

export interface HyroxSwitchGroup {
  id: string;
  name: string; // group label (or separator label when separator=true)
  photographers: string[]; // ordered movers — 1st moves to 2nd's station, etc.; closed rows reserve the final entry for the jumper coverage endpoint
  stations?: string[]; // mover positions: stations[i] = photographers[i]'s current Shift 1 station;
                       // reserved final jumper endpoints instead use the temporary coverage/release station
  /** Optional index-aligned additional simultaneous movers. photographers[i]
      remains the backward-compatible first person; batchMembers[i] contains
      only the other people moving in the same batch, never concatenated names. */
  batchMembers?: string[][];
  /** Open-handover destination for the final entry when unequal shift staffing
      means the chain does not close back to its first station. */
  terminalStation?: string;
  /** Optional structured jumper endpoints for generated segmented handovers.
      The release jumper is also the final ordered endpoint in photographer rows;
      the explicit fields keep initiating/releasing identity readable without
      parsing label text. */
  startJumper?: string;
  releaseJumper?: string;
  /** Generated scheduling metadata. startStage/endStage are dependency-stage
      initiation/final-arrival facts, not clock times. startAfterGroupIds lists
      only actual jumper-release prerequisites for initiating this group; release
      relationships within a simultaneous multi-jumper exchange are represented
      separately by jumperReleasedByGroupId and are not start dependencies. */
  startStage?: number;
  endStage?: number;
  startAfterGroupIds?: string[];
  /** Group whose final arrival releases this row's initiating jumper, plus the
      stage of that actual release event. For an independent closed row this is
      the row itself; for a segmented exchange it is normally another segment. */
  jumperReleasedByGroupId?: string;
  jumperReleasedAtStage?: number;
  separator?: boolean; // named divider row between groups (e.g. "Round 2") — no photographers
}

/** One scheduled break for a station — window plus who covers it */
export interface HyroxBreakRow {
  start: string; // "HH:MM"
  end: string;
  cover: string; // photographer covering the station during this window
}

/** Per-shift break table: stations 1-3 each keep their own break rows */
export interface HyroxBreakTable {
  rows: Record<string, HyroxBreakRow[]>; // rows[station] = that station's breaks
}

/** Legacy flat break row (pre-redesign) */
export interface HyroxBreak {
  id: string;
  station: string;
  photographer: string;
  start: string; // "HH:MM"
  end: string;
}

export interface HyroxTactic {
  shifts: HyroxStationPlan[][]; // shifts[0] = shift 1 stations, [1] = shift 2
  switchGroups: HyroxSwitchGroup[];
  breaks: HyroxBreakTable[]; // breaks[shiftIdx] — stations 1-3, self-managed
  switchNote?: string; // instruction shown under switch schedule
  breakNote?: string; // instruction shown under break schedule
}

/** Literal event-local HH:MM planning window. End may be earlier than start
    for an intentional cross-midnight interval. */
export interface HyroxWorkloadWindowConfig {
  start?: string;
  end?: string;
}

/** Estimated athlete-progression profile for one station. Ratios are fractions
    of a race completion duration, not validated HYROX timing evidence. */
export interface HyroxWorkloadStationProfileConfig {
  startRatio?: number;
  endRatio?: number;
}

/** Event-wide or day-specific HYROX working-time planning inputs. Blank times
    mean unknown; the workload engine labels fallback estimates explicitly. */
export interface HyroxWorkloadTimingConfig {
  firstWaveStart?: string;
  lastWaveStart?: string;
  expectedFinish?: string;
  /** Handover between shift 1 and shift 2 in two-shift tactics. */
  handoverTime?: string;
  /** Optional exact shift windows, indexed like tactic.shifts. */
  shiftWindows?: HyroxWorkloadWindowConfig[];
  /** Exact station coverage overrides keyed by canonical station id. */
  stationCoverage?: Record<string, HyroxWorkloadWindowConfig>;
  /** Configurable unvalidated progression estimates keyed by canonical station id. */
  stationProfiles?: Record<string, HyroxWorkloadStationProfileConfig>;
  /** Planning assumption for the fastest typical race completion. */
  shortestRaceMinutes?: number;
  /** Planning assumption for the slowest typical race completion. */
  longestRaceMinutes?: number;
}

/** Private HYROX workload-planning configuration stored on the event. */
export interface HyroxWorkloadConfig {
  version?: 1;
  timing?: HyroxWorkloadTimingConfig;
  dayOverrides?: Record<string, HyroxWorkloadTimingConfig>;
  /** Canonical station id → 1–5 difficulty, or null for explicitly unscored. */
  difficultyOverrides?: Record<string, number | null>;
  /** Difficulty number → configurable planning multiplier. */
  difficultyMultipliers?: Record<string, number>;
  /** Explicitly labelled preliminary allowance used only until real break rows exist. */
  preliminaryBreakMinutesPerShift?: number | null;
}

/** One race day of a HYROX event — each day has its own tactic */
export interface HyroxDayPlan {
  /** SG-02 private concurrency metadata — present only in authenticated DTOs */
  _sid?: string;
  _key?: string;
  _v?: number;
  _w?: string;
  _m?: string;
  date: string; // YYYY-MM-DD
  callTime: string; // "HH:MM" — crew call time for this day
  note?: string; // per-day note shown on the public tactic view
  /** Only published days appear on the public photographer page */
  published?: boolean;
  /** TL-confirmed daily jumper pool (private planning fact; never rendered publicly). */
  jumpers?: string[];
  tactic: HyroxTactic;
}


/** One-shot location fix a photographer sends from the public page */
export interface LocationLog {
  id: string;
  spot: string;
  acronym: string;
  photographerName: string;
  type: "camera" | "ls";
  lsIndex: number | null;
  seq: number;
  label: string;
  lat: number;
  lng: number;
  accuracy: number;
  sentAt: string;
  /** Server-resolved planned position and assignment identity for submissions
      created by automatic matching. Optional because legacy embedded logs did
      not carry these facts; never backfilled by renaming historical labels. */
  positionId?: string;
  tacticRowId?: string;
  day?: string;
  positionSeq?: number;
  matchMethod?: "auto" | "confirmed" | "manual";
  matchDistanceM?: number | null;
}

export interface EventDTO {
  id: string;
  ownerId: string;
  ownerAcronym: string;
  /** Additional team leaders with full access to this event */
  teamLeaders: string[];
  /** Populated co-leader details (public page only) */
  teamLeaderInfos: { id: string; acronym: string; name: string }[];
  name: string;
  type: string;
  date: string; // YYYY-MM-DD
  endDate: string;
  location: string;
  country: string;
  organizer: string;
  website: string;
  status: EventStatus;
  statusMode?: "auto" | "manual";
  statusOverrideBy?: string;
  statusOverrideByAcronym?: string;
  statusOverrideAt?: string | null;
  statusOverrideReason?: string;
  lifecycleFlag?: string;
  lifecycleEvaluatedAt?: string | null;
  shareSlug: string | null;
  venue: VenueInfo;
  hotels: HotelInfo[];
  bestof: BestofInfo | null;
  briefing: string;
  transport: Transport[];
  schedule: ScheduleItem[];
  contacts: Contact[];
  photographers: Photographer[];
  positions: Position[];
  /** One-shot location fixes photographers send from the public page */
  locationLogs?: LocationLog[];
  preSpots: PreSpot[];
  tactic: TacticRow[];
  /** Only shown publicly when true — TLs draft before publishing */
  tacticPublished?: boolean;
  tacticDays: TacticDay[];
  /** Once true, saved tacticDays are the tab list — no re-seeding from event dates */
  tacticManaged?: boolean;
  hyrox: HyroxDayPlan[];
  /** Private TL-only HYROX workload timing/difficulty planning configuration. */
  hyroxWorkload?: HyroxWorkloadConfig;
  course: Course | null;
  /** Authenticated workspace responses may defer the large embedded course
      geometry until the Course tab needs it. These metadata fields make that
      state explicit without ever treating "not loaded" as "no course". */
  courseOmitted?: boolean;
  courseUpdatedAt?: string;
  courseFileName?: string;
  documents: EventDoc[];
  checklist: ChecklistGroup[];
  /** Legacy flat-tactic concurrency metadata — authenticated DTOs only */
  tacticVersion?: number;
  tacticWriter?: string;
  tacticMutationId?: string;
  /** Merge/concurrency metadata for per-day PATCH — never persisted as DTO keys */
  tacticDayChanged?: string[];
  tacticDayBaseKeys?: string[];
  tacticDayDeletedScopes?: { sid: string; key: string; baseVersion: number }[];
  hyroxChanged?: string[];
  hyroxBaseKeys?: string[];
  hyroxDeletedScopes?: { sid: string; key: string; baseVersion: number }[];
  tacticBaseVersion?: number;
  tacticRevisionReason?: string;
  writeClientId?: string;
  writeMutationId?: string;
  /** Camera check state per date → photographer id — live checkbox page */
  cameraCheck?: Record<string, Record<string, { checked: boolean; by?: string; at?: number }>>;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateDTO {
  id: string;
  ownerId: string;
  title: string;
  category: DocCategory | "strategy" | "hyrox_breaks";
  tags: string[];
  body: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FileDTO {
  id: string;
  eventId?: string;
  templateId?: string;
  url: string;
  filename: string;
  mime: string;
  size: number;
  category: FileCategory;
  description: string;
  hidden: boolean;
  uploadedBy: string;
  createdAt: string;
}

export interface UserDTO {
  id: string;
  name: string;
  acronym: string;
  email: string;
  image: string;
  role: string; // "admin" | "team_leader"
  mustChangePassword: boolean;
  active: boolean;
  theme?: "light" | "dark";
  createdAt: string;
}

// Result of analyzing a GPS point against the course
export interface PositionAnalysis {
  nearestKm: number; // distance along the matched leg
  nearestLeg: number; // index into course.legs
  distToCourseM: number; // meters from GPS point to nearest course point
  candidates: { legIndex: number; legName: string; sport: Sport; km: number }[];
}
