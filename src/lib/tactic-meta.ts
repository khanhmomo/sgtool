// Shared tactic-scope identity and concurrency metadata helpers.
// This module is client-safe: no Node-only APIs or database imports.

export type TacticScopeType = "legacy" | "tactic-day" | "hyrox-day";
export type TacticRevisionReason =
  | "edit"
  | "structure"
  | "bulk"
  | "destructive"
  | "publish"
  | "unpublish"
  | "restore"
  | "generate";

export interface TacticScopeMeta {
  /** Stable scope identity. Synthesized deterministically for legacy rows. */
  _sid?: string;
  /** Persistence key when the scope was loaded; labels can later be renamed. */
  _key?: string;
  /** Monotonic per-scope write version; absent/0 means legacy unversioned. */
  _v?: number;
  /** Workspace client id of the writer, used only to recognize own echoes. */
  _w?: string;
  /** Idempotent mutation id of the last protected write. */
  _m?: string;
}

const META_KEYS = new Set(["_sid", "_key", "_v", "_w", "_m"]);

/** Outdoor tactic tabs historically keyed by label (named tabs) or date. */
export function tacticDayKey(d: { date?: string; label?: string }): string {
  return d.label ? `|${d.label}` : `${d.date || ""}|`;
}

export function hyroxDayKey(d: { date?: string }): string {
  return String(d.date || "");
}

/** Key-order-stable JSON fingerprint. Undefined object entries are dropped,
    matching the Mongo JSON round-trip. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

function fnv1a32(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Deterministic compatibility id for pre-SG-02 tactic days. It is not a
    security primitive; collision resistance only needs to distinguish the
    small set of day scopes inside one event. Two independent 32-bit FNV
    lanes give a 64-bit-looking stable identifier without a dependency. */
export function legacyTacticScopeId(eventId: string, type: Exclude<TacticScopeType, "legacy">, key: string): string {
  const input = `${eventId}\u0000${type}\u0000${key}`;
  const prefix = type === "hyrox-day" ? "hx" : "td";
  return `${prefix}_${fnv1a32(input, 0x811c9dc5)}${fnv1a32(input, 0x01000193)}`;
}

export function scopeKeyFor(type: TacticScopeType, day?: { date?: string; label?: string }): string {
  if (type === "legacy") return "legacy";
  return type === "hyrox-day" ? hyroxDayKey(day || {}) : tacticDayKey(day || {});
}

/** Add non-enumerable-in-spirit metadata fields used by the editor. Mongo
    stores them as ordinary fields, but public serialization strips them. */
export function withTacticScopeMeta<T extends object>(
  eventId: string,
  type: Exclude<TacticScopeType, "legacy">,
  key: string,
  value: T
): T & Required<Pick<TacticScopeMeta, "_sid" | "_key" | "_v" | "_w" | "_m">> {
  const v = value as T & TacticScopeMeta;
  return {
    ...v,
    _sid: v._sid || legacyTacticScopeId(eventId, type, key),
    _key: v._key || key,
    _v: Number.isFinite(v._v) ? Number(v._v) : 0,
    _w: typeof v._w === "string" ? v._w : "",
    _m: typeof v._m === "string" ? v._m : "",
  };
}

/** Remove only top-level SG-02 metadata; user content nested inside rows,
    stations or categories is left untouched. */
export function stripTacticScopeMeta<T>(value: T): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!META_KEYS.has(k)) out[k] = v;
  }
  return out as T;
}

export function canonScopeContent(value: unknown): string {
  return canon(stripTacticScopeMeta(value));
}

/** Merge collaborative per-day state while carrying version lineage.
    Own writes (recognized by writer id) advance the base version even when
    the user kept typing during the save. Remote writes are adopted only for
    clean scopes; dirty scopes retain both their content and old base version,
    which makes the next server write produce a real conflict instead of a
    silent overwrite. */
