"use client";

import type { EventDayInfo } from "@/lib/event-day";

/** Segmented event-day progress — completed / current / upcoming day states.
    Deliberately NOT a task-completion indicator: it tracks calendar position
    within the event, nothing more. */
export default function DayProgress({ info }: { info: EventDayInfo }) {
  if (!info.total) return null;

  if (info.restDay) {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 ring-1 ring-amber-200">
        Rest day · {info.total} day{info.total === 1 ? "" : "s"} total
      </span>
    );
  }
  if (info.day === null) return null;

  const compact = info.total > 12;
  return (
    <span className="inline-flex items-center gap-1.5" title={`${info.tz}${info.approximate ? " (approximate)" : ""}`}>
      {!compact && (
        <span className="flex gap-[3px]">
          {Array.from({ length: info.total }, (_, i) => {
            const state = i + 1 < info.day! ? "done" : i + 1 === info.day ? "now" : "next";
            return (
              <span
                key={i}
                className={`h-3 w-1.5 rounded-sm ${
                  state === "done" ? "bg-slate-300" : state === "now" ? "bg-emerald-500" : "bg-slate-100 ring-1 ring-slate-200"
                }`}
              />
            );
          })}
        </span>
      )}
      <span className="whitespace-nowrap text-[10px] font-bold text-emerald-700">
        Day {info.day} of {info.total}
      </span>
    </span>
  );
}
