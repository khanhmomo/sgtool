"use client";

/**
 * Incidents & Errors — the single investigation workspace for everything
 * that went wrong: active incidents, grouped application errors with full
 * investigation tools, and the operational audit log.
 */
import { useState } from "react";
import Link from "next/link";
import { Panel, EmptyState, SeverityChip, relTime, Drawer } from "../sysui";
import type { DashboardData } from "@/lib/admin-dashboard";
import { ChevronDown, ChevronRight } from "lucide-react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mon = any;

const ACTION_LABEL: Record<string, string> = {
  event_created: "created the event",
  event_updated: "updated the event",
  event_deleted: "deleted the event",
  status_changed: "changed the status",
  share_created: "shared with photographers",
  share_removed: "removed the share link",
  gpx_submitted: "GPX check-in",
  gpx_sent: "GPX check-in",
  gpx_deleted: "deleted a GPX log",
};

export default function IncidentsView({ mon, data }: { mon: Mon; data: DashboardData }) {
  const { data: md, isLoading, error, mutate } = mon;
  const [query, setQuery] = useState("");
  const [severity, setSeverity] = useState("");
  const [status, setStatus] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<Mon>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditQuery, setAuditQuery] = useState("");

  if (error) return <Panel className="p-3"><p className="text-xs text-amber-600">Monitoring data unavailable.</p></Panel>;
  if (isLoading || !md) return <div className="grid gap-2"><div className="h-40 rounded-md border border-slate-200 bg-white" /><div className="h-40 rounded-md border border-slate-200 bg-white" /></div>;

  const errorAction = async (fingerprint: string, action: string) => {
    await fetch("/api/admin/errors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fingerprint, action }),
    });
    mutate();
  };

  // grouping happens server-side in the incident detector — one canonical
  // implementation, consistent between Overview and this view

  const filtered = md.errors.filter((e: Mon) => {
    if (severity && e.severity !== severity) return false;
    if (status && e.status !== status) return false;
    if (query) {
      const q = query.toLowerCase();
      return (e.message || "").toLowerCase().includes(q) || (e.route || "").toLowerCase().includes(q) || (e.category || "").toLowerCase().includes(q);
    }
    return true;
  });

  const counts = {
    critical: md.errors.filter((e: Mon) => e.severity === "critical" && e.status !== "resolved").length,
    error: md.errors.filter((e: Mon) => e.severity === "error" && e.status !== "resolved").length,
    warning: md.errors.filter((e: Mon) => e.severity === "warning" && e.status !== "resolved").length,
    open: md.errors.filter((e: Mon) => e.status === "open").length,
  };

  return (
    <div className="grid content-start items-start gap-2 pb-4 lg:grid-cols-2">
      {/* ═══ incident queue ═══ */}
      <Panel title="Active incidents" subtitle={md.incidents.length ? `${md.incidents.length} detected in window` : "none"} className="lg:col-span-2" pad={false}>
        {md.incidents.length === 0 ? (
          <EmptyState compact title="No active incidents" hint="Detection uses minimum sample counts and consecutive-failure requirements — quiet is genuine." />
        ) : (
          <div className="divide-y divide-slate-50">
            {md.incidents.map((inc: Mon, i: number) => (
              <IncidentRow key={i} inc={inc} mutate={() => mutate()} />
            ))}
          </div>
        )}
      </Panel>

      {/* ═══ resolved incident history — measured recovery, not manual closing ═══ */}
      {md.resolvedIncidents?.length > 0 && (
        <Panel title="Resolved incidents" subtitle="resolution = measured condition cleared" className="lg:col-span-2" pad={false} bodyClassName="max-h-40 overflow-y-auto">
          <div className="divide-y divide-slate-50">
            {md.resolvedIncidents.map((r: Mon) => (
              <div key={r.key} className="flex items-center gap-2 px-3 py-1 text-xs">
                <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" title="recovered" />
                <span className="min-w-0 flex-1 truncate font-medium text-slate-600" title={r.detail}>{r.title}</span>
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-px text-[10px] text-slate-500">{r.service}</span>
                <span className="shrink-0 tabular-nums text-[10px] text-slate-400" title={`${new Date(r.firstSeen).toLocaleString()} → ${r.resolvedAt ? new Date(r.resolvedAt).toLocaleString() : "?"}`}>
                  lasted {r.durationMs >= 3600000 ? `${Math.round(r.durationMs / 3600000)}h` : r.durationMs >= 60000 ? `${Math.round(r.durationMs / 60000)}m` : "<1m"}
                </span>
                <span className="shrink-0 text-[10px] text-emerald-600">resolved {relTime(r.resolvedAt)}</span>
              </div>
            ))}
          </div>
        </Panel>
      )}

      {/* ═══ error groups ═══ */}
      <Panel
        title="Application errors"
        subtitle={`${counts.open} open · ${counts.critical} critical · ${counts.error} errors · ${counts.warning} warnings`}
        className="lg:col-span-2"
        pad={false}
        action={
          <div className="flex items-center gap-1.5">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search message / route…"
              className="w-40 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] outline-none placeholder:text-slate-300 focus:border-indigo-300"
            />
            <select value={severity} onChange={(e) => setSeverity(e.target.value)} className="rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px] text-slate-600">
              <option value="">all severities</option><option value="critical">critical</option><option value="error">error</option><option value="warning">warning</option>
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px] text-slate-600">
              <option value="">all statuses</option><option value="open">open</option><option value="acknowledged">acknowledged</option><option value="resolved">resolved</option>
            </select>
          </div>
        }
      >
        {filtered.length === 0 ? (
          <EmptyState compact title={md.errors.length === 0 ? "No recorded errors in this environment" : "Nothing matches the filters"} hint="Instrumentation is active on every API route — quiet periods are genuine, not hidden." />
        ) : (
          <div className="max-h-96 divide-y divide-slate-50 overflow-y-auto">
            {filtered.map((e: Mon) => (
              <div key={e.fingerprint}>
                <button
                  onClick={() => setExpanded(expanded === e.fingerprint ? null : e.fingerprint)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50"
                >
                  <span className="text-slate-300">{expanded === e.fingerprint ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                  <SeverityChip severity={e.severity} />
                  <span className="rounded bg-slate-100 px-1 py-px text-[10px] font-medium text-slate-500">{e.category}</span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800" title={e.message}>{e.message}</span>
                  {e.affectsLiveEvent && <span className="rounded bg-red-600 px-1 py-px text-[9px] font-bold text-white">LIVE EVENT</span>}
                  {e.regressions > 0 && <span className="rounded bg-amber-100 px-1 py-px text-[9px] font-semibold text-amber-700" title="resolved then reappeared">regressed ×{e.regressions}</span>}
                  <span className="shrink-0 tabular-nums text-[11px] text-slate-500">×{e.count}</span>
                  <span className={`shrink-0 rounded px-1 py-px text-[10px] font-medium ${
                    e.status === "resolved" ? "bg-emerald-50 text-emerald-600" : e.status === "acknowledged" ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-400"
                  }`}>{e.status}</span>
                </button>
                {expanded === e.fingerprint && (
                  <div className="border-t border-slate-50 bg-slate-50/60 px-3 py-2">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px] md:grid-cols-4">
                      <MetaLine k="route" v={e.route || "—"} mono />
                      <MetaLine k="version" v={e.ver} mono />
                      <MetaLine k="first seen" v={relTime(e.first)} />
                      <MetaLine k="last seen" v={relTime(e.last)} />
                      <MetaLine k="occurrences" v={String(e.count)} />
                      <MetaLine k="fingerprint" v={e.fingerprint.slice(0, 12)} mono />
                    </div>
                    {e.stack && (
                      <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded bg-slate-800 p-2 font-mono text-[10px] leading-snug text-slate-200">{e.stack}</pre>
                    )}
                    <div className="mt-2 flex gap-1.5">
                      {e.status === "open" && <ActButton label="acknowledge" cls="bg-blue-600" onClick={() => errorAction(e.fingerprint, "ack")} />}
                      {e.status !== "resolved" && <ActButton label="resolve" cls="bg-emerald-600" onClick={() => errorAction(e.fingerprint, "resolve")} />}
                      {e.status === "resolved" && <ActButton label="reopen" cls="bg-slate-500" onClick={() => errorAction(e.fingerprint, "reopen")} />}
                      <button onClick={() => setDrawerError(e)} className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-500 ring-1 ring-slate-200 hover:bg-slate-100">full details</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* ═══ audit log access — operational records live in a drawer, they
          are not error investigation ═══ */}
      <div className="flex items-center justify-between rounded-md border border-slate-200 bg-white px-3 py-1.5 lg:col-span-2">
        <span className="text-xs text-slate-500">
          <strong className="font-medium text-slate-700">{data.activity.length}</strong> recent administrative actions — lifecycle transitions, ownership transfers, shares, manual runs
        </span>
        <button onClick={() => setAuditOpen(true)} className="text-[11px] font-medium text-indigo-600 hover:underline">open audit log →</button>
      </div>

      {auditOpen && (
        <Drawer title="Audit log — administrative activity" onClose={() => setAuditOpen(false)}>
          <input
            value={auditQuery}
            onChange={(e) => setAuditQuery(e.target.value)}
            placeholder="search actor, action, event…"
            className="mb-3 w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none placeholder:text-slate-300 focus:border-indigo-300"
          />
          <div className="divide-y divide-slate-100">
            {data.activity
              .filter((a) => {
                if (!auditQuery) return true;
                const q = auditQuery.toLowerCase();
                return `${a.actorAcronym} ${a.action} ${a.eventName} ${a.detail}`.toLowerCase().includes(q);
              })
              .map((a) => (
                <div key={a.id} className="py-1.5 text-xs">
                  <span className="font-medium text-slate-700">{a.actorAcronym || a.actor || "Someone"}</span>{" "}
                  <span className="text-slate-500">{ACTION_LABEL[a.action] || a.action.replace(/_/g, " ")}</span>
                  {a.eventName && (
                    <>
                      {" on "}
                      <Link href={`/events/${a.eventId}`} className="font-medium text-indigo-600 hover:underline">{a.eventName}</Link>
                    </>
                  )}
                  {a.detail && <span className="text-slate-400"> — {a.detail}</span>}
                  <span className="ml-1.5 text-[10px] text-slate-400">{relTime(a.at)}</span>
                </div>
              ))}
          </div>
        </Drawer>
      )}

      {drawerError && (
        <Drawer title={`Error group · ${drawerError.category}`} onClose={() => setDrawerError(null)}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <MetaLine k="message" v={drawerError.message} />
            <MetaLine k="severity" v={drawerError.severity} />
            <MetaLine k="route" v={drawerError.route || "—"} mono />
            <MetaLine k="version" v={drawerError.ver} mono />
            <MetaLine k="environment" v={drawerError.env} />
            <MetaLine k="fingerprint" v={drawerError.fingerprint} mono />
            <MetaLine k="first seen" v={new Date(drawerError.first).toLocaleString()} />
            <MetaLine k="last seen" v={new Date(drawerError.last).toLocaleString()} />
            <MetaLine k="occurrences" v={String(drawerError.count)} />
            <MetaLine k="regressions" v={String(drawerError.regressions)} />
            <MetaLine k="status" v={drawerError.status} />
          </dl>
          {drawerError.stack && (
            <>
              <h4 className="mt-4 text-xs font-semibold text-slate-700">Sanitized stack trace</h4>
              <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-slate-800 p-2 font-mono text-[10px] leading-snug text-slate-200">{drawerError.stack}</pre>
            </>
          )}
        </Drawer>
      )}
    </div>
  );
}

function IncidentRow({ inc, mutate }: { inc: Mon; mutate?: () => void }) {
  const [busy, setBusy] = useState(false);
  async function ack() {
    setBusy(true);
    await fetch("/api/admin/incidents/ack", {
      method: inc.ackedAt ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: inc.key }),
    });
    mutate?.();
    setBusy(false);
  }
  return (
    <div className="flex items-center gap-2 px-3 py-1.5">
      <SeverityChip severity={inc.severity} />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium text-slate-800">{inc.title}</div>
        <div className="truncate text-[11px] text-slate-400">{inc.detail}</div>
      </div>
      {inc.ackedAt && (
        <span className="shrink-0 rounded bg-blue-50 px-1.5 py-px text-[10px] font-medium text-blue-600" title={inc.ackedBy ? `acknowledged by ${inc.ackedBy}` : "acknowledged"}>
          acked {relTime(inc.ackedAt)}
        </span>
      )}
      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-500">{inc.service}</span>
      <span className="shrink-0 text-[10px] text-slate-400" title={inc.firstSeen ? `first detected ${new Date(inc.firstSeen).toLocaleString()} · last observed ${inc.lastSeen ? new Date(inc.lastSeen).toLocaleString() : "—"}` : "detection window"}>
        {inc.firstSeen ? `${relTime(inc.firstSeen)} → now` : inc.since ? `since ${relTime(inc.since)}` : ""}
      </span>
      {inc.key && (
        <button
          onClick={ack}
          disabled={busy}
          title="Acknowledge = a human is investigating. This never marks the measured condition resolved — incidents resolve when the measurement clears."
          className={`shrink-0 rounded border px-1.5 py-px text-[10px] font-medium disabled:opacity-40 ${
            inc.ackedAt ? "border-slate-200 text-slate-400 hover:bg-slate-50" : "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
          }`}
        >
          {inc.ackedAt ? "unack" : "acknowledge"}
        </button>
      )}
    </div>
  );
}
function MetaLine({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-slate-400">{k}</span>
      <span className={`truncate text-slate-700 ${mono ? "font-mono text-[10px]" : ""}`} title={v}>{v}</span>
    </div>
  );
}
function ActButton({ label, cls, onClick }: { label: string; cls: string; onClick: () => void }) {
  return <button onClick={onClick} className={`rounded px-2 py-0.5 text-[11px] font-medium text-white ${cls}`}>{label}</button>;
}
