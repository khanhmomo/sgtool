/**
 * SG-09 — event duplication, pure transformation logic.
 *
 * Copies selected sections of a source event into a new-event document shape:
 * day-relative data shifted by the civil-day offset between source and target
 * start dates, literal times preserved verbatim, live activity / publication /
 * concurrency metadata never carried over.
 *
 * Everything here is pure — no database, no storage. File-object cloning is
 * the API layer's job; this module only collects the referenced URLs.
 */

/** Strict YYYY-MM-DD that is also a real civil date (no Feb 30). */
export function validYmd(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** Civil day difference b−a in days (both strict YYYY-MM-DD). Timezone-immune:
    arithmetic on UTC noon of each civil date. */
export function civilDiffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** Shift a strict YYYY-MM-DD by n civil days. */
export function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Choose the calendar year for a year-less month/day label: the anchor's
    year, or the following one when that places the date closer to the anchor
    (events spanning New Year write "Jan 2" meaning the January they end in). */
function anchorYear(anchorYmd: string | undefined, month: number, day: number): number {
  const base = anchorYmd && validYmd(anchorYmd) ? Number(anchorYmd.split("-")[0]) : 2000;
  if (!anchorYmd || !validYmd(anchorYmd)) return base;
  const pivot = `${base}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!validYmd(pivot)) return base;
  // Drift of more than half a year backwards means the next year was meant.
  return civilDiffDays(anchorYmd, pivot) < -182 ? base + 1 : base;
}

/**
 * Shift one legacy free-text day label by `days` civil days, preserving the
 * written shape. Strict dates and "Oct 18"/"18 Oct" month-name formats move;
 * inherently relative labels ("Race day", "Day 2") need no shift and anything
 * else is uninterpretable, so both pass through verbatim. Times inside the
 * label are never touched — only a leading date token is rewritten.
 */
export function shiftDayLabel(text: unknown, days: number, anchorYmd?: string): string {
  const raw = typeof text === "string" ? text.trim() : "";
  if (!raw || !days) return typeof text === "string" ? text : "";
  // validYmd is a type predicate — test a copy so `raw` stays usable below.
  const strict: string = raw;
  if (validYmd(strict)) return shiftYmd(strict, days);

  const s = raw.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const monthFirst = s.match(/^([A-Za-z]+)\s+(\d{1,2})(?:\s+(\d{4}))?(.*)$/);
  const dayFirst = monthFirst ? null : s.match(/^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?(.*)$/);
  const monIdx = (name: string) => MONTH_NAMES.findIndex((m) => m.startsWith(name.toLowerCase()));

  if (monthFirst) {
    const mi = monIdx(monthFirst[1]);
    if (mi < 0) return raw;
    const year = monthFirst[3] ? Number(monthFirst[3]) : anchorYear(anchorYmd, mi + 1, Number(monthFirst[2]));
    const rest = monthFirst[4] || "";
    const ymd = shiftYmd(`${year}-${String(mi + 1).padStart(2, "0")}-${String(Number(monthFirst[2])).padStart(2, "0")}`, days);
    const [yy, mm, dd] = ymd.split("-");
    const mon = MONTH_SHORT[Number(mm) - 1];
    const base = `${mon} ${Number(dd)}`;
    return (monthFirst[3] ? `${base} ${yy}` : base) + rest;
  }
  if (dayFirst) {
    const mi = monIdx(dayFirst[2]);
    if (mi < 0) return raw;
    const year = dayFirst[3] ? Number(dayFirst[3]) : anchorYear(anchorYmd, mi + 1, Number(dayFirst[1]));
    const rest = dayFirst[4] || "";
    const ymd = shiftYmd(`${year}-${String(mi + 1).padStart(2, "0")}-${String(Number(dayFirst[1])).padStart(2, "0")}`, days);
    const [yy, mm, dd] = ymd.split("-");
    const mon = MONTH_SHORT[Number(mm) - 1];
    const base = `${Number(dd)} ${mon}`;
    return (dayFirst[3] ? `${base} ${yy}` : base) + rest;
  }
  return raw;
}

export interface DuplicateSections {
  info: boolean;
  briefing: boolean;
  roster: boolean;
  equipment: boolean;
  tactic: boolean;
  schedule: boolean;
  course: boolean;
  checklist: boolean;
}

export interface DuplicateOptions {
  name: string;
  date: string;
  endDate: string;
  sections: DuplicateSections;
}

export interface DuplicateDrop {
  kind: "tacticDay" | "hyroxDay";
  date: string;
  label: string;
}

export interface DuplicateResult {
  /** Partial event document — everything except owner/share fields, which the
      API layer sets. Plain JSON, no mongoose objects. */
  doc: Record<string, unknown>;
  summary: {
    dropped: DuplicateDrop[];
    copiedTacticDays: number;
    copiedHyroxDays: number;
    copiedPhotographers: number;
    copiedPositions: number;
    copiedScheduleItems: number;
    shiftedLabels: number;
    warnings: string[];
  };
  /** File URLs referenced by copied content (position scouting images and
      embedded file links) — the API layer clones these objects and rewrites
      the references before inserting. */
  fileUrls: string[];
}

/** Deep JSON copy that also strips SG-02 concurrency metadata recursively. */
function cleanCopy<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => cleanCopy(x)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (["_sid", "_key", "_v", "_w", "_m"].includes(k)) continue;
      out[k] = cleanCopy(val);
    }
    return out as T;
  }
  return v;
}

/** Collect file-object URLs (R2 public base or local /uploads/) found in any
    string inside the value. Matching is prefix-based; the API layer verifies
    each candidate against storage configuration before cloning. */
export function collectFileUrls(v: unknown, prefixes: string[], into = new Set<string>()): Set<string> {
  if (typeof v === "string") {
    for (const p of prefixes) {
      if (!p) continue;
      let idx = v.indexOf(p);
      while (idx >= 0) {
        const rest = v.slice(idx);
        // URL runs until whitespace or markdown/html delimiters
        const m = rest.match(/^[^\s)"'<>\]]+/);
        if (m) into.add(m[0].replace(/[.,;:!?]+$/, ""));
        idx = v.indexOf(p, idx + 1);
      }
    }
    return into;
  }
  if (Array.isArray(v)) { for (const x of v) collectFileUrls(x, prefixes, into); return into; }
  if (v && typeof v === "object") { for (const x of Object.values(v)) collectFileUrls(x, prefixes, into); }
  return into;
}

/** Replace occurrences of oldUrl with newUrl inside every string of the value. */
export function rewriteUrls<T>(v: T, mapping: Map<string, string>): T {
  if (!mapping.size) return v;
  if (typeof v === "string") {
    let out: string = v;
    for (const [oldU, newU] of mapping) {
      if (out.includes(oldU)) out = out.split(oldU).join(newU);
    }
    return out as unknown as T;
  }
  if (Array.isArray(v)) return v.map((x) => rewriteUrls(x, mapping)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = rewriteUrls(val, mapping);
    return out as T;
  }
  return v;
}

/** Remove references that could not be cloned: exact-match array entries are
    dropped (position image lists) and inline occurrences in longer strings are
    blanked. Never leaves a copied event pointing at the source's storage. */
export function stripUrlRefs<T>(v: T, failed: Set<string>): T {
  if (!failed.size) return v;
  if (typeof v === "string") {
    let out: string = v;
    for (const u of failed) if (out.includes(u)) out = out.split(u).join("");
    return out as unknown as T;
  }
  if (Array.isArray(v)) {
    return v
      .filter((x) => !(typeof x === "string" && failed.has(x)))
      .map((x) => stripUrlRefs(x, failed)) as T;
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = stripUrlRefs(val, failed);
    return out as T;
  }
  return v;
}

interface DayLike {
  date?: string;
  endDate?: string;
  label?: string;
  published?: boolean;
  [k: string]: unknown;
}

/**
 * Copy day-indexed plans (tacticDays / hyrox) with civil-day shifting.
 * A day whose date sits inside the source event range is an event-relative
 * day: it only survives when the target range has room for the same offset,
 * otherwise it is dropped and reported. Days outside the source range or with
 * invalid/missing dates are categorical/arbitrary tabs — copied verbatim.
 */
function shiftDays<T extends DayLike>(
  days: T[],
  kind: "tacticDay" | "hyroxDay",
  offset: number | null,
  srcStart: string,
  srcDuration: number,
  targetDuration: number,
  dropped: DuplicateDrop[],
  warnings: string[],
  labelPrefix: string,
): T[] {
  const out: T[] = [];
  for (const day of days) {
    const copy = cleanCopy(day) as T;
    delete copy.published;
    if (!validYmd(copy.date) || offset === null) {
      if (validYmd(copy.date) && offset === null) {
        warnings.push(`${labelPrefix} day ${copy.date} could not be shifted because the source event has no valid start date — dates copied as written.`);
      }
      out.push(copy);
      continue;
    }
    const rel = civilDiffDays(srcStart, copy.date);
    if (rel >= 0 && rel < srcDuration) {
      if (rel >= targetDuration) {
        dropped.push({ kind, date: copy.date, label: (copy.label as string) || copy.date });
        continue;
      }
      copy.date = shiftYmd(copy.date, offset);
      if (validYmd(copy.endDate)) {
        copy.endDate = shiftYmd(copy.endDate as string, offset);
        if ((copy.endDate as string) < copy.date) copy.endDate = copy.date;
      } else {
        delete copy.endDate;
      }
    }
    out.push(copy);
  }
  return out;
}

/** Build the new event's content from a plain source event object. */
export function buildDuplicatedEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  source: Record<string, any>,
  opts: DuplicateOptions,
  /** Public base URL of the R2 file host ("" when unconfigured) — copied
      content is scanned for file references under it and local /uploads/. */
  fileBasePrefixes: string[] = ["/uploads/"],
): DuplicateResult {
  const warnings: string[] = [];
  const dropped: DuplicateDrop[] = [];
  const s = opts.sections;
  const doc: Record<string, unknown> = {
    name: opts.name,
    type: typeof source.type === "string" && source.type.trim() ? source.type : "Triathlon",
    date: opts.date,
    endDate: opts.endDate || "",
    // structural defaults — never inherited from the source's lifecycle
    location: "", country: "", organizer: "", website: "",
    venue: {}, hotels: [], bestof: null, briefing: "", transport: [],
    schedule: [], contacts: [], photographers: [], positions: [],
    locationLogs: [], preSpots: [], tactic: [], tacticDays: [],
    hyrox: null, course: null, documents: [], checklist: [],
    cameraCheck: {}, notes: "",
    tacticPublished: false,
  };

  const srcDate = validYmd(source.date) ? (source.date as string) : "";
  const srcEnd = validYmd(source.endDate) && source.endDate >= srcDate ? (source.endDate as string) : srcDate;
  const targetEnd = validYmd(opts.endDate) && opts.endDate >= opts.date ? opts.endDate : opts.date;
  const srcDuration = srcDate ? civilDiffDays(srcDate, srcEnd) + 1 : 1;
  const targetDuration = civilDiffDays(opts.date, targetEnd) + 1;
  const offset = srcDate ? civilDiffDays(srcDate, opts.date) : null;
  if (!srcDate) warnings.push("The source event has no valid start date — day-specific dates are copied as written, not shifted.");

  if (s.info) {
    for (const k of ["location", "country", "organizer", "website", "notes"] as const) {
      if (typeof source[k] === "string") doc[k] = source[k];
    }
    doc.venue = cleanCopy(source.venue && typeof source.venue === "object" ? source.venue : {});
    doc.hotels = cleanCopy(Array.isArray(source.hotels) ? source.hotels : []);
    doc.contacts = cleanCopy(Array.isArray(source.contacts) ? source.contacts : []);
    doc.transport = (Array.isArray(source.transport) ? cleanCopy(source.transport) : []).map((t: { date?: string }) =>
      offset !== null && validYmd(t?.date) ? { ...t, date: shiftYmd(t.date as string, offset) } : t
    );
  }

  if (s.briefing && typeof source.briefing === "string") doc.briefing = source.briefing;

  if (s.roster) {
    const roster = cleanCopy(Array.isArray(source.photographers) ? source.photographers : []);
    doc.photographers = s.equipment
      ? roster
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      : roster.map((p: Record<string, unknown>) => { const { cameras, lenses, flashes, remoteCamera, ...rest } = p; return rest; });
  }

  let shiftedLabels = 0;
  if (s.schedule) {
    doc.schedule = (Array.isArray(source.schedule) ? cleanCopy(source.schedule) : []).map((item: { day?: string }) => {
      if (offset === null || !item || typeof item.day !== "string" || !item.day.trim()) return item;
      const shifted = shiftDayLabel(item.day, offset, srcDate);
      if (shifted !== item.day.trim()) shiftedLabels++;
      return { ...item, day: shifted };
    });
  }

  if (s.tactic) {
    doc.tactic = cleanCopy(Array.isArray(source.tactic) ? source.tactic : []);
    doc.tacticManaged = !!source.tacticManaged;
    const days = Array.isArray(source.tacticDays) ? (source.tacticDays as DayLike[]) : [];
    doc.tacticDays = srcDate
      ? shiftDays(days, "tacticDay", offset, srcDate, srcDuration, targetDuration, dropped, warnings, "Tactic")
      : days.map((d) => { const c = cleanCopy(d); delete c.published; return c; });
    if (Array.isArray(source.hyrox)) {
      const hx = source.hyrox as DayLike[];
      doc.hyrox = srcDate
        ? shiftDays(hx, "hyroxDay", offset, srcDate, srcDuration, targetDuration, dropped, warnings, "HYROX")
        : hx.map((d) => { const c = cleanCopy(d); delete c.published; return c; });
    } else {
      doc.hyrox = source.hyrox == null ? null : [];
    }
  }

  if (s.course) {
    doc.positions = cleanCopy(Array.isArray(source.positions) ? source.positions : []);
    doc.preSpots = cleanCopy(Array.isArray(source.preSpots) ? source.preSpots : []);
    doc.course = source.course && typeof source.course === "object" ? cleanCopy(source.course) : null;
  }

  if (s.checklist) {
    doc.checklist = (Array.isArray(source.checklist) ? cleanCopy(source.checklist) : []).map(
      (g: { items?: { done?: boolean }[] }) => ({
        ...g,
        items: (g.items || []).map((it) => ({ ...it, done: false })),
      })
    );
  }

  const fileUrls = [...collectFileUrls(doc, fileBasePrefixes.filter(Boolean))];

  return {
    doc,
    summary: {
      dropped,
      copiedTacticDays: (doc.tacticDays as unknown[]).length,
      copiedHyroxDays: Array.isArray(doc.hyrox) ? (doc.hyrox as unknown[]).length : 0,
      copiedPhotographers: (doc.photographers as unknown[]).length,
      copiedPositions: (doc.positions as unknown[]).length,
      copiedScheduleItems: (doc.schedule as unknown[]).length,
      shiftedLabels,
      warnings,
    },
    fileUrls,
  };
}
