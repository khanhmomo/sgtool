"use client";

import React, { useEffect, useState, useMemo } from "react";
import Image from "next/image";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import SHOTS from "@/lib/tutorial-shots.json";

/* ── Screenshot manifest (dimensions recorded at capture time) ─────────── */

/** Numbered annotation marker overlaid on a screenshot — positions in % of image */
export interface Mark {
  n: number;
  x: number; // % from left
  y: number; // % from top
}

export function DocImage({
  shot,
  caption,
  marks = [],
  className,
  priority,
}: {
  shot: string;
  caption?: string;
  marks?: Mark[];
  className?: string;
  priority?: boolean;
}) {
  const meta = (SHOTS as Record<string, { w: number; h: number }>)[shot];
  if (!meta) return <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-400">missing screenshot: {shot}</div>;
  return (
    <figure className={cn("overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm", className)}>
      <div className="relative">
        <Image
          src={`/tutorial/${shot}.png`}
          width={meta.w}
          height={meta.h}
          alt={caption ?? shot}
          className="h-auto w-full"
          priority={priority}
        />
        {marks.map((m) => (
          <span
            key={m.n}
            className="absolute z-10 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white shadow-md ring-2 ring-white"
            style={{ left: `${m.x}%`, top: `${m.y}%` }}
          >
            {m.n}
          </span>
        ))}
      </div>
      {caption && (
        <figcaption className="border-t border-slate-100 px-3 py-2 text-xs leading-relaxed text-slate-500">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}

/* ── Numbered caption list matching overlay markers ─────────────────────── */

export function MarkList({ items }: { items: string[] }) {
  return (
    <ol className="mt-2.5 space-y-1.5">
      {items.map((t, i) => (
        <li key={i} className="flex items-baseline gap-2 text-[13px] leading-relaxed text-slate-600">
          <span className="flex h-4.5 w-4.5 h-[18px] w-[18px] shrink-0 translate-y-0.5 items-center justify-center rounded-full bg-blue-600 text-[10px] font-bold text-white">
            {i + 1}
          </span>
          <span dangerouslySetInnerHTML={{ __html: t }} />
        </li>
      ))}
    </ol>
  );
}

/* ── Section wrapper with anchor ────────────────────────────────────────── */

export function Section({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-32 border-t border-slate-200 pt-6 first:border-0 first:pt-0 lg:scroll-mt-20">
      <h2 className="text-lg font-bold tracking-tight text-slate-900">
        <a href={`#${id}`} className="hover:text-blue-700">{title}</a>
      </h2>
      {intro && <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-500">{intro}</p>}
      <div className="mt-4 space-y-5">{children}</div>
    </section>
  );
}

export function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-bold text-slate-800">{title}</h3>
      {children}
    </div>
  );
}

/* ── Scrollspy navigation + search ──────────────────────────────────────── */

export interface NavGroup {
  group: string;
  items: { id: string; label: string }[];
}

function useScrollSpy(ids: string[]) {
  const [active, setActive] = useState(ids[0] ?? "");
  useEffect(() => {
    const sections = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
    if (!sections.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id);
      },
      { rootMargin: "-15% 0px -75% 0px", threshold: 0 }
    );
    sections.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [ids]);
  return active;
}

export function DocsNav({ groups, searchIndex }: { groups: NavGroup[]; searchIndex: Record<string, string> }) {
  const ids = useMemo(() => groups.flatMap((g) => g.items.map((i) => i.id)), [groups]);
  const active = useScrollSpy(ids);
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();
  const matches = q
    ? ids.filter((id) => {
        const hay = `${id} ${searchIndex[id] ?? ""}`.toLowerCase();
        return q.split(/\s+/).every((term) => hay.includes(term));
      })
    : null;

  return (
    <>
      {/* Mobile: horizontal scrollable bar */}
      <div className="sticky top-[53px] z-10 -mx-3 mb-4 flex gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/95 px-3 py-2 backdrop-blur lg:hidden">
        {groups.flatMap((g) => g.items).map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className={cn(
              "shrink-0 rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors",
              active === s.id ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"
            )}
          >
            {s.label}
          </a>
        ))}
      </div>

      {/* Desktop: sticky sidebar */}
      <aside className="sticky top-6 hidden max-h-[calc(100vh-3rem)] w-60 shrink-0 overflow-y-auto lg:block">
        <div className="relative mb-3">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter sections…"
            aria-label="Filter tutorial sections"
            className="h-8 w-full rounded-md border border-slate-300 bg-white pl-7 pr-2 text-xs shadow-sm focus:border-blue-500 focus:outline-none"
          />
        </div>
        {matches && matches.length === 0 && (
          <p className="px-1 text-xs text-slate-400">No sections match.</p>
        )}
        <nav aria-label="Tutorial sections" className="space-y-3">
          {groups.map((g) => {
            const items = g.items.filter((i) => !matches || matches.includes(i.id));
            if (!items.length) return null;
            return (
              <div key={g.group}>
                <div className="mb-1 px-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {g.group}
                </div>
                <ul className="space-y-px">
                  {items.map((s) => (
                    <li key={s.id}>
                      <a
                        href={`#${s.id}`}
                        className={cn(
                          "block rounded-md border-l-2 px-2 py-1 text-[13px] transition-colors",
                          active === s.id
                            ? "border-blue-600 bg-blue-50 font-semibold text-blue-800"
                            : "border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        )}
                      >
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
      </aside>
    </>
  );
}
