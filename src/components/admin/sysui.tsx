"use client";

/**
 * Design system for the System & Analytics workspace — THE canonical
 * primitives. Every panel, table, badge, KPI and empty state in the
 * observability views uses these so the workspace reads as one application.
 *
 * Semantic color law:
 *   emerald = healthy/success · amber = warning/degraded · red = critical/failed
 *   slate   = inactive/unknown/unavailable (always with an explicit label)
 */

export type HealthState = "operational" | "degraded" | "critical" | "unknown" | "stale" | "not-monitored";

// ---------- formatting ----------

export function relTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 0) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return `${Math.max(0, Math.floor(diff / 1000))}s ago`;
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function fmtMs(v: number | null | undefined): string {
  if (v === null || v === undefined || !isFinite(v)) return "—";
  if (v < 1) return `${Math.round(v * 1000)}µs`;
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 60_000) return `${(v / 1000).toFixed(2)}s`;
  if (v < 3_600_000) return `${(v / 60_000).toFixed(1)}min`;
  return `${(v / 3_600_000).toFixed(1)}h`;
}

export function fmtBytes(b: number): string {
  if (!b) return "0";
  if (b < 1024) return `${b}B`;
  if (b < 1048576) return `${Math.round(b / 1024)}KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)}MB`;
  return `${(b / 1073741824).toFixed(2)}GB`;
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

// ---------- semantic state ----------

export const STATE: Record<HealthState, { dot: string; text: string; label: string }> = {
  operational: { dot: "bg-emerald-500", text: "text-emerald-600", label: "Operational" },
  degraded: { dot: "bg-amber-400", text: "text-amber-600", label: "Degraded" },
  critical: { dot: "bg-red-500", text: "text-red-600", label: "Critical" },
  unknown: { dot: "bg-slate-300", text: "text-slate-400", label: "Unknown" },
  stale: { dot: "bg-amber-300", text: "text-amber-500", label: "Stale" },
  "not-monitored": { dot: "bg-slate-200", text: "text-slate-400", label: "Not monitored" },
};

export function StateBadge({ state, className }: { state: HealthState; className?: string }) {
  const st = STATE[state] || STATE.unknown;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${st.text} ${className || ""}`}>
      <span className={`inline-block h-1.5 w-1.5 rounded-full ${st.dot}`} />
      {st.label}
    </span>
  );
}

// ---------- panel ----------

export function Panel({ title, subtitle, action, children, className, bodyClassName, pad = true }: {
  title?: React.ReactNode;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  pad?: boolean;
}) {
  return (
    <section className={`flex min-h-0 flex-col rounded-md border border-slate-200 bg-white ${className || ""}`}>
      {title && (
        <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-100 px-3 py-2">
          <h3 className="text-[13px] font-semibold text-slate-800">{title}</h3>
          {subtitle && <span className="text-[11px] text-slate-400">{subtitle}</span>}
          {action && <div className="ml-auto flex items-center gap-1">{action}</div>}
        </header>
      )}
      <div className={`min-h-0 flex-1 ${pad ? "px-3 py-2" : ""} ${bodyClassName || ""}`}>{children}</div>
    </section>
  );
}

// ---------- KPI card ----------

export function Kpi({ label, value, sub, tone = "text-slate-800", spark, color = "#64748b", onClick, title }: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  tone?: string;
  spark?: number[];
  color?: string;
  onClick?: () => void;
  title?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-500">{label}</span>
        {onClick && <span className="text-[10px] font-medium text-slate-300 group-hover:text-indigo-400">details →</span>}
      </div>
      <div className="mt-0.5 flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className={`truncate text-xl font-bold leading-tight tabular-nums ${tone}`}>{value}</div>
          {sub && <div className="mt-0.5 truncate text-[11px] text-slate-400">{sub}</div>}
        </div>
        {spark && <Sparkline points={spark} color={color} width={56} height={22} />}
      </div>
    </>
  );
  if (onClick) {
    return (
      <button onClick={onClick} title={title} className="group rounded-md border border-slate-200 bg-white px-3 py-2 text-left transition-colors hover:border-indigo-200 hover:bg-slate-50/60">
        {inner}
      </button>
    );
  }
  return <div title={title} className="rounded-md border border-slate-200 bg-white px-3 py-2">{inner}</div>;
}

// ---------- sparkline (compact KPI/table use only) ----------

export function Sparkline({ points, color = "#64748b", height = 22, width = 56 }: {
  points: number[]; color?: string; height?: number; width?: number;
}) {
  const valid = points.filter((p) => isFinite(p));
  if (valid.length < 2) return null;
  const max = Math.max(...valid, 1);
  const step = width / (valid.length - 1);
  const d = valid.map((p, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(height - 2 - (p / max) * (height - 4)).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} className="block shrink-0" aria-hidden>
      <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

// ---------- empty state ----------

export function EmptyState({ title, hint, compact }: { title: string; hint?: string; compact?: boolean }) {
  return (
    <div className={`flex flex-col items-center justify-center text-center ${compact ? "py-2" : "py-6"}`}>
      <p className="text-xs font-medium text-slate-400">{title}</p>
      {hint && <p className="mt-0.5 max-w-sm text-[11px] leading-snug text-slate-400">{hint}</p>}
    </div>
  );
}

// ---------- data table primitives ----------
// Consistent typography/alignment everywhere: header uppercase-free small
// medium labels, numeric columns right-aligned tabular-nums, sticky header.

export function Th({ children, num, className, title }: { children?: React.ReactNode; num?: boolean; className?: string; title?: string }) {
  return (
    <th title={title} className={`bg-white pb-1.5 pt-1 text-[11px] font-medium text-slate-400 ${num ? "text-right" : "text-left"} ${className || ""}`}>
      {children}
    </th>
  );
}
export function Td({ children, num, className, title }: { children?: React.ReactNode; num?: boolean; className?: string; title?: string }) {
  return (
    <td title={title} className={`py-1.5 text-xs text-slate-600 ${num ? "text-right tabular-nums" : ""} ${className || ""}`}>
      {children}
    </td>
  );
}

// ---------- severity ----------

export function SeverityChip({ severity }: { severity: string }) {
  const cls =
    severity === "critical" ? "bg-red-600 text-white"
    : severity === "error" ? "bg-red-50 text-red-700 ring-1 ring-inset ring-red-200"
    : severity === "warning" ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200"
    : "bg-slate-100 text-slate-500";
  return <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${cls}`}>{severity}</span>;
}

