"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Search, Download, ChevronDown } from "lucide-react";
import type { DashEvent } from "@/lib/admin-dashboard";

/** ISO alpha-2 → flag emoji (regional indicators). Unknown/empty → globe. */
export function flag(cc: string): string {
  if (!/^[A-Z]{2}$/i.test(cc)) return "\ud83c\udf10";
  const code = cc.toUpperCase();
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

type SortKey = "name" | "photog" | "tl" | "total" | "last" | "status";
const PAGE = 10;

function Sparkline({ data }: { data: number[] }) {
  const max = Math.max(1, ...data);
  const w = 60, h = 16;
  const bw = w / Math.max(1, data.length);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-4 w-[60px]" aria-hidden>
      {data.map((v, i) => {
        const bh = (v / max) * (h - 2);
        return <rect key={i} x={i * bw + 0.5} y={h - bh} width={Math.max(1, bw - 1)} height={Math.max(bh, v ? 1 : 0)} className="fill-slate-300" rx={0.5} />;
      })}
    </svg>
  );
}

function relTime(iso: string | null, ref: number): string {
  if (!iso) return "never";
  const diff = ref - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function Th({ k, label, className, sort, onSort }: { k: SortKey; label: string; className?: string; sort: { key: SortKey; dir: 1 | -1 }; onSort: (k: SortKey) => void }) {
  return (
    <th className={`px-2 py-1.5 ${className || ""}`}>
      <button onClick={() => onSort(k)} className="flex items-center gap-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 hover:text-slate-800">
        {label}
        <ChevronDown size={9} className={`transition-transform ${sort.key === k ? "text-blue-600" : "text-slate-300"} ${sort.key === k && sort.dir === 1 ? "rotate-180" : ""}`} />
      </button>
    </th>
  );
}

/** Event-level traffic breakdown — sortable, searchable, paginated, CSV-exportable.
    Desktop renders a real table; mobile switches to cards (no sideways scroll). */
export default function TrafficTable({ events, nowIso }: { events: DashEvent[]; nowIso?: string }) {
  const refMs = nowIso ? new Date(nowIso).getTime() : 0;
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "total", dir: -1 });
  const [page, setPage] = useState(0);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = needle
      ? events.filter((e) => `${e.name} ${e.type} ${e.country} ${e.ownerAcronym}`.toLowerCase().includes(needle))
      : events;
    const cmp = (a: DashEvent, b: DashEvent): number => {
      switch (sort.key) {
        case "name": return a.name.localeCompare(b.name);
        case "photog": return a.photogViews - b.photogViews;
        case "tl": return a.tlViews - b.tlViews;
        case "total": return (a.photogViews + a.tlViews) - (b.photogViews + b.tlViews);
        case "last": return (a.lastAccess || "").localeCompare(b.lastAccess || "");
        case "status": return a.status.localeCompare(b.status);
      }
    };
    return [...filtered].sort((a, b) => cmp(a, b) * sort.dir);
  }, [events, q, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const slice = rows.slice(cur * PAGE, (cur + 1) * PAGE);

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === "name" ? 1 : -1 }));
  }

  function exportCsv() {
    const head = "Event,Type,Country,Status,Team leader,Photographer views,Photographer unique,TL views,TL unique users,Total views,Last access";
    const lines = rows.map((e) =>
      [e.name, e.type, e.country, e.status, e.ownerAcronym, e.photogViews, e.photogUnique, e.tlViews, e.tlUniqueUsers, e.photogViews + e.tlViews, e.lastAccess || ""]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
    );
    const blob = new Blob([head + "\n" + lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "event-traffic.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }


  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
        <span className="text-[13px] font-bold text-slate-800">Event traffic breakdown</span>
        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative">
            <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(0); }}
              placeholder="Search events…"
              className="h-7 w-36 rounded-md border border-slate-200 pl-6 pr-2 text-xs outline-none focus:border-blue-400 md:w-48"
            />
          </div>
          <button onClick={exportCsv} className="flex h-7 items-center gap-1 rounded-md border border-slate-200 px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
            <Download size={11} /> CSV
          </button>
        </div>
      </div>

      {/* desktop table */}
      <div className="hidden md:block">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/60">
              <Th k="name" label="Event" sort={sort} onSort={toggleSort} />
              <Th k="status" label="Status" sort={sort} onSort={toggleSort} />
              <Th k="photog" label="Photog" className="text-right" sort={sort} onSort={toggleSort} />
              <th className="px-2 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">uniq</th>
              <Th k="tl" label="TL" sort={sort} onSort={toggleSort} />
              <th className="px-2 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">uniq</th>
              <Th k="total" label="Total" sort={sort} onSort={toggleSort} />
              <th className="px-2 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Trend</th>
              <Th k="last" label="Last access" sort={sort} onSort={toggleSort} />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50">
            {slice.map((e) => (
              <tr key={e.id} className="hover:bg-slate-50/60">
                <td className="max-w-52 px-2 py-1.5">
                  <Link href={`/events/${e.id}`} className="block truncate text-[12px] font-semibold text-slate-800 hover:text-blue-700">{e.name}</Link>
                  <span className="text-[9px] text-slate-400">{e.type} · {e.country || "—"} · {e.ownerAcronym}</span>
                </td>
                <td className="px-2 py-1.5 text-[10px] font-semibold text-slate-500">{e.status}</td>
                <td className="px-2 py-1.5 text-right text-[12px] font-bold text-blue-600">{e.photogViews}</td>
                <td className="px-2 py-1.5 text-[10px] text-slate-400">{e.photogUnique || "—"}</td>
                <td className="px-2 py-1.5 text-right text-[12px] font-bold text-violet-600">{e.tlViews}</td>
                <td className="px-2 py-1.5 text-[10px] text-slate-400">{e.tlUniqueUsers || "—"}</td>
                <td className="px-2 py-1.5 text-[12px] font-bold text-slate-700">{e.photogViews + e.tlViews}</td>
                <td className="px-2 py-1.5"><Sparkline data={e.spark} /></td>
                <td className="whitespace-nowrap px-2 py-1.5 text-[10px] text-slate-500">{relTime(e.lastAccess, refMs)}</td>
              </tr>
            ))}
            {slice.length === 0 && (
              <tr><td colSpan={9} className="px-3 py-5 text-center text-xs text-slate-400">No events match.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* mobile cards — no sideways scrolling tables, ever */}
      <div className="divide-y divide-slate-100 md:hidden">
        {slice.map((e) => (
          <Link key={e.id} href={`/events/${e.id}`} className="block px-3 py-2 hover:bg-slate-50">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] font-bold text-slate-800">{e.name}</span>
              <span className="shrink-0 text-[9px] font-semibold uppercase text-slate-400">{e.status}</span>
            </div>
            <div className="mt-1 flex items-center gap-3 text-[11px]">
              <span><span className="font-bold text-blue-600">{e.photogViews}</span> <span className="text-slate-400">photog</span></span>
              <span><span className="font-bold text-violet-600">{e.tlViews}</span> <span className="text-slate-400">TL</span></span>
              <span className="ml-auto text-[10px] text-slate-400">{relTime(e.lastAccess, refMs)}</span>
            </div>
          </Link>
        ))}
        {slice.length === 0 && <p className="px-3 py-5 text-center text-xs text-slate-400">No events match.</p>}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-between border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-500">
          <span>{rows.length} events</span>
          <div className="flex items-center gap-1">
            <button disabled={cur === 0} onClick={() => setPage(cur - 1)} className="rounded border border-slate-200 px-1.5 py-0.5 font-semibold disabled:opacity-40">←</button>
            <span>{cur + 1} / {pages}</span>
            <button disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)} className="rounded border border-slate-200 px-1.5 py-0.5 font-semibold disabled:opacity-40">→</button>
          </div>
        </div>
      )}
    </div>
  );
}

