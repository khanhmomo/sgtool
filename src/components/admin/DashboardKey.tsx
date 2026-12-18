"use client";

import { useState } from "react";
import { BookOpen, X, Pin } from "lucide-react";
import {
  SEVERITY, OP_STATES, DAY_SEGMENTS, DaySegSwatch, REQ_STATES, ReqSwatch,
  MARKER_MEANINGS, MarkerSwatch, TRAFFIC_COLORS, HEALTH_STATES, ICON_KEY,
} from "./vocab";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">{title}</h3>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function Row({ visual, label, desc }: { visual: React.ReactNode; label: string; desc: string }) {
  return (
    <div className="flex items-start gap-2">
      <span className="flex w-5 shrink-0 items-center justify-center pt-0.5">{visual}</span>
      <div className="min-w-0">
        <span className="text-[11px] font-bold text-slate-800">{label}</span>
        <span className="text-[11px] text-slate-500"> — {desc}</span>
      </div>
    </div>
  );
}

/**
 * Dashboard key — a drawer explaining every visual convention on the board.
 * Every row reuses the SAME components the panels render (vocab.tsx), so
 * this key cannot drift out of sync with the interface it describes.
 */
export default function DashboardKey() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
        title="How to read this dashboard — explains every color, shape and abbreviation"
        aria-label="Open dashboard key"
      >
        <BookOpen size={12} /> <span className="hidden sm:inline">Key</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-[70]" role="dialog" aria-label="Dashboard key">
          <div className="absolute inset-0 bg-slate-900/30" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-sm flex-col bg-white shadow-2xl">
            <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-2.5">
              <BookOpen size={14} className="text-slate-500" />
              <span className="text-[13px] font-bold text-slate-800">How to read this dashboard</span>
              <button onClick={() => setOpen(false)} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100" aria-label="Close">
                <X size={14} />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
              <Section title="Automatic lifecycle management">
                <p className="text-[11px] leading-snug text-slate-500">
                  Event statuses are managed automatically: <b>planning → ready → live → completed</b>, driven by the
                  schedule in the event&apos;s own timezone and its readiness requirements — no manual maintenance needed.
                  A violet pin icon <Pin size={11} className="inline-block align-middle text-violet-500" /> means a human has
                  pinned the status (<b>manual override</b>): automation is paused for that event but conflict monitoring
                  continues. Resume from the event&apos;s settings page.
                </p>
              </Section>

              <Section title="Event lifecycle — computed from the schedule, not human-entered status">
                {OP_STATES.map((st) => (
                  <Row key={st.key} visual={<span className={`rounded px-1 py-px text-[8px] font-extrabold ${st.chipCls}`}>{st.label.toUpperCase()}</span>} label={st.label} desc={st.desc} />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  A &quot;CONFLICT&quot; badge means the stored status contradicts the schedule — the schedule is trusted, and the mismatch itself becomes an issue.
                </p>
              </Section>

              <Section title="Severity levels">
                {Object.values(SEVERITY).map((sv) => (
                  <Row key={sv.label} visual={<span className={`h-2 w-2 rounded-full ${sv.dot}`} />} label={sv.label} desc={sv.desc} />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  Counters in Action required count individual issues; the event count beside the panel title counts affected events.
                </p>
              </Section>

              <Section title="Event day progress — schedule position, never task completion">
                {DAY_SEGMENTS.map((d) => (
                  <Row key={d.kind} visual={<DaySegSwatch kind={d.kind} />} label={d.label} desc="" />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  &quot;Day 3/5&quot; means the event is on its 3rd of 5 scheduled days in its own timezone. Past segments do NOT mean photography work is complete.
                </p>
              </Section>

              <Section title="Live operations metrics">
                {ICON_KEY.map((k) => (
                  <Row key={k.label} visual={k.icon} label={k.label} desc="" />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  &quot;staffed 42/44&quot; = assignment coverage: 42 of 44 required shooting positions have an assigned photographer. The bar is green when fully staffed, amber above 75%, red below. &quot;views&quot; counts Photographer Page visits since the event&apos;s local midnight — attention, not attendance.
                </p>
              </Section>

              <Section title="Upcoming readiness checklist">
                {REQ_STATES.map((r) => (
                  <Row key={r.key} visual={<ReqSwatch state={r.key} />} label={r.label} desc={r.desc} />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  TL = team leader assigned · Roster = photographers on roster · Positions = shooting positions staffed · Tactic = published · Course = course file loaded · GPX = positions mapped for check-in. Hover any item for the exact reason. Greyed-out labels are not applicable to that event type and never count as failures.
                </p>
              </Section>

              <Section title="Operations timeline">
                <Row visual={<span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: "#059669" }} />} label="Live" desc="Schedule says the event is running now" />
                <Row visual={<span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: "#2563eb" }} />} label="Ready" desc="Upcoming, all preparation requirements met" />
                <Row visual={<span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: "#d97706" }} />} label="Not ready" desc="Upcoming with incomplete preparation" />
                <Row visual={<span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: "#dc2626" }} />} label="Critical" desc="Critical operational issue, whatever the schedule state" />
                <Row visual={<span className="inline-block h-[7px] w-[12px] rounded-[2px]" style={{ background: "#94a3b8" }} />} label="Ended" desc="Schedule is in the past or no usable dates" />
                <Row visual={<span className="inline-block h-[10px] w-[2px] bg-red-500" />} label="Now line" desc="Current instant on the shared UTC axis" />
                <p className="text-[10px] leading-snug text-slate-400">
                  Bars span whole local calendar dates in each event&apos;s own timezone, converted to UTC so international
                  events compare honestly. Events have no exact start/end times — none are invented. Striped bars mark
                  rest days or approximate timezones (missing venue coordinates). Hover any bar for event-local time,
                  staffing and readiness; click to open the event.
                </p>
              </Section>

              <Section title="Map markers">
                {MARKER_MEANINGS.map((m) => (
                  <Row key={m.kind} visual={<MarkerSwatch kind={m.kind} />} label={m.label} desc={m.desc} />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  Numbered squares are clusters of nearby events — click to list them. Lifecycle and health are independent: an event can be live AND critical at once; the diamond means look at it now.
                </p>
              </Section>

              <Section title="Traffic analytics colors">
                {TRAFFIC_COLORS.map((t) => (
                  <Row key={t.label} visual={<span className={`h-2 w-2 rounded-full ${t.cls}`} />} label={t.label} desc={t.desc} />
                ))}
              </Section>

              <Section title="System telemetry">
                {HEALTH_STATES.map((h) => (
                  <Row key={h.label} visual={<span className={`h-2 w-2 rounded-full ${h.dot}`} />} label={h.label} desc={h.desc} />
                ))}
                <p className="text-[10px] leading-snug text-slate-400">
                  &quot;Errors · 24h&quot; = server-side errors captured by instrumentation in the last 24 hours. &quot;P95&quot; = the latency that 95% of requests stay under. &quot;Not monitored&quot; means no instrumentation exists — it is never a disguised zero.
                </p>
              </Section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
