"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  Users,
  Target,
  Route,
  FolderOpen,
  CheckSquare,
  Settings,
  Megaphone,
  Camera,
  Copy,
  Check,
  ExternalLink,
  Share2,
  BarChart3,
  AlertTriangle,
  Activity,
} from "lucide-react";
import dynamic from "next/dynamic";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui";
import type { EventDTO, FileDTO } from "@/types";
import BriefingTab from "./BriefingTab";
import InfoTab from "./InfoTab";
import TeamTab from "./TeamTab";
import FilesTab from "./FilesTab";
import ChecklistTab from "./ChecklistTab";
import SettingsTab from "./SettingsTab";
import type { TacticHistoryLaunch } from "./TacticHistory";

// Heavy tabs are code-split: they load their chunk on first use instead of
// inflating the workspace's initial JavaScript. Only one tab ever renders at
// a time, so nothing visual changes — the small fallback covers the one-time
// chunk fetch. TacticTab pulls HyroxTactic and the rotation generator into
// its own chunk group, keeping all tactic-editing code out of the initial bundle.
function tabFallback() {
  return <div className="animate-pulse space-y-3 py-2"><div className="h-5 w-40 rounded-md bg-slate-200" /><div className="h-32 rounded-lg border border-slate-200 bg-white" /></div>;
}
const TacticTab = dynamic(() => import("./TacticTab"), { loading: tabFallback });
const OperationsTab = dynamic(() => import("./OperationsTab"), { loading: tabFallback });
const CourseTab = dynamic(() => import("./CourseTab"), { loading: tabFallback });
const CameraCheckTab = dynamic(() => import("./CameraCheckTab"), { loading: tabFallback });
const HyroxAnalysisTab = dynamic(() => import("./HyroxAnalysisTab"), { loading: tabFallback });
const TacticHistory = dynamic(() => import("./TacticHistory"), { loading: tabFallback });

const TABS = [
  { id: "briefing", label: "Briefing", icon: Megaphone },
  { id: "info", label: "Information", icon: Building2 },
  { id: "team", label: "Team", icon: Users },
  { id: "tactic", label: "Tactic", icon: Target },
  { id: "operations", label: "Operations", icon: Activity },
  { id: "course", label: "Course & Positions", icon: Route },
  { id: "files", label: "Files", icon: FolderOpen },
  { id: "checklist", label: "Checklist", icon: CheckSquare },
  { id: "camera", label: "Camera check", icon: Camera },
  { id: "analysis", label: "Analysis", icon: BarChart3 },
  { id: "settings", label: "Settings", icon: Settings },
] as const;

export type TabId = (typeof TABS)[number]["id"];

