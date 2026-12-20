import { describe, expect, it } from "vitest";
import { buildEntryPositionLookup, matchEntryPosition } from "./course-position-review";
import type { OperationsPosition } from "./operations";
import type { Position } from "@/types";

function pos(id: string, name: string): Position {
  return { id, photographer: name, lat: 10, lng: 20, distances: [], notes: "" } as unknown as Position;
}

function row(rowId: string, spot: string): OperationsPosition {
  return { rowId, spot } as unknown as OperationsPosition;
}

describe("shared log→position matching (map markers and audit table consistency)", () => {
  const positions = [pos("pos-water", "Water 1"), pos("pos-01", "01")];
  const rowsByPosition = new Map<string, OperationsPosition[]>([
    ["pos-water", [row("row-water-1", "Water 1")]],
    ["pos-01", [row("row-a", "01"), row("row-b", "01")]],
  ]);
  const lookup = buildEntryPositionLookup(positions, rowsByPosition);

  it("matches new-format logs through the stored tactic row id", () => {
    const hit = matchEntryPosition({ targetRowId: "row-water-1", log: { tacticRowId: "row-water-1", spot: "Water 1" } }, lookup);
    expect(hit?.id).toBe("pos-water");
  });

  it("matches inferred legacy logs through the normalized target row", () => {
    const hit = matchEntryPosition({ targetRowId: "row-b", log: { spot: "01" } }, lookup);
    expect(hit?.id).toBe("pos-01");
  });

  it("matches by stable position id before falling back to legacy spot names", () => {
    expect(matchEntryPosition({ targetRowId: "", log: { positionId: "pos-water", spot: "renamed" } }, lookup)?.id).toBe("pos-water");
    expect(matchEntryPosition({ targetRowId: "", log: { spot: "01" } }, lookup)?.id).toBe("pos-01");
  });

  it("trims legacy spot names but never fabricates a match for unknown spots", () => {
    expect(matchEntryPosition({ targetRowId: "", log: { spot: " 01 " } }, lookup)?.id).toBe("pos-01");
    expect(matchEntryPosition({ targetRowId: "", log: { spot: "01" } }, lookup)?.id).toBe("pos-01");
    expect(matchEntryPosition({ targetRowId: "", log: { spot: "Nowhere" } }, lookup)).toBeNull();
  });

  it("does not reattach a dangling stored row id through the spot name fallback", () => {
    // A stored link that no longer resolves must stay unmatched — silently
    // reattaching it elsewhere would rewrite historical evidence.
    const hit = matchEntryPosition({ targetRowId: "", log: { tacticRowId: "deleted-row", spot: "01" } }, lookup);
    expect(hit).toBeNull();
  });

  it("maps every selected-day row back to the physical position for multi-row spots", () => {
    expect(lookup.rowToPos.get("row-a")?.id).toBe("pos-01");
    expect(lookup.rowToPos.get("row-b")?.id).toBe("pos-01");
  });
});
