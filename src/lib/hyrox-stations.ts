import type { HyroxBreakRange, HyroxStationPlan, HyroxTactic } from "@/types";
import { normBreakTables, normStationName } from "@/lib/hyrox-breaks";

/** Fixed HYROX stations — never reordered or renamed by the user. */
export const HYROX_STATIONS = [
  "SkiErg",
  "Sled Push",
  "Sled Pull",
  "Burpees",
  "Rowing",
  "Farmers Carry",
  "Sandbag Lunges",
  "Wall Ball",
  "Finish",
  "Hero Wall",
  "LS Arch",
];

/** HYROX Youngstars uses kid-variant names whose indexes align 1:1 with the
    standard HYROX station list. */
export const YOUNGSTARS_STATIONS = [
  "SkiErg",
  "Sled Push",
  "Sled Pull/Sled Drag",
  "Burpees",
  "Row",
  "Farmers Carry",
  "Lunges/Lunges with Sandbag",
  "Wall Ball Squat/Wall Ball",
  "Finish",
  "Hero Wall",
  "LS Arch",
];

export const isYoungstarsEventType = (type?: string) => /youngstar/i.test(type || "");
export const hyroxStationsForType = (type?: string) => (isYoungstarsEventType(type) ? YOUNGSTARS_STATIONS : HYROX_STATIONS);
export const normalizeHyroxStation = (station: string) => normStationName(station);

export function hyroxStationIndex(name: string): number {
  const n = normalizeHyroxStation(name);
  const i = HYROX_STATIONS.indexOf(n);
  return i >= 0 ? i : YOUNGSTARS_STATIONS.indexOf(n);
}

export function hyroxStationLabel(name: string): string {
  const n = normalizeHyroxStation(name);
  const i = hyroxStationIndex(n);
  return i >= 0 && i < 8 ? `${i + 1}. ${n}` : n;
}

/** Breaks may be stored as a legacy free-text string or an array of ranges. */
export const normalizeHyroxBreaks = (breaks: string | HyroxBreakRange[] | undefined): HyroxBreakRange[] =>
  Array.isArray(breaks) ? breaks : breaks ? [{ start: breaks, end: "" }] : [];

export const blankHyroxStation = (station: string): HyroxStationPlan => ({
  station,
  photographers: [],
  ls: [],
  breaks: [],
  cover: [],
  note: "",
});

export const defaultHyroxTactic = (stations: string[] = HYROX_STATIONS): HyroxTactic => ({
  shifts: [stations.map(blankHyroxStation)],
  switchGroups: [],
  breaks: [],
});

/** Canonicalize persisted HYROX tactic content without inventing assignments.
    Mirrors the editor's compatibility behavior: legacy optional suffixes are
    normalized, duplicate station rows collapse, newly introduced fixed stations
    are appended empty, legacy break shapes are normalized, and orphan break
    tables for removed shifts are unreachable and therefore dropped. */
export function normalizeHyroxTactic(tactic: HyroxTactic, stations: string[] = HYROX_STATIONS): HyroxTactic {
  const shifts = (tactic.shifts || []).map((shift) => {
    const seen = new Set<string>();
    const rows = shift
      .map((station) => ({
        ...station,
        station: normalizeHyroxStation(station.station),
        ls: Array.isArray(station.ls) ? station.ls : [],
        breaks: normalizeHyroxBreaks(station.breaks as unknown as string | HyroxBreakRange[]),
      }))
      .filter((station) => !seen.has(station.station) && seen.add(station.station));
    for (const station of stations) {
      if (!rows.some((row) => row.station === station)) rows.push(blankHyroxStation(station));
    }
    return rows;
  });
  const switchGroups = (tactic.switchGroups || []).map((group) => ({
    ...group,
    stations: Array.isArray(group.stations)
      ? group.stations.map((station) => typeof station === "string" && station.trim() ? normalizeHyroxStation(station) : "")
      : undefined,
    batchMembers: Array.isArray(group.batchMembers)
      ? group.batchMembers.map((members) => (Array.isArray(members) ? members.map((member) => String(member || "").trim()).filter(Boolean) : []))
      : undefined,
    terminalStation: typeof group.terminalStation === "string" && group.terminalStation.trim() ? normalizeHyroxStation(group.terminalStation) : undefined,
    startJumper: typeof group.startJumper === "string" && group.startJumper.trim() ? group.startJumper.trim() : undefined,
    releaseJumper: typeof group.releaseJumper === "string" && group.releaseJumper.trim() ? group.releaseJumper.trim() : undefined,
  }));
  return { ...tactic, shifts, switchGroups, breaks: normBreakTables(tactic.breaks).slice(0, shifts.length) };
}