// Random ids are created in component state (not module state) so navigating
// away and back cannot make two workspace instances look like one serialized
// writer. The value is never rendered, so server/client differences do not
// affect hydration; it only lets serialized saves recognize their own echoes.
function createWriteClientId() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  if (c?.getRandomValues) {
    const b = c.getRandomValues(new Uint8Array(16));
    return `w${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  }
  return "workspace-client";
}

export interface TabProps {
  event: EventDTO;
  patch: (fields: Partial<EventDTO>) => Promise<boolean>;
  setEvent: React.Dispatch<React.SetStateAction<EventDTO>>;
  saving: boolean;
  /** Per-workspace writer id used by tactic scoped optimistic concurrency */
  writeClientId: string;
  /** Open the private tactic-history drawer, preferably focused on this scope */
  openTacticHistory?: (scope?: TacticHistoryLaunch) => void;
  /** Tactic editors register a best-effort local-draft copy operation for conflict recovery */
  tacticDraftCopyRef?: React.MutableRefObject<(() => Promise<boolean>) | null>;
  /** Switch workspace tab in-place while preserving a shareable ?tab=/&day=/&focus= deep link */
  openWorkspaceTab?: (tab: TabId, options?: { day?: string; focus?: string }) => void;
  /** One-shot day focus carried by editor deep links */
  focusDay?: string;
  /** One-shot row/station focus carried by editor deep links */
  focusTarget?: string;
  /** Increments on every focused deep link — lets editors re-react when the
      same target is navigated to twice in a row within one mounted session */
  focusNonce?: number;
}

export default function EventWorkspace({
  event: initial,
  files: initialFiles,
  initialTab,
  initialDay,
  initialFocus,
}: {
  event: EventDTO;
  files: FileDTO[];
  initialTab?: string;
  initialDay?: string;
  initialFocus?: string;
}) {
  const router = useRouter();
  const [event, setEventState] = useState<EventDTO>(initial);
  // Large course geometry is lazy-loaded. Server snapshots that omit it still
  // carry courseUpdatedAt; while that revision is unchanged, preserve the
  // already-loaded object instead of either discarding it or refetching it.
  const setEvent: React.Dispatch<React.SetStateAction<EventDTO>> = useCallback((value) => {
    setEventState((cur) => {
      const next = typeof value === "function" ? (value as (old: EventDTO) => EventDTO)(cur) : value;
      if (next.courseOmitted && cur.course && (cur.courseUpdatedAt || "") === (next.courseUpdatedAt || "")) {
        return { ...next, course: cur.course, courseOmitted: false };
      }
      return next;
    });
  }, []);
  const eventRef = useRef(event);
  useEffect(() => {
    eventRef.current = event;
  }, [event]);
  const [writeClientId] = useState(createWriteClientId);
  const [files, setFiles] = useState<FileDTO[]>(initialFiles);
  // Always initialize deterministically (server === client) — the localStorage
  // fallback is applied in an effect after mount to avoid hydration mismatch
  const [tab, setTabState] = useState<TabId>(
    () => (TABS.find((t) => t.id === initialTab)?.id as TabId) || "info"
  );
  useEffect(() => {
    if (TABS.some((t) => t.id === initialTab)) return; // explicit ?tab= wins
    try {
      const saved = localStorage.getItem(`tl-tab-${initial.id}`);
      const t = TABS.find((x) => x.id === saved)?.id as TabId;
      // deferred — restoring persisted UI state is not render-critical
      if (t) queueMicrotask(() => setTabState((cur) => (t !== cur ? t : cur)));
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [focusDay, setFocusDay] = useState(initialDay || "");
  const [focusTarget, setFocusTarget] = useState(initialFocus || "");
  const [focusNonce, setFocusNonce] = useState(0);
  const openWorkspaceTab = useCallback(
    (t: TabId, options: { day?: string; focus?: string } = {}) => {
      setTabState(t);
      setFocusDay(options.day || "");
      setFocusTarget(options.focus || "");
      if (options.day || options.focus) setFocusNonce((n) => n + 1);
      // Persist so a reload lands on the same tab. Day/row focus is part of the
      // URL only while it is the target of an actionable deep link; ordinary tab
      // navigation clears it instead of pinning stale editor state.
      const params = new URLSearchParams({ tab: t });
      if (options.day) params.set("day", options.day);
      if (options.focus) params.set("focus", options.focus);
      window.history.replaceState(null, "", `?${params.toString()}`);
      try {
        localStorage.setItem(`tl-tab-${event.id}`, t);
      } catch {}
    },
    [event.id]
  );
  const setTab = useCallback(
    (t: TabId) => openWorkspaceTab(t),
    [openWorkspaceTab]
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveConflict, setSaveConflict] = useState<{
    error: string;
    conflicts: { scopeType: TacticHistoryLaunch["scopeType"]; scopeKey: string; baseVersion: number; currentVersion: number | null; message: string }[];
  } | null>(null);
  const [conflictNotice, setConflictNotice] = useState("");
  const [historyState, setHistoryState] = useState<{ open: boolean; initial: TacticHistoryLaunch | null }>({ open: false, initial: null });
  const [tacticResetKey, setTacticResetKey] = useState(0);
  const tacticDraftCopyRef = useRef<(() => Promise<boolean>) | null>(null);

  const openTacticHistory = useCallback((scope?: TacticHistoryLaunch) => {
    setHistoryState({ open: true, initial: scope || null });
  }, []);

  // Share link actions — live in the tab bar now that the overview tab is gone
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const shareUrl = event.shareSlug ? `/e/${event.shareSlug}` : null;
  async function copyLink() {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(`${window.location.origin}${shareUrl}`).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  async function share(action: string) {
    setSharing(true);
    try {
      const res = await fetch(`/api/events/${event.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (res.ok) patch({ shareSlug: data.event.shareSlug });
    } finally {
      setSharing(false);
    }
  }

  // HYROX + Fitness Indoor have no course/GPX operations surface — hide those
  // outdoor-only tabs entirely while retaining Tactic and Analysis.
  const noCourse = /hyrox|fitness\s*indoor/i.test(event.type);
  const isHyrox = /hyrox/i.test(event.type);
  const visibleTabs = TABS.filter(
    (t) => !((t.id === "course" || t.id === "operations") && noCourse) && !(t.id === "analysis" && !isHyrox)
  );

  // Count of in-flight PATCHes — live polling never applies server state while
  // a save is in flight, so typing is never reverted by a stale snapshot.
  const inFlightRef = useRef(0);

  // Serialized saves — one PATCH in flight at a time; calls made while busy
  // coalesce into a single follow-up batch. This is load-bearing for live collab:
  // (1) no optimistic update — `event` stays a pure server mirror, so the merge
  // hooks' base fingerprints never see unsaved local edits (an optimistic write
  // poisons the base, and the lagging save echo then looks like a clean remote
  // change → in-progress typing gets reverted);
  // (2) responses apply in send order — overlapping PATCHes could resolve out of
  // order and revert state (client-side AND server-side, since last write wins).
  const saveQueueRef = useRef<{
    running: boolean;
    pending: Partial<EventDTO> | null;
    waiters: ((ok: boolean) => void)[];
  }>({ running: false, pending: null, waiters: [] });

  const patch = useCallback(
    (fields: Partial<EventDTO>): Promise<boolean> => {
      const q = saveQueueRef.current;
      q.pending = { ...(q.pending || {}), ...fields };
      const promise = new Promise<boolean>((res) => q.waiters.push(res));
      if (q.running) return promise;
      q.running = true;

      void (async () => {
        while (q.pending) {
          const batch = q.pending;
          q.pending = null;
          const waiters = q.waiters.splice(0);
          inFlightRef.current += 1;
          setSaving(true);
          setSaveError("");
          let ok = false;
          try {
            // One mutation id per logical batch. A network/5xx retry reuses it;
            // the server acknowledges an already-committed duplicate instead of
            // applying tactic changes twice. Stale-scope 409s are not retried.
            const mutationId = globalThis.crypto?.randomUUID?.() || `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
            const writeBatch = { ...batch, writeClientId, writeMutationId: mutationId };
            let res: Response | null = null;
            let data: { error?: string; event?: EventDTO; retryable?: boolean; conflict?: boolean; conflicts?: { scopeType: TacticHistoryLaunch["scopeType"]; scopeKey: string; baseVersion: number; currentVersion: number | null; message: string }[] } = {};
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                res = await fetch(`/api/events/${event.id}?course=0`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(writeBatch),
                });
                data = await res.json().catch(() => ({}));
              } catch {
                res = null;
                data = {};
              }
              if (res?.ok) break;
              const retryable = !res || res.status >= 500 || (res.status === 409 && !!data.retryable);
              if (!retryable || attempt === 1) break;
              await new Promise((r) => setTimeout(r, 350));
            }
            if (!res?.ok) {
              if (res?.status === 409 && Array.isArray(data.conflicts) && data.conflicts.length) {
                setSaveConflict({
                  error: data.error || "This tactic changed on the server after your edit started.",
                  conflicts: data.conflicts,
                });
                setConflictNotice("");
              } else {
                setSaveError(data.error || "Save failed. Check your connection.");
              }
            } else {
              if (data.event) setEvent(data.event);
              ok = true;
            }
          } catch {
            setSaveError("Save failed. Check your connection.");
          } finally {
            inFlightRef.current -= 1;
            // Accurate even with overlapping PATCHes — live-sync hooks key off this
            setSaving(inFlightRef.current > 0);
          }
          waiters.forEach((w) => w(ok));
        }
        q.running = false;
      })();

      return promise;
    },
    [event.id, writeClientId, setEvent]
  );

  // Live collaboration — poll a tiny revision probe every 3s so other team
  // leaders' edits appear automatically. Skipped while hidden or while a save
  // is in flight; unchanged revisions cost no full payload and no re-render.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden || inFlightRef.current > 0) return;
      try {
        // Cheap revision probe first: idle collaboration ticks transfer a few
        // dozen bytes instead of the complete embedded event/course document.
        // Only a changed revision performs the existing full-event fetch.
        const probe = await fetch(`/api/events/${event.id}?probe=1`, { cache: "no-store" });
        if (!probe.ok) return;
        const revision = await probe.json().catch(() => ({}));
        if (!revision.updatedAt || revision.updatedAt === eventRef.current.updatedAt) return;
        const includeCourse = (revision.courseUpdatedAt || "") !== (eventRef.current.courseUpdatedAt || "");
        const res = await fetch(`/api/events/${event.id}?course=${includeCourse ? "1" : "0"}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!data.event || inFlightRef.current > 0) return;
        setEvent((cur) => (data.event.updatedAt === cur.updatedAt ? cur : data.event));
      } catch {
        // network blip — next tick retries
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [event.id, setEvent]);

  const props: TabProps = { event, patch, setEvent, saving, writeClientId, openTacticHistory, tacticDraftCopyRef, openWorkspaceTab, focusDay, focusTarget, focusNonce };
  const activeTab = visibleTabs.some((t) => t.id === tab) ? tab : "info";

  function conflictScopeLabel(c: { scopeType: TacticHistoryLaunch["scopeType"]; scopeKey: string }) {
    if (c.scopeType === "legacy") return "Legacy tactic";
    const list = c.scopeType === "hyrox-day" ? event.hyrox || [] : event.tacticDays || [];
    const found = list.find((d) => String(d._sid || "") === c.scopeKey);
    return (found && "label" in found ? found.label : "") || found?.date || "Tactic day";
  }

  async function copyConflictDraft() {
    const copy = tacticDraftCopyRef.current;
    if (!copy) {
      setConflictNotice("The tactic editor is not open, so no local draft copy is available.");
      return;
    }
    const ok = await copy();
    setConflictNotice(ok
      ? "Local tactic draft copied. Keep it somewhere safe before reconciling or discarding it."
      : "Copy failed. Select and copy important edits manually before discarding anything.");
  }

  async function discardConflictDraft() {
    const scopeNames = saveConflict?.conflicts.map((c) => conflictScopeLabel(c)).join(", ") || "the affected tactic";
    if (!window.confirm(
      `Discard all unsaved tactic edits in this workspace and reload the server version?\n\nAffected: ${scopeNames}. Already-saved team edits are not affected. Copy your local draft first if you may need it.`
    )) return;
    try {
      const res = await fetch(`/api/events/${event.id}?course=0`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.event) setEvent(data.event);
    } catch {
      // Even if the refresh fails, remounting from the latest polled server
      // mirror is safer than keeping a silently divergent local copy.
    }
    setTacticResetKey((n) => n + 1);
    setSaveConflict(null);
    setConflictNotice("");
  }

  return (
    <div>
      {/* Tab bar */}
      <div data-workspace-tabbar className="sticky top-[var(--sg-header-height,61px)] z-20 -mx-3 -mt-3 mb-4 border-b border-slate-200 bg-slate-50/95 px-3 backdrop-blur md:-mx-6 md:-mt-6 md:px-6">
        <div className="flex gap-1 overflow-x-auto py-2">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  activeTab === t.id
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-200"
                )}
              >
                <Icon size={14} />
                {t.label}
              </button>
            );
          })}
          <div className="ml-auto flex shrink-0 items-center gap-2 pl-3">
            {saving && <span className="text-xs text-slate-400">Saving…</span>}
            {saveError && <span className="text-xs font-medium text-red-600">{saveError}</span>}
            {shareUrl ? (
              <>
                <button
                  onClick={copyLink}
                  title="Copy the photographer link"
                  className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200"
                >
                  {copied ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                  <span className="hidden sm:inline">{copied ? "Copied!" : "Copy event link"}</span>
                </button>
                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open the photographer view"
                  className="flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  <ExternalLink size={13} />
                  <span className="hidden sm:inline">Photographer view</span>
                </a>
              </>
            ) : (
              <Button size="xs" variant="accent" loading={sharing} onClick={() => share("enable")}>
                <Share2 size={12} /> <span className="hidden sm:inline">Share event</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {activeTab === "briefing" && <BriefingTab {...props} />}
      {activeTab === "info" && <InfoTab {...props} />}
      {activeTab === "team" && <TeamTab {...props} />}
      {activeTab === "tactic" && <TacticTab key={tacticResetKey} {...props} />}
      {activeTab === "operations" && !noCourse && <OperationsTab {...props} />}
      {activeTab === "course" && !noCourse && <CourseTab {...props} />}
      {activeTab === "files" && <FilesTab {...props} files={files} setFiles={setFiles} />}
      {activeTab === "checklist" && <ChecklistTab {...props} />}
      {activeTab === "camera" && <CameraCheckTab {...props} />}
      {activeTab === "analysis" && isHyrox && <HyroxAnalysisTab {...props} />}
      {activeTab === "settings" && (
        <SettingsTab {...props} onDeleted={() => router.push("/dashboard")} />
      )}

      {saveConflict && (
        <div className="fixed bottom-3 right-3 z-40 w-[calc(100vw-1.5rem)] max-w-md rounded-lg border border-amber-300 bg-white shadow-xl" role="alertdialog" aria-labelledby="tactic-conflict-title">
          <div className="border-b border-amber-100 px-3 py-2">
            <h3 id="tactic-conflict-title" className="flex items-center gap-2 text-sm font-semibold text-amber-900">
              <AlertTriangle size={15} className="text-amber-600" /> Tactic save conflict
            </h3>
          </div>
          <div className="space-y-2 px-3 py-3 text-xs text-slate-600">
            <p>{saveConflict.error} Your unsaved local edits are still in the editor and were not overwritten.</p>
            <div className="space-y-1 rounded-md bg-amber-50 p-2">
              {saveConflict.conflicts.map((c, i) => (
                <div key={`${c.scopeType}:${c.scopeKey}:${i}`} className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-slate-800">{conflictScopeLabel(c)}</span>
                  <span>your base v{c.baseVersion}</span>
                  <span>server {c.currentVersion === null ? "deleted" : `v${c.currentVersion}`}</span>
                </div>
              ))}
            </div>
            <p>Review the newer server version before reconciling. Copy preserves your local draft for manual recovery; discarding requires confirmation and never overwrites the server version.</p>
            {conflictNotice && <p className="rounded-md bg-blue-50 px-2 py-1.5 text-blue-700">{conflictNotice}</p>}
            <div className="flex flex-wrap justify-end gap-1.5 pt-1">
              <Button size="xs" variant="ghost" onClick={() => setSaveConflict(null)}>Keep editing</Button>
              <Button size="xs" variant="outline" onClick={copyConflictDraft}>Copy local draft</Button>
              <Button size="xs" variant="outline" onClick={() => {
                const first = saveConflict.conflicts[0];
                setTab("tactic");
                if (first) openTacticHistory({ scopeType: first.scopeType, scopeKey: first.scopeKey });
                else openTacticHistory();
              }}>Review history</Button>
              <Button size="xs" variant="danger" onClick={discardConflictDraft}>Discard draft…</Button>
            </div>
          </div>
        </div>
      )}

      {historyState.open && (
      <TacticHistory
        key={`${event.id}:${historyState.initial?.scopeType || "all"}:${historyState.initial?.scopeKey || "all"}`}
        event={event}
        open={historyState.open}
        initialScope={historyState.initial}
        writeClientId={writeClientId}
        onClose={() => setHistoryState((cur) => ({ ...cur, open: false }))}
        onRestored={(next) => setEvent(next)}
      />
      )}
    </div>
  );
}
