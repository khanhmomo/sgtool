import path from "path";
import { promises as fs } from "fs";
import { Event, FileDoc, Template } from "@/lib/models";

/** Delete one FileDoc's stored object (R2 or local dev disk). */
export async function removeStoredObject(url: string) {
  try {
    const { r2KeyFromUrl, r2Delete } = await import("@/lib/storage");
    const r2Key = r2KeyFromUrl(url);
    if (r2Key) {
      await r2Delete(r2Key);
    } else if (url.startsWith("/uploads/")) {
      await fs.unlink(path.join(process.cwd(), "public", url)).catch(() => {});
    }
  } catch {
    // storage cleanup is best-effort — metadata still gets removed
  }
}

/**
 * Delete every FileDoc attached to an event — stored objects (R2/local)
 * plus metadata. Call after the event itself is deleted.
 */
export async function deleteEventFiles(eventId: string): Promise<number> {
  const docs = await FileDoc.find({ eventId }).select("_id url").lean();
  if (!docs.length) return 0;
  await Promise.all(docs.map((d) => removeStoredObject(d.url)));
  await FileDoc.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
  return docs.length;
}

/**
 * Remove an owner's FileDocs that aren't attached to anything:
 * no eventId/templateId at all, or references to deleted events/templates.
 * Also deletes their stored objects. Returns how many docs were purged.
 * Requires connectDB() to have run already.
 */
export async function purgeOrphanFiles(ownerId: string): Promise<number> {
  const docs = await FileDoc.find({ ownerId })
    .select("_id url eventId templateId")
    .lean();
  if (!docs.length) return 0;

  // Which referenced parents actually exist?
  const eventIds = [...new Set(docs.map((d) => String(d.eventId || "")).filter(Boolean))];
  const templateIds = [...new Set(docs.map((d) => String(d.templateId || "")).filter(Boolean))];
  const [events, templates] = await Promise.all([
    eventIds.length ? Event.find({ _id: { $in: eventIds } }).select("_id").lean() : [],
    templateIds.length ? Template.find({ _id: { $in: templateIds } }).select("_id").lean() : [],
  ]);
  const liveEvents = new Set(events.map((e) => String(e._id)));
  const liveTemplates = new Set(templates.map((t) => String(t._id)));

  const orphans = docs.filter((d) => {
    const ev = d.eventId ? String(d.eventId) : "";
    const tp = d.templateId ? String(d.templateId) : "";
    if (!ev && !tp) return true; // attached to nothing
    if (ev && !liveEvents.has(ev)) return true; // event was deleted
    if (tp && !liveTemplates.has(tp)) return true; // template was deleted
    return false;
  });
  if (!orphans.length) return 0;

  await Promise.all(orphans.map((d) => removeStoredObject(d.url)));
  await FileDoc.deleteMany({ _id: { $in: orphans.map((d) => d._id) } });
  return orphans.length;
}

/**
 * Scheduled orphan-file maintenance — invoked from the lifecycle cron, never
 * from a page read. Bounded per run and deliberately conservative: only
 * documents older than 24h whose parents are confirmed missing right now are
 * removed, so a brand-new upload in any partially-consistent state is never
 * at risk. Returns a small honest result object for the cron payload.
 */
export async function scanOrphanFileRetention(now = new Date()): Promise<{ scanned: number; purged: number }> {
  const ageFloor = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  // A bounded oldest-first sample keeps the per-tick cost flat regardless of
  // collection size; leftovers are picked up by subsequent ticks.
  const docs = await FileDoc.find({ createdAt: { $lt: ageFloor } })
    .select("_id url eventId templateId")
    .sort({ createdAt: 1 })
    .limit(200)
    .lean();
  if (!docs.length) return { scanned: 0, purged: 0 };

  const eventIds = [...new Set(docs.map((d) => String(d.eventId || "")).filter(Boolean))];
  const templateIds = [...new Set(docs.map((d) => String(d.templateId || "")).filter(Boolean))];
  const [events, templates] = await Promise.all([
    eventIds.length ? Event.find({ _id: { $in: eventIds } }).select("_id").lean() : [],
    templateIds.length ? Template.find({ _id: { $in: templateIds } }).select("_id").lean() : [],
  ]);
  const liveEvents = new Set(events.map((e) => String(e._id)));
  const liveTemplates = new Set(templates.map((t) => String(t._id)));

  const orphans = docs.filter((d) => {
    const ev = d.eventId ? String(d.eventId) : "";
    const tp = d.templateId ? String(d.templateId) : "";
    if (!ev && !tp) return true;
    if (ev && !liveEvents.has(ev)) return true;
    if (tp && !liveTemplates.has(tp)) return true;
    return false;
  }).slice(0, 50); // deletion batch bounded — object storage calls dominate cost
  if (!orphans.length) return { scanned: docs.length, purged: 0 };

  // Revalidate parent existence immediately before deletion: the batch above
  // is seconds old, and a same-tick restore/creation must not be raced.
  const recheckEvents = [...new Set(orphans.map((d) => String(d.eventId || "")).filter(Boolean))];
  const recheckTemplates = [...new Set(orphans.map((d) => String(d.templateId || "")).filter(Boolean))];
  const [events2, templates2] = await Promise.all([
    recheckEvents.length ? Event.find({ _id: { $in: recheckEvents } }).select("_id").lean() : [],
    recheckTemplates.length ? Template.find({ _id: { $in: recheckTemplates } }).select("_id").lean() : [],
  ]);
  const live2 = new Set([...events2, ...templates2].map((x) => String(x._id)));
  const confirmed = orphans.filter((d) => {
    const ev = d.eventId ? String(d.eventId) : "";
    const tp = d.templateId ? String(d.templateId) : "";
    return (!ev || !live2.has(ev)) && (!tp || !live2.has(tp));
  });
  if (!confirmed.length) return { scanned: docs.length, purged: 0 };

  await Promise.all(confirmed.map((d) => removeStoredObject(d.url)));
  await FileDoc.deleteMany({ _id: { $in: confirmed.map((d) => d._id) } });
  return { scanned: docs.length, purged: confirmed.length };
}
