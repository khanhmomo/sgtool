"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Search,
  X,
  AlertTriangle,
  Trash2,
} from "lucide-react";
import { Card, CardHeader, Button } from "@/components/ui";
import { Lightbox } from "@/components/FileViewers";
import type { FileDTO } from "@/types";
import { cn } from "@/lib/utils";
import type { TabProps } from "./EventWorkspace";
import type { CameraCheckAnalysis, CheckStatus } from "@/lib/camera-check-ai";

interface SubCam {
  brand: string;
  model: string;
  purpose: "hand" | "ls";
  photos: { url: string; filename: string }[];
  analysis: CameraCheckAnalysis | null;
  coreDone: boolean;
  error?: string;
}

interface Submission {
  _id: string;
  acronym: string;
  photographerId: string;
  createdAt: string;
  allDone: boolean;
  cameras: SubCam[];
  review: { status: "pending" | "accepted" | "denied"; reason: string; by: string; at: number };
}

const STATUS_DOT: Record<CheckStatus, string> = {
  pass: "bg-emerald-500",
  warn: "bg-amber-500",
  fail: "bg-red-500",
  unknown: "bg-slate-300",
};

type RowState = "none" | "pending" | "accepted" | "denied";

/** Team camera-check verification — photographers submit photos from the public
    event page, TL reviews and accepts/denies here. Updates live via SSE. */
