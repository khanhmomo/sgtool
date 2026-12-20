/** ── Station fit ───────────────────────────────────────────────────────────
    Rates a photographer's lens kit against each HYROX station's focal-length
    needs. Pure deterministic helpers shared by the HYROX editor's Station-fit
    matrix, the standalone /station-fit page and the tactic issue engine. */
import type { Photographer } from "@/types";
import { normalizeHyroxStation as normStation } from "@/lib/hyrox-stations";

export type Fit = "green" | "yellow" | "red" | "na";

/** A parsed lens: focal range + aperture info.
    Lenses slower than f/2.8 never count toward a station's coverage;
    lenses with no aperture written count but mark the cell uncertain ("!"). */
export interface LensInfo { min: number; max: number; fast: boolean; apKnown: boolean; ap?: number }

/** Equipment text fields are typed as strings, but legacy/imported database
    records can hold arrays or other values — coerce instead of crashing. */
const asText = (v: unknown): string =>
  typeof v === "string" ? v
    : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join(", ")
    : "";

/** Parse a lenses field like "16-35 f2.8, 70-200 f4, 50mm" into focal ranges.
    Handles space-separated lists too ("canonEF16-35 24-70 70-200"). */
export const lensRanges = (raw?: string): LensInfo[] =>
  asText(raw)
    // Separators: ",", ";", "/" before a letter (" / Canon") — never "f/2.8" —
    // or a spaced dash " — " between items (never "70-200" which has no spaces)
    .split(/[,;\r\n]|\s*\/\s*(?=[A-Za-z])|\s+[—–-]\s+/)
    .flatMap((s) => {
      const ranges = [...s.matchAll(/(\d{2,4})\s*[-–~]\s*(\d{2,4})/g)];
      if (ranges.length > 1) {
        // Multiple lenses mashed into one item — aperture lives in the text
        // after each range, up to the next range's start.
        return ranges.map((r, i) => {
          const seg = s.slice(r.index! + r[0].length, ranges[i + 1]?.index);
          const ap = seg.match(/mm\s*f\/?(\d+(?:\.\d+)?)/i) || seg.match(/\bf\/?(\d+(?:\.\d+)?)/i) || seg.match(/\bf\s+(\d+\.\d+)/i) || seg.match(/\b(\d+\.\d+)\b/);
          return { min: Math.min(+r[1], +r[2]), max: Math.max(+r[1], +r[2]), fast: !ap || +ap[1] <= 2.8, apKnown: !!ap, ap: ap ? +ap[1] : undefined } as LensInfo;
        });
      }
      const range: [number, number] | null = ranges.length === 1
        ? [Math.min(+ranges[0][1], +ranges[0][2]), Math.max(+ranges[0][1], +ranges[0][2])]
        : (() => {
            const p = s.match(/\d{2,3}/);
            return p ? [+p[0], +p[0]] as [number, number] : null;
          })();
      if (!range) return null;
      // Aperture "f2.8" / "f/4" / "mmF4" / "f3.5-5.6" — take the widest (lowest) value;
      // \bf keeps brand letters like "RF 16" or "EF 24-70" from matching.
      // A missing aperture can't be judged, so the lens still counts.
      const ap = s.match(/mm\s*f\/?(\d+(?:\.\d+)?)/i) || s.match(/\bf\/?(\d+(?:\.\d+)?)/i) || s.match(/\bf\s+(\d+\.\d+)/i) || s.match(/\b(\d+\.\d+)\b/);
      return { min: range[0], max: range[1], fast: !ap || +ap[1] <= 2.8, apKnown: !!ap, ap: ap ? +ap[1] : undefined } as LensInfo;
    })
    .filter((x): x is LensInfo => !!x);

export const hasFlash = (p?: Photographer) => { const f = asText(p?.flashes).trim(); return !!f && !/^(no|none|n\/a|-|0)$/i.test(f); };

/** True when an f/2.8+ lens covers the [min,max] band — primes (min===max)
    count when they land inside it, zooms need real overlap. */
export const covers = (lenses: LensInfo[], min: number, max: number, fastOnly = true) =>
  lenses.some((l) => (!fastOnly || l.fast) && l.min <= max && l.max >= min);

