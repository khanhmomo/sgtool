import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { requireUser } from "@/auth";
import { serializeUser } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";

const schema = z.object({
  name: z.string().min(2).max(80).optional(),
  acronym: z
    .string()
    .min(2)
    .max(6)
    .regex(/^[A-Za-z0-9]+$/)
    .optional(),
  image: z
    .string()
    .max(500)
    .refine((v) => v === "" || /^https?:\/\//i.test(v), { message: "Image must be an http(s) URL" })
    .optional(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8).max(100).optional(),
  // What's New acknowledgement for one release version — format-validated and
  // stored per version so each future release is acknowledged independently
  releaseAck: z.string().regex(/^v\d+\.\d+\.\d+$/).max(40).optional(),
  // Authenticated application appearance; omitted means keep the current value.
  theme: z.enum(["light", "dark"]).optional(),
});

async function PATCH_handler(req: Request) {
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

  const $set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v !== undefined && k !== "currentPassword" && k !== "newPassword" && k !== "releaseAck") $set[k] = v;
  }

  if (parsed.data.newPassword) {
    const doc0 = await User.findById(user.id);
    if (!doc0) return NextResponse.json({ error: "User not found" }, { status: 404 });
    // Forced first-login change already authenticated via the temp password —
    // only require the current password for voluntary changes.
    if (!doc0.mustChangePassword) {
      const ok = await bcrypt.compare(parsed.data.currentPassword || "", doc0.passwordHash);
      if (!ok) return NextResponse.json({ error: "Current password is incorrect." }, { status: 400 });
    }
    $set.passwordHash = await bcrypt.hash(parsed.data.newPassword, 10);
    $set.mustChangePassword = false;
  }
  // Any password rotation invalidates every existing session, including this
  // one — the user signs back in with the new credential (IA-02).

  if (parsed.data.acronym) {
    const clash = await User.findOne({
      acronym: parsed.data.acronym.toUpperCase(),
      _id: { $ne: user.id },
    });
    if (clash) {
      return NextResponse.json({ error: "That acronym is already taken." }, { status: 409 });
    }
    $set.acronym = parsed.data.acronym.toUpperCase();
  }

  const update: Record<string, unknown> = { $set };
  if (parsed.data.releaseAck) {
    update.$addToSet = { releaseAcks: parsed.data.releaseAck };
  }
  if (parsed.data.newPassword) update.$inc = { passwordVersion: 1 };
  const doc = await User.findByIdAndUpdate(user.id, update, { new: true });
  if (!doc) return NextResponse.json({ error: "User not found" }, { status: 404 });
  if (parsed.data.newPassword) {
    const { invalidateAuthCache } = await import("@/lib/auth-cache");
    invalidateAuthCache(String(user.id));
  }
  return NextResponse.json({ user: serializeUser(doc) });
}

export const PATCH = withTelemetry("/api/me", PATCH_handler);
