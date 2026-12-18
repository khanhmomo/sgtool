"use client";

/**
 * Usage Analytics — product usage and event traffic. This is the ONLY home
 * for user-facing analytics: photographer page traffic, team-leader usage,
 * geographic distribution, platform adoption, GPX submission statistics.
 * Internal API request volume is a technical metric and lives in Performance;
 * technical upload reliability lives in Infrastructure. Never mixed.
 *
 * Color law: blue = photographer pages · purple/violet = team leader pages.
 */
import { useState } from "react";
import type { DashboardData } from "@/lib/admin-dashboard";
import { Panel, EmptyState, Drawer } from "../sysui";
import TrafficChart from "../TrafficChart";
import TrafficTable, { flag } from "../TrafficTable";

export default function UsageView({ data }: { data: DashboardData }) {
  const { traffic, gpx, adoption } = data;
  const [adoptOpen, setAdoptOpen] = useState(false);
  const maxCountry = Math.max(1, ...traffic.countries.map((c) => c.views));

  return (
    <div className="grid content-start items-start gap-2 pb-4 lg:grid-cols-2">
      {/* traffic over time + headline numbers */}
      <div className="lg:col-span-2">
        <TrafficChart traffic={traffic} />
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:col-span-2">
        {[
          { label: "Photographer views", value: traffic.photogTotal, tint: "text-blue-600", hint: "Total page loads of public photographer event pages" },
          { label: "Unique photographer visitors", value: traffic.photogUnique, tint: "text-blue-600", hint: "Distinct anonymous visitor identifiers — a privacy-preserving count of devices/browsers, NOT verified individual photographers" },
          { label: "Team-leader views", value: traffic.tlTotal, tint: "text-violet-600", hint: "Page loads of signed-in team leader workspace pages" },
          { label: "Unique TL users", value: traffic.tlUniqueUsers, tint: "text-violet-600", hint: "Distinct signed-in users — not interchangeable with pageviews" },
        ].map((s) => (
          <div key={s.label} title={s.hint} className="rounded-md border border-slate-200 bg-white px-3 py-2">
            <div className="text-[11px] font-medium text-slate-500">{s.label}</div>
            <div className={`text-xl font-bold tabular-nums ${s.tint}`}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* event traffic breakdown — the canonical table */}
      <div className="lg:col-span-2">
        <TrafficTable events={data.events} nowIso={data.generatedAt} />
      </div>

      {/* geographic distribution */}
      <Panel title="Geographic distribution" subtitle="photographer + TL pageviews by country">
        {traffic.countries.length === 0 ? (
          <EmptyState compact title="No geographic data yet" hint="Country is resolved at the hosting edge in production — local development shows nothing." />
        ) : (
          <div className="space-y-1.5">
            {traffic.countries.filter((c) => c.country).map((c) => (
              <div key={c.country} className="flex items-center gap-2 text-xs">
                <span className="w-5 text-center">{flag(c.country)}</span>
                <span className="w-28 truncate font-medium text-slate-700">{c.country}</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-emerald-400" style={{ width: `${(c.views / maxCountry) * 100}%` }} />
                </div>
                <span className="w-10 text-right tabular-nums text-slate-500">{c.views}</span>
              </div>
            ))}
            {traffic.countries.some((c) => !c.country) && (
              <p className="text-[11px] text-slate-400">
                {traffic.countries.find((c) => !c.country)?.views || 0} views with unknown location — excluded rather than mapped fictionally.
              </p>
            )}
          </div>
        )}
      </Panel>

      {/* feature adoption — on-demand drawer; primary view stays operational */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 lg:col-span-2">
        <span className="text-xs text-slate-500">
          GPX check-ins <strong className="tabular-nums text-slate-700">{gpx.totalLogs}</strong>
          <span className="text-slate-400"> ({gpx.eventsWithLogs} events)</span>
        </span>
        <span className="text-xs text-slate-500">
          registered TLs <strong className="tabular-nums text-slate-700">{adoption.totalTls}</strong>
        </span>
        <span className="text-xs text-slate-500">
          active in window <strong className="tabular-nums text-slate-700">{adoption.activeTls}</strong>
        </span>
        <button onClick={() => setAdoptOpen(true)} className="ml-auto text-[11px] font-medium text-indigo-600 hover:underline">
          feature adoption details →
        </button>
      </div>

      {adoptOpen && (
        <Drawer title="Feature usage & adoption" onClose={() => setAdoptOpen(false)}>
          <p className="mb-3 text-xs leading-snug text-slate-500">
            Historical adoption metrics — useful for product decisions, not operational monitoring.
          </p>
          <h4 className="mb-1.5 text-xs font-semibold text-slate-700">GPX check-in adoption</h4>
          <div className="mb-4 grid grid-cols-4 gap-1.5">
            {[
              { label: "check-ins total", value: gpx.totalLogs },
              { label: "in window", value: gpx.logsInRange },
              { label: "hand / LS", value: `${gpx.handCamera} / ${gpx.ls}` },
              { label: "events using it", value: gpx.eventsWithLogs },
            ].map((s) => (
              <div key={s.label} className="rounded bg-slate-50 px-2 py-1 text-center">
                <div className="tabular-nums text-sm font-bold text-slate-800">{s.value}</div>
                <div className="text-[10px] font-medium text-slate-400">{s.label}</div>
              </div>
            ))}
          </div>
          <h4 className="mb-1.5 text-xs font-semibold text-slate-700">Platform</h4>
          <div className="mb-4 grid grid-cols-3 gap-1.5 text-center">
            {[
              { label: "Registered TLs", value: adoption.totalTls },
              { label: "Active in window", value: adoption.activeTls },
              { label: "Unique anon. visitors", value: adoption.totalPhotographers },
            ].map((s) => (
              <div key={s.label} className="rounded-md bg-slate-50 px-2 py-1.5">
                <div className="text-lg font-bold tabular-nums text-slate-900">{s.value}</div>
                <div className="text-[10px] font-medium text-slate-400">{s.label}</div>
              </div>
            ))}
          </div>
          <h4 className="mb-1.5 text-xs font-semibold text-slate-700">Feature adoption by eligible events</h4>
          <div className="space-y-1.5">
            {adoption.featureUsage.map((f) => {
              const pct = f.eligible ? Math.round((f.used / f.eligible) * 100) : 0;
              return (
                <div key={f.label} className="flex items-center gap-2 text-xs">
                  <span className="w-40 truncate text-slate-600">{f.label}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-slate-400" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="w-20 text-right tabular-nums text-slate-400">{f.used}/{f.eligible} · {pct}%</span>
                </div>
              );
            })}
          </div>
          <h4 className="mb-1.5 mt-4 text-xs font-semibold text-slate-700">Event types (reference)</h4>
          <div className="flex flex-wrap gap-1">
            {adoption.byType.map((t) => (
              <span key={t.type} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                {t.type} · {t.count}
              </span>
            ))}
          </div>
        </Drawer>
      )}
    </div>
  );
}
