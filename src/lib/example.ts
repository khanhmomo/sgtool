import { connectDB } from "@/lib/db";
import { Preference } from "@/lib/models";
import { slugify } from "@/lib/utils";
import { TYPE_GROUPS, groupPreferences } from "@/lib/preference-groups";

export interface ExampleSection {
  type: string;
  slug: string;
  description: string;
  images: string[];
}

export async function loadExampleSections(): Promise<ExampleSection[]> {
  await connectDB();
  const prefs = await Preference.find({}).lean();
  const grouped = groupPreferences(prefs as { type: string; description?: string; links?: { url?: string; link?: string; images?: string[] }[] }[]);
  return TYPE_GROUPS.map((g) => {
    const entry = grouped[g.label];
    const images = entry.links.flatMap((l) => l.images || []);
    const description = entry.description || "";
    if (!images.length && !description.trim()) return null;
    return { type: g.label, slug: slugify(g.label), description, images };
  }).filter((x): x is ExampleSection => !!x);
}
