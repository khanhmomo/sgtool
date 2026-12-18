import React from "react";
import { Info, AlertTriangle, Lightbulb, RotateCcw } from "lucide-react";

/* ── MockWindow: a faithful fake application window ────────────────────── */

export function MockWindow({
  caption,
  children,
  size = "md",
}: {
  caption?: string;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <figure
      className={`overflow-hidden rounded-lg border border-slate-200 bg-slate-50 shadow-sm ${
        size === "lg" ? "text-sm" : size === "sm" ? "text-xs" : "text-[13px]"
      }`}
    >
      <div className="flex items-center gap-1.5 border-b border-slate-200 bg-white px-3 py-2">
        <span className="h-2.5 w-2.5 rounded-full bg-red-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
        {caption && (
          <span className="ml-2 truncate text-[10px] font-medium text-slate-400">{caption}</span>
        )}
      </div>
      <div className="p-3 sm:p-4">{children}</div>
    </figure>
  );
}

/* ── Numbered annotation marker — position absolutely inside a relative mock ─ */

export function Marker({ n, className = "" }: { n: number; className?: string }) {
  return (
    <span
      className={`pointer-events-none absolute z-10 flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white shadow-md ring-2 ring-white ${className}`}
    >
      {n}
    </span>
  );
}

/** Inline highlight ring for a region inside a mock */
export function Hotspot({ children, label }: { children: React.ReactNode; label?: string }) {
  return (
    <span className="relative inline-block rounded ring-2 ring-blue-500 ring-offset-1">
      {children}
      {label && (
        <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-blue-600 px-1.5 py-px text-[9px] font-bold text-white">
          {label}
        </span>
      )}
    </span>
  );
}

/* ── Callouts ───────────────────────────────────────────────────────────── */

export function Tip({ children, title = "Tip" }: { children: React.ReactNode; title?: string }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-3">
      <Lightbulb size={16} className="mt-0.5 shrink-0 text-blue-600" />
      <div className="text-[13px] leading-relaxed text-blue-900">
        <span className="font-semibold">{title}: </span>
        {children}
      </div>
    </div>
  );
}

export function Warning({ children, title = "Common mistake" }: { children: React.ReactNode; title?: string }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3">
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
      <div className="text-[13px] leading-relaxed text-amber-900">
        <span className="font-semibold">{title}: </span>
        {children}
      </div>
    </div>
  );
}

export function Note({ children, title = "Note" }: { children: React.ReactNode; title?: string }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3">
      <Info size={16} className="mt-0.5 shrink-0 text-slate-500" />
      <div className="text-[13px] leading-relaxed text-slate-700">
        <span className="font-semibold">{title}: </span>
        {children}
      </div>
    </div>
  );
}

/* ── Numbered steps ─────────────────────────────────────────────────────── */

export function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="space-y-3">{children}</ol>;
}

export function Step({ n, title, children }: { n: number; title?: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">
        {n}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        {title && <div className="mb-0.5 text-sm font-semibold text-slate-900">{title}</div>}
        <div className="text-sm leading-relaxed text-slate-600">{children}</div>
      </div>
    </li>
  );
}

/* ── Expected result banner ─────────────────────────────────────────────── */

export function ExpectedResult({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-emerald-900">
      <span className="font-semibold">Expected result: </span>
      {children}
    </div>
  );
}

/* ── Expandable advanced section ────────────────────────────────────────── */

export function Advanced({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-lg border border-slate-200 bg-white">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-semibold text-slate-700 hover:text-slate-900 [&::-webkit-details-marker]:hidden">
        <span className="mr-1.5 inline-block transition-transform group-open:rotate-90">▸</span>
        {title}
      </summary>
      <div className="border-t border-slate-100 px-4 py-3 text-sm leading-relaxed text-slate-600">
        {children}
      </div>
    </details>
  );
}

/* ── Chip replicating the acronym chip used across the app ──────────────── */

export function AcronymChip({ a, amber, blue }: { a: string; amber?: boolean; blue?: boolean }) {
  return (
    <span
      className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${
        amber ? "bg-amber-400 text-slate-900" : blue ? "bg-blue-600 text-white" : "bg-slate-900 text-white"
      }`}
    >
      {a}
    </span>
  );
}

/* ── Workflow diagram primitives (pure HTML/CSS, responsive) ────────────── */

export function Flow({
  children,
  vertical,
}: {
  children: React.ReactNode;
  vertical?: boolean;
}) {
  return (
    <div
      className={`flex flex-wrap items-stretch gap-y-3 ${
        vertical ? "flex-col items-start" : "flex-col sm:flex-row sm:items-center"
      }`}
    >
      {children}
    </div>
  );
}

export function FlowNode({
  children,
  tone = "default",
}: {
  children: React.ReactNode;
  tone?: "default" | "accent" | "muted" | "warn" | "success";
}) {
  const tones: Record<string, string> = {
    default: "border-slate-300 bg-white text-slate-800",
    accent: "border-blue-300 bg-blue-50 text-blue-900",
    muted: "border-slate-200 bg-slate-50 text-slate-500",
    warn: "border-amber-300 bg-amber-50 text-amber-900",
    success: "border-emerald-300 bg-emerald-50 text-emerald-900",
  };
  return (
    <div className={`rounded-lg border px-3 py-2 text-center text-xs font-semibold leading-snug shadow-sm ${tones[tone]}`}>
      {children}
    </div>
  );
}

export function FlowArrow({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-1 self-center px-1 text-slate-400 sm:flex-col">
      {label && <span className="text-[9px] font-medium uppercase tracking-wide">{label}</span>}
      <svg width="28" height="10" viewBox="0 0 28 10" className="hidden sm:block" aria-hidden>
        <line x1="0" y1="5" x2="22" y2="5" stroke="currentColor" strokeWidth="1.5" />
        <polygon points="22,1 28,5 22,9" fill="currentColor" />
      </svg>
      <svg width="10" height="18" viewBox="0 0 10 18" className="sm:hidden" aria-hidden>
        <line x1="5" y1="0" x2="5" y2="12" stroke="currentColor" strokeWidth="1.5" />
        <polygon points="1,12 5,18 9,12" fill="currentColor" />
      </svg>
    </div>
  );
}

/* ── Feature comparison table ───────────────────────────────────────────── */

export function Comparison({
  columns,
  rows,
}: {
  columns: string[];
  rows: { label: string; values: (string | boolean)[] }[];
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full min-w-[420px] text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <th className="px-3 py-2 font-semibold"></th>
            {columns.map((c) => (
              <th key={c} className="px-3 py-2 font-semibold">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-b border-slate-100 last:border-0">
              <td className="px-3 py-2 font-medium text-slate-800">{r.label}</td>
              {r.values.map((v, i) => (
                <td key={i} className="px-3 py-2 text-slate-600">
                  {v === true ? <span className="font-bold text-emerald-600">✓</span>
                    : v === false ? <span className="text-slate-300">—</span>
                    : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Practice environment banner/reset for demos ────────────────────────── */

export function PracticeBanner({ onReset }: { onReset?: () => void }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3.5 py-2">
      <span className="text-xs font-semibold text-violet-800">
        Practice environment — nothing here touches real events or data.
      </span>
      {onReset && (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex items-center gap-1 rounded-md border border-violet-300 bg-white px-2 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-100"
        >
          <RotateCcw size={11} /> Reset
        </button>
      )}
    </div>
  );
}
