import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { serializeEvent } from "@/lib/serialize";
import { reconcileEventById } from "@/lib/lifecycle-engine";
import { invalidateDashboardCache } from "@/app/api/admin/dashboard/route";
import { applyHyroxRotationInDb, previewHyroxRotationInDb } from "@/lib/hyrox-rotation-db";

type Ctx = { params: Promise<{ id: string }> };

const stationIndex = z.number().int().min(0).max(20);
const tag = z.string().trim().min(1).max(80);
const configSchema = z.object({
  scope: z.array(z.object({
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    shifts: z.array(z.number().int().min(0).max(1)).max(2),
    shiftCount: z.number().int().min(1).max(2).optional(),
    createShifts: z.array(z.number().int().min(0).max(1)).max(2).optional(),
  })).max(60),
  photographers: z.array(z.object({
    tag,
    eligible: z.boolean(),
    unavailable: z.array(z.string().trim().max(40)).max(240),
    allowedStations: z.union([z.array(stationIndex).max(20), z.null()]),
  })).max(200),
  stations: z.array(z.object({
    stationIndex,
    required: z.boolean(),
    slots: z.number().int().min(0).max(6),
  })).max(20),
  stationUnits: z.array(z.object({
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    shift: z.number().int().min(0).max(1),
    stationIndex,
    slots: z.number().int().min(0).max(6),
  })).max(1080).optional(),
  jumpers: z.array(z.object({
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    photographers: z.array(tag).max(200),
  })).max(60).optional(),
  locks: z.array(z.object({
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    shift: z.number().int().min(0).max(1),
    stationIndex,
    photographers: z.array(tag).max(6),
  })).max(720),
  options: z.object({
    avoidConsecutiveDays: z.boolean(),
    avoidSameDayRepeats: z.boolean(),
    avoidSeparateRepeats: z.boolean(),
    balanceWorkload: z.boolean(),
    preferEquipmentFit: z.boolean(),
    preserveExisting: z.boolean(),
  }),
});

const requestSchema = z.object({
  action: z.enum(["preview", "apply"]),
  config: configSchema,
  previewKey: z.string().trim().min(8).max(80).optional(),
  resultKey: z.string().trim().min(8).max(80).optional(),
  writeClientId: z.string().trim().min(8).max(80).optional(),
  writeMutationId: z.string().trim().min(8).max(80).optional(),
});

async function POST_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const parsed = requestSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid rotation input" }, { status: 400 });
  }
  const input = parsed.data;

  if (input.action === "preview") {
    const outcome = await previewHyroxRotationInDb(id, user, input.config);
    if (!outcome.ok) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    return NextResponse.json({ previewKey: outcome.previewKey, generation: outcome.generation });
  }

  if (!input.previewKey || !input.resultKey || !input.writeClientId || !input.writeMutationId) {
    return NextResponse.json({ error: "Applying a rotation requires its preview, result and write metadata." }, { status: 400 });
  }
  const outcome = await applyHyroxRotationInDb({
    eventId: id,
    user,
    config: input.config,
    previewKey: input.previewKey,
    resultKey: input.resultKey,
    writeClientId: input.writeClientId,
    writeMutationId: input.writeMutationId,
  });
  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: outcome.error,
        conflict: !!outcome.conflict,
        retryable: !!outcome.retryable,
        conflicts: outcome.conflicts,
        problems: outcome.problems,
      },
      { status: outcome.status }
    );
  }

  invalidateDashboardCache();
  if (!outcome.noChanges) {
    // HYROX staffing is a lifecycle readiness input. Keep the authoritative
    // status evaluation identical to the ordinary event PATCH path.
    await reconcileEventById(id, "trigger");
  }
  return NextResponse.json({
    event: serializeEvent(outcome.event),
    appliedScopes: outcome.appliedScopes,
    checkpointedScopes: outcome.checkpointedScopes,
    noChanges: outcome.noChanges,
    duplicate: outcome.duplicate,
  });
}

export const POST = withTelemetry("/api/events/[id]/hyrox-rotation", POST_handler);
