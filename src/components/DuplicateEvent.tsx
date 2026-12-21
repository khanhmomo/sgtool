"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Copy, Loader2, MoreHorizontal, X, AlertTriangle, Info } from "lucide-react";
import { Button, Card, Field, Input } from "@/components/ui";
import { cn } from "@/lib/utils";
import { appPortalTarget } from "@/lib/portal";

type Sections = {
  info: boolean; briefing: boolean; roster: boolean; equipment: boolean;
  tactic: boolean; schedule: boolean; course: boolean; checklist: boolean;
};

type Preview = {
  name: string; type: string; date: string; endDate: string; indoor: boolean;
  counts: {
    venue: number; hotels: number; contacts: number; briefing: number;
    photographers: number; equipment: number; tacticDays: number; hyroxDays: number;
    schedule: number; positions: number; courseLegs: number; checklist: number;
  };
};

function ymdPlus(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}
function diffDays(a: string, b: string): number {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}
const validYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Per-card overflow menu — currently holds Duplicate. Rendered inside the
    card link, so every interaction stops propagation/navigation. */
export function EventCardMenu({ eventId, eventName }: { eventId: string; eventName: string }) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div
      ref={ref}
      className="relative"
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={`Actions for ${eventName}`}
        aria-expanded={open}
        ref={buttonRef}
        onClick={() => {
          if (!open && buttonRef.current) {
            const rect = buttonRef.current.getBoundingClientRect();
            // The menu is small but absolutely positioned, so content clipped
            // below the viewport cannot be reached by scrolling. Flip upward
            // only when the bottom edge genuinely does not fit.
            setOpenUpward(rect.bottom + 56 > window.innerHeight && rect.top > 64);
          }
          setOpen((v) => !v);
        }}
        className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div className={cn("absolute right-0 z-30 w-40 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg", openUpward ? "bottom-full mb-1" : "top-full mt-1")}>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
            onClick={() => { setOpen(false); setDuplicating(true); }}
          >
            <Copy size={14} className="text-slate-400" /> Duplicate
          </button>
        </div>
      )}
      {duplicating && typeof document !== "undefined" &&
        createPortal(
          <DuplicateEventDialog eventId={eventId} onClose={() => setDuplicating(false)} />,
          appPortalTarget()!
        )}
    </div>
  );
}

