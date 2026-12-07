"use client";

import { useEffect, useState } from "react";
import { BookOpen, CheckSquare, CreditCard, Download, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button, Card, CardHeader, Empty, Input } from "@/components/ui";
import { cn, uid } from "@/lib/utils";
import type { ChecklistGroup, TemplateDTO } from "@/types";
import { parseChecklist } from "@/lib/checklist";
import type { TabProps } from "./EventWorkspace";
import { useLiveState } from "./useLiveState";

export default function ChecklistTab({ event, patch }: TabProps) {
  const [groups, setGroups] = useLiveState<ChecklistGroup[]>(event.checklist);
  const [newItemText, setNewItemText] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newGroup, setNewGroup] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [cardName, setCardName] = useState("");
  const [templates, setTemplates] = useState<TemplateDTO[] | null>(null);

  useEffect(() => {
    if (!importOpen || templates !== null) return;
    fetch("/api/templates")
      .then((r) => (r.ok ? r.json() : { templates: [] }))
      .then((d) => setTemplates(d.templates || []))
      .catch(() => setTemplates([]));
  }, [importOpen, templates]);

  const checklistTemplates =
    templates?.filter((t) => t.category === "checklist") || [];
  const shownTemplates = checklistTemplates.length ? checklistTemplates : templates || [];

  async function save(next: ChecklistGroup[]) {
    setGroups(next);
    await patch({ checklist: next });
  }

  function editItem(gi: number, ii: number, text: string) {
    const t = text.trim();
    if (!t || t === groups[gi].items[ii].text) return;
    const next = groups.map((g, gi2) =>
      gi2 === gi
        ? { ...g, items: g.items.map((it, ii2) => (ii2 === ii ? { ...it, text: t } : it)) }
        : g
    );
    save(next);
  }

  function toggle(gi: number, ii: number) {
    const next = groups.map((g, gi2) =>
      gi2 === gi
        ? { ...g, items: g.items.map((it, ii2) => (ii2 === ii ? { ...it, done: !it.done } : it)) }
        : g
    );
    save(next);
  }

  function addItem(gi: number) {
    const text = (newItemText[groups[gi].id] || "").trim();
    if (!text) return;
    // Dedupe: React 19 StrictMode double-invokes event handlers in dev —
    // a second call must be a no-op or items get duplicated.
    if (groups[gi].items.some((it) => it.text === text)) {
      setNewItemText((s) => ({ ...s, [groups[gi].id]: "" }));
      return;
    }
    const next = groups.map((g, gi2) =>
      gi2 === gi ? { ...g, items: [...g.items, { id: uid(), text, done: false }] } : g
    );
    setNewItemText((s) => ({ ...s, [groups[gi].id]: "" }));
    save(next);
  }

  function addCardChecklist() {
    const title = cardName.trim().toUpperCase();
    if (!title || groups.some((g) => g.title === title)) return;
    const items = event.photographers.map((p) => ({
      id: uid(),
      text: `${(p.acronymAuto ? "" : p.acronym) || p.name}${p.name && p.name !== (p.acronymAuto ? "" : p.acronym) && (p.acronymAuto ? "" : p.acronym) ? ` — ${p.name}` : ""}`,
      done: false,
    }));
    setCardName("");
    setCardOpen(false);
    save([...groups, { id: uid(), title, items }]);
  }

  function addGroup() {
    const title = newGroup.trim();
    if (!title) return;
    setNewGroup("");
    save([...groups, { id: uid(), title: title.toUpperCase(), items: [] }]);
  }

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const done = groups.reduce((n, g) => n + g.items.filter((i) => i.done).length, 0);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-blue-600 transition-all"
              style={{ width: total ? `${(done / total) * 100}%` : "0%" }}
            />
          </div>
          <span className="text-xs font-medium text-slate-500">
            {done}/{total} done
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setCardOpen((v) => !v)} title="One checkbox per team member — mark when you have copied their card">
            <CreditCard size={13} /> Add card checklist
          </Button>
          <Button size="sm" variant="outline" onClick={() => setImportOpen((v) => !v)}>
            <BookOpen size={13} /> Import from Bookshelf
          </Button>
        </div>
      </div>

      {cardOpen && (
        <Card>
          <div className="flex items-center gap-2 p-3">
            <Input
              value={cardName}
              onChange={(e) => setCardName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addCardChecklist()}
              placeholder="Group name, e.g. First card"
              className="h-8 flex-1 text-xs"
              autoFocus
            />
            <Button size="sm" onClick={addCardChecklist}>Create</Button>
            <button onClick={() => setCardOpen(false)} className="rounded p-1.5 text-slate-400 hover:bg-slate-100">
              <X size={14} />
            </button>
          </div>
        </Card>
      )}

      {importOpen && (
        <Card>
          <div className="p-3">
            {templates === null ? (
              <p className="px-1 py-2 text-xs text-slate-400">Loading templates…</p>
            ) : shownTemplates.length === 0 ? (
              <Empty
                icon={<BookOpen size={22} />}
                title="No checklist templates yet"
                hint="Create a template with the 'Checklist' category in your Bookshelf."
              />
            ) : (
              <div className="grid gap-1.5">
                {shownTemplates.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => {
                      const parsed = parseChecklist(t.body);
                      if (parsed.length) save([...groups, ...parsed]);
                      setImportOpen(false);
                    }}
                    className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-left text-sm hover:border-blue-300 hover:bg-blue-50/50"
                  >
                    <Download size={13} className="shrink-0 text-slate-400" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-800">{t.title}</span>
                      <span className="block truncate text-xs text-slate-400">
                        {t.body.replace(/[#*\-[\]]/g, "").trim().slice(0, 80)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {groups.length === 0 && (
        <Empty
          icon={<CheckSquare size={26} />}
          title="No checklist yet"
          hint="Create groups like PRE-EVENT / RACE DAY / POST-EVENT, or add a checklist template from your Bookshelf in Tactics & Docs."
        />
      )}

      {groups.map((g, gi) => (
        <Card key={g.id}>
          <CardHeader
            title={g.title}
            icon={<CheckSquare size={15} className="text-blue-600" />}
            action={
              <button
                onClick={() => save(groups.filter((_, j) => j !== gi))}
                className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 size={14} />
              </button>
            }
          />
          <div className="divide-y divide-slate-100">
            {g.items.map((it, ii) => (
              <div key={it.id} className="group flex items-center gap-3 px-4 py-2.5">
                <button
                  onClick={() => toggle(gi, ii)}
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors",
                    it.done
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-300 bg-white hover:border-blue-400"
                  )}
                >
                  {it.done && <X size={0} className="hidden" />}
                  {it.done && (
                    <svg viewBox="0 0 12 12" className="h-3 w-3 fill-none stroke-current stroke-2">
                      <path d="M2 6.5 5 9.5 10 2.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </button>
                {editingId === it.id ? (
                  <input
                    defaultValue={it.text}
                    autoFocus
                    onBlur={(e) => {
                      editItem(gi, ii, e.target.value);
                      setEditingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      if (e.key === "Escape") {
                        (e.target as HTMLInputElement).value = it.text;
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                    className="flex-1 rounded border-none bg-blue-50/60 px-1 py-0.5 text-sm text-slate-800 outline-none ring-1 ring-blue-300"
                  />
                ) : (
                  <>
                    <span
                      className={cn(
                        "flex-1 text-sm",
                        it.done ? "text-slate-400 line-through" : "text-slate-800"
                      )}
                    >
                      {it.text}
                    </span>
                    <button
                      title="Edit item"
                      onClick={() => setEditingId(it.id)}
                      className="rounded p-1 text-slate-300 hover:text-blue-600"
                    >
                      <Pencil size={13} />
                    </button>
                  </>
                )}
                <button
                  onClick={() =>
                    save(
                      groups.map((g2, gi2) =>
                        gi2 === gi ? { ...g2, items: g2.items.filter((_, j) => j !== ii) } : g2
                      )
                    )
                  }
                  className="rounded p-1 text-slate-300 hover:text-red-600"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <div className="flex items-center gap-2 px-4 py-2.5">
              <Input
                value={newItemText[g.id] || ""}
                onChange={(e) => setNewItemText((s) => ({ ...s, [g.id]: e.target.value }))}
                onKeyDown={(e) => e.key === "Enter" && addItem(gi)}
                placeholder="Add item…"
                className="h-8 text-xs"
              />
              <Button size="sm" variant="ghost" onClick={() => addItem(gi)}>
                <Plus size={14} />
              </Button>
            </div>
          </div>
        </Card>
      ))}

      <Card>
        <div className="flex items-center gap-2 p-3">
          <Input
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addGroup()}
            placeholder="New checklist group (e.g. PRE-EVENT)"
            className="h-9 text-sm"
          />
          <Button size="sm" variant="outline" onClick={addGroup} disabled={!newGroup.trim()}>
            <Plus size={14} /> Add group
          </Button>
        </div>
      </Card>
    </div>
  );
}
