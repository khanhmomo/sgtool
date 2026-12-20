"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Copy, Plus, Search, Users, X } from "lucide-react";
import { cn, fmtDate } from "@/lib/utils";
import { jumperPrimaryConflicts, normalizeJumperPool, type JumperPrimaryConflict } from "@/lib/hyrox-jumpers";
import type { HyroxDayPlan, Photographer } from "@/types";

const tagOf = (p: Photographer) => (p.acronym || p.name || "").trim();

/** Compact day-scoped jumper pool docked beneath the HYROX Team pool. The pool
    is planning metadata only: chips may be dragged/tapped into assignment cells,
    but adding a jumper never changes station content by itself. */
export default function HyroxJumperPool({
  photographers,
  days,
  activeDate,
  inRangeDates,
  pickedTag,
  onAssignTag,
  onDropTag,
  onChange,
  onCopy,
  onResolvePrimary,
}: {
  photographers: Photographer[];
  days: HyroxDayPlan[];
  activeDate: string;
  /** Sorted event-range dates used for stable DAY n labels. */
  inRangeDates: string[];
  pickedTag?: string;
  onAssignTag: (tag: string) => void;
  onDropTag: (tag: string) => void;
  onChange: (date: string, jumpers: string[]) => void;
  onCopy: (sourceDate: string, targetDates: string[]) => void;
  onResolvePrimary: (conflict: JumperPrimaryConflict) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [copyTargets, setCopyTargets] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);

  // Render-time adjustment is the documented React pattern for prop-derived
  // state: switching days closes transient picker/copy state without an effect cascade.
  const [resetDate, setResetDate] = useState(activeDate);
  if (resetDate !== activeDate) {
    setResetDate(activeDate);
    setPickerOpen(false);
    setCopyOpen(false);
    setQuery("");
    setCopyTargets([]);
    setDragOver(false);
  }

  const day = days.find((d) => d.date === activeDate);
  const rosterTags = useMemo(() => photographers.map(tagOf).filter(Boolean), [photographers]);
  const selected = useMemo(() => normalizeJumperPool(day?.jumpers, rosterTags), [day?.jumpers, rosterTags]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const byTag = useMemo(() => new Map(photographers.flatMap((p) => {
    const tag = tagOf(p);
    return tag ? [[tag, p] as const] : [];
  })), [photographers]);
  const conflicts = useMemo(() => jumperPrimaryConflicts(day).filter((c) => selectedSet.has(c.tag)), [day, selectedSet]);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => photographers.filter((p) => {
    const tag = tagOf(p);
    if (!tag) return false;
    return !q || tag.toLowerCase().includes(q) || (p.name || "").toLowerCase().includes(q);
  }), [photographers, q]);
  const copyDays = inRangeDates.filter((date) => date && date !== activeDate);

  const toggle = (tag: string) => {
    onChange(activeDate, selectedSet.has(tag) ? selected.filter((x) => x !== tag) : [...selected, tag]);
  };
  const toggleCopyTarget = (date: string) => {
    setCopyTargets((cur) => cur.includes(date) ? cur.filter((x) => x !== date) : [...cur, date]);
  };
  const copy = () => {
    if (!copyTargets.length) return;
    onCopy(activeDate, copyTargets);
    setCopyOpen(false);
    setCopyTargets([]);
  };

  return (
    <section
      aria-label={`Jumper pool for ${fmtDate(activeDate)}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const tag = e.dataTransfer.getData("text/plain").trim();
        if (tag && byTag.has(tag)) onDropTag(tag);
      }}
      className={cn(
        "rounded-lg border border-blue-200 bg-blue-50/80 p-2 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] transition-colors md:shadow-none",
        dragOver && "bg-blue-100 ring-2 ring-blue-400"
      )}
    >
      <div className="flex items-center gap-1.5">
        <Users size={12} className="shrink-0 text-blue-700" />
        <p className="min-w-0 flex-1 truncate text-[10px] font-bold uppercase tracking-wider text-blue-800">
          Jumper pool · {selected.length}
        </p>
        <span className="shrink-0 rounded bg-blue-100 px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide text-blue-700">Both shifts</span>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        {selected.length ? selected.map((tag) => {
          const p = byTag.get(tag);
          return (
            <div
              key={tag}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", tag);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => onAssignTag(tag)}
              title="Drag or tap to assign"
              className={cn(
                "group flex max-w-full cursor-grab items-start rounded bg-blue-600 px-1.5 py-0.5 text-left text-[10px] font-bold text-white active:cursor-grabbing",
                pickedTag === tag && "ring-2 ring-blue-300"
              )}
            >
              <span className="min-w-0">
                <span className="block max-w-28 truncate">{tag}</span>
                {p?.name && p.name !== tag && <span className="block max-w-28 truncate text-[8px] font-medium text-white/80">{p.name}</span>}
              </span>
              <button
                type="button"
                aria-label={`Remove jumper ${tag}`}
                title={`Remove jumper ${tag}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(activeDate, selected.filter((x) => x !== tag));
                }}
                className="-mr-0.5 ml-0.5 rounded p-0.5 text-white/75 hover:bg-white/10 hover:text-white"
              >
                <X size={10} />
              </button>
            </div>
          );
        }) : (
          <p className="rounded border border-dashed border-blue-200 bg-white/55 px-1.5 py-1 text-[10px] font-medium text-blue-700/75">
            No jumpers selected
          </p>
        )}
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        <button
          type="button"
          aria-expanded={pickerOpen}
          onClick={() => {
            setPickerOpen((v) => !v);
            setCopyOpen(false);
          }}
          className="flex min-h-7 items-center gap-1 rounded-md bg-blue-600 px-1.5 text-[10px] font-bold text-white hover:bg-blue-700"
        >
          <Plus size={11} /> Add jumpers
        </button>
        {copyDays.length > 0 && (
          <button
            type="button"
            aria-expanded={copyOpen}
            onClick={() => {
              setCopyOpen((v) => !v);
              setPickerOpen(false);
            }}
            className="flex min-h-7 items-center gap-1 rounded-md border border-blue-200 bg-white px-1.5 text-[10px] font-bold text-blue-700 hover:bg-blue-100"
          >
            <Copy size={10} /> Copy
          </button>
        )}
      </div>

      {pickerOpen && (
        <div className="mt-2 rounded-md border border-blue-200 bg-white p-1.5">
          <label className="flex items-center gap-1 rounded border border-slate-200 px-1.5 py-1 text-slate-500 focus-within:border-blue-400">
            <Search size={11} className="shrink-0" />
            <span className="sr-only">Search photographers</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search team…"
              className="min-w-0 flex-1 bg-transparent text-[11px] font-medium text-slate-800 outline-none placeholder:text-slate-400"
            />
          </label>
          <div className="mt-1 max-h-32 overflow-y-auto pr-0.5" data-scroll-hint="jumper-picker">
            {filtered.map((p) => {
              const tag = tagOf(p);
              const on = selectedSet.has(tag);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(tag)}
                  className={cn(
                    "flex min-h-8 w-full items-start gap-1.5 rounded px-1.5 py-1 text-left",
                    on ? "bg-blue-100 text-blue-900" : "text-slate-700 hover:bg-blue-50"
                  )}
                >
                  <span className={cn("mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border text-[9px] font-black", on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-transparent")}>✓</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-all text-[11px] font-bold leading-tight">{tag}</span>
                    {p.name && p.name !== tag && <span className="block break-words text-[10px] leading-tight text-slate-500">{p.name}</span>}
                  </span>
                </button>
              );
            })}
            {!filtered.length && <p className="px-1.5 py-2 text-[11px] text-slate-400">No matching team members</p>}
          </div>
        </div>
      )}

      {copyOpen && (
        <div className="mt-2 rounded-md border border-blue-200 bg-white p-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Copy to days</p>
            <button type="button" onClick={() => setCopyTargets(copyTargets.length === copyDays.length ? [] : copyDays)} className="rounded px-1 py-0.5 text-[10px] font-bold text-blue-700 hover:bg-blue-50">
              {copyTargets.length === copyDays.length ? "None" : "All"}
            </button>
          </div>
          <div className="mt-1 max-h-24 overflow-y-auto pr-0.5" data-scroll-hint="jumper-copy-days">
            {copyDays.map((date) => (
              <label key={date} className="flex min-h-7 cursor-pointer items-center gap-1.5 rounded px-1 text-[11px] font-semibold text-slate-700 hover:bg-blue-50">
                <input type="checkbox" checked={copyTargets.includes(date)} onChange={() => toggleCopyTarget(date)} className="h-3.5 w-3.5 accent-blue-600" />
                <span className="min-w-0 flex-1 truncate">DAY {inRangeDates.indexOf(date) + 1} · {fmtDate(date)}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!copyTargets.length}
            onClick={copy}
            className="mt-1 flex min-h-7 w-full items-center justify-center gap-1 rounded bg-blue-600 px-2 text-[10px] font-bold text-white hover:bg-blue-700 disabled:opacity-40"
          >
            <Copy size={10} /> Copy selection
          </button>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-1.5" role="status">
          <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-amber-800">
            <AlertTriangle size={11} /> Primary conflict
          </p>
          <div className="mt-1 max-h-24 space-y-1 overflow-y-auto pr-0.5" data-scroll-hint="jumper-conflicts">
            {conflicts.map((conflict) => (
              <div key={`${conflict.tag}-${conflict.shift}-${conflict.stationIndex}`} className="flex items-center gap-1 rounded bg-white/75 px-1 py-1">
                <span className="min-w-0 flex-1 break-words text-[10px] font-semibold leading-tight text-amber-900">
                  {conflict.tag} · Shift {conflict.shift + 1} · {conflict.station}
                </span>
                <button
                  type="button"
                  title={`Remove ${conflict.tag} from ${conflict.station}, Shift ${conflict.shift + 1}`}
                  onClick={() => onResolvePrimary(conflict)}
                  className="shrink-0 rounded bg-amber-600 px-1 py-0.5 text-[9px] font-bold text-white hover:bg-amber-700"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