export function DuplicateEventDialog({ eventId, onClose }: { eventId: string; onClose: () => void }) {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [endTouched, setEndTouched] = useState(false);
  const [sections, setSections] = useState<Sections>({
    info: true, briefing: true, roster: true, equipment: true,
    tactic: true, schedule: true, course: true, checklist: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One mutation id per dialog opening — retries, double-clicks and resubmits
  // after network failures all reuse it, and the server deduplicates by it.
  const mutationId = useRef(crypto.randomUUID());

  useEffect(() => {
    let alive = true;
    fetch(`/api/events/${eventId}/duplicate`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `Could not load event (${r.status})`);
        return d.preview as Preview;
      })
      .then((p) => {
        if (!alive) return;
        setPreview(p);
        setName(`${p.name} copy`);
        if (validYmd(p.date)) {
          // Suggest next year, same relative layout — the common annual-recurrence case
          const start = ymdPlus(p.date, 365);
          setDate(start);
          const dur = validYmd(p.endDate) && p.endDate >= p.date ? diffDays(p.date, p.endDate) : 0;
          setEndDate(ymdPlus(start, dur));
        }
      })
      .catch((e) => { if (alive) setLoadError(e instanceof Error ? e.message : "Could not load event"); });
    return () => { alive = false; };
  }, [eventId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const onStartChange = (v: string) => {
    setDate(v);
    // Until the user edits the end date explicitly, keep the target duration
    // matching the source — nothing silently dropped in the common case.
    if (!endTouched && validYmd(v) && preview && validYmd(preview.date)) {
      const srcDur = validYmd(preview.endDate) && preview.endDate >= preview.date ? diffDays(preview.date, preview.endDate) : 0;
      setEndDate(ymdPlus(v, srcDur));
    }
  };

  const setSec = (k: keyof Sections) => {
    setSections((s) => {
      const next = { ...s, [k]: !s[k] };
      if (k === "roster" && !next.roster) next.equipment = false; // dependency
      return next;
    });
  };

  const targetDays = validYmd(date) && validYmd(endDate) && endDate >= date ? diffDays(date, endDate) + 1 : validYmd(date) ? 1 : 0;
  const srcDays = preview && validYmd(preview.date)
    ? (validYmd(preview.endDate) && preview.endDate >= preview.date ? diffDays(preview.date, preview.endDate) + 1 : 1)
    : 0;
  const shrinking = !!(preview && srcDays && targetDays && targetDays < srcDays && (sections.tactic));
  const datesValid = validYmd(date) && (!endDate || (validYmd(endDate) && endDate >= date));
  const anySection = Object.values(sections).some(Boolean);
  const canSubmit = !!preview && name.trim().length >= 2 && datesValid && anySection && !busy;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/events/${eventId}/duplicate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          date,
          endDate: endDate || date,
          sections,
          mutationId: mutationId.current,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Duplication failed (${res.status})`);
        setBusy(false);
        return;
      }
      // Write confirmed — safe to navigate to the new event.
      router.push(`/events/${data.event.id}`);
    } catch {
      setError("Duplication failed. Check your connection and retry — the same event will not be created twice.");
      setBusy(false);
    }
  }

  const c = preview?.counts;
  const secRow = (key: keyof Sections, label: string, count: number, detail?: string, disabled = false) => (
    <label key={key} className={cn("flex items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors",
      sections[key] ? "border-blue-200 bg-blue-50/50" : "border-slate-200",
      disabled ? "opacity-50" : "cursor-pointer hover:border-slate-300")}>
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
        checked={sections[key]}
        disabled={disabled}
        onChange={() => setSec(key)}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        <span className="block text-xs text-slate-500">
          {count ? `${count} ${detail || ""}` : "Empty in source"}
        </span>
      </span>
    </label>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog" aria-modal="true" aria-labelledby="duplicate-event-title"
      onClick={(e) => {
        // This dialog is portalled to appPortalTarget(), but React events still
        // propagate through the EventCardMenu ancestor. That ancestor prevents
        // card-navigation clicks by calling preventDefault(), which would also
        // cancel checkbox toggling here unless portal clicks stop first.
        e.stopPropagation();
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <Card className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden" >
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 id="duplicate-event-title" className="text-sm font-semibold text-slate-900">Duplicate event</h3>
          <button onClick={() => !busy && onClose()} className="p-1.5 text-slate-400 hover:text-slate-700" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loadError ? (
            <p className="text-sm text-red-600">{loadError}</p>
          ) : !preview ? (
            <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={14} className="animate-spin" /> Loading event…</p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Source: <span className="font-medium text-slate-800">{preview.name}</span>
                {preview.date ? ` · ${preview.date}${preview.endDate && preview.endDate !== preview.date ? ` – ${preview.endDate}` : ""}` : ""}
              </div>

              <div className="grid gap-3">
                <Field label="New event name">
                  <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Start date">
                    <Input type="date" value={date} onChange={(e) => onStartChange(e.target.value)} />
                  </Field>
                  <Field label="End date">
                    <Input type="date" value={endDate} min={date || undefined}
                      onChange={(e) => { setEndTouched(true); setEndDate(e.target.value); }} />
                  </Field>
                </div>
                {date && !datesValid && (
                  <p className="text-xs text-red-600">End date must be on or after the start date.</p>
                )}
                {targetDays > 0 && (
                  <p className="text-xs text-slate-500">
                    New event spans {targetDays} day{targetDays === 1 ? "" : "s"}
                    {srcDays ? ` (source: ${srcDays})` : ""} — day-specific content shifts relative to the new start date; times stay as written.
                  </p>
                )}
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Copy these sections</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {secRow("info", "Information & venue", (c?.venue || 0) + (c?.hotels || 0) + (c?.contacts || 0), "venue/hotel/contact entries")}
                  {secRow("briefing", "Briefing", c?.briefing || 0, "briefing document")}
                  {secRow("roster", "Team roster", c?.photographers || 0, "photographers")}
                  {secRow("equipment", "Equipment information", c?.equipment || 0, "photographers with gear data", !sections.roster)}
                  {secRow("tactic", "Tactic & assignments", (c?.tacticDays || 0) + (c?.hyroxDays || 0), preview.indoor ? "HYROX days" : "tactic days")}
                  {secRow("schedule", "Schedule", c?.schedule || 0, "schedule items")}
                  {!preview.indoor && secRow("course", "Course & positions", (c?.positions || 0) + (c?.courseLegs || 0), "positions/legs")}
                  {secRow("checklist", "Checklist", c?.checklist || 0, "items (completion reset)")}
                </div>
                {!sections.roster && sections.tactic && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700">
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                    Copying the tactic without the roster — assignments will reference acronyms that are not in the new team.
                  </p>
                )}
                {shrinking && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700">
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                    The new event is shorter than the source — tactic content for days beyond day {targetDays} will not be copied.
                  </p>
                )}
                <p className="mt-2 flex items-start gap-1.5 text-xs text-slate-500">
                  <Info size={13} className="mt-0.5 shrink-0" />
                  Never copied: share link, publication state, camera checks, GPX logs, operational notes, history, co-leader permissions. Tactics start unpublished; files referenced by copied content are cloned so the events stay independent.
                </p>
              </div>

              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="accent" size="sm" onClick={submit} disabled={!canSubmit}>
            {busy ? <><Loader2 size={14} className="animate-spin" /> Creating…</> : <><Copy size={14} /> Create event</>}
          </Button>
        </div>
      </Card>
    </div>
  );
}
