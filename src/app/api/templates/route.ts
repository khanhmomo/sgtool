import { NextResponse } from "next/server";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { Template } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeTemplate } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";

const schema = z.object({
  title: z.string().min(1).max(200),
  category: z.enum(["briefing", "tactic", "guide", "checklist", "note", "strategy", "hyrox_breaks", "other"]).default("other"),
  tags: z.array(z.string().max(40)).max(20).default([]),
  body: z.string().max(100_000).default(""),
});

// GET /api/templates?archived=1&q=
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const includeArchived = url.searchParams.get("archived") === "1";
  const q = url.searchParams.get("q") || "";

  await connectDB();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const filter: any = { ownerId: user.id };
  if (!includeArchived) filter.archived = false;
  if (q) {
    // user input is a literal search string, not a regex — escape it
    const rx = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 100);
    filter.$or = [
      { title: { $regex: rx, $options: "i" } },
      { body: { $regex: rx, $options: "i" } },
      { tags: { $regex: rx, $options: "i" } },
    ];
  }
  const templates = await Template.find(filter).sort({ updatedAt: -1 }).lean();
  return NextResponse.json({ templates: templates.map(serializeTemplate) });
}

async function POST_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid input" },
      { status: 400 }
    );
  }

  await connectDB();
  try {
    const doc = await Template.create({ ...parsed.data, ownerId: user.id });
    return NextResponse.json({ template: serializeTemplate(doc) }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Create failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export const GET = withTelemetry("/api/templates", GET_handler);
export const POST = withTelemetry("/api/templates", POST_handler);
