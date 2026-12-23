// Client-safe structural comparison for scoped tactic snapshots.
// The comparison is keyed by stable row/group ids and array semantics are
// explicit: row order and category order are ignored, while HYROX rotation
// order inside a switch group is meaningful and therefore compared in order.

import type { TacticScopeType } from "./tactic-meta";

export interface TacticDiffEntry {
  id: string;
  kind: "added" | "removed" | "changed" | "structure";
  section: string;
  label: string;
  field: string;
  before?: string;
  after?: string;
}

export interface TacticDiffSummary {
  added: number;
  removed: number;
  changed: number;
  structure: number;
  total: number;
  highlights: string[];
}

type AnyObj = Record<string, unknown>;

const asObj = (v: unknown): AnyObj => (v && typeof v === "object" && !Array.isArray(v) ? (v as AnyObj) : {});
const asArr = (v: unknown): AnyObj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && !Array.isArray(x)) as AnyObj[] : []);
const text = (v: unknown): string => String(v ?? "");
const display = (v: unknown): string => {
  const s = text(v).trim();
  return s.length > 180 ? `${s.slice(0, 177)}…` : s;
};
const listText = (v: unknown, ordered = false): string => {
  const arr = Array.isArray(v) ? v.map((x) => text(x).trim()).filter(Boolean) : [];
  if (!ordered) arr.sort((a, b) => a.localeCompare(b));
  return arr.join(", ");
};
const csvText = (v: unknown): string =>
  text(v).split(",").map((x) => x.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b)).join(", ");
const timesText = (v: unknown): string =>
  asArr(v).map((x) => `${text(x.start)}–${text(x.end)}${x.cover ? ` (${text(x.cover)})` : ""}`).join("; ");

function entry(
  kind: TacticDiffEntry["kind"],
  section: string,
  label: string,
  field: string,
  before = "",
  after = ""
): TacticDiffEntry {
  return {
    id: [kind, section, label, field].join(""),
    kind,
    section,
    label,
    field,
    before: display(before),
    after: display(after),
  };
}

function compareConfig(out: TacticDiffEntry[], before: AnyObj, after: AnyObj, fields: [string, string][]) {
  for (const [key, label] of fields) {
    const b = text(before[key]);
    const a = text(after[key]);
    if (b !== a) out.push(entry("changed", "Day", label, label, b, a));
  }
}

function rowsBySection(value: AnyObj): Map<string, { row: AnyObj; section: string }> {
  const out = new Map<string, { row: AnyObj; section: string }>();
  const main = text(value.mainName) || "Race";
  const put = (row: AnyObj, section: string, idx: number) => {
    const id = text(row.id) || `row-${idx}-${text(row.spot)}`;
    out.set(id, { row, section });
  };
  asArr(value.rows).forEach((r, i) => put(r, main, i));
  for (const cat of asArr(value.categories)) {
    const section = text(cat.name) || "Category";
    asArr(cat.rows).forEach((r, i) => put(r, section, i));
  }
  return out;
}

function compareRowFields(out: TacticDiffEntry[], section: string, label: string, b: AnyObj, a: AnyObj) {
  const fields: [string, string, (v: unknown) => string][] = [
    ["spot", "Spot", text],
    ["photographer", "Photographer", csvText],
    ["ls", "LS crew", csvText],
    ["lens", "Camera lens", text],
    ["arrival", "Arrival", text],
    ["finish", "Finish", text],
    ["note", "Note", text],
    ["mapLink", "Map link", text],
    ["color", "Row color", text],
  ];
  for (const [key, labelText, fmt] of fields) {
    const bv = fmt(b[key]);
    const av = fmt(a[key]);
    if (bv !== av) out.push(entry("changed", section, label, labelText, bv, av));
  }
}

function compareRows(out: TacticDiffEntry[], before: AnyObj, after: AnyObj) {
  const bRows = rowsBySection(before);
  const aRows = rowsBySection(after);
  for (const [id, b] of bRows) {
    const a = aRows.get(id);
    const label = text(b.row.spot) || id;
    if (!a) {
      out.push(entry("removed", b.section, label, "Assignment", rowAssignment(b.row), ""));
      continue;
    }
    if (a.section !== b.section) {
      out.push(entry("structure", a.section, label, "Section", b.section, a.section));
    }
    compareRowFields(out, a.section, text(a.row.spot) || label, b.row, a.row);
  }
  for (const [id, a] of aRows) {
    if (!bRows.has(id)) {
      out.push(entry("added", a.section, text(a.row.spot) || id, "Assignment", "", rowAssignment(a.row)));
    }
  }
}