// ---------- segmented secondary navigation ----------

export function SegmentedNav<T extends string>({ options, value, onChange }: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <nav className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-slate-200 bg-slate-50 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
            value === o.id ? "bg-white text-slate-800 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-700"
          }`}
        >
          {o.label}
        </button>
      ))}
    </nav>
  );
}

// ---------- range picker ----------

export const RANGES = [
  { id: "15m", label: "15m" },
  { id: "1h", label: "1h" },
  { id: "6h", label: "6h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
] as const;

export function RangePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 p-0.5" title="Telemetry time window — applies to technical monitoring metrics">
      {RANGES.map((r) => (
        <button
          key={r.id}
          onClick={() => onChange(r.id)}
          className={`rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
            value === r.id ? "bg-white text-slate-800 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-700"
          }`}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

// ---------- detail drawer ----------

export function Drawer({ title, onClose, children, width = "max-w-lg" }: {
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  width?: string;
}) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal>
      <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-900/20 backdrop-blur-[1px]" />
      <div className={`relative flex h-full w-full ${width} flex-col border-l border-slate-200 bg-white shadow-xl`}>
        <header className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-2.5">
          <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
          <button onClick={onClose} className="rounded px-2 py-0.5 text-xs font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600">esc ✕</button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
      </div>
    </div>
  );
}
