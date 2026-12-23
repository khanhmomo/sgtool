/** Server-side authorization, preview validation and atomic application for SG-10. */
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { serializeEvent } from "@/lib/serialize";
import {
  generateHyroxRotation,
  hyroxDayContentEqual,
  rotationBasisFingerprint,
  type RotationConfig,
  type RotationGeneration,
} from "@/lib/hyrox-rotation";
import {
  applyProtectedTacticWrite,
  TacticWriteInputError,
  type TacticWriteResult,
} from "@/lib/tactic-write";
import { SnapshotTooLargeError } from "@/lib/tactic-revisions";

export interface RotationUser {
  id: string;
  acronym?: string;
  role?: string;
}

function authFilter(id: string, user: RotationUser) {
  const filter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  return filter;
}

export async function loadRotationEvent(id: string, user: RotationUser) {
  await connectDB();
  return Event.findOne(authFilter(id, user));
}

function publicGeneration(generation: RotationGeneration) {
  return {
    ok: generation.ok,
    problems: generation.problems,
    cells: generation.cells,
    changedDates: generation.changedDates,
    summary: generation.summary,
    resultFingerprint: generation.resultFingerprint,
  };
}

export type RotationPreviewOutcome =
  | { ok: true; previewKey: string; generation: ReturnType<typeof publicGeneration> }
  | { ok: false; status: number; error: string };

/** Validate the client configuration against authoritative current event data
    and solve without writing. The preview key commits the TL to the exact event
    facts and configuration seen here; apply recomputes it from a fresh read. */
export async function previewHyroxRotationInDb(
  eventId: string,
  user: RotationUser,
  config: RotationConfig
): Promise<RotationPreviewOutcome> {
  const doc = await loadRotationEvent(eventId, user);
  if (!doc) return { ok: false, status: 404, error: "Event not found" };
  const event = serializeEvent(doc);
  const generation = generateHyroxRotation(event, config);
  return {
    ok: true,
    previewKey: rotationBasisFingerprint(event, config),
    generation: publicGeneration(generation),
  };
}

export type RotationApplyOutcome =
  | {
      ok: true;
      event: unknown;
      appliedScopes: number;
      checkpointedScopes: number;
      noChanges: boolean;
      duplicate: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      conflict?: boolean;
      retryable?: boolean;
      conflicts?: Extract<TacticWriteResult, { kind: "conflict" }>["conflicts"];
      problems?: RotationGeneration["problems"];
    };

/** Re-read, revalidate and regenerate immediately before writing. A preview is
    never trusted as write input: the deterministic solver must reproduce the
    same result from unchanged authoritative facts, including independent per-day
    transition-completeness validation, then all selected day scopes are committed
    in one SG-02 strict-CAS protected write with generation checkpoints. */
export async function applyHyroxRotationInDb(input: {
  eventId: string;
  user: RotationUser;
  config: RotationConfig;
  previewKey: string;
  resultKey: string;
  writeClientId: string;
  writeMutationId: string;
}): Promise<RotationApplyOutcome> {
  const doc = await loadRotationEvent(input.eventId, input.user);
  if (!doc) return { ok: false, status: 404, error: "Event not found" };

  // Exact transport retries must remain idempotent even though a successful
  // first apply intentionally changes the event facts (and therefore the stale
  // preview fingerprint). The SG-02 writer owns authoritative deduplication;
  // its ack ring/scope metadata is positive proof that this mutation committed.
  const acked = Array.isArray((doc as unknown as { tacticMutationAcks?: unknown[] }).tacticMutationAcks)
    && ((doc as unknown as { tacticMutationAcks?: unknown[] }).tacticMutationAcks || []).includes(input.writeMutationId);
  const scopeProof = Array.isArray((doc as unknown as { hyrox?: unknown[] }).hyrox)
    && ((doc as unknown as { hyrox?: unknown[] }).hyrox || []).some((d) => String((d as { _m?: unknown })?._m || "") === input.writeMutationId);
  if (acked || scopeProof) {
    return { ok: true, event: doc, appliedScopes: 0, checkpointedScopes: 0, noChanges: true, duplicate: true };
  }

  const event = serializeEvent(doc);
  const currentPreviewKey = rotationBasisFingerprint(event, input.config);
  if (currentPreviewKey !== input.previewKey) {
    return {
      ok: false,
      status: 409,
      conflict: true,
      error: "The event roster, HYROX tactic or workload planning inputs changed after this rotation preview was generated. Generate a fresh preview before applying.",
    };
  }

  const generation = generateHyroxRotation(event, input.config);
  if (!generation.ok) {
    return {
      ok: false,
      status: 409,
      conflict: true,
      error: "The generated rotation no longer satisfies the hard constraints against current event data.",
      problems: generation.problems,
    };
  }
  if (generation.resultFingerprint !== input.resultKey) {
    return {
      ok: false,
      status: 409,
      conflict: true,
      error: "The deterministic regenerated rotation differs from the preview. Generate a fresh preview before applying.",
    };
  }

  const currentByDate = new Map((event.hyrox || []).map((d) => [d.date, d]));
  const generatedByDate = new Map(generation.hyrox.map((d) => [d.date, d]));
  const changedDays = generation.changedDates
    .map((date) => generatedByDate.get(date))
    .filter((d): d is NonNullable<typeof d> => !!d)
    .filter((generated) => {
      const current = currentByDate.get(generated.date);
      return !current || !hyroxDayContentEqual(current, generated);
    });
  if (!changedDays.length) {
    return { ok: true, event: doc, appliedScopes: 0, checkpointedScopes: 0, noChanges: true, duplicate: false };
  }

  try {
    const write = await applyProtectedTacticWrite({
      eventId: input.eventId,
      user: input.user,
      strictBase: true,
      body: {
        hyrox: generation.hyrox,
        hyroxChanged: changedDays.map((d) => String(d._sid || "")),
        writeClientId: input.writeClientId,
        writeMutationId: input.writeMutationId,
        tacticRevisionReason: "generate",
      },
    });
    if (write.kind === "locked") {
      return {
        ok: false,
        status: 409,
        conflict: true,
        retryable: true,
        error: "Another tactic save is in progress — retrying this apply is safe, but generate a fresh preview if the event changed.",
      };
    }
    if (write.kind === "conflict") {
      return {
        ok: false,
        status: 409,
        conflict: true,
        conflicts: write.conflicts,
        error: "A selected HYROX day changed after the preview was generated. Nothing was applied.",
      };
    }
    return {
      ok: true,
      event: (write as { event?: unknown }).event || event,
      appliedScopes: changedDays.length,
      checkpointedScopes: write.kind === "applied" ? write.checkpointedScopes : 0,
      noChanges: write.kind === "none",
      duplicate: write.kind === "duplicate",
    };
  } catch (e) {
    if (e instanceof TacticWriteInputError) {
      return { ok: false, status: e.status, conflict: e.status === 409, error: e.message };
    }
    if (e instanceof SnapshotTooLargeError) {
      return { ok: false, status: 413, error: e.message };
    }
    throw e;
  }
}
