import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { listTacticRevisions, TacticHistoryError } from "@/lib/tactic-history";

type Ctx = { params: Promise<{ id: string }> };

async function GET_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const query: Record<string, unknown> = {};
  new URL(req.url).searchParams.forEach((v, k) => { query[k] = v; });
  try {
    const result = await listTacticRevisions({ eventId: id, user, query });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof TacticHistoryError) return NextResponse.json({ error: e.message, ...e.payload }, { status: e.status });
    throw e;
  }
}

export const GET = withTelemetry("/api/events/[id]/tactic-revisions", GET_handler);
