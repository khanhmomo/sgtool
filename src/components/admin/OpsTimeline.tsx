"use client";

import { memo, useMemo, useState } from "react";
import Link from "next/link";
import { useNow } from "./useNow";
import type { DashEvent } from "@/lib/admin-dashboard";
import { tzOffsetLabel } from "@/lib/tz";
import { localTimeInTz } from "@/lib/event-day";

/**
 * Global Operations Timeline — a compact Gantt of what is running, starting
 * and finishing, on ONE consistent UTC axis so international events compare
 * honestly.
 *
 * Honesty rules enforced here:
 * - events are DATE-based (YYYY-MM-DD). Bars span civil midnights in the
 *   event's own timezone converted to UTC instants. No precise start/end
 *   times are invented — the legend states the day precision explicitly.
 * - bar color meaning is singular and explained in the legend; text labels
 *   carry the same information so nothing depends on color alone.
 * - the now-line and countdowns tick on a 60s clock LOCAL to this component
 *   — the rest of the dashboard never re-renders because time passed.
 */

interface Row {
  id: string;
  name: string;
  startMs: number;
  endMs: number;
  opState: DashEvent["opState"];
  band: DashEvent["readinessBand"];
  critical: boolean;
  tz: string;
  tzApproximate: boolean;
  live: boolean;
  restDay: boolean;
  dateLabel: string;
  ownerAcronym: string;
  photographers: number;
  coverage: string;
  inconsistent: string;
  manual: boolean;
}

const BAR_COLORS: Record<string, string> = {
  live: "#059669",
  ready: "#2563eb",
  notready: "#d97706",
  critical: "#dc2626",
  inactive: "#94a3b8",
};

function barKind(r: Row): keyof typeof BAR_COLORS {
  if (r.critical) return "critical";
  if (r.live) return "live";
  if (r.opState === "ended" || r.opState === "unknown") return "inactive";
  return r.band === "ready" ? "ready" : "notready";
}

const KIND_LABEL: Record<string, string> = {
  live: "Live",
  ready: "Ready",
  notready: "Not ready",
  critical: "Critical",
  inactive: "Ended",
};

