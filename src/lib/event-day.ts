import tzLookup from "tz-lookup";

/**
 * Timezone-aware event-day calculation.
 *
 * Rules (per operations spec):
 * - Event days are INCLUSIVE local calendar dates in the EVENT's timezone —
 *   never the viewer's and never the server's.
 * - The timezone comes from the event's own coordinates (tz-lookup on the
 *   first positioned spot). When no coordinates exist we cannot know the
 *   local civil date reliably — the result is marked approximate rather
 *   than silently guessing.
 * - Events with explicit tactic day tabs that have non-consecutive dates
 *   treat the gaps as rest days — the operational day counts only dates
 *   that are actual event days.
 */

export interface EventDayInfo {
  /** 1-based current operational day, null when outside the event range */
  day: number | null;
  /** total operational days */
  total: number;
  /** true when today's local date isn't an operational day but the event is live */
  restDay: boolean;
  /** IANA timezone used, empty when it couldn't be determined */
  tz: string;
  /** true when the timezone fell back to UTC for lack of coordinates */
  approximate: boolean;
  /** the event's local calendar date right now, YYYY-MM-DD */
  localDate: string;
  before: boolean;
  after: boolean;
}

function ymdInTz(now: Date, tz: string): string {
  // en-CA gives YYYY-MM-DD directly
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function parseYmd(s: string): number {
  // day-number for calendar arithmetic — noon-parse per project date rules
  return Math.floor(new Date(s + "T12:00:00Z").getTime() / 86400000);
}

export function eventDayInfo(
  date: string,
  endDate: string,
  coords: { lat: number; lng: number } | null,
  tacticDates?: string[],
  now: Date = new Date()
): EventDayInfo | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const end = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : date;

  let tz = "UTC";
  let approximate = true;
  if (coords) {
    try {
      tz = tzLookup(coords.lat, coords.lng);
      approximate = false;
    } catch {
      // tz-lookup throws outside land polygons — stay approximate
    }
  }

  const localDate = ymdInTz(now, tz);
  const todayNum = parseYmd(localDate);
  const startNum = parseYmd(date);
  const endNum = parseYmd(end);

  const empty: EventDayInfo = { day: null, total: 0, restDay: false, tz, approximate, localDate, before: false, after: false };
  if (todayNum < startNum) return { ...empty, total: endNum - startNum + 1, before: true };
  if (todayNum > endNum) return { ...empty, total: endNum - startNum + 1, after: true };

  // Explicit operational schedule: use the tactic day dates when they cover
  // the range — gaps between them are rest days, not operational days.
  const opDates = (tacticDates || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= date && d <= end).sort();
  if (opDates.length > 1) {
    const idx = opDates.indexOf(localDate);
    if (idx >= 0) {
      return { day: idx + 1, total: opDates.length, restDay: false, tz, approximate, localDate, before: false, after: false };
    }
    return { day: null, total: opDates.length, restDay: true, tz, approximate, localDate, before: false, after: false };
  }

  return {
    day: todayNum - startNum + 1,
    total: endNum - startNum + 1,
    restDay: false,
    tz,
    approximate,
    localDate,
    before: false,
    after: false,
  };
}

/** Local time-of-day in the event timezone, e.g. "14:32" — for live ops. */
export function localTimeInTz(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz || "UTC", hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
}
