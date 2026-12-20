import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { logActivity } from "@/lib/activity";
import { withTelemetry } from "@/lib/api-telemetry";
import { validateOperationsNoteInput } from "@/lib/operations";
import { createOperationalNote, loadOperationsSnapshot, resolveOperationalIssue } from "@/lib/operations-db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function GET_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const day = new URL(req.url).searchParams.get("day") || "";
  const snapshot = await loadOperationsSnapshot(id, user, day);
  if (!snapshot) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  return NextResponse.json({ operations: snapshot });
}

async function POST_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const parsed = validateOperationsNoteInput(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const result = await createOperationalNote(id, user, parsed.value);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  if (!result.duplicate) {
    void logActivity({
      actor: user.id,
      actorAcronym: user.acronym,
      event: id,
      action: "operations_note_created",
      detail: `${parsed.value.kind} on ${parsed.value.day}${result.note.targetLabel ? ` · ${result.note.targetLabel.slice(0, 80)}` : ""}`,
    });
  }
  return NextResponse.json({ note: result.note, duplicate: !!result.duplicate }, { status: result.duplicate ? 200 : 201 });
}

async function PATCH_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  if (body?.action !== "resolve" || typeof body?.noteId !== "string" || !body.noteId) {
    return NextResponse.json({ error: "Unsupported operations action" }, { status: 400 });
  }
  const result = await resolveOperationalIssue(id, body.noteId, user);
  if (!result.ok) {
    return NextResponse.json({ error: result.error, conflict: !!result.conflict }, { status: result.status });
  }
  void logActivity({
    actor: user.id,
    actorAcronym: user.acronym,
    event: id,
    action: "operations_issue_resolved",
    detail: `manual operational issue ${body.noteId}`,
  });
  return NextResponse.json({ note: result.note });
}

export const GET = withTelemetry("/api/events/[id]/operations", GET_handler);
export const POST = withTelemetry("/api/events/[id]/operations", POST_handler);
export const PATCH = withTelemetry("/api/events/[id]/operations", PATCH_handler);
