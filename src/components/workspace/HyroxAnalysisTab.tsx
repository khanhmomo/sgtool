"use client";

import { useMemo } from "react";
import { AlertTriangle, BarChart3, CheckCircle2 } from "lucide-react";
import { Badge, Card, CardHeader, Empty } from "@/components/ui";
import { analyzeHyroxRotation, type HyroxDuplicateAlert, type HyroxDuplicateRule } from "@/lib/hyrox-analysis";
import { calculateHyroxWorkload } from "@/lib/hyrox-workload";
import HyroxWorkloadTable from "./HyroxWorkloadTable";
import { cn } from "@/lib/utils";
import type { TabProps } from "./EventWorkspace";

const TONES = {
  consecutive: {
    label: "High priority",
    border: "border-red-500",
    text: "text-red-700",
    badge: "border-red-200 bg-red-100 text-red-700",
    card: "border-red-200 bg-red-50/70",
  },
  separate: {
    label: "Review",
    border: "border-orange-500",
    text: "text-orange-700",
    badge: "border-orange-200 bg-orange-100 text-orange-700",
    card: "border-orange-200 bg-orange-50/70",
  },
  sameDay: {
    label: "Prohibited in generated rotations",
    border: "border-red-500",
    text: "text-red-700",
    badge: "border-red-200 bg-red-100 text-red-700",
    card: "border-red-200 bg-red-50/70",
  },
} as const;

const RULE_TEXT: Record<HyroxDuplicateRule, { title: string; description: string }> = {
  consecutive: {
    title: "Consecutive-day repeats",
    description: "Same photographer keeps the same station for two or more days in a row.",
  },
  separate: {
    title: "Non-consecutive repeats",
    description: "Same photographer returns to the same station on separated event days.",
  },
  sameDay: {
    title: "Same-day station repetition",
    description: "A photographer repeats a primary station across shifts on one day. This violates the mandatory station-rotation rule — generated rotations never contain it; resolve manually edited cases by changing one of the assignments.",
  },
};

function fmtDays(a: HyroxDuplicateAlert) {
  return `Day: ${a.dayNumbers.map((n) => n ?? "?").join(", ")}`;
}

export default function HyroxAnalysisTab({ event }: TabProps) {
  const analysis = useMemo(() => analyzeHyroxRotation(event), [event]);
  const workload = useMemo(() => calculateHyroxWorkload(event), [event]);
  const groups = [
    { rule: "consecutive" as const, alerts: analysis.consecutive },
    { rule: "separate" as const, alerts: analysis.separate },
    { rule: "sameDay" as const, alerts: analysis.sameDay },
  ];
  const photographerByTag = new Map(event.photographers.map((p) => [p.acronym || p.name, p]));

  return (
    <div className="mx-auto max-w-[1400px] space-y-4">
      <div className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900">
          <BarChart3 size={20} className="text-blue-600" /> HYROX analysis
        </h2>
        <p className="text-sm text-slate-500">
          Review station-rotation risks and assignment patterns across all event days.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {groups.map((group) => {
          const tone = TONES[group.rule];
          return (
            <a key={group.rule} href={group.alerts.length ? `#hyrox-analysis-${group.rule}` : "#hyrox-analysis-results"} className="block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              <Card className={cn("h-full border-l-4 p-4 transition-shadow hover:shadow-md", tone.border)}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className={cn("text-3xl font-black leading-none", tone.text)}>{group.alerts.length}</p>
                    <p className="mt-2 text-sm font-bold text-slate-900">{RULE_TEXT[group.rule].title}</p>
                    <p className="mt-1 text-xs leading-snug text-slate-500">{RULE_TEXT[group.rule].description}</p>
                  </div>
                  <Badge className={tone.badge}>{tone.label}</Badge>
                </div>
              </Card>
            </a>
          );
        })}
      </div>

      <Card>
        <CardHeader
          title="Estimated workload"
          icon={<BarChart3 size={15} className="text-blue-600" />}
          action={
            <Badge className={workload.stats.incompleteCount ? "border-amber-200 bg-amber-100 text-amber-800" : "border-emerald-200 bg-emerald-100 text-emerald-700"}>
              {workload.stats.incompleteCount ? `${workload.stats.incompleteCount} incomplete` : "Calculated"}
            </Badge>
          }
        />
        <div className="border-b border-slate-100 px-4 py-2.5 text-xs leading-snug text-slate-500">
          Net working hours exclude configured break intervals and include explicitly scheduled cover work. Values are deterministic planning estimates, not measured attendance or validated fatigue data.
        </div>
        <div className="p-4">
          <HyroxWorkloadTable analysis={workload} />
        </div>
      </Card>

      <div id="hyrox-analysis-results" className="scroll-mt-32">
      <Card>
        <CardHeader
          title="Duplicate station rotation"
          icon={<AlertTriangle size={15} className="text-amber-600" />}
          action={
            <Badge className={analysis.total ? "border-amber-200 bg-amber-100 text-amber-800" : "border-emerald-200 bg-emerald-100 text-emerald-700"}>
              {analysis.total ? `${analysis.total} finding${analysis.total === 1 ? "" : "s"}` : "Clear"}
            </Badge>
          }
        />
        <div className="border-b border-slate-100 px-4 py-2.5 text-xs text-slate-500">
          Checks team-member station assignments across every day and shift. LS crew, external stations, jumper cover, and non-team names are ignored.
        </div>
        {analysis.total === 0 ? (
          <div className="p-4">
            <Empty
              icon={<CheckCircle2 size={28} className="text-emerald-500" />}
              title="No duplicate-station rotation issues"
              hint="Nobody is repeating the same station across shifts or event days."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {groups.map((group) => {
              if (!group.alerts.length) return null;
              const tone = TONES[group.rule];
              return (
                <section key={group.rule} id={`hyrox-analysis-${group.rule}`} className="scroll-mt-32 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className={tone.badge}>{group.alerts.length}</Badge>
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">{RULE_TEXT[group.rule].title}</h4>
                      <p className="text-xs text-slate-500">{RULE_TEXT[group.rule].description}</p>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">
                    {group.alerts.map((a) => {
                      const photographer = photographerByTag.get(a.name);
                      return (
                        <article
                          key={`${a.rule}-${a.name}-${a.station}-${a.dates.join("-")}`}
                          className={cn("rounded-lg border p-3", tone.card)}
                          title={a.dates.join(", ")}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-black text-slate-900">{a.name}</p>
                              {photographer?.name && photographer.name !== a.name && (
                                <p className="truncate text-[11px] font-medium text-slate-500">{photographer.name}</p>
                              )}
                            </div>
                            <Badge className={tone.badge}>{tone.label}</Badge>
                          </div>
                          <div className="mt-3 rounded-md bg-white/80 px-2.5 py-2 ring-1 ring-slate-900/5">
                            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Station</p>
                            <p className="mt-0.5 text-sm font-bold text-slate-900">{a.station}</p>
                            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                              <span className="font-semibold">{fmtDays(a)}</span>
                              {a.shifts && (
                                <span>{a.shifts.map((si) => `Shift ${si + 1}`).join(" + ")}</span>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </Card>
      </div>
    </div>
  );
}
