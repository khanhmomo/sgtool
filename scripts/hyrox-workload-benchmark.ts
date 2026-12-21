/**
 * SG-19 deterministic comparative benchmark harness.
 *
 * Run with: npx tsx scripts/hyrox-workload-benchmark.ts
 * The fixtures are synthetic and fully local. "SG-10 legacy" means the current
 * solver with the SG-19 timing/difficulty objectives explicitly disabled; its
 * assignment-count balancing and rotation preferences remain enabled. Results
 * are printed rather than hardcoded into the implementation.
 */
import type { HyroxDayPlan, Photographer } from "../src/types";
import { generateHyroxRotation, type RotationConfig, type RotationGeneration } from "../src/lib/hyrox-rotation";
import { defaultHyroxTactic, hyroxStationsForType } from "../src/lib/hyrox-stations";

const STATIONS = hyroxStationsForType("HYROX");
const SHOOTING = [0, 1, 2, 3, 4, 6, 7, 8, 9];
const REQUIRED_SMALL = [0, 1, 2, 4, 6, 7];

type FixtureKind = "small" | "medium" | "large";
type Mode = "legacy" | "workload-aware";

function person(index: number): Photographer {
  const tag = `P${String(index + 1).padStart(2, "0")}`;
  return {
    id: tag,
    acronym: tag,
    name: `Benchmark Photographer ${tag}`,
    phone: "",
    email: "",
    role: "Photographer",
    vehicle: "",
    notes: "",
    lenses: "16-35mm f/2.8, 70-200mm f/2.8",
  };
}

function day(date: string, shifts = 2): HyroxDayPlan {
  const tactic = defaultHyroxTactic(STATIONS);
  while (tactic.shifts.length < shifts) {
    tactic.shifts.push(STATIONS.map((station) => ({ station, photographers: [], ls: [], breaks: [], cover: [], note: "" })));
  }
  return { date, callTime: "", published: false, tactic };
}

