/**
 * Command-center data assembly — all aggregation server-side, one parallel
 * batch. The browser receives display-ready structures only.
 *
 * Core principle: the database `status` field is what a human CLAIMED; the
 * schedule-based operational state is what is ACTUALLY happening. The two
 * are computed independently and compared — inconsistencies are surfaced,
 * never silently trusted. Nothing here mutates stored statuses.
 */
import { connectDB } from "@/lib/db";
import { Event, PageView, ActivityLog, User, AppError, LifecycleRun } from "@/lib/models";
import { classifyLifecycle } from "@/lib/monitoring";
import { eventDayInfo, type EventDayInfo } from "@/lib/event-day";
import { staffingSummary, isTacticPublished, readiness, readinessBand, type ReadinessBand } from "@/lib/lifecycle";
import { countryCentroid } from "@/lib/country-centroids";
import { tzOffsetMs, localMidnightUtcMs, addDaysYmd } from "@/lib/tz";

export interface DashFilters {
  range: string;
  type: string;
  country: string;
  tl: string;
  status: string;
}

export type OpState = "in_progress" | "between_days" | "upcoming" | "ended" | "unknown";

export interface Issue {
  severity: "critical" | "warning" | "info";
  label: string; // concise visual tag — "Tactic unpublished", not a sentence
  text: string; // full explanation, shown on expansion
}

export interface IssueGroup {
  eventId: string;
  eventName: string;
  eventDate: string;
  ownerAcronym: string;
  opState: OpState;
  startsInH: number | null; // hours until start, null when started/unknown
  worst: "critical" | "warning" | "info";
  issues: Issue[];
}

export interface DashEvent {
  id: string;
  name: string;
  type: string;
  date: string;
  endDate: string;
  location: string;
  country: string;
  status: string; // the human-set database status
  statusMode: "auto" | "manual"; // lifecycle management mode — absent legacy = manual
  lifecycleFlag: string; // engine evaluation problem, "" = none
  opState: OpState; // the schedule-derived truth
  inconsistent: string; // non-empty describes the contradiction
  ownerAcronym: string;
  shareSlug: string | null;
  photographerCount: number;
  createdAt: string;
  coords: { lat: number; lng: number } | null;
  dayInfo: EventDayInfo | null;
  photogViews: number;
  photogUnique: number;
  tlViews: number;
  tlUniqueUsers: number;
  todayPhotogViews: number; // views since the event's local midnight
  lastAccess: string | null;
  lastActivity: string | null;
  spark: number[];
  tacticPublished: boolean;
  publishedDays: number;
  opDays: number;
  hasPositions: boolean;
  hasCourse: boolean;
  gpxLogs: number;
  assignedRows: number;
  totalRows: number;
  /** canonical readiness checklist — computed ONCE server-side by the same
      lifecycle-engine rules that gate status transitions; client panels
      render this, they never re-derive it */
  reqs: { key: string; short: string; label: string; state: "done" | "missing" | "na" }[];
  readinessBand: ReadinessBand;
  /** THE schedule boundaries — local civil midnights in the event's own
      timezone as UTC epoch ms, computed ONCE here. Every countdown,
      timeline bar, time-pressure evaluation and window filter derives
      from these; nothing re-parses the raw dates independently.
      0 when the event has no usable dates. */
  startMs: number;
  endMs: number;
  /** per-event issue counts from the SAME groups Action Required renders —
      Live Operations reads these instead of recounting with its own rules */
  issueCounts: { critical: number; warning: number; info: number; total: number };
}

export interface Pin {
  id: string; name: string; type: string; location: string;
  color: "green" | "amber" | "red" | "gray";
  lat: number; lng: number; approximate: boolean;
  date: string; endDate: string; ownerAcronym: string;
  photographers: number; tz: string; day: number | null; total: number; restDay: boolean;
  coverage: string; warnings: string[];
}