export function mergeVersionedScopes<T extends TacticScopeMeta>(
  local: T[],
  incoming: T[],
  priorBase: Map<string, { fp: string; version: number }>,
  clientId: string
): { days: T[]; base: Map<string, { fp: string; version: number }>; changed: boolean } {
  const base = new Map(priorBase);
  const localById = new Map(local.map((d) => [String(d._sid || ""), d]));
  const seen = new Set<string>();
  const out: T[] = [];
  let changed = false;

  for (const inc of incoming) {
    const sid = String(inc._sid || "");
    if (!sid) continue;
    seen.add(sid);
    const incV = Number(inc._v || 0);
    const incFp = canonScopeContent(inc);
    const curBase = base.get(sid);
    const loc = localById.get(sid);

    if (!loc) {
      base.set(sid, { fp: incFp, version: incV });
      out.push(inc);
      changed = true;
      continue;
    }

    const locFp = canonScopeContent(loc);
    if (!curBase) {
      base.set(sid, { fp: incFp, version: incV });
      if (locFp === incFp && (Number(loc._v || 0) !== incV || loc._w !== inc._w || loc._m !== inc._m)) {
        out.push({ ...loc, _v: inc._v, _w: inc._w, _m: inc._m });
        changed = true;
      } else {
        out.push(loc);
      }
      continue;
    }

    if (locFp === incFp) {
      // Independent identical edits merge cleanly regardless of who saved first;
      // adopting the newer metadata avoids a meaningless same-content conflict.
      base.set(sid, { fp: incFp, version: Math.max(curBase.version, incV) });
      if (canon(inc) !== canon(loc)) {
        out.push(inc);
        changed = true;
      } else {
        out.push(loc);
      }
      continue;
    }

    const ownEcho = !!inc._w && inc._w === clientId && incV > curBase.version;
    if (ownEcho) {
      // Saves from one workspace are serialized, so an own echo is always an
      // ancestor of the current local state even if typing continued in-flight.
      base.set(sid, { fp: incFp, version: incV });
      if (locFp === incFp || locFp === curBase.fp) {
        out.push(inc);
        changed = true;
      } else {
        const advanced = { ...loc, _v: inc._v, _w: inc._w, _m: inc._m };
        if (canon(advanced) !== canon(loc)) changed = true;
        out.push(advanced);
      }
      continue;
    }

    if (locFp === curBase.fp) {
      // Clean scope — remote changes are safe to adopt.
      base.set(sid, { fp: incFp, version: incV });
      if (canon(inc) !== canon(loc)) changed = true;
      out.push(inc);
    } else {
      // Dirty scope — preserve local content and lineage. The stale version is
      // intentional: the server must reject rather than overwrite the remote edit.
      out.push(loc);
    }
  }

  // Locally generated scaffolding or newly added tabs may not exist server-side yet.
  for (const loc of local) {
    const sid = String(loc._sid || "");
    if (sid && !seen.has(sid)) out.push(loc);
  }

  if (!changed) {
    if (out.length !== local.length) changed = true;
    else changed = out.some((d, i) => d !== local[i]);
  }
  return { days: changed ? out : local, base, changed };
}

function rowIds(value: unknown): Set<string> {
  const out = new Set<string>();
  const v = value as {
    rows?: { id?: string }[];
    categories?: { rows?: { id?: string }[] }[];
  } | null;
  for (const r of v?.rows || []) if (r?.id) out.add(r.id);
  for (const c of v?.categories || []) for (const r of c.rows || []) if (r?.id) out.add(r.id);
  return out;
}

function rowCount(value: unknown): number {
  const v = value as {
    rows?: unknown[];
    categories?: { rows?: unknown[] }[];
    tactic?: {
      shifts?: { breaks?: unknown[] }[][];
      switchGroups?: unknown[];
      breaks?: { rows?: Record<string, unknown[]> }[];
    };
  } | null;
  let n = (v?.rows || []).length;
  for (const c of v?.categories || []) n += (c.rows || []).length;
  if (v?.tactic) {
    n += (v.tactic.switchGroups || []).length;
    for (const shift of v.tactic.shifts || []) {
      for (const station of shift || []) n += (station.breaks || []).length;
    }
    for (const table of v.tactic.breaks || []) {
      for (const rows of Object.values(table.rows || {})) n += rows.length;
    }
  }
  return n;
}

function structuralCount(value: unknown): number {
  const v = value as {
    categories?: unknown[];
    tactic?: { shifts?: unknown[]; switchGroups?: unknown[] };
  } | null;
  return (v?.categories?.length || 0) + (v?.tactic?.shifts?.length || 0) + (v?.tactic?.switchGroups?.length || 0);
}

/** Conservative checkpoint classification. It deliberately favors an edit
    checkpoint over inventing precision the data model cannot prove; future
    bulk/restore/generation operations can pass an explicit reason instead. */
export function inferTacticRevisionReason(before: unknown, after: unknown): TacticRevisionReason {
  if (before == null && after != null) return "structure";
  if (before != null && after == null) return "destructive";
  const b = before as { published?: boolean } | null;
  const a = after as { published?: boolean } | null;
  if ((!!b?.published) !== (!!a?.published)) return a?.published ? "publish" : "unpublish";

  const bc = rowCount(before);
  const ac = rowCount(after);
  const bs = structuralCount(before);
  const as = structuralCount(after);
  if (ac < bc || as < bs) return "destructive";
  if (as > bs) return "structure";
  if (ac - bc >= 5) return "bulk";

  // Large replace/clone operations often keep the same row count but mint new ids.
  const bIds = rowIds(before);
  const aIds = rowIds(after);
  if (aIds.size >= 5) {
    let kept = 0;
    for (const id of aIds) if (bIds.has(id)) kept++;
    if (kept / aIds.size < 0.5) return "bulk";
  }
  return "edit";
}