function rowAssignment(row: AnyObj): string {
  const bits = [text(row.photographer), text(row.ls) && `LS ${text(row.ls)}`, text(row.arrival) && `arrival ${text(row.arrival)}`].filter(Boolean);
  return bits.join(" · ");
}

function compareCategories(out: TacticDiffEntry[], before: AnyObj, after: AnyObj) {
  const bCats = new Map(asArr(before.categories).map((c) => [text(c.id), c]));
  const aCats = new Map(asArr(after.categories).map((c) => [text(c.id), c]));
  for (const [id, b] of bCats) {
    const a = aCats.get(id);
    if (!a) out.push(entry("structure", "Categories", text(b.name) || id, "Category removed", "present", "absent"));
    else if (text(a.name) !== text(b.name)) out.push(entry("structure", "Categories", text(a.name) || id, "Category renamed", text(b.name), text(a.name)));
  }
  for (const [id, a] of aCats) {
    if (!bCats.has(id)) out.push(entry("structure", "Categories", text(a.name) || id, "Category added", "", text(a.name)));
  }
}

function compareOutdoorLike(out: TacticDiffEntry[], before: unknown, after: unknown, includeDayFields: boolean) {
  const b = asObj(before);
  const a = asObj(after);
  if (includeDayFields) {
    compareConfig(out, b, a, [
      ["label", "Tactic name"],
      ["date", "Start date"],
      ["endDate", "End date"],
      ["callTime", "Call time"],
      ["note", "Day note"],
      ["mainName", "Main table name"],
      ["published", "Publication flag"],
    ]);
  } else {
    compareConfig(out, b, a, [["published", "Publication flag"]]);
  }
  compareCategories(out, b, a);
  compareRows(out, b, a);
}

function stationMap(shift: unknown): Map<string, AnyObj> {
  return new Map(asArr(shift).map((s) => [text(s.station), s]));
}

function compareNameArray(
  out: TacticDiffEntry[],
  section: string,
  label: string,
  field: string,
  before: unknown,
  after: unknown,
  ordered = false
) {
  const b = listText(before, ordered);
  const a = listText(after, ordered);
  if (b !== a) out.push(entry("changed", section, label, field, b, a));
}

