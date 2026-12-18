"use client";

import { useEffect, useState } from "react";
import {
  Settings,
  Share2,
  Copy,
  Check,
  RefreshCw,
  Ban,
  Trash2,
  ExternalLink,
  Users,
  UserPlus,
  X,
  Search,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  Notice,
  Select,
} from "@/components/ui";
import { STATUS_META } from "@/lib/design";
import { fmtDate } from "@/lib/utils";
import type { EventStatus } from "@/types";
import type { TabProps } from "./EventWorkspace";
import { useAutosave } from "./autosave";

const EVENT_TYPES = [
  "IRONMAN", "IRONMAN 70.3", "Obstacle Race", "Marathon", "Trail Run", "HYROX", "HYROX Youngstars",
  "Fitness Indoor", "Bike Race",
];

export default function SettingsTab({
  event,
  patch,
  onDeleted,
}: TabProps & { onDeleted: () => void }) {
  const [form, setForm] = useState({
    name: event.name, type: event.type, date: event.date, endDate: event.endDate,
    location: event.location, country: event.country, organizer: event.organizer,
    website: event.website,
  });
  // Status is NOT part of the autosave form: the lifecycle engine may
  // transition it server-side at any time, and a stale form value patched
  // back later would silently pin a manual override nobody intended.
  // The select instead mirrors the server value and saves on change.
  const [pendingStatus, setPendingStatus] = useState<{ base: EventStatus; value: EventStatus } | null>(null);
  const statusSel = pendingStatus && pendingStatus.base === event.status ? pendingStatus.value : event.status;
  const manual = (event.statusMode || "manual") === "manual";
  const [bestofUrl, setBestofUrl] = useState(event.bestof?.link || "");
  const [ownerId] = useState(event.ownerId);
  const [tls, setTls] = useState<{ id: string; name: string; acronym: string }[]>([]);
  useEffect(() => {
    fetch("/api/teamleaders")
      .then((r) => (r.ok ? r.json() : { teamLeaders: [] }))
      .then((d) => setTls(d.teamLeaders || []))
      .catch(() => {});
  }, []);
  const saveKey = JSON.stringify({ form, ownerId, bestofUrl });
  useAutosave(saveKey, patch, (v) => {
    const { form: f, ownerId: o, bestofUrl: b } = JSON.parse(v);
    return { ...f, ownerId: o, bestofUrl: b.trim() };
  });
  // Co-leaders: full access like the creator. Saved immediately on add/remove.
  const [coLeaders, setCoLeaders] = useState<string[]>(event.teamLeaders || []);
  const [tlModal, setTlModal] = useState(false);
  const [tlSearch, setTlSearch] = useState("");
  const setLeaders = (ids: string[]) => {
    setCoLeaders(ids);
    patch({ teamLeaders: ids });
  };
  const tlLabel = (id: string) => {
    const t = tls.find((x) => x.id === id);
    return t ? `${t.acronym} — ${t.name}` : "Team leader";
  };
  const tlCandidates = tls
    .filter((t) => t.id !== ownerId && !coLeaders.includes(t.id))
    .filter((t) => {
      const q = tlSearch.trim().toLowerCase();
      return !q || t.acronym.toLowerCase().includes(q) || t.name.toLowerCase().includes(q);
    });
  const [copied, setCopied] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const set = (k: keyof typeof form) => (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>
  ) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  // relative URL — identical on server and client (no hydration mismatch)
  const shareUrl = event.shareSlug ? `/e/${event.shareSlug}` : null;

  async function shareAction(action: string) {
    setShareBusy(true);
    try {
      const res = await fetch(`/api/events/${event.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (res.ok) patch({ shareSlug: data.event.shareSlug });
    } finally {
      setShareBusy(false);
    }
  }

  async function copyLink() {
    if (!shareUrl) return;
    const absolute = `${window.location.origin}${shareUrl}`;
    await navigator.clipboard.writeText(absolute).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const [deleteError, setDeleteError] = useState("");

  async function deleteEvent() {
    setDeleting(true);
    setDeleteError("");
    try {
      const res = await fetch(`/api/events/${event.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onDeleted();
      } else {
        setDeleteError(data.error || `Delete failed (${res.status})`);
      }
    } catch {
      setDeleteError("Delete failed. Check your connection.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card>
        <CardHeader title="Event details" icon={<Settings size={15} className="text-blue-600" />} />
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <Field label="Event name" className="sm:col-span-2">
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Type">
            <Select value={form.type} onChange={set("type")}>
              {EVENT_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select
              value={statusSel}
              onChange={(ev) => {
                const next = ev.target.value as EventStatus;
                setPendingStatus({ base: event.status, value: next });
                // deliberate human change — the server pins Manual Override mode
                patch({ status: next, baseStatus: event.status } as Partial<typeof event>);
              }}
            >
              {Object.entries(STATUS_META).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </Select>
            {/* lifecycle management mode — the engine owns this status unless a human pins it */}
            <div className={`mt-1.5 flex items-start gap-1.5 rounded-md px-2 py-1.5 text-[10px] leading-snug ${
              manual ? "bg-violet-50 text-violet-800 ring-1 ring-violet-200" : "bg-slate-50 text-slate-500"
            }`}>
              {manual ? (
                <>
                  <span className="min-w-0 flex-1">
                    <b>Manual override</b> — automatic lifecycle management is paused.
                    {event.statusOverrideByAcronym && <> Pinned by {event.statusOverrideByAcronym}</>}
                    {event.statusOverrideAt && <> on {fmtDate(event.statusOverrideAt)}</>}.
                    {event.statusOverrideReason && <> Reason: {event.statusOverrideReason}</>}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 rounded bg-violet-600 px-1.5 py-0.5 font-semibold text-white hover:bg-violet-700"
                    onClick={() => patch({ statusMode: "auto" } as Partial<typeof event>)}
                  >
                    Resume automatic
                  </button>
                </>
              ) : (
                <span>
                  <b>Automatic</b> — the lifecycle engine keeps this status in sync with the schedule
                  (planning → ready → live → completed). Changing it manually pauses automation.
                </span>
              )}
            </div>
            {event.lifecycleFlag && (
              <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-[10px] font-medium leading-snug text-amber-700 ring-1 ring-amber-200">
                {event.lifecycleFlag === "timezone-uncertain"
                  ? "No reliable coordinates — automatic transitions near schedule boundaries are impossible. Add positions or venue coordinates."
                  : "Invalid or missing schedule — automatic lifecycle management is disabled until dates are fixed."}
              </p>
            )}
          </Field>
          <Field label="Start date"><Input type="date" value={form.date} onChange={set("date")} /></Field>
          <Field label="End date"><Input type="date" value={form.endDate} onChange={set("endDate")} /></Field>
          <Field label="Location"><Input value={form.location} onChange={set("location")} /></Field>
          <Field label="Country"><Input value={form.country} onChange={set("country")} /></Field>
          <Field label="Organizer"><Input value={form.organizer} onChange={set("organizer")} /></Field>
          <Field label="Website"><Input value={form.website} onChange={set("website")} /></Field>
          <Field label="Previous-year best-of (Sportograf link)" className="sm:col-span-2">
            <Input
              value={bestofUrl}
              onChange={(e) => setBestofUrl(e.target.value)}
              placeholder="https://www.sportograf.com/en/event/26335"
            />
          </Field>
        </div>
        {event.bestof && (
          <p className="px-4 pb-1 text-xs text-slate-500">
            Best-of gallery loaded: <b>{event.bestof.images.length} photos</b>
            {" · "}
            <a href={event.bestof.link} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
              {event.bestof.link}
            </a>
            {bestofUrl.trim() && bestofUrl !== event.bestof.link && " — save to reload"}
            {!bestofUrl.trim() && " — clear the field and save to remove"}
          </p>
        )}
        {!event.bestof && bestofUrl.trim() && (
          <p className="px-4 pb-1 text-xs text-slate-400">Save to load the best-of gallery.</p>
        )}
        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3">
          <p className="text-xs text-slate-400">
            Created {fmtDate(event.createdAt)} · Updated {fmtDate(event.updatedAt)}
          </p>
          <p className="text-xs text-slate-400">Autosaves on change.</p>
        </div>
      </Card>

      {/* Team leaders — creator plus co-leaders with full access */}
      <Card>
        <CardHeader
          title="Team leaders"
          icon={<Users size={15} className="text-blue-600" />}
          action={
            <Button size="sm" variant="outline" onClick={() => { setTlSearch(""); setTlModal(true); }}>
              <UserPlus size={14} /> Add team leader
            </Button>
          }
        />
        <div className="divide-y divide-slate-100">
          <div className="flex items-center justify-between px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 min-w-10 items-center justify-center rounded bg-slate-900 px-1.5 text-[11px] font-bold text-white">
                {event.ownerAcronym || "TL"}
              </span>
              <span className="text-sm font-medium text-slate-900">{tlLabel(ownerId).split(" — ")[1] || "Event creator"}</span>
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Creator</span>
          </div>
          {coLeaders.map((id) => {
            const t = tls.find((x) => x.id === id);
            return (
              <div key={id} className="flex items-center justify-between px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 min-w-10 items-center justify-center rounded bg-slate-900 px-1.5 text-[11px] font-bold text-white">
                    {t?.acronym || "TL"}
                  </span>
                  <span className="text-sm font-medium text-slate-900">{t?.name || "Team leader"}</span>
                </div>
                <button
                  onClick={() => setLeaders(coLeaders.filter((x) => x !== id))}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-red-500"
                  title="Remove team leader"
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
          {coLeaders.length === 0 && (
            <p className="px-4 pb-3 text-xs text-slate-400">No co-leaders — only you can edit this event.</p>
          )}
        </div>
      </Card>

      {/* Add team leader modal */}
      {tlModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setTlModal(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <p className="text-sm font-bold text-slate-900">Add team leader</p>
              <button onClick={() => setTlModal(false)} className="rounded-md p-1 text-slate-400 hover:bg-slate-100">
                <X size={16} />
              </button>
            </div>
            <div className="px-4 pt-3">
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  autoFocus
                  value={tlSearch}
                  onChange={(e) => setTlSearch(e.target.value)}
                  placeholder="Search by acronym or name…"
                  className="w-full rounded-md border border-slate-200 py-1.5 pl-8 pr-3 text-sm outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="max-h-64 overflow-y-auto p-2">
              {tlCandidates.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-slate-400">No team leaders match.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <tbody>
                    {tlCandidates.map((t) => (
                      <tr key={t.id} className="border-b border-slate-50 last:border-0">
                        <td className="py-2 pl-2">
                          <span className="inline-flex h-5 min-w-10 items-center justify-center rounded bg-slate-900 px-1.5 text-[11px] font-bold text-white">
                            {t.acronym}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{t.name}</td>
                        <td className="py-2 pr-2 text-right">
                          <Button size="sm" variant="outline" onClick={() => setLeaders([...coLeaders, t.id])}>
                            Add
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sharing */}
      <Card>
        <CardHeader title="Photographer share link" icon={<Share2 size={15} className="text-blue-600" />} />
        <div className="space-y-3 p-4">
          <p className="text-sm text-slate-600">
            Anyone with this link gets a read-only, mobile-optimized view of the event — no account
            needed.
          </p>
          {shareUrl ? (
            <>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {shareUrl}
                </code>
                <Button size="sm" variant="outline" onClick={copyLink}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                </Button>
                <a href={shareUrl} target="_blank" rel="noopener noreferrer">
                  <Button size="sm" variant="outline">
                    <ExternalLink size={14} />
                  </Button>
                </a>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" loading={shareBusy} onClick={() => shareAction("rotate")}>
                  <RefreshCw size={13} /> Rotate link
                </Button>
                <Button size="sm" variant="outline" loading={shareBusy} onClick={() => shareAction("revoke")}>
                  <Ban size={13} /> Revoke link
                </Button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-3">
              <Notice kind="info" className="flex-1">
                Sharing is off — no public link exists for this event.
              </Notice>
              <Button size="sm" variant="accent" loading={shareBusy} onClick={() => shareAction("enable")}>
                <Share2 size={14} /> Enable sharing
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* Danger zone */}
      <Card className="border-red-200">
        <CardHeader title={<span className="text-red-700">Danger zone</span>} />
        <div className="flex items-center justify-between p-4">
          <p className="text-sm text-slate-600">
            Permanently delete this event, its positions and file metadata.
          </p>
          {confirmDelete ? (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="danger" loading={deleting} onClick={deleteEvent}>
                Confirm delete
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={14} /> Delete event
            </Button>
          )}
        </div>
        {deleteError && (
          <p className="border-t border-red-100 px-4 py-2 text-xs font-medium text-red-600">
            {deleteError}
          </p>
        )}
      </Card>
    </div>
  );
}
