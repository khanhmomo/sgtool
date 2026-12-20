import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { restoreTacticRevision, TacticHistoryError } from "@/lib/tactic-history";

type Ctx = { params: Promise<{ id: string; revisionId: string }> };

async function POST_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, revisionId } = await ctx.params;
  const body = await req.json().catch(() => ({})) as {
    baseVersion?: unknown;
    writeClientId?: unknown;
    writeMutationId?: unknown;
    confirm?: unknown;
  };
  if (body.confirm !== true) {
    return NextResponse.json({ error: "Restore requires explicit confirmation." }, { status: 400 });
  }
  try {
    const result = await restoreTacticRevision({
      eventId: id,
      user,
      revisionId,
      baseVersion: Number(body.baseVersion),
      writeClientId: String(body.writeClientId || ""),
      writeMutationId: String(body.writeMutationId || ""),
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof TacticHistoryError) return NextResponse.json({ error: e.message, ...e.payload }, { status: e.status });
    throw e;
  }
}

export const POST = withTelemetry("/api/events/[id]/tactic-revisions/[revisionId]/restore", POST_handler);
