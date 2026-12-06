"use client";

import { useState } from "react";
import { Plus, Trash2, Save, ExternalLink, Star } from "lucide-react";
import { Button, Input, Textarea } from "@/components/ui";
import { bestofThumb } from "@/lib/bestof";
import { TYPE_GROUPS, groupPreferences } from "@/lib/preference-groups";

const GROUPS = TYPE_GROUPS.map((g) => g.label);

interface PrefLink { url: string; link: string; images: string[]; error?: string }
interface Pref { type: string; description: string; links: PrefLink[] }

export default function PreferenceClient({ initial }: { initial: Pref[] }) {
  // Row state keyed by event type — every type always has an editable row
  const [rows, setRows] = useState<Record<string, { description: string; links: string[] }>>(() => {
    const grouped = groupPreferences(initial);
    const out: Record<string, { description: string; links: string[] }> = {};
    for (const t of GROUPS) {
      out[t] = {
        description: grouped[t]?.description || "",
        links: (grouped[t]?.links || []).map((l) => l.url || ""),
      };
    }
    return out;
  });
  const [resolved, setResolved] = useState<Record<string, PrefLink[]>>(() => {
    const grouped = groupPreferences(initial);
    const out: Record<string, PrefLink[]> = {};
    for (const t of GROUPS) out[t] = (grouped[t]?.links || []) as PrefLink[];
    return out;
  });
  const [saving, setSaving] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Record<string, boolean>>({});

  const update = (type: string, patch: Partial<{ description: string; links: string[] }>) =>
    setRows((r) => ({ ...r, [type]: { ...r[type], ...patch } }));

  const save = async (type: string) => {
    setSaving(type);
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, description: rows[type].description, links: rows[type].links }),
      });
      const data = await res.json();
      if (res.ok) {
        setResolved((r) => ({ ...r, [type]: data.preference.links }));
        // Drop links that came back unresolvable so the input reflects reality
        update(type, { links: data.preference.links.map((l: PrefLink) => l.url) });
        setSavedAt((s) => ({ ...s, [type]: true }));
        setTimeout(() => setSavedAt((s) => ({ ...s, [type]: false })), 2500);
      } else {
        alert(data.error || "Save failed");
      }
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-5">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
          <Star size={22} className="text-amber-500" /> Preference
        </h1>
        <p className="text-sm text-slate-500">
          Curated best-of galleries per event type — shown publicly at{" "}
          <a href="/example" target="_blank" className="font-medium text-blue-600 hover:underline">
            /example <ExternalLink size={11} className="inline" />
          </a>{" "}
          so newcomers know what images are expected.
        </p>
      </div>

      <div className="space-y-4">
        {GROUPS.map((type) => {
          const row = rows[type];
          const res = resolved[type] || [];
          const photoCount = res.reduce((n, l) => n + l.images.length, 0);
          return (
            <section key={type} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700">{type}</h2>
                <span className="text-xs text-slate-400">
                  {photoCount > 0 ? `${photoCount} photos` : "no photos yet"}
                </span>
              </div>

              <label className="mb-1 block text-xs font-semibold text-slate-500">
                Description — what newcomers should know about shooting this type
              </label>
              <Textarea
                value={row.description}
                onChange={(e) => update(type, { description: e.target.value })}
                rows={3}
                placeholder={`What kind of images are expected at a ${type} event…`}
                className="mb-3"
              />

              <label className="mb-1 block text-xs font-semibold text-slate-500">Best-of links</label>
              <div className="space-y-2">
                {row.links.map((url, i) => {
                  const r = res.find((x) => x.url === url);
                  return (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        value={url}
                        onChange={(e) =>
                          update(type, { links: row.links.map((u, j) => (j === i ? e.target.value : u)) })
                        }
                        placeholder="https://www.sportograf.com/en/event/…"
                        className="flex-1"
                      />
                      {r && !r.error && (
                        <span className="shrink-0 text-xs text-emerald-600">{r.images.length} photos</span>
                      )}
                      {r?.error && <span className="shrink-0 text-xs text-red-500">unresolved</span>}
                      <button
                        type="button"
                        onClick={() => update(type, { links: row.links.filter((_, j) => j !== i) })}
                        className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => update(type, { links: [...row.links, ""] })}
                  className="flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700"
                >
                  <Plus size={13} /> Add link
                </button>
                <Button
                  variant="accent"
                  size="sm"
                  disabled={saving === type}
                  onClick={() => save(type)}
                >
                  <Save size={13} /> {saving === type ? "Saving…" : savedAt[type] ? "Saved ✓" : "Save"}
                </Button>
              </div>

              {photoCount > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {res.flatMap((l) => l.images).slice(0, 8).map((img, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={i}
                      src={bestofThumb(img)}
                      alt=""
                      className="h-14 w-auto rounded-md border border-slate-200 object-cover"
                    />
                  ))}
                  {photoCount > 8 && (
                    <span className="flex h-14 items-center rounded-md bg-slate-100 px-2 text-xs text-slate-500">
                      +{photoCount - 8} more
                    </span>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
