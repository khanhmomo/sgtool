"use client";

import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatWorkloadMinutes,
  formatWorkloadScore,
  type HyroxWorkloadAnalysisResult,
  type HyroxWorkloadPersonSummary,
} from "@/lib/hyrox-workload";

type SortKey = "hours" | "score" | "hard" | "consecutive" | "repeats" | "name";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "hours", label: "Working hours" },
  { key: "score", label: "Relative workload" },
  { key: "hard", label: "Hard stations" },
  { key: "consecutive", label: "Consecutive repeats" },
  { key: "repeats", label: "Other repetitions" },
  { key: "name", label: "Name" },
];

function statusBadge(row: HyroxWorkloadPersonSummary) {
  const badges: React.ReactNode[] = [];
  if (row.status === "incomplete") {
    badges.push(<span key="incomplete" className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">Incomplete</span>);
  } else if (row.status === "provisional") {
    badges.push(<span key="provisional" className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-blue-800">Provisional</span>);
  }
  if (row.jumperDays.length) {
    badges.push(<span key="jumper" className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">Jumper {row.jumperDays.length}d</span>);
  }
  if (row.availabilityLimited) {
    badges.push(<span key="availability" className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">Limited availability</span>);
  }
  return badges.length ? <span className="flex flex-wrap gap-1">{badges}</span> : null;
}

function reasonTitle(row: HyroxWorkloadPersonSummary) {
  return [...row.incompleteReasons, ...row.provisionalReasons].join("\n");
}

function Breakdown({ row }: { row: HyroxWorkloadPersonSummary }) {
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-700 ring-1 ring-slate-200">
      <p className="text-slate-600">
        Totals across {row.activeDays || 0} active day{row.activeDays === 1 ? "" : "s"}
        {row.netMinutesPerActiveDay !== null ? ` · ${formatWorkloadMinutes(row.netMinutesPerActiveDay)} net per active day` : ""}
        {row.weightedCentiminutesPerActiveDay !== null ? ` · ${formatWorkloadScore(row.weightedCentiminutesPerActiveDay)} score per active day` : ""}
      </p>
      {row.days.length === 0 && <p className="text-slate-500">No assigned working intervals are currently scheduled.</p>}
      {row.repeatDetails.length > 0 && (
        <div className="rounded-md bg-amber-50/60 px-2 py-1.5 ring-1 ring-amber-200">
          <p className="font-bold text-slate-800">Station repetitions</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-700">
            {row.repeatDetails.map((detail, index) => (
              <li key={`${detail.stationIndex}-${detail.kind}-${index}`}>
                <b>{detail.station}</b> {detail.kind === "consecutive-day" ? "repeated on consecutive calendar days" : detail.kind === "same-day" ? "repeated within the same day — prohibited in generated rotations" : "repeated on non-consecutive days"}:{" "}
                {detail.occurrences.map((occ) => `${occ.date} — Shift ${occ.shift + 1}`).join(" · ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {row.days.map((day) => (
        <section key={day.date} className="rounded-md bg-white p-2.5 ring-1 ring-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold text-slate-900">{day.date}{day.jumper ? " · jumper" : ""}</p>
            <p className="font-semibold text-slate-600">
              gross {formatWorkloadMinutes(day.grossDutyMinutes)} · net {formatWorkloadMinutes(day.netMinutes)} · breaks {formatWorkloadMinutes(day.breakMinutes)} · cover {formatWorkloadMinutes(day.coverMinutes)}{day.lsMinutes ? ` · LS ${formatWorkloadMinutes(day.lsMinutes)}` : ""} · score {formatWorkloadScore(day.weightedCentiminutes)}
            </p>
          </div>
          {day.assignments.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {day.assignments.map((item) => (
                <li key={item.id} className="grid gap-1 border-t border-slate-100 pt-1.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="min-w-0">
                    <b>Shift {item.shift + 1}</b> — {item.station}
                    {item.role === "cover" && <span className="ml-1 rounded bg-blue-50 px-1 py-0.5 font-bold text-blue-700">cover</span>}
                    {item.role === "ls" && <span className="ml-1 rounded bg-violet-50 px-1 py-0.5 font-bold text-violet-700">LS</span>}
                    {item.difficulty === null && <span className="ml-1 rounded bg-amber-50 px-1 py-0.5 font-bold text-amber-700">unscored</span>}
                  </span>
                  <span className="whitespace-nowrap text-slate-600">
                    {fmtMinuteOfDay(item.startMinute)}–{fmtMinuteOfDay(item.endMinute)}{item.estimatedTiming ? " est." : ""} · net {formatWorkloadMinutes(item.netMinutes)}
                    {item.breakMinutes ? ` · break ${formatWorkloadMinutes(item.breakMinutes)}` : ""}
                    {item.estimatedBreakMinutes ? ` (incl. ${formatWorkloadMinutes(item.estimatedBreakMinutes)} est.)` : ""}
                    {item.difficulty !== null ? ` · D${item.difficulty} · ${formatWorkloadScore(item.weightedCentiminutes)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(day.incompleteReasons.length > 0 || day.provisionalReasons.length > 0) && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-amber-800">
              {[...new Set([...day.incompleteReasons, ...day.provisionalReasons])].slice(0, 5).map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function fmtMinuteOfDay(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Deviation from the comparable-team average, shown only for comparable
    photographers; part-event or incomplete rows are never dressed up as
    under/over-performers. */
function deviationLabel(row: HyroxWorkloadPersonSummary, averageNetMinutes: number | null): string {
  if (!row.comparable || averageNetMinutes === null) return "—";
  const diff = row.netMinutes - averageNetMinutes;
  if (Math.abs(diff) < 1) return "±0m";
  return `${diff > 0 ? "+" : "−"}${formatWorkloadMinutes(Math.abs(diff))}`;
}

function relativePercent(row: HyroxWorkloadPersonSummary, averageWeightedCentiminutes: number | null): number | null {
  if (!row.comparable || averageWeightedCentiminutes === null || averageWeightedCentiminutes <= 0) return null;
  return Math.round((row.weightedCentiminutes / averageWeightedCentiminutes) * 100);
}

function relativeLabel(row: HyroxWorkloadPersonSummary, averageWeightedCentiminutes: number | null): string {
  const pct = relativePercent(row, averageWeightedCentiminutes);
  return pct === null ? "" : `${pct}% of avg`;
}

/** Restrained indicator: only meaningfully high/low relative workload is
    tinted. This reflects the heaviness of the assigned tactic, never the
    photographer's quality or effort. */
function relativeTone(row: HyroxWorkloadPersonSummary, averageWeightedCentiminutes: number | null): string {
  const pct = relativePercent(row, averageWeightedCentiminutes);
  if (pct === null) return "text-slate-400";
  if (pct > 105) return "text-amber-700";
  if (pct < 95) return "text-blue-700";
  return "text-slate-500";
}

/** Shared read-only workload presentation. Generator Review and HYROX Analysis
    both receive the same calculation object, preventing divergent displays. */
export default function HyroxWorkloadTable({ analysis, compact = false, showSummary = true }: {
  analysis: HyroxWorkloadAnalysisResult;
  compact?: boolean;
  /** Analysis uses the event summary cards by default; rotation Review suppresses
      them because its Overview already owns event-level KPIs. */
  showSummary?: boolean;
}) {
  const [sort, setSort] = useState<SortKey>("hours");
  const [expanded, setExpanded] = useState("");
  const rows = useMemo(() => {
    const value = (row: HyroxWorkloadPersonSummary) => {
      if (sort === "hours") return row.netMinutes;
      if (sort === "score") return row.weightedCentiminutes;
      if (sort === "hard") return row.hardAssignments;
      if (sort === "consecutive") return row.consecutiveDayRepeats;
      if (sort === "repeats") return row.sameDayRepeats + row.separateDayRepeats;
      return 0;
    };
    return [...analysis.rows].sort((a, b) => {
      if (sort === "name") return `${a.name} ${a.tag}`.localeCompare(`${b.name} ${b.tag}`) || a.tag.localeCompare(b.tag);
      return value(b) - value(a) || a.tag.localeCompare(b.tag);
    });
  }, [analysis.rows, sort]);
  const stats = analysis.stats;
  const showSpreadWarning = stats.netSpreadMinutes !== null && stats.netSpreadMinutes >= 120;

  return (
    <div className="space-y-3">
      {showSummary && <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Average net working time</p>
          <p className="mt-1 text-lg font-black text-slate-900">{stats.averageNetMinutes === null ? "—" : formatWorkloadMinutes(stats.averageNetMinutes)}</p>
          <p className="text-[11px] text-slate-500">comparable photographers: {stats.comparableCount}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Working-hour spread</p>
          <p className="mt-1 text-lg font-black text-slate-900">{stats.netSpreadMinutes === null ? "—" : formatWorkloadMinutes(stats.netSpreadMinutes)}</p>
          <p className="text-[11px] text-slate-500">min {stats.minimumNetMinutes === null ? "—" : formatWorkloadMinutes(stats.minimumNetMinutes)} · max {stats.maximumNetMinutes === null ? "—" : formatWorkloadMinutes(stats.maximumNetMinutes)}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Average workload score</p>
          <p className="mt-1 text-lg font-black text-slate-900">{stats.averageWeightedCentiminutes === null ? "—" : formatWorkloadScore(stats.averageWeightedCentiminutes)}</p>
          <p className="text-[11px] text-slate-500">spread {stats.weightedSpreadCentiminutes === null ? "—" : formatWorkloadScore(stats.weightedSpreadCentiminutes)}</p>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Estimate completeness</p>
          <p className="mt-1 text-lg font-black text-slate-900">{stats.incompleteCount}<span className="text-sm font-bold text-slate-500"> incomplete</span></p>
          <p className="text-[11px] text-slate-500">{stats.provisionalCount} provisional</p>
        </div>
      </div>}

      {showSummary && showSpreadWarning && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-900">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          <span>The largest net-time difference is {formatWorkloadMinutes(stats.netSpreadMinutes || 0)}. Review the breakdowns and constraints; this is a comparison signal, not a universal fairness threshold.</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wide text-slate-500">Sort by</span>
        {SORTS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setSort(item.key)}
            className={cn("min-h-8 rounded-md border px-2 text-xs font-semibold", sort === item.key ? "border-blue-300 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50")}
          >{item.label}</button>
        ))}
      </div>

      <div className="hidden overflow-x-auto rounded-lg border border-slate-200 md:block">
        <table className="w-full min-w-[880px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="w-10 px-2 py-2" aria-label="expand" />
              <th className="px-3 py-2">Photographer</th>
              <th className="px-3 py-2 text-right">Est. hours</th>
              <th className="px-3 py-2 text-right">Est. breaks</th>
              <th className="px-3 py-2 text-right">vs avg</th>
              <th className="px-3 py-2 text-right">Load</th>
              <th className="px-3 py-2 text-right">Hard</th>
              <th className="px-3 py-2 text-right">Consecutive</th>
              <th className="px-3 py-2 text-right">Other repeats</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const open = expanded === row.tag;
              return (
                <Fragment key={row.tag}>
                <tr className="border-t border-slate-100 align-top">
                  <td className="px-2 py-2">
                    <button type="button" aria-label={`${open ? "Collapse" : "Expand"} workload breakdown for ${row.tag}`} onClick={() => setExpanded(open ? "" : row.tag)} className="min-h-8 min-w-8 rounded p-1 text-slate-500 hover:bg-slate-100">
                      {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    </button>
                  </td>
                  <td className="px-3 py-2">
                    <p className="font-black text-slate-900">{row.tag}</p>
                    <p className="max-w-52 break-words text-xs leading-tight text-slate-500">{row.name}</p>
                  </td>
                  <td className="px-3 py-2 text-right font-bold text-slate-900">{formatWorkloadMinutes(row.netMinutes)}</td>
                  <td className="px-3 py-2 text-right text-slate-700">{formatWorkloadMinutes(row.breakMinutes)}{row.estimatedBreakMinutes ? <span className="block text-[10px] font-semibold text-slate-400">incl. {formatWorkloadMinutes(row.estimatedBreakMinutes)} est.</span> : null}</td>
                  <td className="px-3 py-2 text-right">{deviationLabel(row, stats.averageNetMinutes)}</td>
                  <td className="px-3 py-2 text-right font-bold text-slate-900">{formatWorkloadScore(row.weightedCentiminutes)}{relativeLabel(row, stats.averageWeightedCentiminutes) ? <span className={cn("block text-[10px] font-semibold", relativeTone(row, stats.averageWeightedCentiminutes))}>{relativeLabel(row, stats.averageWeightedCentiminutes)}</span> : null}</td>
                  <td className="px-3 py-2 text-right">{row.hardAssignments}</td>
                  <td className={cn("px-3 py-2 text-right", row.consecutiveDayRepeats > 0 && "font-bold text-amber-700")}>{row.consecutiveDayRepeats}</td>
                  <td className="px-3 py-2 text-right">{row.sameDayRepeats + row.separateDayRepeats}<span className={cn("block text-[10px]", row.sameDayRepeats > 0 ? "font-bold text-red-700" : "font-semibold text-slate-400")}>{row.sameDayRepeats} same-day{row.sameDayRepeats > 0 ? " (prohibited)" : ""} · {row.separateDayRepeats} separated</span></td>
                  <td className="px-3 py-2" title={reasonTitle(row)}>{statusBadge(row)}</td>
                </tr>
                {open ? <tr className="border-t border-slate-100"><td colSpan={10} className="px-3 py-3"><Breakdown row={row} /></td></tr> : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="space-y-2 md:hidden">
        {rows.map((row) => {
          const open = expanded === row.tag;
          return (
            <article key={row.tag} className="rounded-lg border border-slate-200 bg-white">
              <button type="button" onClick={() => setExpanded(open ? "" : row.tag)} className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left">
                <span className="min-w-0"><b className="text-slate-900">{row.tag}</b><span className="ml-2 truncate text-xs text-slate-500">{row.name}</span></span>
                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              <dl className="grid grid-cols-3 gap-1 border-t border-slate-100 px-3 py-2 text-center text-[11px]">
                <div><dt className="font-bold uppercase text-slate-500">Hours</dt><dd className="font-bold text-slate-900">{formatWorkloadMinutes(row.netMinutes)}</dd></div>
                <div><dt className="font-bold uppercase text-slate-500">Score</dt><dd className="font-bold text-slate-900">{formatWorkloadScore(row.weightedCentiminutes)}</dd></div>
                <div><dt className="font-bold uppercase text-slate-500">Hard</dt><dd className="font-bold text-slate-900">{row.hardAssignments}</dd></div>
              </dl>
              <div className="flex items-center justify-between border-t border-slate-100 px-3 py-1.5 text-xs text-slate-600">
                <span>breaks {formatWorkloadMinutes(row.breakMinutes)} · consecutive {row.consecutiveDayRepeats} · other {row.sameDayRepeats + row.separateDayRepeats}</span>
                <span title={reasonTitle(row)}>{statusBadge(row)}</span>
              </div>
              {open && <div className="border-t border-slate-100 px-2 py-2"><Breakdown row={row} /></div>}
            </article>
          );
        })}
      </div>

      {compact ? (
        <details className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-snug text-slate-600 ring-1 ring-slate-200">
          <summary className="cursor-pointer font-bold text-slate-700">Calculation assumptions and estimate limits</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {analysis.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}
          </ul>
        </details>
      ) : (
        <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-snug text-slate-600 ring-1 ring-slate-200">
          <p className="font-bold text-slate-700">Calculation assumptions</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {analysis.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
