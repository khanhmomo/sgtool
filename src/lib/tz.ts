/**
 * Shared civil-timezone math — usable from server aggregations AND client
 * components. Pure functions, no dependencies beyond Intl.
 */

/** Offset of `tz` from UTC in ms at the given UTC instant — one settled
    iteration is enough for civil-timezone purposes here. Handles DST
    correctly because the offset is evaluated at the instant in question. */
export function tzOffsetMs(tz: string, utcMs: number): number {
  const d = new Date(utcMs);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - utcMs;
}

/** The UTC instant of local midnight on `ymd` (YYYY-MM-DD) in timezone `tz`.
    Events are date-based, so their operational span is defined by civil
    midnights in the EVENT's timezone — never the viewer's. */
export function localMidnightUtcMs(ymd: string, tz: string): number {
  const nominalUtc = Date.parse(ymd + "T00:00:00Z");
  if (!tz) return nominalUtc;
  // iterate the offset correction to convergence — correct across DST
  // transitions because the offset is evaluated at the boundary instant itself
  let guess = nominalUtc;
  for (let i = 0; i < 4; i++) {
    const corrected = nominalUtc - tzOffsetMs(tz, guess);
    if (corrected === guess) return guess;
    guess = corrected;
  }
  return guess;
}


/** Civil calendar date (YYYY-MM-DD) containing `utcMs` in timezone `tz`. */
export function ymdInTimeZone(utcMs: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Add days to a YYYY-MM-DD string — calendar arithmetic on day numbers. */
export function addDaysYmd(ymd: string, days: number): string {
  const ms = Date.parse(ymd + "T12:00:00Z") + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Short UTC offset label for a tz at an instant, e.g. "UTC+7", "UTC-5:30". */
export function tzOffsetLabel(tz: string, utcMs: number): string {
  if (!tz) return "UTC";
  const off = tzOffsetMs(tz, utcMs);
  const sign = off < 0 ? "-" : "+";
  // Zone offsets are minute-aligned. Round total minutes before splitting so
  // truncation of sub-second input cannot display impossible labels such as
  // UTC+7:60 when the true offset is UTC+8.
  const totalMinutes = Math.round(Math.abs(off) / 60000);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}
