"use client";

import { useState } from "react";
import { Eye, EyeOff, FileText, ImageIcon } from "lucide-react";
import { AcronymChip } from "@/components/tutorial/visuals";

/* Side-by-side TL view / photographer view: publishing a tactic tab and
   toggling file visibility instantly updates the simulated photographer page. */

const INITIAL_TABS = [
  { id: "sat", label: "Nov 14", published: false, rows: [["Swim In", "TUT", "05:45"], ["Finish Line", "REF", "09:00"]] },
  { id: "sun", label: "Nov 15", published: false, rows: [["Bike Out", "SYN", "06:30"], ["Finish Line", "TUT", "10:15"]] },
];

const INITIAL_FILES = [
  { id: "f1", name: "Course_map_2026.pdf", kind: "pdf", visible: false },
  { id: "f2", name: "venue_parking.jpg", kind: "img", visible: false },
  { id: "f3", name: "media-access-plan.pdf", kind: "pdf", visible: false },
];

export default function PublishDemo() {
  const [tabs, setTabs] = useState(INITIAL_TABS);
  const [files, setFiles] = useState(INITIAL_FILES);

  const reset = () => {
    setTabs(INITIAL_TABS.map((t) => ({ ...t, published: false })));
    setFiles(INITIAL_FILES.map((f) => ({ ...f, visible: false })));
  };

  const toggleTab = (id: string) =>
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, published: !t.published } : t)));
  const toggleFile = (id: string) =>
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, visible: !f.visible } : f)));

  const publishedTabs = tabs.filter((t) => t.published);
  const visibleFiles = files.filter((f) => f.visible);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2"><span className="text-[11px] font-medium text-slate-400">Interactive illustration — local simulation, no real data.</span><button type="button" onClick={reset} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 underline underline-offset-2">Reset</button></div>
      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── TL view ── */}
        <div className="overflow-hidden rounded-lg border border-slate-300">
          <div className="border-b border-slate-200 bg-slate-900 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-white">
            Your view — Team Leader
          </div>
          <div className="space-y-3 bg-slate-50 p-3">
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Tactic — publish toggle per day tab
              </div>
              <div className="space-y-1.5">
                {tabs.map((t) => (
                  <div key={t.id} className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5">
                    <span className="w-14 text-xs font-bold text-slate-800">{t.label}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={t.published}
                      aria-label={`Publish ${t.label}`}
                      onClick={() => toggleTab(t.id)}
                      className={`relative h-5 w-9 rounded-full transition-colors ${t.published ? "bg-emerald-500" : "bg-slate-300"}`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${t.published ? "left-4.5 left-[18px]" : "left-0.5"}`}
                      />
                    </button>
                    <span className={`text-[10px] font-semibold ${t.published ? "text-emerald-600" : "text-slate-400"}`}>
                      {t.published ? "Published" : "Hidden"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Files — eye toggle controls visibility
              </div>
              <div className="space-y-1">
                {files.map((f) => (
                  <div key={f.id} className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5">
                    {f.kind === "pdf" ? <FileText size={13} className="text-red-500" /> : <ImageIcon size={13} className="text-blue-500" />}
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700">{f.name}</span>
                    <button
                      type="button"
                      onClick={() => toggleFile(f.id)}
                      aria-label={`Toggle visibility of ${f.name}`}
                      aria-pressed={f.visible}
                      className="rounded p-1 hover:bg-slate-100"
                    >
                      {f.visible ? <Eye size={14} className="text-slate-600" /> : <EyeOff size={14} className="text-amber-500" />}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ── Photographer view ── */}
        <div className="overflow-hidden rounded-lg border border-slate-300">
          <div className="border-b border-slate-200 bg-slate-700 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-white">
            What photographers see — live result
          </div>
          <div className="space-y-3 bg-slate-800 p-3">
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Tactic section
              </div>
              {publishedTabs.length === 0 ? (
                <div className="rounded-md border border-dashed border-slate-600 px-3 py-2.5 text-center text-[11px] text-slate-400">
                  Nothing published yet — photographers see no tactic at all
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex gap-1">
                    {publishedTabs.map((t, i) => (
                      <span
                        key={t.id}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${i === 0 ? "bg-white text-slate-900" : "bg-slate-600 text-slate-200"}`}
                      >
                        {t.label}
                      </span>
                    ))}
                  </div>
                  <div className="rounded-md bg-white">
                    <table className="w-full text-left text-[10px]">
                      <thead>
                        <tr className="border-b border-slate-100 text-[8px] uppercase text-slate-400">
                          <th className="px-2 py-1">Spot</th>
                          <th className="px-2 py-1">Photographer</th>
                          <th className="px-2 py-1">Arrival</th>
                        </tr>
                      </thead>
                      <tbody>
                        {publishedTabs[0].rows.map(([spot, ph, arr]) => (
                          <tr key={spot} className="border-b border-slate-50 text-slate-700 last:border-0">
                            <td className="px-2 py-1 font-semibold">{spot}</td>
                            <td className="px-2 py-1"><AcronymChip a={ph} /></td>
                            <td className="px-2 py-1">{arr}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Files section
              </div>
              {visibleFiles.length === 0 ? (
                <div className="rounded-md border border-dashed border-slate-600 px-3 py-2.5 text-center text-[11px] text-slate-400">
                  No visible files — the Files section is hidden entirely
                </div>
              ) : (
                <div className="space-y-1">
                  {visibleFiles.map((f) => (
                    <div key={f.id} className="flex items-center gap-2 rounded-md bg-white px-2.5 py-1.5">
                      {f.kind === "pdf" ? <FileText size={12} className="text-red-500" /> : <ImageIcon size={12} className="text-blue-500" />}
                      <span className="truncate text-[11px] font-medium text-slate-700">{f.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Flip the switches: the photographer page on the right updates exactly the way the real
        shared page does — <b>only published tactic tabs</b> and <b>only visible files</b> ever appear.
        Hidden files and unpublished days are not just visually hidden — they are never sent to the photographer page.
      </p>
    </div>
  );
}
