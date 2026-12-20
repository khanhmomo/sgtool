import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { getTacticRevisionDetail, TacticHistoryError } from "@/lib/tactic-history";

type Ctx = { params: Promise<{ id: string; revisionId: string }> };

async function GET_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, revisionId } = await ctx.params;
  try {
    return NextResponse.json(await getTacticRevisionDetail({ eventId: id, user, revisionId }));
  } catch (e) {
    if (e instanceof TacticHistoryError) return NextResponse.json({ error: e.message, ...e.payload }, { status: e.status });
    throw e;
  }
}

export const GET = withTelemetry("/api/events/[id]/tactic-revisions/[revisionId]", GET_handler);
