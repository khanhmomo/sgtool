"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { History as HistoryIcon, Loader2, RotateCcw, ShieldAlert, X } from "lucide-react";
import { Badge, Button, Empty, Notice, Select } from "@/components/ui";
import { cn, fmtDate } from "@/lib/utils";
import type { EventDTO } from "@/types";
import type { TacticScopeType } from "@/lib/tactic-meta";

export interface TacticHistoryLaunch {
  scopeType: TacticScopeType;
  scopeKey: string;
  /** Editor-facing label, used only when a not-yet-persisted scope has no server option yet */
  label?: string;
}

interface ScopeOption {
  scopeType: TacticScopeType;
  scopeKey: string;
  label: string;
  currentVersion: number;
  exists: boolean;
  published: boolean;
  revisionCount: number;
  latestAt?: string;
}

interface DiffSummary {
  added: number;
  removed: number;
  changed: number;
  structure: number;
  total: number;
  highlights: string[];
}

interface RevisionItem {
  id: string;
  scopeType: TacticScopeType;
  scopeKey: string;
  scopeLabel: string;
  reason: string;
  actorAcronym: string;
  createdAt: string;
  baseVersion: number;
  resultVersion: number;
  snapshotBytes: number;
  changeSummary?: DiffSummary | null;
  lateEdit?: boolean;
  retentionExpiresOn?: string | null;
  retentionExpiresAt?: string | null;
}

interface DiffEntry {
  id: string;
  kind: "added" | "removed" | "changed" | "structure";
  section: string;
  label: string;
  field: string;
  before?: string;
  after?: string;
}

interface RevisionDetail {
  revision: RevisionItem;
  snapshotKind: "before-state" | "absent-scope";
  snapshotStats: { exists: boolean; rows: number; categories: number; shifts: number; switchGroups: number };
  current: {
    exists: boolean;
    version: number;
    label: string;
    published: boolean;
    stats: { exists: boolean; rows: number; categories: number; shifts: number; switchGroups: number };
  };
  diff: DiffEntry[];
  diffSummary: DiffSummary;
}

interface ListResponse {
  scopes: ScopeOption[];
  revisions: RevisionItem[];
  hasMore: boolean;
  nextCursor: string | null;
  retention: {
    policy: "event-relative";
    completeDaysAfterEvent: number;
    lateEditRecoveryDays: number;
    certain: boolean;
    reason: "" | "invalid-schedule" | "uncertain-timezone";
    timezone: string;
    expiresOn: string;
    expiresAt: string | null;
    expired: boolean;
    purgedAt: string | null;
    editCheckpointsPerScope: number;
    milestoneCheckpointsPerScope: number;
    checkpointsPerEvent: number;
  };
  error?: string;
}

const REASON_LABELS: Record<string, string> = {
  edit: "Edited",
  structure: "Structure changed",
  bulk: "Bulk change",
  destructive: "Deleted content",
  publish: "Published",
  unpublish: "Unpublished",
  restore: "Restored",
  generate: "Generated",
};

const REASON_FILTERS = ["edit", "structure", "bulk", "destructive", "publish", "unpublish", "restore", "generate"];

function scopeValue(type: TacticScopeType, key: string) {
  return `${type}:${key}`;
}

function parseScopeValue(value: string): { scopeType: TacticScopeType; scopeKey: string } | null {
  const idx = value.indexOf(":");
  if (idx <= 0) return null;
  const type = value.slice(0, idx) as TacticScopeType;
  if (!["legacy", "tactic-day", "hyrox-day"].includes(type)) return null;
  return { scopeType: type, scopeKey: value.slice(idx + 1) };
}

function scopeTypeLabel(type: TacticScopeType) {
  if (type === "hyrox-day") return "HYROX day";
  if (type === "tactic-day") return "Tactic day";
  return "Legacy tactic";
}

function displayScopeLabel(label: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(label || "") ? fmtDate(label) : label || "Tactic scope";
}

