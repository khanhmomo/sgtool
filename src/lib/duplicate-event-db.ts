/**
 * SG-09 — database side of event duplication: ownership verification,
 * idempotent creation, file-object cloning and reference rewriting.
 * Pure transformation lives in duplicate-event.ts; lifecycle reconciliation
 * and cache invalidation stay in the API route.
 */
import crypto from "crypto";
import { Event, FileDoc } from "@/lib/models";
import { buildDuplicatedEvent, rewriteUrls, stripUrlRefs, type DuplicateOptions } from "@/lib/duplicate-event";
import { copyStoredObject, r2ConfigurationState } from "@/lib/storage";

export interface DuplicateInput extends DuplicateOptions {
  mutationId: string;
}

export type DuplicateOutcome =
  | { ok: true; eventId: string; retried: boolean; sourceName: string; summary: Record<string, unknown> | null }
  | { ok: false; status: number; error: string };

/** File-host prefixes copied content is scanned for. */
function filePrefixes(): string[] {
  const base = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  return ["/uploads/", base ? `${base}/` : ""].filter(Boolean);
}

export async function loadOwnedSource(id: string, user: { id: string; role?: string }) {
  const filter: Record<string, unknown> = { _id: id };
  if (user.role !== "admin") {
    filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  }
  return Event.findOne(filter).lean();
}

/**
 * Duplicate the source event for `user`. Idempotent by mutationId: retries
 * and lost same-mutation races return the originally created event.
 * Requires connectDB() to have run already.
 */
export async function duplicateEventInDb(
  sourceId: string,
  user: { id: string; acronym?: string; role?: string },
  input: DuplicateInput,
): Promise<DuplicateOutcome> {
  const src = await loadOwnedSource(sourceId, user);
  if (!src) return { ok: false, status: 404, error: "Event not found" };

  const prior = await Event.findOne({ duplicateMutationId: input.mutationId }).select("_id").lean();
  if (prior) {
    return { ok: true, eventId: String(prior._id), retried: true, sourceName: String(src.name || ""), summary: null };
  }

  const { doc, summary, fileUrls } = buildDuplicatedEvent(src, {
    name: input.name,
    date: input.date,
    endDate: input.endDate || input.date,
    sections: input.sections,
  }, filePrefixes());

  // Clone referenced file objects so the new event never shares a physical
  // object with the source — deleting either event's files cannot break the
  // other. References whose objects cannot be copied are dropped, never left
  // pointing at the source's storage.
  const r2state = r2ConfigurationState();
  const urlMap = new Map<string, string>();
  const clonedFiles: {
    eventId: unknown; ownerId: unknown; url: string; filename: string; mime: string;
    size: number; category: string; description: string; hidden: boolean; uploadedBy: string;
  }[] = [];
  let droppedFileRefs = 0;
  const failedUrls = new Set<string>();
  if (fileUrls.length) {
    const srcFiles = await FileDoc.find({ eventId: src._id, url: { $in: fileUrls } }).lean();
    const byUrl = new Map(srcFiles.map((f) => [f.url as string, f]));
    for (const oldUrl of fileUrls) {
      const meta = byUrl.get(oldUrl);
      // Same-host objects are publicly served by URL, so cloning their bytes
      // grants no new access — and a private copy is strictly safer than a
      // cross-event shared reference. Foreign-host links are never collected
      // in the first place (prefix scan), they simply remain external links.
      const r2base = `${(process.env.R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "")}/`;
      const ours = !!meta || (r2state === "configured" && oldUrl.startsWith(r2base)) || oldUrl.startsWith("/uploads/");
      if (!ours) { droppedFileRefs++; failedUrls.add(oldUrl); continue; }
      const filename = (meta?.filename as string) || oldUrl.split("/").pop() || "file";
      const copied = await copyStoredObject(oldUrl, filename, (meta?.mime as string) || "");
      if (!copied) { droppedFileRefs++; failedUrls.add(oldUrl); continue; }
      urlMap.set(oldUrl, copied.url);
      clonedFiles.push({
        eventId: null, // filled after the event insert
        ownerId: user.id,
        url: copied.url,
        filename,
        mime: copied.mime,
        size: copied.size,
        category: (meta?.category as string) || "other",
        description: (meta?.description as string) || "",
        hidden: meta ? !!meta.hidden : true,
        uploadedBy: user.acronym || "",
      });
    }
  }
  if (droppedFileRefs) {
    summary.warnings.push(`${droppedFileRefs} file reference${droppedFileRefs === 1 ? "" : "s"} could not be copied and ${droppedFileRefs === 1 ? "was" : "were"} removed.`);
  }
  if (urlMap.size) Object.assign(doc, rewriteUrls(doc, urlMap));
  if (failedUrls.size) Object.assign(doc, stripUrlRefs(doc, failedUrls));

  let created;
  try {
    created = await Event.create({
      ...doc,
      ownerId: user.id,
      ownerAcronym: user.acronym || "",
      teamLeaders: [], // previous permissions never carry over implicitly
      status: "planning",
      shareSlug: crypto.randomBytes(16).toString("hex"),
      duplicatedFrom: src._id,
      duplicateMutationId: input.mutationId,
    });
  } catch (e) {
    // Lost a same-mutation race — the winner's insert committed first.
    if ((e as { code?: number })?.code === 11000) {
      const winner = await Event.findOne({ duplicateMutationId: input.mutationId }).select("_id").lean();
      if (winner) return { ok: true, eventId: String(winner._id), retried: true, sourceName: String(src.name || ""), summary: null };
    }
    throw e;
  }

  if (clonedFiles.length) {
    await FileDoc.insertMany(clonedFiles.map((f) => ({ ...f, eventId: created._id })));
  }

  return {
    ok: true,
    eventId: String(created._id),
    retried: false,
    sourceName: String(src.name || ""),
    summary: { ...summary, clonedFiles: clonedFiles.length, droppedFileRefs },
  };
}