function compareHyrox(out: TacticDiffEntry[], before: unknown, after: unknown) {
  const b = asObj(before);
  const a = asObj(after);
  compareConfig(out, b, a, [
    ["date", "Date"],
    ["callTime", "Call time"],
    ["note", "Day note"],
    ["published", "Publication flag"],
  ]);
  compareNameArray(out, "Day", "Jumper pool", "Jumpers", b.jumpers, a.jumpers);
  const bt = asObj(b.tactic);
  const at = asObj(a.tactic);
  const bShifts = Array.isArray(bt.shifts) ? bt.shifts : [];
  const aShifts = Array.isArray(at.shifts) ? at.shifts : [];
  if (bShifts.length !== aShifts.length) {
    out.push(entry("structure", "Shifts", "Shift count", "Structure", String(bShifts.length), String(aShifts.length)));
  }
  const shiftCount = Math.min(bShifts.length, aShifts.length);
  for (let si = 0; si < shiftCount; si++) {
    const section = `Shift ${si + 1}`;
    const bm = stationMap(bShifts[si]);
    const am = stationMap(aShifts[si]);
    for (const [station, bs] of bm) {
      const as = am.get(station);
      if (!as) {
        out.push(entry("structure", section, station, "Station removed", "present", "absent"));
        continue;
      }
      compareNameArray(out, section, station, "Photographers", bs.photographers, as.photographers);
      compareNameArray(out, section, station, "LS crew", bs.ls, as.ls);
      compareNameArray(out, section, station, "Jumper cover", bs.cover, as.cover);
      const bNote = text(bs.note);
      const aNote = text(as.note);
      if (bNote !== aNote) out.push(entry("changed", section, station, "Station note", bNote, aNote));
      const bBreaks = timesText(bs.breaks);
      const aBreaks = timesText(as.breaks);
      if (bBreaks !== aBreaks) out.push(entry("changed", section, station, "Break windows", bBreaks, aBreaks));
    }
    for (const [station] of am) {
      if (!bm.has(station)) out.push(entry("structure", section, station, "Station added", "", "present"));
    }
  }

  const bGroups = new Map(asArr(bt.switchGroups).map((g) => [text(g.id), g]));
  const aGroups = new Map(asArr(at.switchGroups).map((g) => [text(g.id), g]));
  for (const [id, bg] of bGroups) {
    const ag = aGroups.get(id);
    const label = text(bg.name) || "Switch group";
    if (!ag) {
      out.push(entry("removed", "Switch schedule", label, "Group", listText(bg.photographers, true), ""));
      continue;
    }
    if (text(bg.name) !== text(ag.name)) out.push(entry("changed", "Switch schedule", label, "Group name", text(bg.name), text(ag.name)));
    compareNameArray(out, "Switch schedule", label, "Rotation order", bg.photographers, ag.photographers, true);
    const batchText = (group: AnyObj): string[] => (Array.isArray(group.batchMembers) ? group.batchMembers : []).map((members, index) =>
      Array.isArray(members) && members.length ? `${index + 1}: ${members.map((member) => text(member)).filter(Boolean).join(" + ")}` : ""
    ).filter(Boolean);
    compareNameArray(out, "Switch schedule", label, "Simultaneous batches", batchText(bg), batchText(ag), true);
    compareNameArray(out, "Switch schedule", label, "Stations", bg.stations, ag.stations, true);
    if (text(bg.terminalStation) !== text(ag.terminalStation)) out.push(entry("changed", "Switch schedule", label, "Open terminal station", text(bg.terminalStation), text(ag.terminalStation)));
    if (text(bg.startJumper) !== text(ag.startJumper)) out.push(entry("changed", "Switch schedule", label, "Starting jumper", text(bg.startJumper), text(ag.startJumper)));
    if (text(bg.releaseJumper) !== text(ag.releaseJumper)) out.push(entry("changed", "Switch schedule", label, "Released jumper", text(bg.releaseJumper), text(ag.releaseJumper)));
  }
  for (const [id, ag] of aGroups) {
    if (!bGroups.has(id)) out.push(entry("added", "Switch schedule", text(ag.name) || "Switch group", "Group", "", listText(ag.photographers, true)));
  }

  const bBreaks = Array.isArray(bt.breaks) ? bt.breaks : [];
  const aBreaks = Array.isArray(at.breaks) ? at.breaks : [];
  const breakShifts = Math.max(bBreaks.length, aBreaks.length);
  for (let si = 0; si < breakShifts; si++) {
    const section = `Shift ${si + 1} break schedule`;
    const bRows = asObj(asObj(bBreaks[si]).rows);
    const aRows = asObj(asObj(aBreaks[si]).rows);
    const stations = new Set([...Object.keys(bRows), ...Object.keys(aRows)]);
    for (const station of stations) {
      const bv = timesText(bRows[station]);
      const av = timesText(aRows[station]);
      if (bv !== av) out.push(entry("changed", section, station, "Break schedule", bv, av));
    }
  }
  for (const key of ["switchNote", "breakNote"] as const) {
    const bv = text(bt[key]);
    const av = text(at[key]);
    if (bv !== av) out.push(entry("changed", "Instructions", key === "switchNote" ? "Switch note" : "Break note", "Note", bv, av));
  }
}

/** Compare a scoped before-snapshot with another state (usually current).
    Ordering is deliberate: `before` is the historical checkpoint and `after`
    is the current state. The result must never be interpreted as the mutation
    diff that originally created the checkpoint. */
export function diffTacticScope(scopeType: TacticScopeType, before: unknown, after: unknown): TacticDiffEntry[] {
  const out: TacticDiffEntry[] = [];
  if (before == null && after == null) return out;
  if (before == null) {
    out.push(entry("structure", "Scope", "Tactic scope", "Existence", "absent", "present"));
    // Still list currently visible assignments as added relative to the empty before-state.
  } else if (after == null) {
    out.push(entry("structure", "Scope", "Tactic scope", "Existence", "present", "absent"));
  }
  if (scopeType === "hyrox-day") compareHyrox(out, before || {}, after || {});
  else compareOutdoorLike(out, before || {}, after || {}, scopeType === "tactic-day");
  // Reordering alone must not create duplicate pseudo-changes. Stable ids can
  // collide in malformed legacy data; keep the first deterministic entry.
  const seen = new Set<string>();
  return out.filter((x) => {
    const key = `${x.kind}|${x.section}|${x.label}|${x.field}|${x.before}|${x.after}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function summarizeTacticDiff(entries: TacticDiffEntry[]): TacticDiffSummary {
  const summary: TacticDiffSummary = { added: 0, removed: 0, changed: 0, structure: 0, total: entries.length, highlights: [] };
  for (const e of entries) {
    summary[e.kind] += 1;
    if (summary.highlights.length < 5) {
      const what = e.kind === "changed" ? `${e.label}: ${e.field}` : `${e.label} ${e.field.toLowerCase()}`;
      summary.highlights.push(`${e.section} — ${what}`);
    }
  }
  return summary;
}
