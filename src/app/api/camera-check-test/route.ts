import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { connectDB } from "@/lib/db";
import { CameraCheckSubmission } from "@/lib/models";
import { analyzeCameraCheck, type CameraCheckAnalysis } from "@/lib/camera-check-ai";
import { specForBrandModel } from "@/lib/camera-specs";
import { storeFile } from "@/lib/storage";
import { withTelemetry } from "@/lib/api-telemetry";
import { cameraCheckTestEnabled } from "@/lib/dev-tools";

// POST /api/camera-check-test — one photographer check-in, multipart:
//   acronym, cameraCount, eventLocation?
//   per camera i: brand_i, model_i, purpose_i, photos_i (1-3 images)
// Validates every camera, persists photos + analyses as one submission.
async function POST_handler(req: Request) {
  if (!cameraCheckTestEnabled()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // even when enabled, test submissions burn real AI quota — damp abuse
  const { rateLimit, clientIp } = await import("@/lib/rate-limit");
  if (!rateLimit(`cct:${user.id}:${clientIp(req)}`, 20, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "Too many test submissions — try again later" }, { status: 429 });
  }

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not configured on the server" }, { status: 500 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Invalid form data" }, { status: 400 });

  const acronym = String(form.get("acronym") || "").trim().toUpperCase();
  const cameraCount = Number(form.get("cameraCount") || 0);
  const eventLocation = String(form.get("eventLocation") || "") || undefined;

  if (!acronym) return NextResponse.json({ error: "Acronym is required" }, { status: 400 });
  if (!cameraCount || cameraCount < 1 || cameraCount > 5) {
    return NextResponse.json({ error: "1–5 cameras required" }, { status: 400 });
  }

  await connectDB();

  const cameras = [];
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
        return NextResponse.json({ error: `Camera ${i + 1}: ${file.name} is too large (max 15MB)` }, { status: 400 });
      }
      images.push({ file, data: Buffer.from(await file.arrayBuffer()), mime: file.type || "image/jpeg" });
    }

    // Persist photos first — TL review needs them even if AI analysis fails
    const photos = [];
    for (const img of images) {
      const stored = await storeFile(img.file);
      photos.push(stored);
    }

    let analysis: CameraCheckAnalysis | null = null;
    let error = "";
    try {
      analysis = await analyzeCameraCheck(
        images.map((img) => ({ data: img.data, mime: img.mime })),
        specForBrandModel(brand, model),
        { eventLocation, manualSpec: true }
      );
    } catch (e) {
      error = e instanceof Error ? e.message : "Analysis failed";
    }

    // Core pass criteria: clock sync, date, auto white balance, JPEG only
    const CORE = ["time", "date", "wb", "format"];
    const coreDone =
      !!analysis && CORE.every((key) => analysis.checks.find((c) => c.key === key)?.status === "pass");

    cameras.push({ brand, model, purpose, photos, analysis, coreDone, error });
  }

  const allDone = cameras.length > 0 && cameras.every((c) => c.coreDone);

  const doc = await CameraCheckSubmission.create({
    acronym,
    source: "test",
    cameras,
    allDone,
  });

  return NextResponse.json({
    submissionId: String(doc._id),
    allDone,
    cameras: cameras.map((c) => ({
      brand: c.brand,
      model: c.model,
      purpose: c.purpose,
      coreDone: c.coreDone,
      error: c.error,
      analysis: c.analysis,
    })),
  });
}

export const POST = withTelemetry("/api/camera-check-test", POST_handler);
