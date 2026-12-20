import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { requireAdmin } from "@/auth";
import { serializeUser } from "@/lib/serialize";
import { purgeOrphanFiles } from "@/lib/files";
import { withTelemetry } from "@/lib/api-telemetry";
import { invalidateAuthCache } from "@/lib/auth-cache";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    name: z.string().min(2).max(80).optional(),
    acronym: z
      .string()
      .min(2)
      .max(6)
      .regex(/^[A-Za-z0-9]+$/)
      .optional(),
    email: z.string().email().optional(),
    active: z.boolean().optional(),
    role: z.enum(["admin", "team_leader"]).optional(),
    resetPassword: z.string().min(8).max(100).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update" });

/** PATCH /api/accounts/[id] — admin: edit, reset password, activate/deactivate */
async function PATCH_handler(req: Request, ctx: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await ctx.params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid input" },
      { status: 400 }
    );
  }

  await connectDB();
  const target = await User.findById(id);
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });
  if (String(target._id) === admin.id && parsed.data.active === false) {
    return NextResponse.json({ error: "You cannot deactivate your own account." }, { status: 400 });
  }
  if (String(target._id) === admin.id && parsed.data.role === "team_leader") {
    return NextResponse.json({ error: "You cannot remove your own admin status." }, { status: 400 });
  }

  const $set: Record<string, unknown> = {};
  if (parsed.data.name) $set.name = parsed.data.name;
  if (parsed.data.acronym) {
    const clash = await User.findOne({
      acronym: parsed.data.acronym.toUpperCase(),
      _id: { $ne: id },
    });
    if (clash) {
      return NextResponse.json({ error: "That acronym is already taken." }, { status: 409 });
    }
    $set.acronym = parsed.data.acronym.toUpperCase();
  }
  if (parsed.data.email) {
    const clash = await User.findOne({
      email: parsed.data.email.toLowerCase(),
      _id: { $ne: id },
    });
    if (clash) {
      return NextResponse.json({ error: "That email is already in use." }, { status: 409 });
    }
    $set.email = parsed.data.email.toLowerCase();
  }
  if (parsed.data.active !== undefined) $set.active = parsed.data.active;
  if (parsed.data.role) $set.role = parsed.data.role;
  if (parsed.data.resetPassword) {
    $set.passwordHash = await bcrypt.hash(parsed.data.resetPassword, 10);
    $set.mustChangePassword = true;
  }

  const update: Record<string, unknown> = { $set };
  // password reset kills every session established with the old credential
  if (parsed.data.resetPassword) update.$inc = { passwordVersion: 1 };
  const doc = await User.findByIdAndUpdate(id, update, { new: true });
  // revoke immediately on this instance — other instances follow within the
  // cache TTL; without this the deactivation would lag up to 60s here too
  if (parsed.data.active !== undefined || parsed.data.role || parsed.data.resetPassword) {
    invalidateAuthCache(String(id));
  }
  return NextResponse.json({ user: serializeUser(doc) });
}

/** DELETE /api/accounts/[id] — admin: permanently remove a TL account */
async function DELETE_handler(_req: Request, ctx: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await ctx.params;

  if (id === admin.id) {
    return NextResponse.json({ error: "You cannot delete your own account." }, { status: 400 });
  }

  await connectDB();
  const res = await User.deleteOne({ _id: id });
  if (!res.deletedCount) return NextResponse.json({ error: "User not found" }, { status: 404 });
  invalidateAuthCache(String(id));
  // Remove their unattached/orphaned files from storage (files on live events stay)
  await purgeOrphanFiles(id);
  return NextResponse.json({ ok: true });
}

export const PATCH = withTelemetry("/api/accounts/[id]", PATCH_handler);
export const DELETE = withTelemetry("/api/accounts/[id]", DELETE_handler);
