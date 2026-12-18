/**
 * Shared visual vocabulary — the single source of truth for what every
 * color, shape, icon and abbreviation on the command center MEANS.
 * Panels import these components so the interface and its legends can
 * never drift apart.
 */
import { Radio, Users, Eye, AlertTriangle, FileCheck, FileX, Check, X, Minus } from "lucide-react";

/* ---------- severity ---------- */
export const SEVERITY = {
  critical: { label: "Critical", dot: "bg-red-500", text: "text-red-600", desc: "Immediate intervention — an event is operationally failing or about to" },
  warning: { label: "Warning", dot: "bg-amber-500", text: "text-amber-600", desc: "Needs attention soon — degraded but not yet failing" },
  info: { label: "Info", dot: "bg-blue-400", text: "text-blue-500", desc: "Worth knowing — no operational risk right now" },
} as const;

/* ---------- operational states ---------- */
export const OP_STATES = [
  { key: "in_progress", label: "Live", chipCls: "bg-emerald-100 text-emerald-800", desc: "Schedule says the event is running today, in the event's own timezone" },
  { key: "between_days", label: "Rest day", chipCls: "bg-teal-100 text-teal-800", desc: "Multi-day event, currently between scheduled operational days" },
  { key: "upcoming", label: "Upcoming", chipCls: "bg-blue-100 text-blue-800", desc: "Starts in the future" },
  { key: "ended", label: "Ended", chipCls: "bg-slate-100 text-slate-500", desc: "All scheduled days are in the past" },
  { key: "unknown", label: "Unknown", chipCls: "bg-slate-100 text-slate-400", desc: "No usable schedule dates" },
] as const;

/* ---------- event-day segments ---------- */
export function DaySegSwatch({ kind }: { kind: "done" | "now" | "next" }) {
  const cls = kind === "done" ? "bg-slate-300" : kind === "now" ? "bg-emerald-500" : "bg-slate-100 border border-slate-200";
  return <span className={`inline-block h-[7px] w-3 rounded-[2px] ${cls}`} />;
}
export const DAY_SEGMENTS = [
  { kind: "done" as const, label: "Past scheduled day" },
  { kind: "now" as const, label: "Today (current operational day)" },
  { kind: "next" as const, label: "Future scheduled day" },
];

/** compact inline legend for the day-progress bar — used in panel footers
    AND in the dashboard key so the two can never disagree */
export function DaySegLegend({ compact }: { compact?: boolean }) {
  return (
    <span className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 ${compact ? "text-[9px]" : "text-[10px]"} text-slate-500`}>
      {DAY_SEGMENTS.map((s) => (
        <span key={s.kind} className="flex items-center gap-1">
          <DaySegSwatch kind={s.kind} /> {s.label}
        </span>
      ))}
    </span>
  );
}

/* ---------- readiness states ---------- */
export type ReqState = "done" | "missing" | "na";
export const REQ_STATES: { key: ReqState; label: string; swatch: string; desc: string }[] = [
  { key: "done", label: "Complete", swatch: "bg-emerald-100 text-emerald-700", desc: "Requirement is met" },
  { key: "missing", label: "Incomplete", swatch: "bg-red-100 text-red-700", desc: "Requirement applies and is not met" },
  { key: "na", label: "Not applicable", swatch: "bg-slate-100 text-slate-400", desc: "Does not apply to this event type — never counted as a failure" },
];
export function ReqSwatch({ state, size = 14 }: { state: ReqState; size?: number }) {
  const def = REQ_STATES.find((r) => r.key === state)!;
  const inner =
    state === "done" ? <Check size={9} strokeWidth={3} /> :
    state === "missing" ? <X size={9} strokeWidth={3} /> :
    <Minus size={9} strokeWidth={3} />;
  return (
    <span className={`flex items-center justify-center rounded ${def.swatch}`} style={{ width: size, height: size }} aria-hidden>
      {inner}
    </span>
  );
}
export function ReadinessLegend({ compact }: { compact?: boolean }) {
  return (
    <span className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 ${compact ? "text-[9px]" : "text-[10px]"} text-slate-500`}>
      {REQ_STATES.map((r) => (
        <span key={r.key} className="flex items-center gap-1" title={r.desc}>
          <ReqSwatch state={r.key} /> {r.label}
        </span>
      ))}
    </span>
  );
}