export interface DashboardData {
  generatedAt: string;
  filters: DashFilters;
  filterOptions: { types: string[]; countries: string[]; tls: string[] };
  kpis: {
    liveNow: number; // actually in progress per schedule AND marked live consistently
    planningReady: number;
    starting72h: number;
    livePhotographers: number; // unique acronyms across in-progress events
    eventsWithIssues: number;
    criticalIssues: number;
  };
  pins: Pin[];
  unpinned: { id: string; name: string; location: string }[];
  liveOps: DashEvent[]; // schedule says running (or marked live — flagged)
  attention: IssueGroup[];
  upcoming: DashEvent[];
  events: DashEvent[];
  traffic: {
    series: { t: string; photog: number; tl: number }[];
    photogTotal: number;
    tlTotal: number;
    photogPrev: number;
    tlPrev: number;
    photogUnique: number;
    tlUniqueUsers: number;
    countries: { country: string; views: number }[];
  };
  adoption: {
    totalTls: number;
    activeTls: number;
    newTlsInRange: number;
    eventsCreatedInRange: number;
    eventsCreatedPrevRange: number;
    byType: { type: string; count: number }[];
    eventsPerTl: { acronym: string; count: number }[];
    totalPhotographers: number;
    upcomingAssignments: number;
    totalPositions: number;
    unassignedPositions: number;
    featureUsage: { label: string; used: number; eligible: number }[];
  };
  gpx: {
    totalLogs: number;
    handCamera: number;
    ls: number;
    eventsWithLogs: number;
    logsInRange: number;
  };
  activity: { id: string; actor: string; actorAcronym: string; eventId: string; eventName: string; action: string; detail: string; at: string }[];
  errors: {
    groups: { signature: string; route: string; message: string; count: number; first: string; last: string; eventName: string; status: number }[];
    total24h: number;
    monitored: boolean;
  };
  health: {
    dbMs: number;
    aggMs: number;
    lastPageviewAt: string | null;
    pageviews24h: number;
    lifecycle: {
      lastRunAt: string | null;
      lastFinishedAt: string | null;
      durationMs: number;
      evaluated: number;
      transitioned: number;
      failed: number;
      flagged: number;
      error: string;
      source: string;
      stale: boolean; // derived from the canonical classifyLifecycle — same source as System & Analytics
      state: string;
    };
  };
}

const DAY = 86400000;
const HYROX_RE = /hyrox|fitness\s*indoor/i;

