"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { Badge, Button, Card, CardHeader } from "@/components/ui";
import { STATUS_META } from "@/lib/design";
import {
  hyroxOperationalDays,
  isHyroxLifecycleEvent,
  readiness,
  type ReqKey,
  type Requirement,
} from "@/lib/lifecycle";
import { cn, fmtDate } from "@/lib/utils";
import type { EventDTO, TacticDay } from "@/types";
import { tacticDayKey } from "@/lib/tactic-meta";
import type { TabId, TabProps } from "./EventWorkspace";

function outdoorRows(day: TacticDay) {
  return [
    ...(day.rows || []),
    ...(day.categories || []).flatMap((c) => c.rows || []),
  ];
}

function outdoorTabLabel(day: TacticDay) {
  return day.label || fmtDate(day.date);
}

function firstUnstaffedOutdoorTarget(event: EventDTO) {
  const days = event.tacticDays || [];
  for (const day of days) {
    const row = outdoorRows(day).find((r) => !(r.photographer || "").trim());
    if (row) return { day: tacticDayKey(day), label: outdoorTabLabel(day), focus: row.id || "" };
  }
  const anyRows = days.some((d) => outdoorRows(d).length > 0);
  if (!days.length) {
    // Legacy flat tactics are materialized onto the first event day by the
    // editor, so their stable row ids can still be focused by the deep link.
    const row = (event.tactic || []).find((r) => !(r.photographer || "").trim());
    const firstDate = (event.date || "").slice(0, 10);
    return {
      day: firstDate ? tacticDayKey({ date: firstDate }) : "",
      label: firstDate ? fmtDate(firstDate) : "",
      focus: row?.id || "",
    };
  }
  return {
    day: !anyRows && days[0] ? tacticDayKey(days[0]) : "",
    label: days[0] ? outdoorTabLabel(days[0]) : "",
    focus: "",
  };
}

function firstUnstaffedHyroxTarget(event: EventDTO) {
  const days = hyroxOperationalDays(event);
  for (const day of days) {
    const shifts = day.tactic?.shifts || [];
    for (let si = 0; si < shifts.length; si++) {
      const sti = (shifts[si] || []).findIndex((r) =>
        !(r.photographers || []).some((x) => x.trim()) && !(r.ls || []).some((x) => x.trim())
      );
      if (sti >= 0) return { day: day.date || "", label: fmtDate(day.date), focus: `s${si + 1}r${sti + 1}` };
    }
  }
  const anyRows = days.some((d) => (d.tactic?.shifts || []).flatMap((s) => s || []).length > 0);
  return { day: !anyRows && days[0]?.date ? days[0].date : "", label: days[0]?.date ? fmtDate(days[0].date) : "", focus: "" };
}

function firstUnpublishedTarget(event: EventDTO) {
  if (isHyroxLifecycleEvent(event.type)) {
    const day = hyroxOperationalDays(event).find((d) => !d.published);
    return { day: day?.date || "", label: day?.date ? fmtDate(day.date) : "" };
  }
  const day = (event.tacticDays || []).find((d) => !d.published);
  return { day: day ? tacticDayKey(day) : "", label: day ? outdoorTabLabel(day) : "" };
}

function workspaceHref(event: EventDTO, tab: TabId, day = "", focus = "") {
  const params = new URLSearchParams({ tab });
  if (day) params.set("day", day);
  if (focus) params.set("focus", focus);
  return `/events/${event.id}?${params.toString()}`;
}

function requirementLink(event: EventDTO, key: ReqKey) {
  const target = (tab: TabId, day = "", focus = "") => ({
    tab,
    day,
    focus,
    href: workspaceHref(event, tab, day, focus),
    label: day ? `Open ${tab === "tactic" ? "Tactic" : tab} · ${fmtDate(day)}` : "",
  });
  if (key === "team_leader") return { ...target("settings"), label: "Open Settings" };
  if (key === "roster") return { ...target("team"), label: "Open Team" };
  if (key === "positions") {
    const targetDay = isHyroxLifecycleEvent(event.type) ? firstUnstaffedHyroxTarget(event) : firstUnstaffedOutdoorTarget(event);
    return {
      ...target("tactic", targetDay.day, targetDay.focus),
      label: targetDay.day ? `Open Tactic · ${targetDay.label}` : "Open Tactic",
    };
  }
  if (key === "tactic_published") {
    const targetDay = firstUnpublishedTarget(event);
    return { ...target("tactic", targetDay.day), label: targetDay.day ? `Open Tactic · ${targetDay.label}` : "Open Tactic" };
  }
  return { ...target("course"), label: "Open Course & Positions" };
}

