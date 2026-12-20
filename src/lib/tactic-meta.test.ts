import { describe, expect, it } from "vitest";
import {
  canonScopeContent,
  inferTacticRevisionReason,
  legacyTacticScopeId,
  mergeVersionedScopes,
  stripTacticScopeMeta,
  tacticDayKey,
} from "./tactic-meta";
import { decodeTacticSnapshot, encodeTacticSnapshot } from "./tactic-revisions";

describe("tactic scope metadata", () => {
  it("creates stable deterministic compatibility ids per event/type/key", () => {
    const a = legacyTacticScopeId("event1", "tactic-day", "2026-06-20|");
    expect(a).toBe(legacyTacticScopeId("event1", "tactic-day", "2026-06-20|"));
    expect(a).not.toBe(legacyTacticScopeId("event1", "hyrox-day", "2026-06-20|"));
    expect(a).not.toBe(legacyTacticScopeId("event2", "tactic-day", "2026-06-20|"));
    expect(a).toMatch(/^td_[a-f0-9]{16}$/);
  });

  it("canonical scope content ignores private concurrency metadata", () => {
    const bare = { date: "2026-06-20", rows: [{ id: "r1" }] };
    const withMeta = { ...bare, _sid: "td_x", _v: 3, _w: "client", _m: "mutation" };
    expect(stripTacticScopeMeta(withMeta)).toEqual(bare);
    expect(canonScopeContent(withMeta)).toBe(canonScopeContent(bare));
  });

  it("keys named outdoor tabs by label and date tabs by date", () => {
    expect(tacticDayKey({ date: "2026-06-20" })).toBe("2026-06-20|");
    expect(tacticDayKey({ date: "2026-06-20", label: "100K" })).toBe("|100K");
  });
});

describe("mergeVersionedScopes", () => {
  type Day = { _sid: string; _v: number; _w?: string; _m?: string; date: string; rows: { id: string; spot?: string }[] };
  const day = (spot: string, version = 1, writer = "client-b"): Day => ({
    _sid: "td_scope", _v: version, _w: writer, _m: "mutation", date: "2026-06-20", rows: [{ id: "r1", spot }],
  });

  it("advances a dirty local scope on its own serialized echo", () => {
    const local = [{ ...day("local continuation", 1, "client-a"), _w: "" }];
    const incoming = [day("remote base", 2, "client-a")];
    const base = new Map([["td_scope", { fp: canonScopeContent(day("remote base", 1)), version: 1 }]]);
    const merged = mergeVersionedScopes(local, incoming, base, "client-a");
    expect(merged.base.get("td_scope")?.version).toBe(2);
    expect(merged.days[0].rows[0].spot).toBe("local continuation");
    expect(merged.days[0]._v).toBe(2);
  });

  it("preserves dirty local content and stale lineage after a remote write", () => {
    const clean = day("base", 1);
    const local = [{ ...clean, rows: [{ id: "r1", spot: "local" }] }];
    const incoming = [day("remote", 2, "client-b")];
    const base = new Map([["td_scope", { fp: canonScopeContent(clean), version: 1 }]]);
    const merged = mergeVersionedScopes(local, incoming, base, "client-a");
    expect(merged.days[0].rows[0].spot).toBe("local");
    expect(merged.base.get("td_scope")?.version).toBe(1);
  });

  it("treats identical independent edits as a clean merge", () => {
    const clean = day("base", 1);
    const local = [{ ...clean, rows: [{ id: "r1", spot: "same" }] }];
    const incoming = [{ ...day("same", 2, "client-b") }];
    const base = new Map([["td_scope", { fp: canonScopeContent(clean), version: 1 }]]);
    const merged = mergeVersionedScopes(local, incoming, base, "client-a");
    expect(merged.days[0]._v).toBe(2);
    expect(merged.base.get("td_scope")?.version).toBe(2);
  });
});

describe("revision checkpoint classification and encoding", () => {
  it("classifies publication and destructive boundaries", () => {
    expect(inferTacticRevisionReason({ published: false }, { published: true })).toBe("publish");
    expect(inferTacticRevisionReason({ published: true }, { published: false })).toBe("unpublish");
    expect(inferTacticRevisionReason({ rows: [{}, {}] }, { rows: [{}] })).toBe("destructive");
  });

  it("classifies structural additions, bulk generated rows, and routine edits", () => {
    expect(inferTacticRevisionReason(null, { rows: [] })).toBe("structure");
    expect(
      inferTacticRevisionReason(
        { tactic: { shifts: [[]], switchGroups: [], breaks: [] } },
        { tactic: { shifts: [[], []], switchGroups: [], breaks: [] } }
      )
    ).toBe("structure");
    expect(inferTacticRevisionReason({ rows: [] }, { rows: [{}, {}, {}, {}, {}] })).toBe("bulk");
    expect(inferTacticRevisionReason({ rows: [{ note: "a" }] }, { rows: [{ note: "b" }] })).toBe("edit");
  });

  it("counts HYROX generated break rows when detecting bulk mutations", () => {
    const before = { tactic: { shifts: [], switchGroups: [], breaks: [{ rows: { SkiErg: [] } }] } };
    const after = { tactic: { shifts: [], switchGroups: [], breaks: [{ rows: { SkiErg: [{}, {}, {}, {}, {}] } }] } };
    expect(inferTacticRevisionReason(before, after)).toBe("bulk");
  });

  it("gzip-json snapshots round-trip exactly", () => {
    const value = { date: "2026-06-20", rows: [{ id: "r1", note: " Snowboard — Ümlaut " }] };
    const encoded = encodeTacticSnapshot(value);
    expect(encoded.snapshot.encoding).toBe("gzip-json-base64");
    expect(decodeTacticSnapshot(encoded.snapshot)).toEqual(value);
    expect(encoded.snapshotBytes).toBeGreaterThan(0);
    expect(encoded.storedBytes).toBeGreaterThan(0);
  });
});
