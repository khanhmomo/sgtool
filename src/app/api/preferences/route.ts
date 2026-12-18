import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Preference } from "@/lib/models";
import { requireUser } from "@/auth";
import { fetchBestof } from "@/lib/bestof";
import { TYPE_GROUPS } from "@/lib/preference-groups";
import { withTelemetry } from "@/lib/api-telemetry";

async function requireAdmin() {
  const user = await requireUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (user.role !== "admin") return { error: NextResponse.json({ error: "Admin only" }, { status: 403 }) };
  return { user };
}

// GET /api/preferences — admin editor data
async function GET_handler() {
  const { error } = await requireAdmin();
  if (error) return error;
  await connectDB();
  const prefs = await Preference.find({}).lean();
  return NextResponse.json({
    preferences: prefs.map((p) => ({
      id: String(p._id),
      type: p.type,
      description: p.description || "",
      links: p.links || [],
    })),
  });
}

// PUT /api/preferences — upsert one event type's preference.
// Body: { type, description, links: string[] } — links are plain URLs; any
// link not already resolved gets fetched through fetchBestof at save time.
async function PUT_handler(req: Request) {
  const { error } = await requireAdmin();
  if (error) return error;
  const body = await req.json().catch(() => null);
  if (!body?.type) return NextResponse.json({ error: "type is required" }, { status: 400 });

  await connectDB();
  const existing = await Preference.findOne({ type: String(body.type) }).lean();
  const resolvedByUrl = new Map(
    ((existing?.links || []) as { url?: string; link?: string; images?: string[] }[])
      .filter((l) => l.url && Array.isArray(l.images) && l.images.length > 0)
      .map((l) => [l.url as string, l])
  );

  const urls = (Array.isArray(body.links) ? body.links : []).map((u: unknown) => String(u).trim()).filter(Boolean);
  const links: { url: string; link: string; images: string[]; error?: string }[] = [];
  for (const url of urls) {
    const cached = resolvedByUrl.get(url);
    if (cached) {
      links.push({ url, link: cached.link || url, images: cached.images || [] });
      continue;
    }
    const bestof = await fetchBestof(url).catch(() => null);
    if (bestof) {
      links.push({ url, link: bestof.link, images: bestof.images });
    } else {
      // Keep the entry so the admin sees it failed, but it carries no images
      links.push({ url, link: url, images: [], error: "Could not resolve a best-of gallery from this link" });
    }
  }

  const doc = await Preference.findOneAndUpdate(
    { type: String(body.type) },
    { type: String(body.type), description: String(body.description || ""), links },
    { upsert: true, new: true }
  ).lean();

  // Consolidate merged groups: if this type is a group label (e.g. triathlon),
  // remove the legacy per-type docs — the group doc just saved already carries
  // their merged content, and leaving them would resurrect "deleted" links on
  // every load through groupPreferences merging.
  const group = TYPE_GROUPS.find((g) => g.label === String(body.type));
  if (group) {
    const legacyTypes = group.types.filter((t) => t !== String(body.type));
    if (legacyTypes.length) {
      await Preference.deleteMany({ type: { $in: legacyTypes } });
    }
  }

  return NextResponse.json({
    preference: {
      id: String(doc!._id),
      type: doc!.type,
      description: doc!.description || "",
      links: doc!.links || [],
    },
  });
}

export const GET = withTelemetry("/api/preferences", GET_handler);
export const PUT = withTelemetry("/api/preferences", PUT_handler);
