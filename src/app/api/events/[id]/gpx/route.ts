import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, FileDoc } from "@/lib/models";
import { requireUser } from "@/auth";
import { parseGpx } from "@/lib/gpx";
import { storeFile } from "@/lib/storage";
import { serializeEvent, serializeFile } from "@/lib/serialize";
import { withTelemetry } from "@/lib/api-telemetry";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/events/:id/gpx — upload a GPX course file, parse it, store on event
async function POST_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  await connectDB();
  const filter: Record<string, unknown> = { _id: id };
  if ((user as { role?: string }).role !== "admin") {
    filter.$or = [{ ownerId: user.id }, { teamLeaders: user.id }];
  }
  const event = await Event.findOne(filter);
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No GPX file provided" }, { status: 400 });
  }
  if (!/\.gpx$/i.test(file.name) && !/xml|gpx/i.test(file.type)) {
    return NextResponse.json({ error: "Please upload a .gpx file" }, { status: 400 });
  }
  // Reject before reading the body into memory — file.text() below buffers it
  // whole, and the XML parse cost scales with size. Real courses are << 5 MB.
  if (file.size > 25 * 1024 * 1024) {
    return NextResponse.json({ error: "GPX file too large (25 MB maximum)" }, { status: 413 });
  }

  const merge = form?.get("merge") === "1";

  const text = await file.text();
  let course;
  try {
    course = parseGpx(text, file.name);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Unable to parse GPX file." },
      { status: 422 }
    );
  }

  const now = new Date().toISOString();
  if (merge) {
    // Fully atomic merge, safe even for the first concurrent uploads:
    //  1) conditionally initialize an empty course only if none exists —
    //     the `course: null` filter matches exactly one racer, so no
    //     already-written course is ever clobbered
    //  2) unconditional atomic $push of this file's legs
    // A document-level read-modify-write here silently lost legs under
    // concurrent uploads (verified in concurrency testing).
    if (!event.course?.legs?.length) {
      await Event.updateOne(
        { _id: id, $or: [{ course: null }, { course: { $exists: false } }, { "course.legs": { $size: 0 } }] },
        { $set: { course: { legs: [], fileName: file.name, updatedAt: now } } }
      );
    }
    const baseName = event.course?.fileName || file.name;
    await Event.updateOne(
      { _id: id },
      {
        $push: { "course.legs": { $each: course.legs } },
        $set: {
          "course.fileName": baseName.includes(file.name) ? baseName : `${baseName} + ${file.name}`,
          "course.updatedAt": now,
        },
      }
    );
    event.course = {
      legs: [...(event.course?.legs || []), ...course.legs],
      fileName: baseName.includes(file.name) ? baseName : `${baseName} + ${file.name}`,
      updatedAt: now,
    };
  } else {
    await Event.updateOne({ _id: id }, { $set: { course } });
    event.course = course;
  }

  // Also keep the raw file in storage so teammates can download it
  let fileDoc = null;
  try {
    const stored = await storeFile(file);
    fileDoc = await FileDoc.create({
      eventId: event._id,
      ownerId: user.id,
      url: stored.url,
      filename: stored.filename,
      mime: "application/gpx+xml",
      size: stored.size,
      category: "map",
      description: "GPX course file",
      uploadedBy: user.acronym,
    });
  } catch (e) {
    console.error("gpx store", e); // course still saved — non-fatal
  }

  return NextResponse.json({
    event: serializeEvent(event),
    file: fileDoc ? serializeFile(fileDoc) : null,
  });
}

export const POST = withTelemetry("/api/events/[id]/gpx", POST_handler);