function RequirementRow({ event, requirement, openWorkspaceTab }: {
  event: EventDTO;
  requirement: Requirement;
  openWorkspaceTab?: TabProps["openWorkspaceTab"];
}) {
  const link = requirementLink(event, requirement.key);
  const done = requirement.met;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
      {done ? (
        <CheckCircle2 size={16} className="shrink-0 text-emerald-600" aria-label="Requirement met" />
      ) : requirement.blocking ? (
        <XCircle size={16} className="shrink-0 text-red-600" aria-label="Blocking requirement missing" />
      ) : (
        <AlertTriangle size={16} className="shrink-0 text-amber-500" aria-label="Advisory missing" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium text-slate-800">{requirement.label}</span>
          <span className={cn(
            "rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
            requirement.blocking ? "bg-slate-100 text-slate-500" : "bg-amber-50 text-amber-700"
          )}>
            {requirement.blocking ? "Blocking" : "Advisory"}
          </span>
        </div>
        <p className={cn("mt-0.5 text-xs", done ? "text-slate-500" : requirement.blocking ? "text-slate-600" : "text-amber-700")}>
          {requirement.detail}
        </p>
      </div>
      <Link
        href={link.href}
        onClick={(e) => {
          if (!openWorkspaceTab || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          openWorkspaceTab(link.tab, { day: link.day, focus: link.focus });
        }}
        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-blue-600 outline-none ring-blue-500/30 hover:bg-blue-50 focus:ring-2"
      >
        {done ? "View" : "Fix"} <ArrowRight size={12} />
        <span className="sr-only"> — {link.label}</span>
      </Link>
    </li>
  );
}

export default function EventReadinessPanel({ event, patch, openWorkspaceTab }: Pick<TabProps, "event" | "patch" | "openWorkspaceTab">) {
  const [resumeBusy, setResumeBusy] = useState(false);
  const summary = readiness(event);
  const blocking = summary.requirements.filter((r) => r.applicable && r.blocking);
  const metBlocking = blocking.filter((r) => r.met).length;
  const pct = blocking.length ? Math.round((metBlocking / blocking.length) * 100) : 0;
  const rows = summary.requirements.filter((r) => r.applicable);
  const st = STATUS_META[event.status] || STATUS_META.planning;
  const manual = (event.statusMode || "manual") === "manual";
  const pinnedByUser = !!(event.statusOverrideBy || event.statusOverrideByAcronym || event.statusOverrideAt);

  async function resumeAutomatic() {
    setResumeBusy(true);
    try {
      await patch({ statusMode: "auto" });
    } finally {
      setResumeBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Event readiness"
        icon={<ClipboardCheck size={15} className="text-blue-600" />}
        action={
          <Badge className={st.badge}>
            <span className={cn("h-1.5 w-1.5 rounded-full", st.dot)} /> {st.label}
          </Badge>
        }
      />
      <div className="border-b border-slate-100 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-full flex-1 sm:min-w-44">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-semibold text-slate-800">
                {metBlocking} / {blocking.length} requirements met
              </span>
              <span className="text-slate-400">{pct}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="Blocking readiness requirements met"
              aria-valuemin={0}
              aria-valuemax={blocking.length}
              aria-valuenow={metBlocking}
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100"
            >
              <div
                className={cn("h-full rounded-full transition-[width]", summary.ready ? "bg-emerald-500" : "bg-blue-600")}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
          <Badge className={manual ? "border-violet-200 bg-violet-50 text-violet-700" : "border-slate-200 bg-slate-50 text-slate-600"}>
            {manual ? "Manual mode" : "Automatic mode"}
          </Badge>
          {summary.advisoryUnmet.length > 0 && (
            <Badge className="border-amber-200 bg-amber-50 text-amber-700">
              {summary.advisoryUnmet.length} advisor{summary.advisoryUnmet.length === 1 ? "y" : "ies"}
            </Badge>
          )}
        </div>
      </div>

      <ul className="divide-y divide-slate-100">
        {rows.map((r) => <RequirementRow key={r.key} event={event} requirement={r} openWorkspaceTab={openWorkspaceTab} />)}
      </ul>

      <div className="space-y-2 border-t border-slate-100 px-4 py-3">
        {manual ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-800">
            <div className="min-w-52 flex-1">
              <b>{pinnedByUser ? "Manual override" : "Manual / legacy-protected mode"}</b> — automatic lifecycle transitions are paused.
              {event.statusOverrideByAcronym && <> Pinned by {event.statusOverrideByAcronym}</>}
              {event.statusOverrideAt && <> on {fmtDate(event.statusOverrideAt)}</>}.
              {event.statusOverrideReason && <> Reason: {event.statusOverrideReason}</>}
            </div>
            <Button size="xs" variant="outline" loading={resumeBusy} onClick={resumeAutomatic}>
              <RotateCcw size={12} /> Resume automatic
            </Button>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            <b>Automatic lifecycle</b> — Planning ↔ Ready uses these blocking requirements; schedule boundaries remain server-controlled.
          </p>
        )}

        {event.lifecycleFlag === "timezone-uncertain" && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              <b>Timezone uncertain</b> — no reliable coordinates. Automatic transitions near event-local midnight are paused until positions or venue coordinates are added.
            </span>
          </div>
        )}
        {event.lifecycleFlag === "no-schedule" && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span><b>Schedule incomplete</b> — automatic lifecycle evaluation is disabled until valid event dates are saved.</span>
          </div>
        )}
        {(event.status === "live" || event.status === "completed" || event.status === "archived") && (
          <p className="text-[11px] text-slate-400">
            Current status is authoritative; incomplete readiness does not revert Live, Completed or Archived events.
          </p>
        )}
      </div>
    </Card>
  );
}