export default function CameraCheckTab({ event }: TabProps) {
  const [subs, setSubs] = useState<Submission[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [denyBox, setDenyBox] = useState<Record<string, string>>({});
  const [denyOpen, setDenyOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ camKey: string; index: number } | null>(null);
  const [q, setQ] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    // Fallback polling path — SSE is the primary channel. Submissions ride on
    // the stream; this GET keeps working if the stream drops.
    const r = await fetch(`/api/events/${event.id}/camera-check/submissions`, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json();
    if (d.submissions) setSubs(d.submissions);
  }, [event.id]);

  useEffect(() => {
    const t0 = setTimeout(() => void refresh(), 0);
    const es = new EventSource(`/api/events/${event.id}/camera-check/stream`);
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data) as { submissions?: Submission[] };
        if (d.submissions) setSubs(d.submissions);
      } catch { /* ignore */ }
    };
    const t = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15000);
    return () => { clearTimeout(t0); clearInterval(t); es.close(); };
  }, [refresh, event.id]);

  // Latest submission per roster photographer
  const latestByPid = new Map<string, Submission>();
  for (const s of subs) {
    if (s.photographerId && !latestByPid.has(s.photographerId)) latestByPid.set(s.photographerId, s);
  }

  function rowState(pid: string): { state: RowState; sub?: Submission } {
    const sub = latestByPid.get(pid);
    if (!sub) return { state: "none" };
    return { state: sub.review?.status || "pending", sub };
  }

  async function review(sub: Submission, action: "accept" | "deny" | "revoke") {
    const reason = denyBox[sub._id] || "";
    if (action === "deny" && !reason.trim()) return;
    setBusy(sub._id);
    setNotice("");
    try {
      const res = await fetch(`/api/events/${event.id}/camera-check/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submissionId: sub._id, action, reason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Review failed");
      setDenyOpen(null);
      if (json.emailSent) {
        setNotice(`Email sent to ${sub.acronym}`);
      } else if (json.emailError) {
        setNotice(`Review saved — but email was not sent (${json.emailError})`);
      }
      // SSE will refresh; update optimistically too
      setSubs((prev) =>
        prev.map((s) => (s._id === sub._id ? { ...s, review: json.review } : s))
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Review failed");
    } finally {
      setBusy(null);
    }
  }

  // DEV TOOL — remove once camera check ships
  async function deleteSub(sub: Submission) {
    if (!window.confirm(`Delete ${sub.acronym}'s camera check and its photos? (dev tool)`)) return;
    setBusy(sub._id);
    setNotice("");
    try {
      const res = await fetch(`/api/events/${event.id}/camera-check/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submissionId: sub._id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Delete failed");
      setSubs((prev) => prev.filter((s) => s._id !== sub._id));
      setNotice(`Deleted ${sub.acronym}'s camera check (${json.deletedPhotos} photos removed)`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusy(null);
    }
  }

  const verified = event.photographers.filter((p) => rowState(p.id).state === "accepted").length;

  return (
    <Card>
      <CardHeader
        title={`Camera check — ${verified}/${event.photographers.length} verified`}
        icon={<Camera size={15} className="text-blue-600" />}
        action={
          <button
            type="button"
            onClick={() => void refresh()}
            title="Refresh now"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100"
          >
            <RefreshCw size={14} />
          </button>
        }
      />
      <p className="border-b border-slate-100 px-4 py-1.5 text-[10px] text-slate-400">
        Photographers validate from the event page — clean checks auto-accept instantly, clear failures bounce back to them with fix instructions. You review the exceptions and can deny anything by hand.
      </p>
      {notice && (
        <p className="border-b border-slate-100 px-4 py-1.5 text-[11px] font-medium text-blue-600">{notice}</p>
      )}
      <div className="relative border-b border-slate-100">
        <Search size={14} className="pointer-events-none absolute left-6 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by acronym or name…"
          className="w-full bg-transparent py-2 pl-11 pr-4 text-sm outline-none placeholder:text-slate-300"
        />
      </div>
      <ul className="divide-y divide-slate-100">
        {event.photographers.filter((p) => {
          const t = q.trim().toLowerCase();
          return !t || (p.acronym || "").toLowerCase().includes(t) || (p.name || "").toLowerCase().includes(t);
        }).map((p) => {
          const { state, sub } = rowState(p.id);
          const open = !!(sub && expanded[sub._id]);
          return (
            <li key={p.id} className="px-4 py-2.5">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900">
                    {(p.acronymAuto ? "" : p.acronym) || p.name}
                    {!!(p.acronymAuto ? "" : p.acronym) && p.name && p.name !== p.acronym && (
                      <span className="ml-1.5 font-normal text-slate-500">{p.name}</span>
                    )}
                  </p>
                  {p.role && <p className="truncate text-[11px] text-slate-400">{p.role}</p>}
                </div>

                {/* State + actions */}
                {state === "none" && (
                  <span className="shrink-0 text-xs text-slate-400">Hasn&apos;t sent camera check</span>
                )}
                {state === "denied" && sub && (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="flex items-center gap-1 text-xs font-medium text-red-500">
                      <X size={13} /> Denied — awaiting resend
                    </span>
                    <button
                      type="button"
                      disabled={busy === sub._id}
                      onClick={() => void review(sub, "accept")}
                      title="Manually accept anyway — use when the validation was a false positive"
                      className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:border-emerald-200 hover:text-emerald-600 disabled:opacity-50"
                    >
                      Accept anyway
                    </button>
                  </span>
                )}
                {state === "accepted" && sub && (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-100">
                        <Check size={14} strokeWidth={3} className="text-emerald-600" />
                      </span>
                      Accepted
                    </span>
                    <button
                      type="button"
                      disabled={busy === sub._id}
                      onClick={() => void review(sub, "revoke")}
                      title="Revoke the acceptance — back to pending verification"
                      className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:border-red-200 hover:text-red-600 disabled:opacity-50"
                    >
                      Revoke
                    </button>
                  </span>
                )}
                {state === "pending" && sub && (
                  <>
                    <span className="hidden shrink-0 text-xs font-medium text-blue-600 sm:inline">
                      Camera check ready to verify
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="accent"
                        loading={busy === sub._id}
                        onClick={() => void review(sub, "accept")}
                      >
                        Accept
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy === sub._id}
                        onClick={() => setDenyOpen(denyOpen === sub._id ? null : sub._id)}
                      >
                        Deny
                      </Button>
                    </span>
                  </>
                )}
                {sub && (
                  <button
                    type="button"
                    disabled={busy === sub._id}
                    onClick={() => void deleteSub(sub)}
                    title="Delete camera check + photos (dev tool)"
                    className="shrink-0 rounded p-1 text-slate-300 hover:bg-red-50 hover:text-red-500 disabled:opacity-50"
                    aria-label="Delete camera check"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
                {sub && (
                  <button
                    type="button"
                    onClick={() => setExpanded((e) => ({ ...e, [sub._id]: !e[sub._id] }))}
                    className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100"
                    aria-label="Show camera check detail"
                  >
                    {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  </button>
                )}
              </div>

              {/* Deny reason box */}
              {sub && denyOpen === sub._id && state === "pending" && (
                <div className="mt-2 rounded-md border border-red-200 bg-red-50 p-3">
                  <p className="mb-1.5 text-xs font-semibold text-red-700">
                    Reason for denying — sent to {sub.acronym} by email
                  </p>
                  <textarea
                    value={denyBox[sub._id] || ""}
                    onChange={(e) => setDenyBox((d) => ({ ...d, [sub._id]: e.target.value }))}
                    rows={2}
                    placeholder="e.g. Clock is 4 seconds off — redo the sync and send again"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                  <div className="mt-2 flex justify-end gap-2">
                    <Button size="xs" variant="ghost" onClick={() => setDenyOpen(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="xs"
                      variant="danger"
                      loading={busy === sub._id}
                      disabled={!(denyBox[sub._id] || "").trim()}
                      onClick={() => void review(sub, "deny")}
                    >
                      Deny and email
                    </Button>
                  </div>
                </div>
              )}

              {/* Expanded submission detail */}
              {sub && open && (
                <div className="mt-2 space-y-3 rounded-md border border-slate-200 bg-slate-50/50 p-3">
                  <p className="text-[10px] text-slate-400">
                    Sent {new Date(sub.createdAt).toLocaleString()}
                    {sub.review?.by && ` · ${sub.review.by === "auto" ? "auto-validated" : `reviewed by ${sub.review.by}`}`}
                    {sub.review?.status === "denied" && sub.review.reason && ` — reason: ${sub.review.reason}`}
                  </p>
                  {sub.cameras.map((cam, i) => (
                    <div key={i} className="rounded-md border border-slate-200 bg-white">
                      <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                        <p className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                          <Camera size={13} className="text-slate-400" />
                          {cam.brand} {cam.model}
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                            {cam.purpose === "ls" ? "LS" : "Hand camera"}
                          </span>
                        </p>
                        {!cam.analysis && !cam.error ? (
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-blue-600">
                            <RefreshCw size={12} className="animate-spin" /> Analyzing…
                          </span>
                        ) : cam.coreDone ? (
                          <span className="flex items-center gap-1 text-xs font-semibold text-emerald-600">
                            <CheckCircle2 size={13} /> Core checks pass
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-xs font-semibold text-amber-600">
                            <AlertTriangle size={13} /> Needs review
                          </span>
                        )}
                      </div>
                      {cam.analysis?.checks.some((c) => c.key === "date" && c.status === "warn") && (
                        <div className="mx-3 mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5">
                          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" />
                          <p className="text-[11px] font-medium text-amber-800">
                            Date format ambiguous (MM/DD vs DD/MM) — re-verify against the photos before accepting
                          </p>
                        </div>
                      )}
                      <div className="grid gap-3 px-3 py-3 lg:grid-cols-2">
                        <div className="flex flex-wrap gap-2">
                          {cam.photos.map((ph, j) => (
                            <button
                              key={j}
                              type="button"
                              onClick={() => setViewer({ camKey: `${sub._id}:${i}`, index: j })}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={ph.url}
                                alt={ph.filename}
                                className="h-24 w-auto cursor-zoom-in rounded-md border border-slate-200 object-cover hover:border-blue-400"
                              />
                            </button>
                          ))}
                          {cam.error && <p className="text-xs text-red-600">Analysis error: {cam.error}</p>}
                        </div>
                        {!cam.analysis && !cam.error && (
                          <p className="self-center text-xs text-blue-500">
                            System validation in progress — checks appear automatically in a few seconds
                          </p>
                        )}
                        {cam.analysis && (
                          <ul className="space-y-1">
                            {cam.analysis.checks.map((chk) => (
                              <li key={chk.key} className="flex items-start gap-2">
                                <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[chk.status])} />
                                <div className="min-w-0">
                                  <span className="text-xs font-medium text-slate-800">{chk.label}</span>
                                  <span className="block text-[11px] text-slate-500">{chk.detail}</span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      {cam.analysis && (
                        <details className="border-t border-slate-100">
                          <summary className="cursor-pointer px-3 py-1.5 text-[11px] font-semibold text-slate-500 hover:bg-slate-50">
                            Raw system extraction
                          </summary>
                          <pre className="max-h-64 overflow-auto bg-slate-900 p-3 text-[11px] text-slate-100">
                            {JSON.stringify(cam.analysis.extraction, null, 2)}
                          </pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
        {event.photographers.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-slate-400">No team members yet — add them in the Team tab.</li>
        )}
      </ul>

      {/* Photo viewer — same lightbox as the photographer site best-of */}
      {viewer && (() => {
        const [subId, camIdx] = viewer.camKey.split(":");
        const vsub = subs.find((x) => x._id === subId);
        const vcam = vsub?.cameras[Number(camIdx)];
        if (!vcam) return null;
        const files: FileDTO[] = vcam.photos.map((ph, k) => ({
          id: `cc-${k}`,
          url: ph.url,
          filename: ph.filename || `Photo ${k + 1}`,
          mime: "image/jpeg",
          size: 0,
        })) as FileDTO[];
        return (
          <Lightbox
            files={files}
            index={Math.min(viewer.index, files.length - 1)}
            onClose={() => setViewer(null)}
            onNavigate={(idx) => setViewer((v) => (v ? { ...v, index: idx } : v))}
          />
        );
      })()}
    </Card>
  );
}
