"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Info, Lightbulb, ShieldAlert, X } from "lucide-react";
import { Empty } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { EventDTO } from "@/types";
import { analyzeTacticIssues, type TacticIssue, type TacticIssueSeverity } from "@/lib/tactic-issues";

const TONE: Record<TacticIssueSeverity, { label: string; icon: typeof ShieldAlert; badge: string; row: string; text: string }> = {
  conflict: {
    label: "Conflicts",
    icon: ShieldAlert,
    badge: "border-red-200 bg-red-100 text-red-700",
    row: "border-red-200 bg-red-50/60",
    text: "text-red-700",
  },
  warning: {
    label: "Warnings",
    icon: AlertTriangle,
    badge: "border-amber-200 bg-amber-100 text-amber-800",
    row: "border-amber-200 bg-amber-50/60",
    text: "text-amber-700",
  },
  advisory: {
    label: "Advisories",
    icon: Lightbulb,
    badge: "border-blue-200 bg-blue-100 text-blue-700",
    row: "border-blue-200 bg-blue-50/50",
    text: "text-blue-700",
  },
};

/** Compact Issues toolbar button + drawer (desktop) / full-width sheet (mobile).
    Purely deterministic — same visual language as the History drawer. */
export default function TacticIssues({
  event,
  onNavigate,
  size = "sm",
}: {
  event: EventDTO;
  /** Navigate to the affected assignment — implementations switch day/tab in
      the host editor and flash the target row or station cell. */
  onNavigate: (issue: TacticIssue) => void;
  size?: "sm" | "xs";
}) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const report = useMemo(() => analyzeTacticIssues(event), [event]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const total = report.issues.length;
  const topSeverity: TacticIssueSeverity | null = report.conflicts ? "conflict" : report.warnings ? "warning" : report.advisories ? "advisory" : null;
  const btn = size === "sm"
    ? "flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
    : "flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50";

  const groups: { severity: TacticIssueSeverity; items: TacticIssue[] }[] = (["conflict", "warning", "advisory"] as const)
    .map((severity) => ({ severity, items: report.issues.filter((i) => i.severity === severity) }))
    .filter((g) => g.items.length);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={total ? "Review tactic issues" : "Review tactic issues — none detected"}
        className={cn(btn, total && topSeverity === "conflict" && "border-red-300")}
      >
        {topSeverity === "conflict" ? <ShieldAlert size={size === "sm" ? 14 : 12} className="text-red-600" />
          : topSeverity === "warning" ? <AlertTriangle size={size === "sm" ? 14 : 12} className="text-amber-600" />
          : topSeverity === "advisory" ? <Lightbulb size={size === "sm" ? 14 : 12} className="text-blue-600" />
          : <CheckCircle2 size={size === "sm" ? 14 : 12} className="text-emerald-600" />}
        Issues
        {total > 0 && (
          <span className={cn(
            "ml-0.5 inline-flex min-w-5 items-center justify-center rounded-full px-1 text-[10px] font-bold",
            topSeverity === "conflict" ? "bg-red-600 text-white" : topSeverity === "warning" ? "bg-amber-500 text-white" : "bg-blue-600 text-white"
          )}>
            {total}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="tactic-issues-title">
          <button aria-label="Close issues" onClick={() => setOpen(false)} className="absolute inset-0 bg-slate-900/25 backdrop-blur-[1px]" />
          <div ref={panelRef} className="relative flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-2xl sm:max-w-xl">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <div className="min-w-0">
                <h3 id="tactic-issues-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <ShieldAlert size={15} className="text-blue-600" /> Tactic issues
                </h3>
                <p className="mt-0.5 text-xs leading-snug text-slate-500">
                  Deterministic checks over current assignments · nothing is changed automatically
                </p>
              </div>
              <button
                ref={closeRef}
                onClick={() => setOpen(false)}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 outline-none ring-blue-500/30 hover:bg-slate-100 hover:text-slate-700 focus:ring-2"
              >
                <X size={13} /> esc
              </button>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              {/* Legend + counts */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {(Object.keys(TONE) as TacticIssueSeverity[]).map((sev) => {
                  const t = TONE[sev];
                  const Icon = t.icon;
                  const count = sev === "conflict" ? report.conflicts : sev === "warning" ? report.warnings : report.advisories;
                  return (
                    <span key={sev} title={
                      sev === "conflict" ? "Invalid or inconsistent data — fix before race day"
                        : sev === "warning" ? "Probable operational problem — review"
                        : "Non-blocking review hint"
                    } className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold", count ? t.badge : "border-slate-200 bg-slate-50 text-slate-400")}>
                      <Icon size={11} /> {t.label} {count}
                    </span>
                  );
                })}
              </div>

              {total === 0 ? (
                <Empty
                  icon={<CheckCircle2 size={28} />}
                  title="No issues detected"
                  hint={
                    report.complete
                      ? "No conflicts, warnings or advisories in the current tactic. Checks only cover what the data supports — unconfigured times, optional roles and missing equipment data are never treated as problems."
                      : `No conflicts, warnings or advisories detected, but some checks were limited: ${report.limitations.join("; ")}.`
                  }
                />
              ) : (
                <div className="space-y-4">
                  {groups.map(({ severity, items }) => {
                    const t = TONE[severity];
                    const Icon = t.icon;
                    return (
                      <section key={severity} aria-label={t.label}>
                        <h4 className={cn("mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide", t.text)}>
                          <Icon size={13} /> {t.label}
                        </h4>
                        <ul className="space-y-1.5">
                          {items.map((issue) => (
                            <li key={issue.id} className={cn("rounded-lg border px-3 py-2", t.row)}>
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                                    <span>{issue.dayLabel}</span>
                                    <span className="text-slate-300">·</span>
                                    <span className="normal-case tracking-normal">{issue.context}</span>
                                  </p>
                                  <p className="mt-1 text-xs leading-snug text-slate-800">
                                    <span className="font-bold">{issue.subject}</span>{" — "}
                                    {issue.description}
                                  </p>
                                </div>
                                {issue.focus && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onNavigate(issue);
                                      setOpen(false);
                                    }}
                                    className="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                                  >
                                    Go to <ChevronRight size={11} />
                                  </button>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </section>
                    );
                  })}
                  {report.limitations.length > 0 && (
                    <p className="flex items-start gap-1.5 rounded-md bg-slate-50 px-3 py-2 text-[11px] leading-snug text-slate-500">
                      <Info size={12} className="mt-0.5 shrink-0" />
                      <span>Some checks were limited: {report.limitations.join("; ")}. Missing timing or equipment data is never treated as a problem by itself.</span>
                    </p>
                  )}
                </div>
              )}

              {total > 0 && (
                <p className="mt-4 flex items-start gap-1.5 text-[11px] leading-snug text-slate-400">
                  <Info size={12} className="mt-0.5 shrink-0" />
                  <span>Issues are advisory only — they never block publishing, change assignments or affect the event lifecycle. Missing timing or equipment data is never treated as a problem by itself.</span>
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

