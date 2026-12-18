import { NextResponse } from "next/server";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { Template } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeTemplate } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  category: z.enum(["briefing", "tactic", "guide", "checklist", "note", "strategy", "hyrox_breaks", "other"]).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  body: z.string().max(100_000).optional(),
  archived: z.boolean().optional(),
});

async function PATCH_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  await connectDB();
  try {
    const doc = await Template.findOneAndUpdate(
      { _id: id, ownerId: user.id },
      { $set: parsed.data },
      { new: true, runValidators: true }
    );
    if (!doc) return NextResponse.json({ error: "Template not found" }, { status: 404 });
    return NextResponse.json({ template: serializeTemplate(doc) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Update failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

async function DELETE_handler(_req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  await connectDB();
  const res = await Template.deleteOne({ _id: id, ownerId: user.id });
  if (!res.deletedCount) return NextResponse.json({ error: "Template not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export const PATCH = withTelemetry("/api/templates/[id]", PATCH_handler);
export const DELETE = withTelemetry("/api/templates/[id]", DELETE_handler);
