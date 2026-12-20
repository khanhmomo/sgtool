import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event, CameraCheckSubmission, CameraCheckLock } from "@/lib/models";
import { analyzeCameraCheck, type CameraCheckAnalysis } from "@/lib/camera-check-ai";
import { specForBrandModel } from "@/lib/camera-specs";
import { acceptableChallengeCodes } from "@/lib/challenge-code";
import { storeFile, r2KeyFromUrl, r2Delete } from "@/lib/storage";
import { withTelemetry } from "@/lib/api-telemetry";
import { rateLimit, clientIp } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ slug: string }> };

export const maxDuration = 60;

// POST /api/public/camera-check/[slug] — photographer check-in from the public
// event page. No auth: the unguessable share slug is the capability. Multipart:
//   acronym, cameraCount
//   per camera i: brand_i, model_i, purpose_i, photos_i (1-3 images)
async function POST_handler(req: Request, ctx: Ctx) {
  const { slug } = await ctx.params;

  // Abuse damping: each submission costs storage + up to 5 AI analyses.
  // Venue teams often share one NAT/public IP, so a fixed small per-IP quota
  // false-positive-blocks exactly the legitimate race-morning burst it is
  // meant to protect. Load the roster first and scale the per-event allowance
  // to the roster: initial submission plus two correction retries per person.
  // This remains bounded abuse damping, not a hard security boundary.
  const contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > 90 * 1024 * 1024) {
    return NextResponse.json({ error: "Upload too large" }, { status: 413 });
  }

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json({ error: "Camera check is temporarily unavailable" }, { status: 500 });
  }

  await connectDB();
  const event = await Event.findOne({ shareSlug: slug });
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const rosterSize = Array.isArray(event.photographers) ? event.photographers.length : 0;
  const eventIpLimit = Math.min(360, Math.max(10, rosterSize * 3));
  if (!rateLimit(`cc:${clientIp(req)}:${slug}`, eventIpLimit, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "Too many submissions — please try again later" }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid form data" }, { status: 400 });

  const acronym = String(form.get("acronym") || "").trim().toUpperCase();
  const cameraCount = Number(form.get("cameraCount") || 0);

  if (!acronym) return NextResponse.json({ error: "Please enter your acronym" }, { status: 400 });
  if (!Number.isInteger(cameraCount) || cameraCount < 1 || cameraCount > 5) {
    return NextResponse.json({ error: "1–5 cameras required" }, { status: 400 });
  }

  // Acronym must match a roster member — otherwise the TL can't link the submission
  const roster = (event.photographers || []) as { id: string; acronym?: string; acronymAuto?: boolean }[];
  const match = roster.find((p) => (p.acronym || "").toUpperCase() === acronym && !p.acronymAuto);
  if (!match) {
    return NextResponse.json(
      { error: `Acronym "${acronym}" is not on the team list — check spelling or ask your team leader` },
      { status: 400 }
    );
  }

  // per-photographer cooldown — a legitimate photographer submits once per
  // event; resubmission within two minutes means a mistake or abuse
  const recent = await CameraCheckSubmission.findOne({
    source: String(event._id), acronym, createdAt: { $gte: new Date(Date.now() - 2 * 60 * 1000) },
  }).select("_id").lean();
  if (recent) {
    return NextResponse.json({ error: "A submission was just received — wait a moment before retrying" }, { status: 429 });
  }

  const eventLocation = [event.location, event.country].filter(Boolean).join(", ") || undefined;

  interface CamWork {
    brand: string;
    model: string;
    purpose: "hand" | "ls";
    photos: { url: string; filename: string; mime: string; size: number }[];
    analysis: CameraCheckAnalysis | null;
    coreDone: boolean;
    error: string;
    _images: { data: Buffer; mime: string }[];
    _files: File[];
  }
  // Phase 1 (IA-08): validate EVERY camera and buffer its images before any
  // object is stored. Returning a 400 for camera 3 must not strand camera 1's
  // already-uploaded objects in storage.
  const cameras: CamWork[] = [];
  for (let i = 0; i < cameraCount; i++) {
    const brand = String(form.get(`brand_${i}`) || "").trim();
    const model = String(form.get(`model_${i}`) || "").trim();
    const purpose = String(form.get(`purpose_${i}`) || "hand") === "ls" ? "ls" : "hand";
    const files = form.getAll(`photos_${i}`).filter((f): f is File => f instanceof File);

    if (!brand || !model) {
      return NextResponse.json({ error: `Camera ${i + 1}: brand and model are required` }, { status: 400 });
    }
    if (!files.length) {
      return NextResponse.json({ error: `Camera ${i + 1}: at least one photo is required` }, { status: 400 });
    }
    if (files.length > 3) {
      return NextResponse.json({ error: `Camera ${i + 1}: maximum 3 photos` }, { status: 400 });
    }

    const images = [];
    for (const file of files) {
      if (!file.type.startsWith("image/")) {
        return NextResponse.json({ error: `Camera ${i + 1}: ${file.name} is not an image` }, { status: 400 });
      }
      if (file.size > 15 * 1024 * 1024) {
        return NextResponse.json({ error: `Camera ${i + 1}: ${file.name} is too large` }, { status: 400 });
      }
      images.push({ file, data: Buffer.from(await file.arrayBuffer()), mime: file.type || "image/jpeg" });
    }

    cameras.push({
      brand,
      model,
      purpose,
      photos: [],
      analysis: null,
      coreDone: false,
      error: "",
      // buffers kept in memory for the analysis pass
      _images: images.map((img) => ({ data: img.data, mime: img.mime })),
      _files: images.map((img) => img.file),
    });
  }

  // Atomic per-photographer submission lock (IA-08): without it, two
  // concurrent requests both pass the cooldown read before either persists,
  // double-spending storage and AI analysis. The lock document is unique per
  // (event, acronym) and expires even if the holder crashes mid-analysis.
  // Mongoose builds auto-indexes asynchronously; the unique (source, acronym)
  // index is what makes the upsert race below atomic, so await it explicitly
  // once per process before relying on it.
  if (!(globalThis as { _ccLockIndex?: Promise<unknown> })._ccLockIndex) {
    (globalThis as { _ccLockIndex?: Promise<unknown> })._ccLockIndex = CameraCheckLock.ensureIndexes().catch((e) => {
      (globalThis as { _ccLockIndex?: Promise<unknown> })._ccLockIndex = undefined;
      throw e;
    });
  }
  await (globalThis as { _ccLockIndex?: Promise<unknown> })._ccLockIndex;

  const lockToken = crypto.randomUUID();
  const LOCK_MS = 120 * 1000;
  let lockHeld = false;
  const lockStarted = Date.now();
  for (;;) {
    const now = Date.now();
    try {
      const doc = await CameraCheckLock.findOneAndUpdate(
        { source: String(event._id), acronym, expiresAt: { $lt: new Date(now) } },
        { $set: { source: String(event._id), acronym, token: lockToken, expiresAt: new Date(now + LOCK_MS) } },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
      ).lean();
      if (doc) { lockHeld = true; break; }
    } catch (e) {
      if ((e as { code?: number })?.code !== 11000) throw e;
    }
    if (Date.now() - lockStarted > 3000) break;
    await new Promise((r) => setTimeout(r, 75));
  }
  if (!lockHeld) {
    return NextResponse.json({ error: "A submission was just received — wait a moment before retrying" }, { status: 429 });
  }

  try {
    // Re-check the cooldown INSIDE the lock: a submission that completed just
    // before this request acquired the lock is otherwise invisible to the
    // earlier unlocked read.
    const recentLocked = await CameraCheckSubmission.findOne({
      source: String(event._id), acronym, createdAt: { $gte: new Date(Date.now() - 2 * 60 * 1000) },
    }).select("_id").lean();
    if (recentLocked) {
      return NextResponse.json({ error: "A submission was just received — wait a moment before retrying" }, { status: 429 });
    }

    // Phase 2: store photos only after every camera passed validation. If a
    // later failure aborts the submission, only this attempt's own objects are
    // removed again — never anything referenced by an existing submission.
    const attemptUrls: string[] = [];
    try {
      for (const cam of cameras) {
        for (const file of cam._files) {
          const stored = await storeFile(file);
          attemptUrls.push(stored.url);
          cam.photos.push(stored);
        }
      }
    } catch (e) {
      await Promise.all(attemptUrls.map(async (u) => {
        const key = r2KeyFromUrl(u);
        if (key) await r2Delete(key).catch(() => {});
      }));
      throw e;
    }


  // Validate every camera synchronously and in parallel — the photographer is
  // standing there waiting, and fast feedback is what makes auto-accept safe:
  // problems get fixed and reshot on the spot.
  const analyzed = await Promise.all(
    cameras.map(async (cam) => {
      let analysis: CameraCheckAnalysis | null = null;
      let error = "";
      try {
        analysis = await analyzeCameraCheck(cam._images, specForBrandModel(cam.brand, cam.model), {
          eventLocation,
          manualSpec: true,
          challengeCodes: acceptableChallengeCodes(event.shareSlug || String(event._id)),
        });
      } catch (e) {
        error = e instanceof Error ? e.message : "Analysis failed";
      }
      return {
        brand: cam.brand, model: cam.model, purpose: cam.purpose, photos: cam.photos,
        analysis,
        // auto-accept only when literally every emitted check is green —
        // warnings, unknowns and non-core failures all hold the camera back
        coreDone: analysis?.overall === "pass",
        error,
      };
    })
  );

  const allDone = analyzed.length > 0 && analyzed.every((c) => c.coreDone);
  const anyFail = analyzed.some(
    (c) => c.error || c.analysis?.overall === "fail" || c.analysis?.overall === "retake"
  );

  // Three-way outcome:
  //  - every camera fully clean          → auto-accept, nobody reviews anything
  //  - clear failures somewhere          → auto-deny with the fix-list as the
  //    reason; the photographer was already told on the spot, so no email
  //  - warnings/ambiguities only         → stays pending for the TL — these are
  //    the cases a human genuinely needs to judge
  const failedDetails = analyzed
    .flatMap((c, i) => {
      const fails = (c.analysis?.checks || []).filter((ch) => ch.status === "fail");
      if (c.error) return [`Camera ${i + 1} (${c.brand} ${c.model}): analysis failed — ${c.error}`];
      return fails.map((f) => `Camera ${i + 1} (${c.brand} ${c.model}): ${f.detail}`);
    })
    .slice(0, 12);
  const review = allDone
    ? { status: "accepted", reason: "", by: "auto", at: Date.now(), wasAccepted: true }
    : anyFail
      ? { status: "denied", reason: failedDetails.join("\n").slice(0, 2000), by: "auto", at: Date.now() }
      : { status: "pending", reason: "", by: "", at: 0 };

    let doc;
    try {
      doc = await CameraCheckSubmission.create({
        acronym,
        source: String(event._id),
        photographerId: match.id,
        eventLocation: eventLocation || "",
        cameras: analyzed,
        allDone,
        review,
      });
    } catch (e) {
      // Persistence failed after uploads — remove only this attempt's objects.
      await Promise.all(cameras.flatMap((c) => c.photos).map(async (p) => {
        const key = r2KeyFromUrl(p.url);
        if (key) await r2Delete(key).catch(() => {});
      }));
      throw e;
    }

    return NextResponse.json({
      ok: true,
      submissionId: String(doc._id),
      allDone,
      cameras: analyzed.map((c) => ({
        brand: c.brand,
        model: c.model,
        purpose: c.purpose,
        coreDone: c.coreDone,
        error: c.error,
        analysis: c.analysis
          ? {
              overall: c.analysis.overall,
              summary: c.analysis.summary,
              checks: c.analysis.checks,
            }
          : null,
      })),
    });
  } finally {
    // Release only our own acquisition — never another holder's lock.
    await CameraCheckLock.deleteMany({ source: String(event._id), acronym, token: lockToken }).catch(() => {});
  }
}

export const POST = withTelemetry("/api/public/camera-check/[slug]", POST_handler);
