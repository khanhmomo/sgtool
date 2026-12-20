import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, FileDoc, Template } from "@/lib/models";
import { requireUser } from "@/auth";
import { storeFile } from "@/lib/storage";
import { serializeFile } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";
import { bufferRequest, captureError } from "@/lib/telemetry";

// GET /api/files?eventId= | ?templateId= | (none = all mine)
async function GET_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const eventId = url.searchParams.get("eventId");
  const templateId = url.searchParams.get("templateId");

  await connectDB();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const filter: any = { ownerId: user.id };
  if (eventId) filter.eventId = eventId;
  if (templateId) filter.templateId = templateId;
  const files = await FileDoc.find(filter).sort({ createdAt: -1 }).lean();
  return NextResponse.json({ files: files.map(serializeFile) });
}

// POST /api/files — multipart upload. Fields: file, eventId?, templateId?, category?, description?
async function POST_handler(req: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  const eventId = String(form?.get("eventId") || "");
  const templateId = String(form?.get("templateId") || "");
  const category = String(form?.get("category") || "other");
  const hidden = form?.get("hidden") === "1";
  const description = String(form?.get("description") || "");

  await connectDB();

  // A file belongs to exactly one parent — accepting both would let an
  // unverified template reference ride along on a verified event (or the
  // reverse), bypassing the parent authorization below.
  if (eventId && templateId) {
    return NextResponse.json({ error: "Attach the file to an event or a template, not both" }, { status: 400 });
  }

  // Ownership check on the parent entity
  if (eventId) {
    // Owner, a co-leader (teamLeaders), or an admin may attach files to the event
    const filter: Record<string, unknown> = { _id: eventId };
    if (user.role !== "admin") {
      filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
    }
    const ev = await Event.findOne(filter).select("_id");
    if (!ev) return NextResponse.json({ error: "Event not found" }, { status: 404 });
  } else if (templateId) {
    const tp = await Template.findOne({ _id: templateId, ownerId: user.id }).select("_id");
    if (!tp) return NextResponse.json({ error: "Template not found" }, { status: 404 });
  }

  // upload processing telemetry — measures the actual storage write, not
  // just the request. Failure categories distinguish invalid-file (422)
  // from storage-service failures so ops can tell them apart.
  const upStart = performance.now();
  let stored;
  try {
    stored = await storeFile(file);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "upload failed";
    bufferRequest({
      ts: new Date(), route: "upload:/api/files", method: "POST", status: 422,
      durMs: performance.now() - upStart, ok: false, kind: "stage" as never, eventId,
    });
    captureError({ message: msg, category: "upload", severity: "warning", route: "/api/files", eventId });
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Upload failed. Please try again." },
      { status: 422 }
    );
  }
  bufferRequest({
    ts: new Date(), route: "upload:/api/files", method: "POST", status: 201,
    durMs: performance.now() - upStart, ok: true, kind: "stage" as never, eventId,
    bytes: file.size,
  } as Parameters<typeof bufferRequest>[0]);

  const doc = await FileDoc.create({
    eventId: eventId || undefined,
    templateId: templateId || undefined,
    ownerId: user.id,
    url: stored.url,
    filename: stored.filename,
    mime: stored.mime,
    size: stored.size,
    category: ["map", "briefing", "venue", "hotel", "scouting", "other"].includes(category)
      ? category
      : "other",
    description,
    hidden,
    uploadedBy: user.acronym,
  });

  return NextResponse.json({ file: serializeFile(doc) }, { status: 201 });
}

export const GET = withTelemetry("/api/files", GET_handler);
export const POST = withTelemetry("/api/files", POST_handler);