function dates(start: string, count: number): string[] {
  const out: string[] = [];
  const cursor = new Date(`${start}T12:00:00`);
  for (let i = 0; i < count; i++) {
    out.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

function addBreaks(days: HyroxDayPlan[], jumperByDate: Record<string, string[]>) {
  for (const d of days) {
    const cover = (jumperByDate[d.date] || [])[0] || "";
    d.tactic.breaks = d.tactic.shifts.map((_, shift) => ({
      rows: Object.fromEntries([0, 1, 2].map((stationIndex) => [
        STATIONS[stationIndex],
        [{ start: shift ? "16:00" : "10:00", end: shift ? "16:30" : "10:30", cover }],
      ])),
    }));
    for (const shiftRows of d.tactic.shifts) {
      for (const stationIndex of [4, 6, 7]) {
        shiftRows[stationIndex].breaks = [{ start: "12:00", end: "12:30" }];
        if (cover) shiftRows[stationIndex].cover = [cover];
      }
    }
  }
}

function fixture(kind: FixtureKind) {
  const meta = kind === "small"
    ? { roster: 8, scopedDays: 1, extraSlots: {} as Record<number, number> }
    : kind === "medium"
      ? { roster: 16, scopedDays: 4, extraSlots: { 1: 1, 2: 1, 7: 1 } }
      : { roster: 30, scopedDays: 6, extraSlots: { 1: 1, 2: 1, 7: 1, 8: 1, 9: 1 } };

  const photographers = Array.from({ length: meta.roster }, (_, i) => person(i));
  // Multi-day fixtures include one additional existing unselected day. It is
  // part of event workload context but outside the generated scope.
  const allDates = dates("2026-08-01", meta.scopedDays + (kind === "small" ? 0 : 1));
  const scopeDates = allDates.slice(0, meta.scopedDays);
  const hyrox = allDates.map((date) => day(date, 2));

  const jumperByDate: Record<string, string[]> = {};
  scopeDates.forEach((date, index) => {
    if (index % 2 === 1) jumperByDate[date] = [photographers[(index + 1) % photographers.length].acronym];
  });
  addBreaks(hyrox.slice(0, meta.scopedDays), jumperByDate);

  if (kind !== "small") {
    const unselected = hyrox[hyrox.length - 1];
    for (const stationIndex of [0, 1, 2, 4, 6, 7]) {
      unselected.tactic.shifts[0][stationIndex].photographers = [photographers[(stationIndex + 2) % photographers.length].acronym];
    }
  }

  const activeStations = kind === "small" ? REQUIRED_SMALL : SHOOTING;
  const stations = SHOOTING.map((stationIndex) => {
    const active = activeStations.includes(stationIndex);
    return {
      stationIndex,
      required: active,
      slots: active ? 1 + (meta.extraSlots[stationIndex] || 0) : 0,
    };
  });

  const config: RotationConfig = {
    scope: scopeDates.map((date) => ({ date, shifts: [0, 1] })),
    photographers: photographers.map((p, index) => ({
      tag: p.acronym,
      eligible: true,
      // Mixed shift availability in the medium/large fixtures.
      unavailable: index % 7 === 0 && kind !== "small" ? [`${scopeDates[1]}|0`] : [],
      allowedStations: null,
    })),
    stations,
    locks: [{ date: scopeDates[0], shift: 0, stationIndex: 1, photographers: [photographers[0].acronym] }],
    jumpers: Object.entries(jumperByDate).map(([date, photographers]) => ({ date, photographers })),
    options: {
      avoidConsecutiveDays: true,
      avoidSameDayRepeats: true,
      avoidSeparateRepeats: true,
      balanceWorkload: true,
      balanceWorkingHours: false,
      balanceWeightedWorkload: false,
      avoidHardStationSequences: false,
      preferEquipmentFit: true,
      preserveExisting: true,
    },
    workload: {
      timing: {
        firstWaveStart: "08:00",
        lastWaveStart: "19:00",
        expectedFinish: "22:00",
        handoverTime: "15:00",
        shortestRaceMinutes: 60,
        longestRaceMinutes: 180,
      },
    },
  };

  return {
    event: {
      id: `sg19-benchmark-${kind}`,
      type: "HYROX",
      date: scopeDates[0],
      endDate: allDates[allDates.length - 1],
      photographers,
      hyrox,
    },
    config,
  };
}

function configured(config: RotationConfig, mode: Mode): RotationConfig {
  const copy = JSON.parse(JSON.stringify(config)) as RotationConfig;
  copy.options.balanceWorkingHours = mode === "workload-aware";
  copy.options.balanceWeightedWorkload = mode === "workload-aware";
  copy.options.avoidHardStationSequences = mode === "workload-aware";
  return copy;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
}

function metrics(result: RotationGeneration, runtimeMs: number) {
  const rows = result.summary.workloadIntelligence?.rows || [];
  const comparable = rows.filter((row) => row.comparable);
  const hardCounts = comparable.map((row) => row.hardAssignments);
  return {
    coverage: `${result.summary.filledSlots}/${result.summary.targetSlots}`,
    sameDay: result.summary.soft.sameDayStationRepeats,
    consecutiveDay: result.summary.soft.consecutiveDayStationRepeats,
    separated: result.summary.soft.separateDayStationRepeats,
    netSpread: result.summary.workloadIntelligence?.stats.netSpreadMinutes ?? null,
    weightedSpread: result.summary.workloadIntelligence?.stats.weightedSpreadCentiminutes ?? null,
    hardSpread: hardCounts.length ? Math.max(...hardCounts) - Math.min(...hardCounts) : null,
    equipment: `${result.summary.soft.equipmentGreen}/${result.summary.soft.equipmentYellow}/${result.summary.soft.equipmentRed}/${result.summary.soft.equipmentUnknown}`,
    incomplete: result.summary.workloadIntelligence?.stats.incompleteCount ?? null,
    evaluations: result.summary.optimization?.evaluations || 0,
    accepted: result.summary.optimization?.acceptedChanges || 0,
    runtimeMs,
  };
}

function percentImprovement(before: number | null, after: number | null) {
  if (!before || after === null) return "—";
  return `${Math.round(((before - after) / before) * 100)}% lower`;
}

const labels: Record<FixtureKind, string> = {
  small: "small · 8 photographers · 1 day · 2 shifts",
  medium: "medium · 16 photographers · 4 scoped days + existing day · 2 shifts",
  large: "large · 30 photographers · 6 scoped days + existing day · 2 shifts",
};

console.log("# SG-19 HYROX workload comparative benchmark");
console.log("");
console.log("Synthetic deterministic fixtures with unequal station slots, mixed availability, rotating jumper pools, locked assignments, break/cover intervals and — in multi-day fixtures — existing assignments on an unselected day. Runtime is the median of three local generations; fairness values are from the first deterministic generation. Fit counts only unlocked generated slots because locked cells are not solver choices.");
console.log("");
console.log("| Fixture | Generator | Coverage | Same-day repeats | Consecutive-day repeats | Separated repeats | Net spread | Weighted spread | Hard-count spread | Fit G/Y/R/U | Incomplete | Runtime | Refinement |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|");

for (const kind of ["small", "medium", "large"] as const) {
  const input = fixture(kind);
  const output: Record<Mode, ReturnType<typeof metrics>> = {} as Record<Mode, ReturnType<typeof metrics>>;
  for (const mode of ["legacy", "workload-aware"] as const) {
    const runs: RotationGeneration[] = [];
    const times: number[] = [];
    for (let iteration = 0; iteration < 3; iteration++) {
      const started = performance.now();
      const result = generateHyroxRotation(input.event, configured(input.config, mode));
      times.push(Math.round((performance.now() - started) * 10) / 10);
      runs.push(result);
    }
    const result = runs[0];
    if (!result.ok) throw new Error(`${kind}/${mode} fixture was infeasible: ${JSON.stringify(result.problems)}`);
    output[mode] = metrics(result, median(times));
    const row = output[mode];
    console.log(`| ${labels[kind]} | ${mode === "legacy" ? "SG-10 legacy objectives" : "SG-19 workload-aware"} | ${row.coverage} | ${row.sameDay} | ${row.consecutiveDay} | ${row.separated} | ${row.netSpread}m | ${row.weightedSpread === null ? "—" : (row.weightedSpread / 6000).toFixed(1) + " pts"} | ${row.hardSpread} | ${row.equipment} | ${row.incomplete} | ${row.runtimeMs}ms | ${row.evaluations} eval / ${row.accepted} accepted |`);
  }
  console.log(`| ${labels[kind]} | fairness change | — | — | — | — | ${percentImprovement(output.legacy.netSpread, output["workload-aware"].netSpread)} | ${percentImprovement(output.legacy.weightedSpread, output["workload-aware"].weightedSpread)} | — | — | — | — |`);
  console.log("");
}
