/** Client-safe projections for the Course & Positions review. These helpers
    only reshape the authoritative Operations projection; they do not create a
    second location or assignment data model. */
import type { NormalizedOperationsReport, OperationsPosition, OperationsReport } from "./operations";
import type { LocationLog, Position } from "@/types";

export type SubmissionState = "not-in-day-plan" | "unassigned" | "not-submitted" | "partially-submitted" | "submitted";

export interface PositionOperationsSummary {
  rows: OperationsPosition[];
  state: SubmissionState;
  assignedAcronyms: string[];
  expectedHandAcronyms: string[];
  submittedExpectedAcronyms: string[];
  handReports: OperationsReport[];
  lsReports: OperationsReport[];
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim().toUpperCase()).filter(Boolean))].sort();
}

function uniqueReports(reports: OperationsReport[]): OperationsReport[] {
  const byId = new Map<string, OperationsReport>();
  for (const report of reports) if (report.id && !byId.has(report.id)) byId.set(report.id, report);
  return [...byId.values()].sort((a, b) => a.acronym.localeCompare(b.acronym) || a.spot.localeCompare(b.spot) || (a.lsIndex || 0) - (b.lsIndex || 0));
}

/** Operations rows already perform the authoritative spot-name/position match.
    This aggregation only handles the legitimate case where one physical spot
    appears in multiple tactic rows on the same event day. */
export function operationsRowsForPosition(position: Position, rows: OperationsPosition[]): OperationsPosition[] {
  const name = (position.photographer || "").trim();
  const id = (position.id || "").trim();
  return rows.filter((row) =>
    (row.positionId && row.positionId === position.id) ||
    row.spot.trim() === name ||
    row.spot.trim() === id
  );
}

export function summarizePositionOperations(rows: OperationsPosition[]): PositionOperationsSummary {
  const handReports = uniqueReports(rows.flatMap((row) => row.handReports));
  const lsReports = uniqueReports(rows.flatMap((row) => row.lsReports));
  const assignedAcronyms = uniqueSorted(rows.flatMap((row) => row.assignedAcronyms));
  const expectedHandAcronyms = uniqueSorted(rows.flatMap((row) => row.expectedHandAcronyms || row.assignedAcronyms));
  const submittedExpectedAcronyms = expectedHandAcronyms.filter((acronym) =>
    handReports.some((report) => report.acronym.trim().toUpperCase() === acronym)
  );
  let state: SubmissionState = "not-in-day-plan";
  if (rows.length) {
    if (!expectedHandAcronyms.length) state = "unassigned";
    else if (submittedExpectedAcronyms.length === expectedHandAcronyms.length) state = "submitted";
    else if (submittedExpectedAcronyms.length > 0) state = "partially-submitted";
    else state = "not-submitted";
  }
  return { rows, state, assignedAcronyms, expectedHandAcronyms, submittedExpectedAcronyms, handReports, lsReports };
}

export function summarizePosition(position: Position, rows: OperationsPosition[]): PositionOperationsSummary {
  return summarizePositionOperations(operationsRowsForPosition(position, rows));
}

export function submissionStateLabel(state: SubmissionState): string {
  switch (state) {
    case "submitted": return "submitted";
    case "partially-submitted": return "partially submitted";
    case "not-submitted": return "not submitted";
    case "unassigned": return "no expected hand report";
    default: return "not in selected day";
  }
}

/** Measured straight-line offset formatting. Zero is a real measured value;
    unavailable/missing input is handled by the caller and never formatted as 0. */
export function formatOffsetMeters(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  if (meters < 10000) return `${(meters / 1000).toFixed(2)} km`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export interface EntryPositionLookup {
  rowToPos: Map<string, Position>;
  byId: Map<string, Position>;
  byName: Map<string, Position>;
}

/** Build the shared lookup once per positions/operations-rows change. Rows map
    to their physical position through the authoritative operations projection;
    ids and trimmed spot names cover legacy logs without row metadata. */
export function buildEntryPositionLookup(
  positions: Position[],
  rowsByPosition: Map<string, OperationsPosition[]>
): EntryPositionLookup {
  const rowToPos = new Map<string, Position>();
  for (const position of positions) {
    for (const row of rowsByPosition.get(position.id) || []) {
      if (row.rowId && !rowToPos.has(row.rowId)) rowToPos.set(row.rowId, position);
    }
  }
  const byId = new Map<string, Position>();
  const byName = new Map<string, Position>();
  for (const position of positions) {
    if (!byId.has(String(position.id))) byId.set(String(position.id), position);
    const key = (position.photographer || position.id || "").trim();
    if (key && !byName.has(key)) byName.set(key, position);
  }
  return { rowToPos, byId, byName };
}

/** Single log→position matching chain shared by the map markers and the audit
    table: stored/inferred row ids first (no fallback when the stored link
    exists — a dangling row reference must not silently reattach elsewhere),
    then stable position id, then legacy spot-name equality. Keeping one chain
    is what guarantees the table, markers and counters cannot disagree about
    whether a report belongs to a position. */
export function matchEntryPosition(
  entry: Pick<NormalizedOperationsReport, "targetRowId"> & { log: Pick<LocationLog, "tacticRowId" | "positionId" | "spot"> },
  lookup: EntryPositionLookup
): Position | null {
  if (entry.log.tacticRowId) return lookup.rowToPos.get(String(entry.log.tacticRowId)) || null;
  if (entry.targetRowId) return lookup.rowToPos.get(entry.targetRowId) || null;
  if (entry.log.positionId) return lookup.byId.get(String(entry.log.positionId)) || null;
  return lookup.byName.get((entry.log.spot || "").trim()) || null;
}
