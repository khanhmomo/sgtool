// Display grouping for the Preference editor + public /example gallery.
// IRONMAN and IRONMAN 70.3 are one triathlon group; everything else is 1:1.
// Pure module — safe to import from client components (no db deps).

export interface TypeGroup {
  label: string;
  types: string[];
}

export const TYPE_GROUPS: TypeGroup[] = [
  { label: "Triathlon (Ironman/Ironman 70.3)", types: ["IRONMAN", "IRONMAN 70.3"] },
  { label: "Obstacle Race", types: ["Obstacle Race"] },
  { label: "Marathon", types: ["Marathon"] },
  { label: "Trail Run", types: ["Trail Run"] },
  { label: "HYROX", types: ["HYROX"] },
  { label: "HYROX Youngstars", types: ["HYROX Youngstars"] },
  { label: "Fitness Indoor", types: ["Fitness Indoor"] },
  { label: "Bike Race", types: ["Bike Race"] },
];

export interface PrefDoc {
  type: string;
  description?: string;
  links?: { url?: string; link?: string; images?: string[]; error?: string }[];
}

/** Merge stored preference docs into display groups. The group-label doc wins
    for description; links merge across all matching docs (deduped by url) so
    legacy per-type entries keep working. */
export function groupPreferences(prefs: PrefDoc[]): Record<string, { description: string; links: NonNullable<PrefDoc["links"]> }> {
  const out: Record<string, { description: string; links: NonNullable<PrefDoc["links"]> }> = {};
  for (const g of TYPE_GROUPS) {
    const docs = prefs.filter((p) => p.type === g.label || g.types.includes(p.type));
    const byLabel = docs.find((p) => p.type === g.label);
    const description = (byLabel?.description || docs.find((p) => (p.description || "").trim())?.description || "");
    const seen = new Set<string>();
    const links: NonNullable<PrefDoc["links"]> = [];
    for (const d of [byLabel, ...docs.filter((x) => x !== byLabel)].filter((x): x is PrefDoc => !!x)) {
      for (const l of d.links || []) {
        if (!l.url || seen.has(l.url)) continue;
        seen.add(l.url);
        links.push(l);
      }
    }
    out[g.label] = { description, links };
  }
  return out;
}