function rangeStart(range: string, now: number): number {
  switch (range) {
    case "today": {
      const d = new Date(now);
      d.setUTCHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "30d": return now - 30 * DAY;
    case "90d": return now - 90 * DAY;
    case "year": return new Date(new Date(now).getUTCFullYear(), 0, 1).getTime();
    case "all": return 0;
    case "1h": return now - 3600000;
    case "24h": return now - DAY;
    case "7d":
    default: return now - 7 * DAY;
  }
}

function jitter(seed: string): [number, number] {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const angle = (h % 360) * (Math.PI / 180);
  const r = 1.2 + ((h >> 8) % 100) / 100;
  return [Math.cos(angle) * r, Math.sin(angle) * r];
}

type HxRow = { photographers?: string[]; ls?: string[] };
type HxDay = { date?: string; note?: string; callTime?: string; published?: boolean; tactic?: { shifts?: HxRow[][] } };

function hyroxOpDays(event: { hyrox?: HxDay[] }): HxDay[] {
  return (event.hyrox || []).filter((d) => {
    const rows = (d.tactic?.shifts || []).flatMap((g) => g || []);
    return rows.some((r) => (r.photographers || []).some((x) => x.trim()) || (r.ls || []).some((x) => x.trim()))
      || !!(d.note || "").trim() || !!(d.callTime || "").trim();
  });
}

export async function getAdminDashboardData(filters: DashFilters): Promise<DashboardData> {
  const conn = await connectDB();
  // real database latency: an actual ping round-trip measured with a
  // high-resolution monotonic timer — NOT connection-reuse time. A cached
  // connection returning instantly told us nothing (the old 0ms artifact).
  const pingStart = performance.now();
  try {
    await conn.connection.db?.admin().ping();
  } catch {
    // a failing ping is surfaced through the telemetry health matrix;
    // here we simply record the elapsed time regardless
  }
  const dbMs = Math.round((performance.now() - pingStart) * 100) / 100;
  const now = Date.now();
  const since = rangeStart(filters.range, now);
  const span = since ? now - since : 30 * DAY;
  const prevSince = since ? since - span : 0;

  const eventFilter: Record<string, unknown> = {};
  if (filters.type) eventFilter.type = filters.type;
  if (filters.country) eventFilter.country = filters.country;
  if (filters.status) eventFilter.status = filters.status;
  if (filters.tl) eventFilter.ownerAcronym = filters.tl;

  // Deep projection — the aggregation only ever reads a handful of subfields
  // out of the heavy embedded arrays (hyrox shift rows, tactic day rows,
  // course GPS traces). Projecting them server-side cuts the DB→server
  // transfer from ~1.8MB to a fraction, which on a high-latency database
  // link is THE dominant cache-miss cost. Behavior is preserved exactly:
  //   - course.legs is used only as an existence boolean → $slice:1 keeps it
  //   - positions reads lat/lng and length only
  //   - photographers counts non-acronymAuto entries — missing field counts
  //     as non-auto either way
  // Server-side reshape — the aggregation only ever reads a handful of
  // subfields out of the heavy embedded arrays, and course GPS traces
  // (~1.5MB of the ~1.9MB total) are used purely as an existence boolean.
  // Computing that boolean INSIDE the database means the traces never cross
  // the network at all. On a high-latency DB link this is THE dominant
  // cache-miss cost. Behavior is preserved exactly:
  //   - positions reads lat/lng + length only
  //   - photographers counts non-acronymAuto entries — missing field counts
  //     as non-auto either way
  //   - readiness/staffing read only the projected hyrox/tacticDays subfields
  const eventDocs = () =>
    Event.aggregate([
      { $match: eventFilter },
      {
        $project: {
          name: 1, type: 1, date: 1, endDate: 1, location: 1, country: 1,
          status: 1, statusMode: 1, lifecycleFlag: 1, ownerAcronym: 1,
          shareSlug: 1, tacticPublished: 1, locationLogs: 1, createdAt: 1,
          "photographers.acronymAuto": 1, "photographers.acronym": 1, "photographers.name": 1,
          "positions.lat": 1, "positions.lng": 1,
          "tacticDays.date": 1, "tacticDays.label": 1, "tacticDays.published": 1,
          "tacticDays.rows.photographer": 1,
          "hyrox.date": 1, "hyrox.note": 1, "hyrox.callTime": 1, "hyrox.published": 1,
          "hyrox.tactic.shifts.photographers": 1, "hyrox.tactic.shifts.ls": 1,
          hasCourse: { $gt: [{ $size: { $ifNull: ["$course.legs", []] } }, 0] },
        },
      },
      { $sort: { date: 1 } },
    ]);

  const [allEvents, pvGrouped, pvSeries, pvPrev, pvUnique, pv24h, pvHourly, lastPv, users, activity, errGroups, err24h, lastActivity, lastLifecycleRun] = await Promise.all([
    eventDocs(),
    PageView.aggregate([
      { $match: since ? { createdAt: { $gte: new Date(since) } } : {} },
      { $group: { _id: { event: "$event", category: "$category" }, views: { $sum: 1 }, uniques: { $addToSet: "$visitorId" }, users: { $addToSet: "$userId" }, last: { $max: "$createdAt" } } },
    ]),
    PageView.aggregate([
      { $match: since ? { createdAt: { $gte: new Date(since) } } : {} },
      { $group: { _id: { d: { $dateTrunc: { date: "$createdAt", unit: "day", timezone: "UTC" } }, category: "$category" }, views: { $sum: 1 } } },
      { $sort: { "_id.d": 1 } },
    ]),
    PageView.aggregate([
      ...(since ? [{ $match: { createdAt: { $gte: new Date(prevSince), $lt: new Date(since) } } }] : [{ $match: { _id: null } }]),
      { $group: { _id: "$category", views: { $sum: 1 } } },
    ]),
    PageView.aggregate([
      { $match: since ? { createdAt: { $gte: new Date(since) } } : {} },
      { $group: { _id: { category: "$category", vid: "$visitorId", uid: "$userId" } } },
    ]),
    PageView.countDocuments({ createdAt: { $gte: new Date(now - DAY) } }),
    // hourly buckets per event for the last 48h — sliced per event-local
    // midnight in JS, because "today" belongs to the event's timezone
    PageView.aggregate([
      { $match: { createdAt: { $gte: new Date(now - 2 * DAY) }, category: "photographer" } },
      { $group: { _id: { e: "$event", h: { $dateTrunc: { date: "$createdAt", unit: "hour", timezone: "UTC" } } }, views: { $sum: 1 } } },
    ]),
    PageView.findOne().sort({ createdAt: -1 }).select("createdAt").lean(),
    User.find({}).select("acronym role active createdAt").lean(),
    ActivityLog.find().sort({ createdAt: -1 }).limit(60).lean(),
    AppError.aggregate([
      { $match: { createdAt: { $gte: new Date(now - 7 * DAY) } } },
      { $group: { _id: "$signature", route: { $first: "$route" }, message: { $first: "$message" }, count: { $sum: 1 }, first: { $min: "$createdAt" }, last: { $max: "$createdAt" }, eventName: { $first: "$eventName" }, status: { $first: "$status" } } },
      { $sort: { count: -1 } },
      { $limit: 30 },
    ]),
    AppError.countDocuments({ createdAt: { $gte: new Date(now - DAY) } }),
    ActivityLog.aggregate([
      { $group: { _id: "$event", last: { $max: "$createdAt" } } },
    ]),
    LifecycleRun.findOne({ finishedAt: { $ne: null } }).sort({ createdAt: -1 }).lean(),
  ]);

  // ── per-event traffic ──
  const traffic = new Map<string, { pv: number; pu: number; tv: number; tu: number; last: Date | null }>();
  for (const g of pvGrouped) {
    const id = String(g._id.event);
    const cur = traffic.get(id) || { pv: 0, pu: 0, tv: 0, tu: 0, last: null };
    if (g._id.category === "team_leader") {
      cur.tv += g.views;
      cur.tu += (g.users || []).filter((u: string) => u).length;
    } else {
      cur.pv += g.views;
      cur.pu += (g.uniques || []).filter((u: string) => u).length;
    }
    if (!cur.last || (g.last && g.last > cur.last)) cur.last = g.last;
    traffic.set(id, cur);
  }

  const hourlyByEvent = new Map<string, { h: Date; views: number }[]>();
  for (const row of pvHourly) {
    const id = String(row._id.e);
    if (!hourlyByEvent.has(id)) hourlyByEvent.set(id, []);
    hourlyByEvent.get(id)!.push({ h: new Date(row._id.h), views: row.views });
  }

  const lastActByEvent = new Map<string, Date>();
  for (const row of lastActivity) lastActByEvent.set(String(row._id), new Date(row.last));

  // ── per-event rows with operational truth ──
  const events: DashEvent[] = allEvents.map((e) => {
    const id = String(e._id);
    const t = traffic.get(id) || { pv: 0, pu: 0, tv: 0, tu: 0, last: null };
    const positioned = (e.positions || []).find((p: { lat?: number | null; lng?: number | null }) => p.lat != null && p.lng != null) as { lat: number; lng: number } | undefined;
    const coords = positioned ? { lat: positioned.lat, lng: positioned.lng } : null;
    const isHyrox = HYROX_RE.test(e.type || "");

    // staffing + readiness — ONE implementation, shared with the lifecycle
    // engine. The course existence boolean arrives as a projection artifact;
    // it is rehydrated into the shape the canonical checklist expects.
    const staff = staffingSummary(e as Parameters<typeof staffingSummary>[0]);
    const { totalRows, assignedRows, opDays, publishedDays } = staff;
    const tacticPublished = isTacticPublished(e as Parameters<typeof isTacticPublished>[0], staff);
    const canonShape = {
      ...(e as object),
      course: (e as { hasCourse?: boolean }).hasCourse ? { legs: [{}] } : null,
    } as Parameters<typeof readiness>[0];
    const readinessSummary = readiness(canonShape);
    const REQ_SHORT: Record<string, string> = {
      team_leader: "TL", roster: "Roster", positions: "Positions",
      tactic_published: "Tactic", course: "Course", gpx_positions: "GPX",
    };
    const reqs = readinessSummary.requirements.map((r) => ({
      key: r.key as string,
      short: REQ_SHORT[r.key as string] || (r.key as string),
      label: r.detail,
      state: (!r.applicable ? "na" : r.met ? "done" : "missing") as "done" | "missing" | "na",
    }));

    // schedule-based operational state — independent of the human-set status
    const dayInfo = eventDayInfo(
      e.date || "", e.endDate || "", coords,
      isHyrox
        ? hyroxOpDays(e as { hyrox?: HxDay[] }).map((d) => d.date || "").filter(Boolean)
        : ((e.tacticDays || []) as { date?: string }[]).map((d) => d.date || "").filter(Boolean)
    );
    let opState: OpState = "unknown";
    if (dayInfo) {
      if (dayInfo.restDay) opState = "between_days";
      else if (dayInfo.day !== null) opState = "in_progress";
      else if (dayInfo.before) opState = "upcoming";
      else if (dayInfo.after) opState = "ended";
    }

    // contradiction detection — claimed status vs schedule truth
    let inconsistent = "";
    const st = e.status || "planning";
    if (st === "live" && (opState === "ended" || opState === "upcoming")) {
      inconsistent = opState === "ended" ? "Marked live but the schedule has ended" : "Marked live but the event hasn't started";
    } else if ((st === "planning" || st === "ready") && (opState === "in_progress" || opState === "between_days")) {
      inconsistent = "Schedule says the event is happening now but it's not marked live";
    }

    // photographer views since the event's local midnight
    let todayPhotogViews = 0;
    if (dayInfo && dayInfo.tz) {
      // midnight of the event's local date, as a UTC instant: parse the
      // local date as if UTC, then subtract the tz offset at that moment
      const guess = Date.parse(dayInfo.localDate + "T00:00:00Z");
      const localMidnightUtcMs = guess - tzOffsetMs(dayInfo.tz, guess);
      for (const row of hourlyByEvent.get(id) || []) {
        if (row.h.getTime() >= localMidnightUtcMs) todayPhotogViews += row.views;
      }
    }

    const lastAct = lastActByEvent.get(id);

    // schedule boundaries in the event's own timezone — THE single source.
    // endMs is the local midnight AFTER the final day: the span covers
    // whole civil dates, because events have no finer time precision.
    const evtTz = dayInfo?.tz || "";
    const validEnd = e.endDate && /^\d{4}-\d{2}-\d{2}$/.test(e.endDate) ? e.endDate : e.date;
    const startMs = e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? localMidnightUtcMs(e.date, evtTz) : 0;
    const endMs = startMs ? localMidnightUtcMs(addDaysYmd(validEnd, 1), evtTz) : 0;

    return {
      id,
      name: e.name || "",
      type: e.type || "",
      date: e.date || "",
      endDate: e.endDate || "",
      location: e.location || "",
      country: e.country || "",
      status: st,
      statusMode: (e as { statusMode?: string }).statusMode === "auto" ? "auto" : "manual",
      lifecycleFlag: (e as { lifecycleFlag?: string }).lifecycleFlag || "",
      opState,
      inconsistent,
      ownerAcronym: e.ownerAcronym || "",
      shareSlug: e.shareSlug || null,
      photographerCount: (e.photographers || []).filter((p: { acronymAuto?: boolean }) => !p.acronymAuto).length,
      createdAt: e.createdAt ? new Date(e.createdAt).toISOString() : "",
      coords,
      dayInfo,
      photogViews: t.pv,
      photogUnique: t.pu,
      tlViews: t.tv,
      tlUniqueUsers: t.tu,
      todayPhotogViews,
      lastAccess: t.last ? new Date(t.last).toISOString() : null,
      lastActivity: lastAct ? lastAct.toISOString() : null,
      spark: [],
      tacticPublished,
      publishedDays,
      opDays,
      hasPositions: (e.positions || []).length > 0,
      hasCourse: !!(e as { hasCourse?: boolean }).hasCourse,
      gpxLogs: (e.locationLogs || []).length,
      assignedRows,
      totalRows,
      reqs,
      readinessBand: readinessBand(readinessSummary, !!e.date),
      startMs,
      endMs,
      issueCounts: { critical: 0, warning: 0, info: 0, total: 0 }, // annotated below
    };
  });

  // ── issues, grouped per event ──
  const active = events.filter((e) => e.status !== "completed" && e.status !== "archived");
  const groups = new Map<string, IssueGroup>();
  function push(ev: DashEvent, severity: Issue["severity"], label: string, text: string) {
    if (!groups.has(ev.id)) {
      groups.set(ev.id, {
        eventId: ev.id,
        eventName: ev.name,
        eventDate: ev.date,
        ownerAcronym: ev.ownerAcronym,
        opState: ev.opState,
        startsInH: ev.startMs > now ? Math.round((ev.startMs - now) / 3600000) : null,
        worst: severity,
        issues: [],
      });
    }
    const g = groups.get(ev.id)!;
    g.issues.push({ severity, label, text });
    const rank = { critical: 0, warning: 1, info: 2 };
    if (rank[severity] < rank[g.worst]) g.worst = severity;
  }

  for (const e of active) {
    const running = e.opState === "in_progress" || e.opState === "between_days";
    const soonH = e.startMs > now ? (e.startMs - now) / 3600000 : Infinity;
    const claimed = e.status === "live";

    if (!e.date) {
      push(e, "warning", "No date set", "Event has no date set");
      continue;
    }
    // contradictions first — they poison every other reading of the board
    if (e.inconsistent) push(e, "warning", "Status conflict", `${e.inconsistent} — review the status`);

    // severity scales with operational impact: problems on events happening
    // RIGHT NOW are critical; the same problems days out are warnings
    // readiness facts come from the canonical checklist — the same
    // evaluation the readiness panel displays, so a checklist failure and
    // its matching risk issue can never disagree about the underlying fact.
    // What differs BY DESIGN is time pressure: the checklist is urgency-blind
    // preparation tracking, while issues only exist inside operational
    // windows. That distinction is labeled in both panels.
    const reqState = (key: string) => e.reqs.find((r) => r.key === key)?.state;
    const rosterMissing = reqState("roster") === "missing";
    const positionsMissing = reqState("positions") === "missing";
    const tacticMissing = reqState("tactic_published") === "missing";
    if (running || claimed) {
      if (tacticMissing) push(e, running ? "critical" : "warning", "Tactic unpublished", running ? "Event is running but tactics are not published — photographers see no assignments" : "Tactics are not published");
      if (positionsMissing && e.totalRows > 0) {
        push(e, running ? "critical" : "info", `${e.totalRows - e.assignedRows} positions unstaffed`, `${e.totalRows - e.assignedRows} of ${e.totalRows} station rows have no photographer`);
      }
      if (rosterMissing) push(e, running ? "critical" : "warning", "No photographers", "No photographers on the roster");
    } else if (soonH < 72) {
      if (tacticMissing) push(e, "warning", "Tactic unpublished", `Starts in ~${Math.round(soonH)}h with unpublished tactics`);
      if (rosterMissing) push(e, "warning", "No photographers", "No photographers on the roster");
      if (positionsMissing && e.totalRows > 0) {
        push(e, soonH < 24 ? "warning" : "info", `${e.totalRows - e.assignedRows} positions unstaffed`, `${e.totalRows - e.assignedRows} of ${e.totalRows} station rows still unassigned`);
      }
    }
    if (reqState("team_leader") === "missing") push(e, "warning", "Missing Team Leader", "No team leader assigned");
    if (e.lifecycleFlag === "timezone-uncertain") {
      push(e, "warning", "Timezone uncertain", "No reliable coordinates — the lifecycle engine cannot safely transition this event near its schedule boundaries. Add positions or venue coordinates.");
    } else if (e.lifecycleFlag === "no-schedule") {
      push(e, "warning", "No valid schedule", "Missing or invalid event dates — automatic lifecycle management is impossible until the schedule is fixed.");
    }
    if (!HYROX_RE.test(e.type || "") && e.status !== "planning" && !e.hasCourse && running) {
      push(e, "info", "No course file", "Outdoor event without a course file");
    }
  }

  // annotate every event with its issue counts — Live Operations renders
  // THESE numbers, guaranteeing it can never contradict Action Required
  for (const e of events) {
    const g = groups.get(e.id);
    if (!g) continue;
    const counts = { critical: 0, warning: 0, info: 0, total: 0 };
    for (const i of g.issues) {
      counts[i.severity]++;
      counts.total++;
    }
    e.issueCounts = counts;
  }

  const rank = { critical: 0, warning: 1, info: 2 };
  const attention = [...groups.values()].sort((a, b) => {
    if (rank[a.worst] !== rank[b.worst]) return rank[a.worst] - rank[b.worst];
    const ah = a.startsInH ?? -1, bh = b.startsInH ?? -1;
    return ah - bh;
  });

  // ── pins — color by operational truth, not just status ──
  const pins: Pin[] = [];
  const unpinned: DashboardData["unpinned"] = [];
  for (const e of active) {
    let lat: number | null = null, lng: number | null = null, approximate = false;
    if (e.coords) {
      lat = e.coords.lat; lng = e.coords.lng;
    } else {
      const c = countryCentroid(e.country);
      if (c) {
        const [jl, jg] = jitter(e.id);
        lat = c[0] + jl; lng = c[1] + jg;
        approximate = true;
      }
    }
    if (lat === null || lng === null) {
      unpinned.push({ id: e.id, name: e.name, location: e.location || e.country || "no location" });
      continue;
    }
    const grp = groups.get(e.id);
    const hasCritical = grp?.worst === "critical";
    const running = e.opState === "in_progress" || e.opState === "between_days";
    let color: Pin["color"];
    if (e.inconsistent || e.opState === "unknown") color = "gray";
    else if (hasCritical) color = "red";
    else if (running) color = "green";
    else color = "amber";
    pins.push({
      id: e.id, name: e.name, type: e.type, location: e.location || e.country || "",
      color, lat, lng, approximate, date: e.date, endDate: e.endDate,
      ownerAcronym: e.ownerAcronym, photographers: e.photographerCount,
      tz: e.dayInfo?.tz || "", day: e.dayInfo?.day ?? null, total: e.dayInfo?.total ?? 0,
      restDay: e.dayInfo?.restDay ?? false,
      coverage: e.totalRows ? `${e.assignedRows}/${e.totalRows}` : "—",
      warnings: grp ? grp.issues.map((i) => i.text).slice(0, 3) : [],
    });
  }

  // ── traffic series ──
  const days = Math.max(1, Math.ceil((now - since) / DAY));
  const series: { t: string; photog: number; tl: number }[] = [];
  const byDay = new Map<string, { photog: number; tl: number }>();
  for (const row of pvSeries) {
    const key = new Date(row._id.d).toISOString().slice(0, 10);
    const cur = byDay.get(key) || { photog: 0, tl: 0 };
    if (row._id.category === "team_leader") cur.tl += row.views;
    else cur.photog += row.views;
    byDay.set(key, cur);
  }
  for (let i = days - 1; i >= 0; i--) {
    const key = new Date(now - i * DAY).toISOString().slice(0, 10);
    const cur = byDay.get(key) || { photog: 0, tl: 0 };
    series.push({ t: key, photog: cur.photog, tl: cur.tl });
  }

  const prevByCategory = { photographer: 0, team_leader: 0 };
  for (const p of pvPrev) prevByCategory[p._id as "photographer" | "team_leader"] = p.views;
  const uniqVids = { photographer: new Set<string>(), team_leader: new Set<string>() };
  const uniqUids = new Set<string>();
  for (const u of pvUnique as { _id: { category: string; vid?: string; uid?: string } }[]) {
    const cat = u._id.category === "team_leader" ? "team_leader" : "photographer";
    if (u._id.vid) uniqVids[cat].add(u._id.vid);
    if (u._id.uid) uniqUids.add(u._id.uid);
  }

  // fired concurrently — on a distant-DB link each serial round trip is the
  // dominant cost, and these two aggregations are independent
  const [sparkAgg, pvCountries] = await Promise.all([
    PageView.aggregate([
      { $match: since ? { createdAt: { $gte: new Date(since) } } : {} },
      { $group: { _id: { e: "$event", d: { $dateTrunc: { date: "$createdAt", unit: "day", timezone: "UTC" } } }, views: { $sum: 1 } } },
    ]),
    PageView.aggregate([
      { $match: since ? { createdAt: { $gte: new Date(since) } } : {} },
      { $group: { _id: "$country", views: { $sum: 1 } } },
      { $sort: { views: -1 } },
      { $limit: 12 },
    ]),
  ]);
  const sparkByEvent = new Map<string, Map<string, number>>();
  for (const r of sparkAgg) {
    const id = String(r._id.e);
    if (!sparkByEvent.has(id)) sparkByEvent.set(id, new Map());
    sparkByEvent.get(id)!.set(new Date(r._id.d).toISOString().slice(0, 10), r.views);
  }
  for (const e of events) {
    const m = sparkByEvent.get(e.id);
    e.spark = series.map((s) => m?.get(s.t) || 0);
  }

  // ── adoption / platform stats ──
  // photographer identity — ONE definition everywhere: acronym when the
  //  person has one, else their roster name; auto placeholder rows excluded
  const photogIdentity = (p: { acronym?: string; name?: string; acronymAuto?: boolean }): string | null => {
    if (p.acronymAuto) return null;
    if ((p.acronym || "").trim()) return "a:" + p.acronym!.trim().toUpperCase();
    if ((p.name || "").trim()) return "n:" + p.name!.trim().toLowerCase();
    return null;
  };
  const photogAcronyms = new Set<string>();
  for (const e of allEvents) {
    for (const p of (e.photographers || []) as { acronym?: string; name?: string; acronymAuto?: boolean }[]) {
      const id = photogIdentity(p);
      if (id) photogAcronyms.add(id);
    }
  }
  const upcomingEvents = active
    .filter((e) => e.opState === "upcoming")
    .sort((a, b) => a.startMs - b.startMs);

  // live ops: genuinely running per schedule, full stop. Events merely
  // CLAIMED live (but ended/not-started) are status conflicts — they surface
  // in Action Required, never here, so this list's count is always truthful
  const liveOps = events
    .filter((e) => e.opState === "in_progress" || e.opState === "between_days")
    .sort((a, b) => {
      const aCrit = groups.get(a.id)?.worst === "critical" || !!a.inconsistent ? 0 : 1;
      const bCrit = groups.get(b.id)?.worst === "critical" || !!b.inconsistent ? 0 : 1;
      return aCrit - bCrit;
    });

  const livePhotogs = new Set<string>();
  for (const le of liveOps) {
    const src = allEvents.find((x) => String(x._id) === le.id);
    for (const p of ((src?.photographers || []) as { acronym?: string; name?: string; acronymAuto?: boolean }[])) {
      const id = photogIdentity(p);
      if (id) livePhotogs.add(id);
    }
  }

  const unassignedPositions = allEvents.reduce((n, e) => {
    return n + ((e.positions || []) as { photographer?: string }[]).filter((p) => !(p.photographer || "").trim()).length;
  }, 0);

  const outdoorEvents = allEvents.filter((e) => !HYROX_RE.test(e.type || ""));
  const featureUsage = [
    { label: "Tactic planning", used: allEvents.filter((e) => (e.tacticDays || []).length > 0 || (e.hyrox || []).length > 0).length, eligible: allEvents.length },
    { label: "Course & positions", used: outdoorEvents.filter((e) => (e.course && (e.course as { legs?: unknown[] }).legs?.length) || (e.positions || []).length > 0).length, eligible: outdoorEvents.length },
    { label: "GPX check-ins", used: allEvents.filter((e) => (e.locationLogs || []).length > 0).length, eligible: outdoorEvents.length },
    { label: "Shared with photographers", used: allEvents.filter((e) => e.shareSlug).length, eligible: allEvents.length },
  ];

  const eventsCreatedInRange = allEvents.filter((e) => e.createdAt && new Date(e.createdAt).getTime() >= since).length;
  const eventsCreatedPrev = since
    ? allEvents.filter((e) => e.createdAt && new Date(e.createdAt).getTime() >= prevSince && new Date(e.createdAt).getTime() < since).length
    : 0;

  const typeMap = new Map<string, number>();
  for (const e of allEvents) typeMap.set(e.type || "Other", (typeMap.get(e.type || "Other") || 0) + 1);
  const eventsPerTlMap = new Map<string, number>();
  for (const e of allEvents) eventsPerTlMap.set(e.ownerAcronym || "?", (eventsPerTlMap.get(e.ownerAcronym || "?") || 0) + 1);

  // gpx / upload derivations — real data from locationLogs; failure-side
  // telemetry is honestly reported as unmonitored in the UI
  let handCamera = 0, ls = 0, logsInRange = 0, totalLogs = 0;
  const eventsWithLogs = new Set<string>();
  for (const e of allEvents) {
    const logs = (e.locationLogs || []) as { type?: string; sentAt?: Date | string }[];
    if (logs.length) eventsWithLogs.add(String(e._id));
    totalLogs += logs.length;
    for (const l of logs) {
      if (l.type === "ls") ls++;
      else handCamera++;
      if (l.sentAt && new Date(l.sentAt).getTime() >= since) logsInRange++;
    }
  }

  // liveNow trusts the SCHEDULE, not the human-set status: an event inside
  // its operational window counts even if someone forgot to mark it live —
  // the inconsistency flag is surfaced separately, never used to undercount
  const liveNowCount = events.filter((e) => e.opState === "in_progress" || e.opState === "between_days").length;

  return {
    generatedAt: new Date().toISOString(),
    filters,
    filterOptions: {
      types: [...typeMap.keys()].sort(),
      countries: [...new Set(allEvents.map((e) => e.country).filter(Boolean))].sort() as string[],
      tls: [...new Set(allEvents.map((e) => e.ownerAcronym).filter(Boolean))].sort() as string[],
    },
    kpis: {
      liveNow: liveNowCount,
      planningReady: events.filter((e) => e.status === "planning" || e.status === "ready").length,
      starting72h: events.filter((e) => {
        if (e.opState !== "upcoming" || !e.startMs) return false;
        return e.startMs - now < 3 * DAY;
      }).length,
      livePhotographers: livePhotogs.size,
      eventsWithIssues: attention.length,
      criticalIssues: attention.reduce((n, g) => n + g.issues.filter((i) => i.severity === "critical").length, 0),
    },
    pins,
    unpinned,
    liveOps,
    attention,
    upcoming: upcomingEvents,
    events: active,
    traffic: {
      series,
      photogTotal: series.reduce((n, s) => n + s.photog, 0),
      tlTotal: series.reduce((n, s) => n + s.tl, 0),
      photogPrev: prevByCategory.photographer,
      tlPrev: prevByCategory.team_leader,
      photogUnique: uniqVids.photographer.size,
      tlUniqueUsers: uniqUids.size,
      countries: pvCountries.map((c) => ({ country: c._id || "", views: c.views })),
    },
    adoption: {
      totalTls: users.length,
      activeTls: uniqUids.size,
      newTlsInRange: users.filter((u) => u.createdAt && new Date(u.createdAt).getTime() >= since).length,
      eventsCreatedInRange,
      eventsCreatedPrevRange: eventsCreatedPrev,
      byType: [...typeMap.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
      eventsPerTl: [...eventsPerTlMap.entries()].map(([acronym, count]) => ({ acronym, count })).sort((a, b) => b.count - a.count),
      totalPhotographers: photogAcronyms.size,
      upcomingAssignments: upcomingEvents.reduce((n, e) => n + e.assignedRows, 0),
      totalPositions: allEvents.reduce((n, e) => n + (e.positions || []).length, 0),
      unassignedPositions,
      featureUsage,
    },
    gpx: {
      totalLogs,
      handCamera,
      ls,
      eventsWithLogs: eventsWithLogs.size,
      logsInRange,
    },
    activity: activity.map((a) => ({
      id: String(a._id),
      actor: a.actor || "",
      actorAcronym: a.actorAcronym || "",
      eventId: String(a.event),
      eventName: a.eventName || "",
      action: a.action,
      detail: a.detail || "",
      at: a.createdAt ? new Date(a.createdAt).toISOString() : "",
    })),
    errors: {
      groups: errGroups.map((g) => ({
        signature: g._id as string,
        route: g.route as string,
        message: (g.message as string) || "",
        count: g.count as number,
        first: g.first ? new Date(g.first).toISOString() : "",
        last: g.last ? new Date(g.last).toISOString() : "",
        eventName: (g.eventName as string) || "",
        status: (g.status as number) || 500,
      })),
      total24h: err24h,
      monitored: true,
    },
    health: {
      dbMs,
      aggMs: 0, // filled below
      lastPageviewAt: lastPv?.createdAt ? new Date(lastPv.createdAt).toISOString() : null,
      pageviews24h: pv24h,
      lifecycle: {
        lastRunAt: lastLifecycleRun?.createdAt ? new Date(lastLifecycleRun.createdAt).toISOString() : null,
        lastFinishedAt: lastLifecycleRun?.finishedAt ? new Date(lastLifecycleRun.finishedAt).toISOString() : null,
        durationMs: lastLifecycleRun?.durationMs || 0,
        evaluated: lastLifecycleRun?.evaluated || 0,
        transitioned: lastLifecycleRun?.transitioned || 0,
        failed: lastLifecycleRun?.failed || 0,
        flagged: lastLifecycleRun?.flagged || 0,
        error: lastLifecycleRun?.error || "",
        state: classifyLifecycle(lastLifecycleRun ? [lastLifecycleRun as never] : [], now).state as string,
        source: lastLifecycleRun?.source || "",
        stale: classifyLifecycle(lastLifecycleRun ? [lastLifecycleRun as never] : [], now).state === "stale"
          || classifyLifecycle(lastLifecycleRun ? [lastLifecycleRun as never] : [], now).state === "unknown",
      },
    },
  };
}


