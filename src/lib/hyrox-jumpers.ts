import type { HyroxDayPlan } from "@/types";
import { isExternalHyroxStation } from "@/lib/hyrox-analysis";

/** Canonical daily jumper identity list: roster members only, deduplicated and
    deterministically ordered. Empty pools are stored as absence by callers. */
export function normalizeJumperPool(tags: unknown, rosterTags: readonly string[]): string[] {
  const roster = new Set(rosterTags.filter(Boolean));
  const values = Array.isArray(tags) ? tags.map((tag) => String(tag || "").trim()).filter(Boolean) : [];
  return [...new Set(values.filter((tag) => roster.has(tag)))].sort();
}

export interface JumperPrimaryConflict {
  tag: string;
  shift: number;
  station: string;
  /** Row index inside the shift, used by the editor for explicit removal. */
  stationIndex: number;
}

/** Existing primary-station assignments that overlap the day's confirmed jumper
    pool. LS/external stations, LS slots and cover assignments are deliberately
    not conflicts: jumpers remain allowed there. */
export function jumperPrimaryConflicts(day: Pick<HyroxDayPlan, "jumpers" | "tactic"> | undefined): JumperPrimaryConflict[] {
  const jumpers = [...new Set((Array.isArray(day?.jumpers) ? day.jumpers : []).map((tag) => String(tag || "").trim()).filter(Boolean))];
  if (!jumpers.length) return [];
  const wanted = new Set(jumpers);
  const out: JumperPrimaryConflict[] = [];
  for (const [shift, rows] of (day?.tactic?.shifts || []).entries()) {
    for (const [stationIndex, station] of (rows || []).entries()) {
      if (isExternalHyroxStation(station.station)) continue;
      for (const tag of new Set(station.photographers || [])) {
        if (wanted.has(tag)) out.push({ tag, shift, station: station.station, stationIndex });
      }
    }
  }
  return out.sort((a, b) => a.tag.localeCompare(b.tag) || a.shift - b.shift || a.stationIndex - b.stationIndex);
}