function fmtInstant(iso: string) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso || "—";
  return `${fmtDate(iso)} · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

function summaryText(summary?: DiffSummary | null) {
  if (!summary) return "Meaningful-change summary unavailable";
  if (!summary.total) return "No meaningful assignment or configuration changes";
  const parts = [
    summary.added ? `${summary.added} added` : "",
    summary.removed ? `${summary.removed} removed` : "",
    summary.changed ? `${summary.changed} changed` : "",
    summary.structure ? `${summary.structure} structural` : "",
  ].filter(Boolean);
  return parts.join(" · ") || `${summary.total} meaningful changes`;
}

function makeMutationId() {
  return globalThis.crypto?.randomUUID?.() || `restore-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function kindBadge(kind: DiffEntry["kind"]) {
  if (kind === "added") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (kind === "removed") return "border-red-200 bg-red-50 text-red-700";
  if (kind === "structure") return "border-violet-200 bg-violet-50 text-violet-700";
  return "border-blue-200 bg-blue-50 text-blue-700";
}

export default function TacticHistory({
  event,
  open,
  initialScope,
  writeClientId,
  onClose,
  onRestored,
}: {
  event: EventDTO;
  open: boolean;
  initialScope: TacticHistoryLaunch | null;
  writeClientId: string;
  onClose: () => void;
  onRestored: (event: EventDTO) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const mutationRef = useRef<string | null>(null);
  const [selectedScope, setSelectedScope] = useState(() => initialScope ? scopeValue(initialScope.scopeType, initialScope.scopeKey) : "all");
  const [reasonFilter, setReasonFilter] = useState("all");
  const [scopes, setScopes] = useState<ScopeOption[]>([]);
  const [revisions, setRevisions] = useState<RevisionItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [retention, setRetention] = useState<ListResponse["retention"] | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<RevisionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [restoreNotice, setRestoreNotice] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  const resetSelection = useCallback(() => {
    setSelectedId("");
    setDetail(null);
    setDetailError("");
    setConfirmRestore(false);
    setRestoreError("");
    setRestoreNotice("");
    mutationRef.current = null;
  }, []);

  // Escape closes and Tab remains inside the dialog. Native buttons/selects provide
  // the keyboard actions; the trap prevents focus falling into the covered editor.
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const nodes = [...panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter((n) => n.offsetParent !== null);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (!active || active === first || !panelRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const queryFor = useCallback((cursor = "") => {
    const params = new URLSearchParams({ limit: "12" });
    const scope = parseScopeValue(selectedScope);
    if (scope) {
      params.set("scopeType", scope.scopeType);
      params.set("scopeKey", scope.scopeKey);
    }
    if (reasonFilter !== "all") params.set("reason", reasonFilter);
    if (cursor) params.set("cursor", cursor);
    return params;
  }, [selectedScope, reasonFilter]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch lifecycle: entering loading is part of subscribing to the request
    setListLoading(true);
    setListError("");
    setRevisions([]);
    setNextCursor(null);
    setHasMore(false);
    void (async () => {
      try {
        const res = await fetch(`/api/events/${event.id}/tactic-revisions?${queryFor()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({})) as ListResponse;
        if (!res.ok) {
          setListError(res.status === 401 || res.status === 403 || res.status === 404
            ? "You do not have permission to view private tactic history for this event."
            : data.error || "History could not be loaded.");
          return;
        }
        setScopes(Array.isArray(data.scopes) ? data.scopes : []);
        setRevisions(Array.isArray(data.revisions) ? data.revisions : []);
        setNextCursor(data.nextCursor || null);
        setHasMore(!!data.hasMore);
        setRetention(data.retention || null);
      } catch {
        if (!controller.signal.aborted) setListError("History could not be loaded. Check your connection and retry.");
      } finally {
        if (!controller.signal.aborted) setListLoading(false);
      }
    })();
    return () => controller.abort();
  }, [open, event.id, queryFor, reloadToken]);

  useEffect(() => {
    if (!open || !selectedId) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch lifecycle: entering loading is part of subscribing to the request
    setDetailLoading(true);
    setDetailError("");
    setConfirmRestore(false);
    void (async () => {
      try {
        const res = await fetch(`/api/events/${event.id}/tactic-revisions/${selectedId}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({})) as RevisionDetail & { error?: string };
        if (!res.ok) {
          setDetail(null);
          setDetailError(res.status === 401 || res.status === 403 || res.status === 404
            ? "This private revision is unavailable or you do not have permission to view it."
            : data.error || "Revision details could not be loaded.");
          return;
        }
        setDetail(data);
      } catch {
        if (!controller.signal.aborted) {
          setDetail(null);
          setDetailError("Revision details could not be loaded. Check your connection and retry.");
        }
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    })();
    return () => controller.abort();
  }, [open, event.id, selectedId, reloadToken]);

  async function loadMore() {
    if (!nextCursor || moreLoading) return;
    setMoreLoading(true);
    setListError("");
    try {
      const res = await fetch(`/api/events/${event.id}/tactic-revisions?${queryFor(nextCursor)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({})) as ListResponse;
      if (!res.ok) throw new Error(data.error || "More history could not be loaded.");
      setRevisions((cur) => {
        const seen = new Set(cur.map((r) => r.id));
        return [...cur, ...(data.revisions || []).filter((r) => !seen.has(r.id))];
      });
      setNextCursor(data.nextCursor || null);
      setHasMore(!!data.hasMore);
    } catch (e) {
      setListError(e instanceof Error ? e.message : "More history could not be loaded.");
    } finally {
      setMoreLoading(false);
    }
  }

  async function restoreSelected() {
    if (!detail || restoring) return;
    setRestoring(true);
    setRestoreError("");
    setRestoreNotice("");
    if (!mutationRef.current) mutationRef.current = makeMutationId();
    try {
      const res = await fetch(`/api/events/${event.id}/tactic-revisions/${detail.revision.id}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirm: true,
          baseVersion: detail.current.exists ? detail.current.version : 0,
          writeClientId,
          writeMutationId: mutationRef.current,
        }),
      });
      const data = await res.json().catch(() => ({})) as {
        error?: string;
        event?: EventDTO;
        restored?: boolean;
        alreadyRestored?: boolean;
        duplicate?: boolean;
        retryable?: boolean;
        conflict?: boolean;
      };
      if (!res.ok) {
        setRestoreError(data.error || "Restore failed. Review the current version before retrying.");
        if (res.status === 409 && !data.retryable) setReloadToken((n) => n + 1);
        return;
      }
      mutationRef.current = null;
      setConfirmRestore(false);
      if (data.event) onRestored(data.event);
      setRestoreNotice(
        data.duplicate
          ? "This exact restore had already been applied; no duplicate revision was created."
          : data.alreadyRestored
            ? "The scope already matched this checkpoint; no new revision was needed."
            : "Checkpoint restored. The prior current state was preserved as a new restore revision."
      );
      setReloadToken((n) => n + 1);
    } catch {
      // Keep the same mutation id for this retry path. If the request actually
      // committed before the network failed, the server acknowledges the retry.
      setRestoreError("Restore may not have completed. Retry is safe and uses the same operation id.");
    } finally {
      setRestoring(false);
    }
  }

  if (!open) return null;

  const scope = parseScopeValue(selectedScope);
  const hasRevisionHistory = scopes.some((s) => s.revisionCount > 0);
  const selectedScopeOption = scope
    ? scopes.find((s) => s.scopeType === scope.scopeType && s.scopeKey === scope.scopeKey)
    : null;
  const versionIndicator = detail
    ? { version: detail.current.version, exists: detail.current.exists, published: detail.current.published, label: detail.current.label }
    : selectedScopeOption
      ? { version: selectedScopeOption.currentVersion, exists: selectedScopeOption.exists, published: selectedScopeOption.published, label: selectedScopeOption.label }
      : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="tactic-history-title">
      <button aria-label="Close history" onClick={onClose} className="absolute inset-0 bg-slate-900/25 backdrop-blur-[1px]" />
      <div ref={panelRef} className="relative flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-2xl sm:max-w-xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <h3 id="tactic-history-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <HistoryIcon size={15} className="text-blue-600" /> Tactic history
            </h3>
            <p className="mt-0.5 text-xs leading-snug text-slate-500">Private revision checkpoints · snapshots are before-states</p>
          </div>
          <button
            ref={closeRef}
            onClick={onClose}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 outline-none ring-blue-500/30 hover:bg-slate-100 hover:text-slate-700 focus:ring-2"
          >
            <X size={13} /> esc
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_150px]">
            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Scope</span>
              <Select value={selectedScope} onChange={(e) => { setSelectedScope(e.target.value); resetSelection(); }} className="h-9 py-1.5 text-xs">
                <option value="all">All tactic scopes</option>
                {scopes.map((s) => (
                  <option key={scopeValue(s.scopeType, s.scopeKey)} value={scopeValue(s.scopeType, s.scopeKey)}>
                    {displayScopeLabel(s.label)} · {scopeTypeLabel(s.scopeType)}{s.exists ? "" : " · deleted"}
                  </option>
                ))}
                {scope && !scopes.some((s) => s.scopeType === scope.scopeType && s.scopeKey === scope.scopeKey) && (
                  <option value={selectedScope}>
                    {initialScope?.label || "Selected tactic scope"} · {listLoading ? "loading…" : "not yet saved"}
                  </option>
                )}
              </Select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Reason</span>
              <Select value={reasonFilter} onChange={(e) => { setReasonFilter(e.target.value); resetSelection(); }} className="h-9 py-1.5 text-xs">
                <option value="all">All reasons</option>
                {REASON_FILTERS.map((r) => <option key={r} value={r}>{REASON_LABELS[r] || r}</option>)}
              </Select>
            </label>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            {versionIndicator && (
              <span>
                Current: <strong className="text-slate-800">{versionIndicator.exists ? `v${versionIndicator.version}` : "deleted"}</strong>
                {" · "}{versionIndicator.published ? "Published" : "Hidden"}
              </span>
            )}
            {retention && (
              <span title={`Revision history is retained for ${retention.completeDaysAfterEvent} complete calendar days after the final event day ends in the event timezone, then eligible checkpoints are removed automatically. Checkpoints written after expiration form a late-edit recovery generation and receive ${retention.lateEditRecoveryDays} complete calendar days from the edit day. Caps: ${retention.editCheckpointsPerScope} routine edit checkpoints and ${retention.milestoneCheckpointsPerScope} milestone checkpoints per scope, ${retention.checkpointsPerEvent} per event.`}>
                {retention.certain && retention.expiresOn
                  ? `${retention.purgedAt && !hasRevisionHistory
                    ? "History expired"
                    : retention.expired
                      ? "Event retention ended"
                      : "History expires"} ${fmtDate(retention.expiresOn)} · bounded`
                  : "History preserved — schedule/timezone uncertain"}
              </span>
            )}
          </div>

          {restoreNotice && <Notice kind="ok" className="mt-3 text-xs">{restoreNotice}</Notice>}
          {listError && <Notice kind="error" className="mt-3 text-xs">{listError}</Notice>}

          <section className="mt-4">
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Revision timeline</h4>
            {listLoading ? (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 py-10 text-sm text-slate-500">
                <Loader2 size={15} className="animate-spin" /> Loading history…
              </div>
            ) : revisions.length === 0 && !listError ? (
              <Empty
                icon={<HistoryIcon size={20} />}
                title={retention?.purgedAt && !hasRevisionHistory ? "Revision history expired" : "No revision checkpoints"}
                hint={retention?.purgedAt && !hasRevisionHistory
                  ? `Eligible checkpoints were retained for ${retention.completeDaysAfterEvent} complete calendar days after the final event day ended${retention.expiresOn ? ` and removed after ${fmtDate(retention.expiresOn)}` : " and removed"}. Only revision history expired — the current tactic and event data remain intact.`
                  : "Meaningful tactic saves, publication changes, bulk edits, destructive actions and restores will appear here. Legacy events do not have fabricated historical revisions."}
              />
            ) : (
              <div className="space-y-2">
                {revisions.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => { setSelectedId(r.id); mutationRef.current = null; setRestoreNotice(""); setRestoreError(""); }}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-left transition-colors",
                      selectedId === r.id ? "border-blue-400 bg-blue-50/60" : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white">{r.actorAcronym || "?"}</span>
                      <span className="text-xs font-semibold text-slate-800">{REASON_LABELS[r.reason] || r.reason}</span>
                      <span className="text-[11px] text-slate-500">{fmtInstant(r.createdAt)}</span>
                      <span className="ml-auto text-[11px] text-slate-400">v{r.baseVersion} → v{r.resultVersion}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-600">
                      <span className="font-medium">{displayScopeLabel(r.scopeLabel) || scopeTypeLabel(r.scopeType)}</span>
                      {" · "}{summaryText(r.changeSummary)}
                    </div>
                    {r.lateEdit && r.retentionExpiresOn && (
                      <div className="mt-1 text-[11px] font-medium text-amber-700">
                        Late-edit recovery expires {fmtDate(r.retentionExpiresOn)}
                      </div>
                    )}
                    {!!r.changeSummary?.highlights?.length && (
                      <div className="mt-1 truncate text-[11px] text-slate-400">{r.changeSummary.highlights[0]}</div>
                    )}
                  </button>
                ))}
                {hasMore && (
                  <Button size="sm" variant="outline" loading={moreLoading} onClick={loadMore} className="w-full">
                    Load older checkpoints
                  </Button>
                )}
              </div>
            )}
          </section>

          {selectedId && (
            <section className="mt-5 border-t border-slate-100 pt-4">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Checkpoint comparison</h4>
              {detailLoading ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 py-8 text-sm text-slate-500">
                  <Loader2 size={15} className="animate-spin" /> Comparing checkpoint…
                </div>
              ) : detailError ? (
                <Notice kind="error" className="text-xs">{detailError}</Notice>
              ) : detail ? (
                <div className="space-y-3">
                  <Notice kind="info" className="text-xs">
                    This checkpoint is the scope state <strong>before</strong> the “{REASON_LABELS[detail.revision.reason] || detail.revision.reason}” write; it is not the result of that write.
                  </Notice>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-md bg-slate-50 p-2">
                      <div className="font-semibold text-slate-700">Checkpoint</div>
                      <div className="mt-1 text-slate-500">
                        v{detail.revision.baseVersion} · {detail.snapshotKind === "absent-scope" ? "scope absent" : `${detail.snapshotStats.rows || detail.snapshotStats.shifts || 0} rows/shifts`}
                      </div>
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <div className="font-semibold text-slate-700">Current</div>
                      <div className="mt-1 text-slate-500">
                        {detail.current.exists ? `v${detail.current.version}` : "deleted"} · {detail.current.published ? "Published" : "Hidden"}
                      </div>
                    </div>
                  </div>

                  {detail.diff.length === 0 ? (
                    <Empty title="No meaningful differences" hint="The checkpoint and current scope match; row reordering alone is not treated as a change." />
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-200">
                      <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
                        Checkpoint → Current · {summaryText(detail.diffSummary)}
                      </div>
                      <div className="max-h-80 overflow-y-auto">
                        <div className="divide-y divide-slate-100 md:hidden">
                          {detail.diff.map((d) => (
                            <article key={d.id} className="px-3 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <Badge className={kindBadge(d.kind)}>{d.kind}</Badge>
                                <span className="text-xs text-slate-500">{d.section} · {d.field}</span>
                              </div>
                              <div className="mt-1.5 text-sm font-semibold leading-snug text-slate-800">{d.label}</div>
                              <dl className="mt-2 grid grid-cols-[82px_minmax(0,1fr)] gap-x-2 gap-y-2 text-xs">
                                <dt className="py-1 font-semibold uppercase tracking-wide text-slate-500">Checkpoint</dt>
                                <dd className="whitespace-pre-wrap break-words rounded bg-slate-50 px-2 py-1 text-slate-600">{d.before || "—"}</dd>
                                <dt className="py-1 font-semibold uppercase tracking-wide text-slate-500">Current</dt>
                                <dd className="whitespace-pre-wrap break-words rounded bg-blue-50 px-2 py-1 text-slate-800">{d.after || "—"}</dd>
                              </dl>
                            </article>
                          ))}
                        </div>
                        <table className="hidden w-full text-left text-xs md:table">
                          <thead className="sticky top-0 bg-white text-[10px] uppercase tracking-wide text-slate-400 shadow-sm">
                            <tr>
                              <th className="px-2 py-1.5">Change</th>
                              <th className="px-2 py-1.5">Context</th>
                              <th className="px-2 py-1.5">Checkpoint</th>
                              <th className="px-2 py-1.5">Current</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {detail.diff.map((d) => (
                              <tr key={d.id} className="align-top">
                                <td className="px-2 py-2">
                                  <Badge className={kindBadge(d.kind)}>{d.kind}</Badge>
                                </td>
                                <td className="px-2 py-2">
                                  <div className="font-semibold text-slate-800">{d.label}</div>
                                  <div className="text-[11px] text-slate-500">{d.section} · {d.field}</div>
                                </td>
                                <td className="max-w-32 whitespace-pre-wrap break-words px-2 py-2 text-slate-600">{d.before || "—"}</td>
                                <td className="max-w-32 whitespace-pre-wrap break-words px-2 py-2 text-slate-800">{d.after || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                    <h5 className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <RotateCcw size={13} className="text-blue-600" /> Restore preview
                    </h5>
                    <p className="mt-1.5 text-xs leading-5 text-slate-600">
                      Only <strong>{displayScopeLabel(detail.current.label || detail.revision.scopeLabel)}</strong> will change. Other event data, independent days, ownership, lifecycle mode and publication flags remain untouched.
                      {detail.snapshotKind === "absent-scope"
                        ? " Applying this checkpoint removes the current scope content."
                        : detail.current.exists
                          ? " Applying this checkpoint replaces the current scope content with the checkpoint content."
                          : " Applying this checkpoint re-adds the deleted scope as hidden."}
                    </p>
                    {detail.current.published && (
                      <Notice kind="info" className="mt-2 text-xs">
                        <span className="flex gap-1.5"><ShieldAlert size={14} className="mt-0.5 shrink-0" /> This tactic is currently published. Restored content may immediately affect the photographer-facing page; the publication flag itself is preserved.</span>
                      </Notice>
                    )}
                    {restoreError && <Notice kind="error" className="mt-2 text-xs">{restoreError}</Notice>}
                    {!confirmRestore ? (
                      <div className="mt-3 flex justify-end">
                        <Button size="sm" variant="outline" onClick={() => { setConfirmRestore(true); setRestoreError(""); }}>
                          <RotateCcw size={13} /> Restore this checkpoint…
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 sm:flex-row sm:items-center">
                        <p className="flex-1 text-xs font-medium text-amber-800">
                          Confirm restore using current server version {detail.current.exists ? `v${detail.current.version}` : "deleted"} as the concurrency baseline. The current state will be checkpointed first.
                        </p>
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" disabled={restoring} onClick={() => { setConfirmRestore(false); mutationRef.current = null; }}>
                            Cancel
                          </Button>
                          <Button size="sm" variant="accent" loading={restoring} onClick={restoreSelected}>
                            Confirm restore
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
