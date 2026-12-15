import type { EventDTO } from "@/types";
import { normStationName } from "@/lib/hyrox-breaks";
import { dateRangeYmd } from "@/lib/utils";

export const isExternalHyroxStation = (s: string) =>
  /farmers?['’]?\s*carry/i.test(s) || /ls\s*arch/i.test(s);

export type HyroxDuplicateRule = "sameDay" | "consecutive" | "separate";

export interface HyroxDuplicateAlert {
  name: string;
  station: string;
  rule: HyroxDuplicateRule;
  dates: string[];
  dayNumbers: (number | null)[];
  shifts?: number[];
}

export interface HyroxRotationAnalysis {
  sameDay: HyroxDuplicateAlert[];
  consecutive: HyroxDuplicateAlert[];
  separate: HyroxDuplicateAlert[];
  total: number;
}

const nextYmd = (ymd: string) => {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function analyzeHyroxRotation(
  event: Pick<EventDTO, "date" | "endDate" | "hyrox" | "photographers">
): HyroxRotationAnalysis {
  const teamTags = new Set(event.photographers.map((p) => p.acronym || p.name));
  const stationDayShifts = new Map<string, Set<number>>();
  const stationDates = new Map<string, Set<string>>();

  for (const d of event.hyrox || []) {
    (d.tactic?.shifts || []).forEach((shift, si) => {
      for (const st of shift) {
        const station = normStationName(st.station);
        if (isExternalHyroxStation(station)) continue;
        for (const name of st.photographers) {
          if (!name || !teamTags.has(name)) continue;
          const shiftKey = JSON.stringify([name, station, d.date]);
          const shifts = stationDayShifts.get(shiftKey) || new Set<number>();
          shifts.add(si);
          stationDayShifts.set(shiftKey, shifts);

          const dateKey = JSON.stringify([name, station]);
          const dates = stationDates.get(dateKey) || new Set<string>();
          dates.add(d.date);
          stationDates.set(dateKey, dates);
        }
      }
    });
  }

  const inRangeDates = dateRangeYmd(event.date.slice(0, 10), (event.endDate || "").slice(0, 10), 60);
  const dayNumbersFor = (dates: string[]) =>
    dates.map((dt) => {
      const n = inRangeDates.indexOf(dt);
      return n >= 0 ? n + 1 : null;
    });

  const sameDay: HyroxDuplicateAlert[] = [];
  const consecutive: HyroxDuplicateAlert[] = [];
  const separate: HyroxDuplicateAlert[] = [];

  for (const [key, shifts] of stationDayShifts) {
    if (shifts.size <= 1) continue;
    const [name, station, date] = JSON.parse(key) as [string, string, string];
    const dates = [date];
    sameDay.push({
      name,
      station,
      rule: "sameDay",
      dates,
      dayNumbers: dayNumbersFor(dates),
      shifts: [...shifts].sort((a, b) => a - b),
    });
  }

  for (const [key, dateSet] of stationDates) {
    const sorted = [...dateSet].sort();
    const runs: string[][] = [];
    let run: string[] = [];
    for (const date of sorted) {
      if (run.length > 0 && nextYmd(run[run.length - 1]) !== date) {
        runs.push(run);
        run = [];
      }
      run.push(date);
    }
    if (run.length > 0) runs.push(run);

    const [name, station] = JSON.parse(key) as [string, string];
    const consecutiveRuns = runs.filter((r) => r.length > 1);
    if (consecutiveRuns.length > 0) {
      for (const dates of consecutiveRuns) {
        consecutive.push({ name, station, rule: "consecutive", dates, dayNumbers: dayNumbersFor(dates) });
      }
    } else if (sorted.length > 1) {
      separate.push({ name, station, rule: "separate", dates: sorted, dayNumbers: dayNumbersFor(sorted) });
    }
  }

  const byAlert = (a: HyroxDuplicateAlert, b: HyroxDuplicateAlert) =>
    a.name.localeCompare(b.name) || a.station.localeCompare(b.station) || a.dates[0].localeCompare(b.dates[0]);
  sameDay.sort(byAlert);
  consecutive.sort(byAlert);
  separate.sort(byAlert);

  return {
    sameDay,
    consecutive,
    separate,
    total: sameDay.length + consecutive.length + separate.length,
  };
}