/* ---------- map markers — same shapes the map itself renders ---------- */
export function MarkerSwatch({ kind }: { kind: "green" | "amber" | "red" | "gray" }) {
  const colors = { green: "#059669", amber: "#d97706", red: "#dc2626", gray: "#94a3b8" };
  const c = colors[kind];
  if (kind === "green")
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="10" fill="none" stroke={c} strokeOpacity="0.35" strokeWidth="3" />
        <circle cx="12" cy="12" r="6.5" fill={c} stroke="white" strokeWidth="2" />
      </svg>
    );
  if (kind === "red")
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
        <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" transform="rotate(45 12 12)" fill={c} stroke="white" strokeWidth="1.8" />
        <circle cx="12" cy="12" r="2.5" fill="white" />
      </svg>
    );
  if (kind === "gray")
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="6" fill="white" fillOpacity="0.9" stroke={c} strokeWidth="2.5" />
      </svg>
    );
  return (
    <svg width="11" height="14" viewBox="0 0 24 34" aria-hidden>
      <path d="M12 1 C6 1 2 5.8 2 11 c0 7.5 10 22 10 22 s10 -14.5 10 -22 C22 5.8 18 1 12 1 z" fill={c} stroke="white" strokeWidth="1.6" />
      <circle cx="12" cy="11" r="4" fill="white" />
    </svg>
  );
}
export const MARKER_MEANINGS: { kind: "green" | "amber" | "red" | "gray"; label: string; desc: string }[] = [
  { kind: "green", label: "Live, no critical issue", desc: "Haloed circle — schedule says running now, nothing critical known" },
  { kind: "amber", label: "Upcoming or warning", desc: "Teardrop pin — starts soon, or running with a non-critical concern" },
  { kind: "red", label: "Critical issue", desc: "Alert diamond — something operationally critical, wherever it is in its lifecycle" },
  { kind: "gray", label: "Ended / unknown / conflict", desc: "Hollow dot — inactive, or stored status contradicts the schedule" },
];

/* ---------- traffic colors ---------- */
export const TRAFFIC_COLORS = [
  { cls: "bg-blue-500", label: "Photographer traffic", desc: "Visits to public Photographer Pages" },
  { cls: "bg-violet-500", label: "Team leader traffic", desc: "Visits by logged-in team leaders" },
];

/* ---------- telemetry health states ---------- */
export const HEALTH_STATES = [
  { label: "Operational", dot: "bg-emerald-500", desc: "Measured and healthy" },
  { label: "Degraded", dot: "bg-amber-500", desc: "Measured, worse than expected" },
  { label: "Failed", dot: "bg-red-500", desc: "Measured and failing" },
  { label: "Unknown", dot: "bg-slate-400", desc: "Instrumented but no measurement yet" },
  { label: "Not monitored", dot: "bg-slate-300", desc: "No instrumentation exists — honest absence, never a fake zero" },
];

/* ---------- misc icons reused in the key ---------- */
export const ICON_KEY = [
  { icon: <Radio size={12} className="text-emerald-600" />, label: "Live operations" },
  { icon: <Users size={12} className="text-slate-500" />, label: "Photographers on roster" },
  { icon: <Eye size={12} className="text-blue-600" />, label: "Photographer Page views" },
  { icon: <FileCheck size={12} className="text-emerald-600" />, label: "Tactic published — photographers can see assignments" },
  { icon: <FileX size={12} className="text-red-600" />, label: "Tactic unpublished — photographers see nothing" },
  { icon: <AlertTriangle size={12} className="text-red-500" />, label: "Operational issue" },
];