/** Equipment fit for a station; `na` = no requirement / nothing to judge */
export function stationFit(station: string, lenses: LensInfo[], flash: boolean): Fit {
  const s = normStation(station);
  // Ultra-wide fallback: a fast lens starting below 16mm turns red → yellow
  const ultraWide = lenses.some((l) => l.fast && l.min < 16);
  const wide = (fit: Fit): Fit => (fit === "red" && ultraWide ? "yellow" : fit);
  if (/farmers?['’]?\s*carry|ls\s*arch/i.test(s)) return "na";
  if (/burpee/i.test(s)) return "green";
  if (/skierg/i.test(s)) return wide(covers(lenses, 16, 28) ? "green" : "red");
  if (/sled\s*push|\brow(?:ing)?\b/i.test(s)) return wide(covers(lenses, 16, 35) ? "green" : "red");
  if (/sled\s*pull/i.test(s)) {
    // Green: a fast lens reaching ≥135mm; yellow: real telephoto overlap (70–135)
    if (lenses.some((l) => l.fast && l.max >= 135)) return "green";
    if (lenses.some((l) => l.fast && l.max > 70 && l.min <= 135)) return "yellow";
    return "red";
  }
  if (/sandbag/i.test(s)) return lenses.some((l) => l.fast && l.max >= 135) ? "green" : covers(lenses, 70, 135) ? "yellow" : "red";
  if (/hero\s*wall/i.test(s)) {
    // Any aperture counts; needs 16–70mm coverage + a flash
    if (covers(lenses, 16, 70, false) && flash) return "green";
    if (!covers(lenses, 16, 70, false) && lenses.some((l) => l.min < 16)) return "yellow";
    return "red";
  }
  if (/wall\s*ball|finish/i.test(s)) {
    if (!covers(lenses, 16, 70)) return wide("red");
    if (/finish/i.test(s) && !flash) return "red"; // Finish also needs a flash
    return "green";
  }
  return "na";
}

/** The lens that determined a cell's rating (green/yellow), or null for red/na */
export function fitLens(station: string, lenses: LensInfo[]): LensInfo | null {
  const s = normStation(station);
  const pick = (pred: (l: LensInfo) => boolean) => lenses.find(pred) || null;
  if (/burpee/i.test(s)) return lenses[0] || null;
  if (/skierg/i.test(s)) return pick((l) => l.fast && l.min <= 28 && l.max >= 16) || pick((l) => l.fast && l.min < 16);
  if (/sled\s*push|\brow(?:ing)?\b/i.test(s)) return pick((l) => l.fast && l.min <= 35 && l.max >= 16) || pick((l) => l.fast && l.min < 16);
  if (/sled\s*pull/i.test(s)) return pick((l) => l.fast && l.max >= 135) || pick((l) => l.fast && l.max > 70 && l.min <= 135);
  if (/sandbag/i.test(s)) return pick((l) => l.fast && l.max >= 135) || pick((l) => l.fast && l.min <= 135 && l.max >= 70);
  if (/hero\s*wall/i.test(s)) return pick((l) => l.min <= 70 && l.max >= 16) || pick((l) => l.min < 16);
  if (/wall\s*ball|finish/i.test(s)) return pick((l) => l.fast && l.min <= 70 && l.max >= 16) || pick((l) => l.fast && l.min < 16);
  return null;
}

export const lensLabel = (l: LensInfo) =>
  `${l.min === l.max ? l.min : `${l.min}–${l.max}`}mm${l.apKnown ? ` f/${l.ap}` : ""}`;

/** Requirement note used in Station-fit tooltips */
export const FIT_HINT: [RegExp, string][] = [
  [/skierg/i, "needs 16–28mm f/2.8"],
  [/sled\s*push|\brow(?:ing)?\b/i, "needs 16–35mm"],
  [/sled\s*pull/i, "needs ≥135mm f/2.8"],
  [/sandbag/i, "needs ≥135mm f/2.8"],
  [/burpee/i, "any lens"],
  [/farmers|ls\s*arch/i, "no requirement"],
  [/wall\s*ball/i, "needs 16–70mm"],
  [/hero\s*wall|finish/i, "needs 16–70mm + flash"],
];
export const fitHint = (s: string) => FIT_HINT.find(([re]) => re.test(s))?.[1] || "";

export const equipList = (v?: string) => (v || "").split(/[,;\r\n]|\s*\/\s*(?=[A-Za-z])|\s+[—–-]\s+/).map((s) => s.trim()).filter(Boolean);
