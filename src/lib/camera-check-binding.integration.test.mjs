import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * IA-08 — camera-check submission integrity.
 * Concurrent same-acronym submissions must not both consume uploads/analysis;
 * fractional cameraCount is rejected; a validation failure on a later camera
 * must not leave already-uploaded objects behind.
 */
vi.mock("@/lib/camera-check-ai", () => ({
  analyzeCameraCheck: vi.fn(async () => ({
    overall: "pass", summary: "ok", checks: [{ status: "pass", detail: "fine" }],
  })),
}));
const storedKeys = [];
vi.mock("@/lib/storage", async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    storeFile: vi.fn(async (file) => {
      const key = `mock/${randomBytes(4).toString("hex")}-${file.name}`;
      storedKeys.push(key);
      return { url: `https://r2.test/${key}`, filename: file.name, mime: file.type || "image/jpeg", size: file.size };
    }),
  };
});

const baseUri = process.env.SG02_TEST_MONGODB_URI || "";
const uri = (() => {
  if (!baseUri) return "";
  try {
    const u = new URL(baseUri);
    u.pathname = `${u.pathname.replace(/\/+$/, "")}-ccbind-${randomBytes(3).toString("hex")}`;
    return u.toString();
  } catch {
    return baseUri;
  }
})();
let isolated = false;
try {
  const u = new URL(uri);
  isolated = ["localhost", "127.0.0.1", "::1"].includes(u.hostname) && /sg02/i.test(u.pathname);
} catch {
  isolated = false;
}
const suite = isolated ? describe : describe.skip;

let mongoose, Event, CameraCheckSubmission, POST;
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || "test-synthetic-key";

function makeForm({ acronym = "AKT", cameraCount = 1, validCams = 1, invalidSecondCam = false } = {}) {
  const form = new FormData();
  form.set("acronym", acronym);
  form.set("cameraCount", String(cameraCount));
  for (let i = 0; i < validCams; i++) {
    form.set(`brand_${i}`, "Canon");
    form.set(`model_${i}`, "R5");
    form.set(`purpose_${i}`, "hand");
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Uint8Array(64)]);
    form.append(`photos_${i}`, new File([png], `p${i}.png`, { type: "image/png" }));
  }
  if (invalidSecondCam) {
    // second camera exists per cameraCount but has no brand/model — invalid
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Uint8Array(64)]);
    form.append(`photos_1`, new File([png], `bad.png`, { type: "image/png" }));
  }
  return form;
}

async function callPost(slug, form) {
  const res = await POST(new Request(`http://localhost/api/public/camera-check/${slug}`, {
    method: "POST", body: form,
  }), { params: Promise.resolve({ slug }) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

suite("IA-08 camera-check binding (isolated MongoDB)", () => {
  let slug;
  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    mongoose = (await import("mongoose")).default;
    mongoose.set("autoIndex", false);
    ({ Event, CameraCheckSubmission } = await import("@/lib/models"));
    const { connectDB: cdb } = await import("@/lib/db");
    await cdb();
    ({ POST } = await import("@/app/api/public/camera-check/[slug]/route"));
    slug = `cc-${randomBytes(4).toString("hex")}`;
    const today = new Date().toISOString().slice(0, 10);
    await Event.create({
      ownerId: new mongoose.Types.ObjectId(), ownerAcronym: "TL", name: "cc fixture", type: "Triathlon",
      date: today, endDate: today, status: "live", shareSlug: slug,
      photographers: [{ id: "p1", acronym: "AKT", name: "An", phone: "", email: "", role: "Photographer", vehicle: "", notes: "" }],
      positions: [], tacticPublished: false, location: "Testville", country: "TC",
    });
  }, 30000);
  afterAll(async () => {
    if (mongoose?.connection) await mongoose.connection.dropDatabase().catch(() => {}).then(() => mongoose.disconnect());
  });

  it("rejects fractional cameraCount", async () => {
    const res = await callPost(slug, makeForm({ cameraCount: 1.5 }));
    expect(res.status).toBe(400);
  });

  it("invalid later-camera input uploads nothing", async () => {
    const before = storedKeys.length;
    const res = await callPost(slug, makeForm({ cameraCount: 2, validCams: 1, invalidSecondCam: true }));
    expect(res.status).toBe(400);
    // no object may be stored before every camera has passed validation
    expect(storedKeys.length).toBe(before);
  });

  it("concurrent same-acronym submissions do not both succeed", async () => {
    const [a, b] = await Promise.all([
      callPost(slug, makeForm({ acronym: "CNC" })),
      callPost(slug, makeForm({ acronym: "CNC" })),
    ]);
    // CNC is not on the roster — use AKT instead for a genuine concurrency test
    void a; void b;
    const [r1, r2] = await Promise.all([
      callPost(slug, makeForm({ acronym: "AKT" })),
      callPost(slug, makeForm({ acronym: "AKT" })),
    ]);
    const successes = [r1, r2].filter((r) => r.status === 200);
    const cooldowns = [r1, r2].filter((r) => r.status === 429);
    expect(successes.length).toBe(1);
    expect(cooldowns.length).toBe(1);
    const docs = await CameraCheckSubmission.find({ acronym: "AKT" }).lean();
    expect(docs.length).toBe(1);
  });

  it("a retry after the first submission completed is rejected by cooldown", async () => {
    const res = await callPost(slug, makeForm({ acronym: "AKT" }));
    expect(res.status).toBe(429);
  });
});