function fmtCountdown(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** single event row — memoized so the minute tick only repaints text, not structure */
interface Tick {
  ms: number;
  label: string;
  day: boolean;
}

const TimelineRow = memo(function TimelineRow({
  row,
  winStart,
  winEnd,
  nowMs,
  ticks,
  nowPct,
}: {
  row: Row;
  winStart: number;
  winEnd: number;
  nowMs: number;
  ticks: Tick[];
  nowPct: number;
}) {
  const span = winEnd - winStart;
  const kind = barKind(row);
  const color = BAR_COLORS[kind];

  const clippedStart = Math.max(row.startMs, winStart);
  const clippedEnd = Math.min(row.endMs, winEnd);
  const left = ((clippedStart - winStart) / span) * 100;
  const width = Math.max(((clippedEnd - clippedStart) / span) * 100, 0.6);
  const extendsBefore = row.startMs < winStart;
  const extendsAfter = row.endMs > winEnd;

  const startsFuture = row.startMs > nowMs;
  const countdown = row.live
    ? `ends in ${fmtCountdown(row.endMs - nowMs)}`
    : startsFuture
      ? `starts in ${fmtCountdown(row.startMs - nowMs)}`
      : row.opState === "ended"
        ? "ended"
        : "";

  const localNow = row.tz ? localTimeInTz(row.tz, new Date(nowMs)) : "";
  const tip = [
    row.name,
    `${row.dateLabel} — day-precision schedule (no exact times)`,
    row.tz ? `event local time ${localNow} (${row.tz}${row.tzApproximate ? ", approximate — no venue coordinates" : ""}, ${tzOffsetLabel(row.tz, nowMs)})` : "timezone unknown",
    `status: ${KIND_LABEL[kind]}${row.restDay ? " — rest day" : ""}${row.manual ? " · manual override" : ""}`,
    `TL ${row.ownerAcronym || "—"} · ${row.photographers} photographers · ${row.coverage} staffed`,
    row.inconsistent ? `⚠ ${row.inconsistent}` : "",
  ].filter(Boolean).join("\n");

  return (
    <Link
      href={`/events/${row.id}`}
      className="group flex items-center gap-2 px-2 py-[3px] hover:bg-slate-50"
      title={tip}
    >
      <span className="flex w-[104px] shrink-0 items-center gap-1 truncate sm:w-[150px]">
        <span className="truncate text-[10px] font-semibold text-slate-700 group-hover:text-blue-700">{row.name}</span>
      </span>
      <span className="relative h-[16px] min-w-0 flex-1">
        {ticks.map((t) => (
          <span
            key={t.ms}
            className={`pointer-events-none absolute inset-y-0 w-px ${t.day ? "bg-slate-200" : "bg-slate-100"}`}
            style={{ left: `${((t.ms - winStart) / (winEnd - winStart)) * 100}%` }}
          />
        ))}
        <span className="pointer-events-none absolute inset-y-0 w-[2px] bg-red-500/60" style={{ left: `${nowPct}%` }} />
        <span
          className={`absolute top-[3px] h-[10px] rounded-[3px] ${row.tzApproximate ? "opacity-70" : ""}`}
          style={{
            left: `${left}%`,
            width: `${width}%`,
            background: color,
            // rest days and approximate timezones get a striped treatment —
            // meaning carried by texture AND tooltip, never color alone
            backgroundImage: row.restDay || row.tzApproximate
              ? "repeating-linear-gradient(45deg, transparent, transparent 3px, rgba(255,255,255,0.45) 3px, rgba(255,255,255,0.45) 5px)"
              : undefined,
            clipPath: `${extendsBefore ? "polygon(6px 0, 100% 0, 100% 100%, 6px 100%, 0 50%)" : "none"}`,
          }}
        />
        {extendsAfter && (
          <span className="absolute top-[3px] h-[10px] w-[6px]" style={{ left: `calc(${left + width}% - 1px)`, background: color, clipPath: "polygon(0 0, 100% 50%, 0 100%)" }} />
        )}
      </span>
      <span className={`w-[70px] shrink-0 text-right text-[9px] font-semibold tabular-nums sm:w-[86px] ${row.live ? "text-emerald-700" : "text-slate-400"}`}>
        {countdown}
      </span>
    </Link>
  );
});

export default function OpsTimeline({ events, generatedAt }: { events: DashEvent[]; generatedAt: string }) {
  const [hours, setHours] = useState<24 | 48>(24);
  // the minute clock is LOCAL — the rest of the dashboard never re-renders
  // because time passed; memoized rows keep even this repaint trivial
  // before the first clock tick (~immediately after mount) the window anchors
  // on the server snapshot timestamp — parsing a prop is render-pure
  const tick = useNow(60000);
  const nowMs = tick ?? new Date(generatedAt).getTime();

  const model = useMemo(() => {
    const winMs = hours * 3600000;
    // small lookback so just-ended events and in-progress bars have context
    const winEnd = nowMs + winMs * 0.85;
    const winStart = winEnd - winMs;

    const rows: Row[] = [];
    let noSchedule = 0;
    for (const e of events) {
      if (!e.date || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
        noSchedule++;
        continue;
      }
      const tz = e.dayInfo?.tz || "";
      // THE schedule boundaries arrive server-computed — local civil
      // midnights in the event's timezone as UTC instants. The timeline
      // never re-derives them: one source, one truth, zero drift.
      const startMs = e.startMs;
      const endMs = e.endMs;
      if (!startMs || !endMs) continue;
      if (endMs <= winStart || startMs >= winEnd) continue; // outside window
      rows.push({
        id: e.id,
        name: e.name,
        startMs,
        endMs,
        opState: e.opState,
        band: e.readinessBand,
        critical: (e.issueCounts?.critical ?? 0) > 0,
        tz,
        tzApproximate: e.dayInfo?.approximate ?? true,
        live: e.opState === "in_progress" || e.opState === "between_days",
        restDay: e.opState === "between_days",
        dateLabel: `${e.date}${e.endDate && e.endDate !== e.date ? ` → ${e.endDate}` : ""}`,
        ownerAcronym: e.ownerAcronym,
        photographers: e.photographerCount,
        coverage: e.totalRows ? `${e.assignedRows}/${e.totalRows}` : "—",
        inconsistent: e.inconsistent,
        manual: e.statusMode === "manual",
      });
    }
    // live first, then imminent — peak operations surface at the top; the
    // rest scroll internally
    rows.sort((a, b) => {
      const ra = a.live ? 0 : 1;
      const rb = b.live ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return a.startMs - b.startMs;
    });

    // axis ticks — UTC hour marks; denser windows get coarser ticks.
    // day boundaries get emphasized ticks with date labels.
    const ticks: { ms: number; label: string; day: boolean }[] = [];
    const step = hours === 24 ? 4 * 3600000 : 8 * 3600000;
    const first = Math.ceil(winStart / 3600000) * 3600000;
    for (let t = first; t <= winEnd; t += 3600000) {
      const d = new Date(t);
      if (d.getUTCHours() === 0) {
        ticks.push({ ms: t, label: d.toISOString().slice(5, 10), day: true });
      } else if (t % step === 0) {
        ticks.push({ ms: t, label: `${String(d.getUTCHours()).padStart(2, "0")}:00`, day: false });
      }
    }
    return { rows, ticks, winStart, winEnd, noSchedule };
  }, [events, hours, nowMs]);

  const { rows, ticks, winStart, winEnd, noSchedule } = model;
  const span = winEnd - winStart;
  const nowPct = ((nowMs - winStart) / span) * 100;

  return (
    <div className="shrink-0 rounded-lg border border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-1.5">
        <span className="text-[13px] font-bold text-slate-800">Operations timeline</span>
        <span className="text-[9px] text-slate-400" title="Bars span whole local calendar dates in each event's own timezone, positioned on a shared UTC axis. Events have no precise start/end times — none are invented.">
          UTC axis · day precision
        </span>
        {/* compact legend — color + text, never color alone */}
        <span className="ml-auto flex items-center gap-2 text-[9px] font-semibold text-slate-500">
          {(["live", "ready", "notready", "critical", "inactive"] as const).map((k) => (
            <span key={k} className="flex items-center gap-0.5">
              <span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: BAR_COLORS[k] }} />
              {KIND_LABEL[k]}
            </span>
          ))}
          <span className="flex items-center gap-0.5" title="Vertical line — current time">
            <span className="inline-block h-[10px] w-[2px] bg-red-500" /> now
          </span>
        </span>
        <div className="flex items-center gap-0.5 rounded-md border border-slate-200 p-0.5">
          {([24, 48] as const).map((h) => (
            <button
              key={h}
              onClick={() => setHours(h)}
              className={`rounded px-1.5 py-0.5 text-[9px] font-bold tabular-nums ${hours === h ? "bg-slate-900 text-white" : "text-slate-500"}`}
            >
              {h}h
            </button>
          ))}
        </div>
      </div>

      {/* rows — internally scrollable; sized for quiet periods, scales to peak */}
      <div className="relative max-h-[132px] overflow-y-auto overscroll-contain pb-1">
      {/* axis header — hour ticks aligned with the bar track */}
      <div className="sticky top-0 z-10 flex items-center gap-2 bg-white px-2 pt-1">
        <span className="w-[104px] shrink-0 sm:w-[150px]" />
        <span className="relative h-[14px] min-w-0 flex-1">
          {ticks.map((t) => (
            <span
              key={t.ms}
              className={`absolute top-0 -translate-x-1/2 text-[8px] tabular-nums ${t.day ? "font-bold text-slate-600" : "hidden text-slate-400 sm:inline"}`}
              style={{ left: `${((t.ms - winStart) / span) * 100}%` }}
            >
              {t.label}
            </span>
          ))}
        </span>
        <span className="w-[70px] shrink-0 text-right text-[8px] font-semibold uppercase tracking-wide text-slate-400 sm:w-[86px]">UTC</span>
      </div>


        {rows.length === 0 && (
          <p className="px-3 py-4 text-center text-xs text-slate-400">
            No events inside the next {hours}h window{noSchedule ? ` · ${noSchedule} without schedule dates` : ""}.
          </p>
        )}
        {rows.map((r) => (
          <TimelineRow key={r.id} row={r} winStart={winStart} winEnd={winEnd} nowMs={nowMs} ticks={ticks} nowPct={nowPct} />
        ))}
      </div>
      {noSchedule > 0 && rows.length > 0 && (
        <p className="border-t border-slate-100 px-3 py-0.5 text-[9px] text-slate-400">
          {noSchedule} event{noSchedule === 1 ? "" : "s"} without schedule dates cannot be placed on a timeline
        </p>
      )}
    </div>
  );
}
