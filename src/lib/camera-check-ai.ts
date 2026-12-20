// AI-assisted camera-check validation.
// Pipeline: vision model EXTRACTS structured observations from the phone
// photos → deterministic code VALIDATES them against the camera spec.
// The model never decides pass/fail itself.

import { CameraSpec, specForDetection } from "@/lib/camera-specs";
import { normalizeChallengeInput } from "@/lib/challenge-code";
import { loadtestFaults, loadtestMocksEnabled } from "@/lib/loadtest-mocks";

export interface CameraCheckImageInput {
  data: Buffer;
  mime: string;
}

export interface CameraCheckExtraction {
  images: {
    index: number;
    type: "playback" | "settings" | "other";
    legibility: "good" | "poor" | "unreadable";
    notes: string;
  }[];
  clockTime: string | null;
  clockDate: string | null;
  clockSource: string | null;
  clockLocation: string | null;
  /** The 5-character check-in code shown on the clock screen's white sticker. */
  challengeCode: string | null;
  /** AM/PM marker exactly as shown next to the clock time, if the screen uses
      12-hour format — conversion to 24h happens in code, never by the model. */
  clockMeridiem: "AM" | "PM" | null;
  cameraTime: string | null;
  cameraMeridiem: "AM" | "PM" | null;
  cameraTimePrecision: "seconds" | "minutes" | null;
  cameraDate: string | null;
  formatRaw: string | null;
  imageSize: string | null;
  /** Pixel dimensions of the selected size setting for the declared camera
      model, e.g. "4608x3072" — inferred from camera knowledge. */
  imageSizeDimensions: string | null;
  aspectRatio: string | null;
  whiteBalance: string | null;
  droSetting: string | null;
  colorProfileRaw: string | null;
  detectedBrand: string | null;
  detectedModel: string | null;
  confidence: Record<string, number>;
}

export type CheckStatus = "pass" | "warn" | "fail" | "unknown";

export interface CameraCheckResult {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface CameraCheckAnalysis {
  extraction: CameraCheckExtraction;
  checks: CameraCheckResult[];
  overall: "pass" | "review" | "fail" | "retake";
  /** True when every core check passed — qualifies for auto-acceptance. */
  corePass: boolean;
  summary: string;
  model: string;
  specLabel: string;
  modelMatched: boolean;
}

function buildPrompt(spec: CameraSpec): string {
  return `You are analyzing phone photos of a digital camera's rear LCD screen. A photographer is proving their camera is correctly configured for an event ("camera check"). They photographed a clock website (like time.is) WITH the camera, then used their phone to photograph the camera screen showing that photo in playback mode, plus possibly a second photo of the camera's shooting-settings screen.

You receive one or more phone photos belonging to ONE submission. Analyze ALL of them together and extract structured data.

Key things to look for:
1. In the photo shown on the camera screen (playback): a clock/website time display (e.g. time.is) showing HH:MM:SS and often a date. Extract as clockTime/clockDate. CRITICAL: copy the time digits EXACTLY as displayed — do NOT convert between 12h and 24h, do not reformat. If an AM or PM marker is visible near the time, report it separately as clockMeridiem; if the display is 24-hour or no marker is visible, use null.
2. The camera's OWN playback overlay: usually bottom or top of screen — a date and time the photo was taken (may be 12h with AM/PM). Extract as cameraTime/cameraDate — again copy the digits EXACTLY as shown with no conversion, and report a visible AM/PM marker as cameraMeridiem (null for 24-hour overlays). IMPORTANT: some cameras only display HH:MM without seconds. If seconds are visible in the camera overlay, set cameraTimePrecision to "seconds"; if the overlay shows only hours and minutes, set it to "minutes" and report cameraTime as HH:MM:00.
3. If the clock website shows a location or timezone (e.g. time.is shows "Time in Houston, Texas, United States now:"), extract that location text as clockLocation.
3b. The clock screen may show a small white sticker-like label reading "CHECK-IN CODE" with a 5-character code of capital letters and digits (e.g. K7M2X) — extract those 5 characters exactly as challengeCode. This is critical: read them carefully, character by character. If no such sticker is visible, use null.
4. Image quality/format indicators near the playback info — Sony shows things like "JSTD 14M" (JPEG standard 14 megapixels), "RAW", "R+J" etc. Extract the raw text as formatRaw, the size as imageSize, and aspect ratio like "3:2" as aspectRatio. IMPORTANT: using your knowledge of the declared camera model's image-size options, infer the pixel dimensions (width x height) that the visible size setting produces on this body — e.g. if a Sony A7 IV shows "14M" that is its M size at 4608x3072. Report as imageSizeDimensions like "4608x3072". If you don't know this camera's size options, use null — do not guess.
5. On shooting-settings screens: white balance (e.g. "AWB" possibly with an icon), DRO/D-R setting (e.g. "D-R OFF"), and any color/profile row (Sony creative look or picture profile values, often icon-based). Describe exactly what you see.
6. IGNORE exposure settings (shutter speed, aperture, ISO, exposure comp, focal length) — they are irrelevant test-photo settings. Do not report them except in imageNotes if helpful.
7. Identify the camera BRAND from the UI style and terminology — clues: "D-R"/"DRO" and "Creative Look" = Sony, "ALO" = Canon, "Active D-Lighting" = Nikon, file naming patterns, fonts and icon style. Report as detectedBrand. Only report detectedModel if there is concrete evidence (e.g. the model name is visibly written somewhere) — camera models of the same brand share near-identical UIs, so usually this must be null.

Classify each image: "playback" (reviewing a photo with overlay), "settings" (shooting info display), or "other". Rate legibility good/poor/unreadable.

The photographer DECLARES this camera is: ${spec.brand} ${spec.model}. They typed the model by hand, so it may be approximate (e.g. "A7v" meaning A7 V). Use this as context for interpreting brand-specific labels — but still report what you actually see, and if the screen UI clearly belongs to a different brand, report that brand in detectedBrand regardless.

Be conservative: if text is uncertain, still give your best reading but lower the confidence. If not visible at all, use null.

Respond with ONLY JSON matching this schema:
{
  "images": [{"index": 0, "type": "playback|settings|other", "legibility": "good|poor|unreadable", "notes": "short"}],
  "clockTime": "time digits exactly as displayed e.g. 12:34:58, or null",
  "clockMeridiem": "AM or PM if visible, else null",
  "clockDate": "YYYY-MM-DD or null",
  "clockSource": "e.g. time.is or null",
  "clockLocation": "location text shown on clock site e.g. Houston, Texas or null",
  "challengeCode": "the 5-character code from the white CHECK-IN CODE sticker e.g. K7M2X, or null",
  "cameraTime": "time digits exactly as displayed, or null",
  "cameraMeridiem": "AM or PM if visible, else null",
  "cameraTimePrecision": "seconds or minutes or null",
  "cameraDate": "YYYY-MM-DD or null",
  "formatRaw": "raw format/quality text e.g. JSTD or null",
  "imageSize": "e.g. 14M or null",
  "imageSizeDimensions": "pixel dimensions of that size on the declared body e.g. 4608x3072, or null if unknown",
  "aspectRatio": "e.g. 3:2 or null",
  "whiteBalance": "e.g. AWB or null",
  "droSetting": "raw DRO/D-R reading e.g. OFF or null",
  "colorProfileRaw": "describe the color/profile row exactly as seen, or null",
  "detectedBrand": "Sony/Canon/Nikon/Fujifilm/etc or null",
  "detectedModel": "only if explicitly visible, else null",
  "confidence": {"clockTime": 0.0, "cameraTime": 0.0, "cameraDate": 0.0, "format": 0.0, "imageSize": 0.0, "aspectRatio": 0.0, "whiteBalance": 0.0, "dro": 0.0, "colorProfile": 0.0}
}`;
}

// flash-lite: ~4s vs ~60s for flash-latest on two 1600px photos, same extraction quality.
const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";

// Accepted pixel dimensions for the image size setting: long edge must land
// near the team's ~4000px delivery target. Wide enough to include the discrete
// size steps of common bodies (e.g. Sony M ≈ 4608, smaller bodies ≈ 3600-4000),
// tight enough to reject full-resolution (6000px+) and small sizes.
export const SIZE_LONG_EDGE_MIN = 3500;
export const SIZE_LONG_EDGE_MAX = 4800;

// Core checks — the six that decide auto-acceptance. tz counts when emitted.
export const CORE_CHECK_KEYS = ["time", "tz", "challenge", "date", "format", "size", "wb", "profile"];

async function callGemini(images: CameraCheckImageInput[], spec: CameraSpec, opts: ValidateOptions = {}): Promise<CameraCheckExtraction> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not configured");

  if (loadtestMocksEnabled()) {
    const fault = loadtestFaults().gemini;
    if (fault === "timeout") await new Promise((r) => setTimeout(r, 8000));
    if (fault === "quota") throw new Error("Mock Gemini quota exhausted");
    if (fault === "rate-limit") throw new Error("System is busy — try again in a minute");
    if (fault) throw new Error(`Mock Gemini ${fault}`);
    const firstImageCount = Math.max(1, images.length);
    return {
      images: Array.from({ length: firstImageCount }, (_, index) => ({
        index,
        type: index === 0 ? "playback" : "settings",
        legibility: "good",
        notes: "deterministic isolated-test extraction",
      })),
      clockTime: "10:00:00",
      clockDate: "2026-12-20",
      clockSource: "mock-clock",
      clockLocation: opts.eventLocation || "mock event location",
      challengeCode: opts.challengeCodes?.[0] || null,
      clockMeridiem: null,
      cameraTime: "10:00:00",
      cameraMeridiem: null,
      cameraTimePrecision: "seconds",
      cameraDate: "2026-12-20",
      formatRaw: "JPEG STD 14M",
      imageSize: spec.jpegSize || "STD 14M",
      imageSizeDimensions: "4608x3072",
      aspectRatio: spec.aspectRatio || "3:2",
      whiteBalance: "AWB",
      droSetting: "OFF",
      colorProfileRaw: "NT",
      detectedBrand: spec.brand === "Auto" || spec.brand === "Other" ? "Sony" : spec.brand,
      detectedModel: null,
      confidence: {
        clockTime: 0.99, cameraTime: 0.99, cameraDate: 0.99, format: 0.99,
        imageSize: 0.99, aspectRatio: 0.99, whiteBalance: 0.99, dro: 0.99,
        colorProfile: 0.99, brand: 0.99,
      },
    };
  }

  const body = {
    contents: [
      {
        parts: [
          { text: buildPrompt(spec) },
          ...images.map((img) => ({
            inline_data: { mime_type: img.mime, data: img.data.toString("base64") },
          })),
        ],
      },
    ],
    generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
  };

  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000),
      }
    ).catch((e) => {
      lastErr = `Network error: ${e instanceof Error ? e.message : String(e)}`;
      return null;
    });
    if (!res) continue;
    if (res.status === 429) {
      lastErr = "System is busy — try again in a minute";
      continue;
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Gemini API error ${res.status}: ${txt.slice(0, 200)}`);
    }
    const json = await res.json();
    const text: string | undefined = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error("System returned no analysis");
    return JSON.parse(text) as CameraCheckExtraction;
  }
  throw new Error(lastErr || "System analysis failed");
}

function norm(s: string | null): string {
  return (s || "").toUpperCase().replace(/[\s\-_.]+/g, "");
}

/** Convert an extracted time to seconds-of-day in 24h, applying the AM/PM
    marker deterministically — 12 AM is hour 0, 12 PM is hour 12. Guards
    against a model that converted anyway despite instructions: a 13+ hour
    with a PM marker is already 24h, and AM is only adjusted at exactly 12. */
function toSec24(t: string | null, meridiem: "AM" | "PM" | null | undefined): number | null {
  if (!t) return null;
  const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  let h = Number(m[1]);
  if (meridiem === "AM" && h === 12) h = 0;
  else if (meridiem === "PM" && h < 12) h += 12;
  return h * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

/** 24h-normalized rendering of an extracted time, for check details. */
function fmt24(t: string | null, meridiem: "AM" | "PM" | null | undefined): string {
  if (!t) return "?";
  const sec = toSec24(t, meridiem);
  if (sec === null) return t;
  const h = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  const base = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  return meridiem ? `${base} (from ${t} ${meridiem})` : base;
}

function conf(extraction: CameraCheckExtraction, key: string): number {
  return extraction.confidence?.[key] ?? 0.5;
}


export interface ValidateOptions {
  /** Event location text, e.g. "Houston, TX" — matched against the location
   *  shown on the clock screen in the photo. */
  eventLocation?: string;
  /** Currently valid challenge codes (current + grace windows). When set,
   *  the freshness check runs — the photographed clock must carry one. */
  challengeCodes?: string[];
  /** True when the user manually picked a body — cross-check vs detection. */
  manualSpec?: boolean;
  /** True when the spec came from auto-detection rather than selection. */
  autoDetect?: boolean;
}

/** True when two YYYY-MM-DD dates are the same date with day/month swapped —
 *  the classic MM/DD vs DD/MM camera-format ambiguity. */
function isDayMonthSwap(a: string, b: string): boolean {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  if (pa.length !== 3 || pb.length !== 3) return false;
  return pa[0] === pb[0] && pa[1] === pb[2] && pa[2] === pb[1] && pa[1] !== pa[2];
}

/** Neutral/standard color profiles across brands. Sony bodies with Creative
 *  Look use NT (Neutral) but many only have ST (Standard) — both accepted.
 *  Canon/Nikon/Panasonic word forms plus Fuji's Provia (its standard sim). */
function isNeutralProfile(cp: string): boolean {
  return (
    /^(NT|NEUTRAL|ST|FAITHFUL|NATURAL|PROVIA)/.test(cp) ||
    cp.includes("NEUTRAL") ||
    /CREATIVELOOK(NT|ST)/.test(cp)
  );
}

/** Clearly-wrong profiles — vivid/portrait/landscape/monochrome families. */
function isKnownNonNeutralProfile(cp: string): boolean {
  return /^(VV|VIVID|PT|PORTRAIT|FL|IN|SH|BW|MONO|SEPIA|LANDSCAPE|ASTIA|VELVIA|CLASSICCHROME|ACROS)/.test(cp);
}

/** Deterministic validation of extracted fields against the camera spec. */
export function validateExtraction(
  extraction: CameraCheckExtraction,
  spec: CameraSpec,
  opts: ValidateOptions = {}
): CameraCheckAnalysis {
  const checks: CameraCheckResult[] = [];
  const ex = extraction;
  const lowConf = (key: string) => conf(ex, key) < 0.7;

  // Retake detection first
  const unreadable = ex.images?.some((i) => i.legibility === "unreadable");
  const hasPlayback = ex.images?.some((i) => i.type === "playback");

  // 1. Time sync: clockTime vs cameraTime within ±1s
  {
    const a = toSec24(ex.clockTime, ex.clockMeridiem);
    const b = toSec24(ex.cameraTime, ex.cameraMeridiem);
    if (a === null || b === null) {
      checks.push({
        key: "time",
        label: "Clock synchronized",
        status: "unknown",
        detail: `Could not read both times (clock: ${ex.clockTime || "?"}, camera: ${ex.cameraTime || "?"})`,
      });
    } else {
      const diff = Math.abs(a - b);
      const minutePrecision = ex.cameraTimePrecision === "minutes";
      // Minute-precision cameras can't be off by "a few seconds" detectably —
      // allow minute-boundary drift (up to 75s) before warning.
      const passLimit = minutePrecision ? 75 : 1;
      const warnLimit = minutePrecision ? 150 : 2;
      const precNote = minutePrecision ? " (minute-only camera — seconds not checked)" : "";
      checks.push({
        key: "time",
        label: "Clock synchronized",
        status: diff <= passLimit ? "pass" : diff <= warnLimit ? "warn" : "fail",
        detail: `Clock ${fmt24(ex.clockTime, ex.clockMeridiem)} vs camera ${fmt24(ex.cameraTime, ex.cameraMeridiem)} — ${diff}s apart${precNote}`,
      });
    }
  }

  // 1b. Event location: the clock screen in the photo shows which location's
  // time it displays (e.g. time.is). Combined with the clock-vs-camera time
  // sync, a location match proves the camera is set to event-location time.
  if (opts.eventLocation) {
    const stop = new Set(["city", "the", "of", "and", "in", "province", "state"]);
    const locNorm = norm(ex.clockLocation).toLowerCase();
    const tokens = opts.eventLocation
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 3 && !stop.has(t));
    if (!ex.clockLocation) {
      checks.push({
        key: "tz",
        label: "Clock shows event location time",
        status: "unknown",
        detail: "No location visible on the clock screen — cannot verify the reference timezone",
      });
    } else if (tokens.some((t) => locNorm.includes(t))) {
      checks.push({
        key: "tz",
        label: "Clock shows event location time",
        status: "pass",
        detail: `Clock location "${ex.clockLocation}" matches event location "${opts.eventLocation}"`,
      });
    } else {
      checks.push({
        key: "tz",
        label: "Clock shows event location time",
        status: "warn",
        detail: `Clock shows "${ex.clockLocation}" but event is in "${opts.eventLocation}" — verify the timezone matches`,
      });
    }
  }
  // 1c. Freshness challenge: the clock screen carries a rotating 5-char code.
  // A matching code proves the photos were taken within the last few minutes
  // off THIS event's clock — reused or foreign photos carry the wrong one.
  if (opts.challengeCodes?.length) {
    const got = normalizeChallengeInput(ex.challengeCode);
    if (!got) {
      checks.push({
        key: "challenge",
        label: "Fresh check-in code",
        status: "unknown",
        detail: "Check-in code sticker not readable — retake the clock photo with the white code sticker visible",
      });
    } else if (opts.challengeCodes.includes(got)) {
      checks.push({
        key: "challenge",
        label: "Fresh check-in code",
        status: "pass",
        detail: `Code ${got} is current`,
      });
    } else {
      checks.push({
        key: "challenge",
        label: "Fresh check-in code",
        status: "fail",
        detail: `Code ${got} is expired or from a different event — retake the clock photo with the current screen`,
      });
    }
  }

  // 2. Date internal consistency: cameraDate must match clockDate.
  // (Absolute correctness vs the event location is covered by the tz check.)
  {
    if (!ex.cameraDate) {
      checks.push({ key: "date", label: "Correct date", status: "unknown", detail: "Camera date not readable" });
    } else if (ex.clockDate && ex.cameraDate !== ex.clockDate) {
      if (isDayMonthSwap(ex.cameraDate, ex.clockDate)) {
        checks.push({
          key: "date",
          label: "Correct date",
          status: "warn",
          detail: `Camera shows ${ex.cameraDate}, clock shows ${ex.clockDate} — digits are consistent if the camera uses the other date format (MM/DD vs DD/MM). TL must re-verify`,
        });
      } else {
        checks.push({
          key: "date",
          label: "Correct date",
          status: "fail",
          detail: `Camera shows ${ex.cameraDate} but clock shows ${ex.clockDate}`,
        });
      }
    } else {
      checks.push({ key: "date", label: "Correct date", status: "pass", detail: `Camera date ${ex.cameraDate}` });
    }
  }

  // 3. JPEG only
  {
    const f = norm(ex.formatRaw);
    if (!f) {
      checks.push({ key: "format", label: "JPEG only", status: "unknown", detail: "Format indicator not visible" });
    } else if (f.includes("RAW") || f.startsWith("R+") || f === "R") {
      checks.push({
        key: "format",
        label: "JPEG only",
        status: "fail",
        detail: `Screen shows "${ex.formatRaw}" — RAW is enabled, must be JPEG only`,
      });
    } else if (lowConf("format")) {
      checks.push({ key: "format", label: "JPEG only", status: "warn", detail: `Read as "${ex.formatRaw}" with low confidence` });
    } else {
      checks.push({ key: "format", label: "JPEG only", status: "pass", detail: `Format: ${ex.formatRaw}` });
    }
  }

  // 4. Image size — dimension-based: the selected size setting must produce a
  // long edge near the team's ~4000px delivery target. Dimensions come from
  // the AI's knowledge of the declared body (size labels like "14M" mean
  // different pixels on different cameras).
  {
    if (!ex.imageSize) {
      checks.push({ key: "size", label: "Correct image size", status: "unknown", detail: "Image size not visible" });
    } else {
      const dims = ex.imageSizeDimensions?.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i);
      const longEdge = dims ? Math.max(Number(dims[1]), Number(dims[2])) : null;
      if (!longEdge) {
        checks.push({
          key: "size",
          label: "Correct image size",
          status: "warn",
          detail: `Screen shows ${ex.imageSize} — pixel dimensions unknown for this body, TL should verify`,
        });
      } else if (longEdge >= SIZE_LONG_EDGE_MIN && longEdge <= SIZE_LONG_EDGE_MAX) {
        checks.push({
          key: "size",
          label: "Correct image size",
          status: "pass",
          detail: `${ex.imageSize} → ${dims![1]}×${dims![2]} — long edge ${longEdge}px is within the accepted range`,
        });
      } else {
        checks.push({
          key: "size",
          label: "Correct image size",
          status: "fail",
          detail: `${ex.imageSize} → long edge ${longEdge}px — must be close to 4000px (accepted ${SIZE_LONG_EDGE_MIN}–${SIZE_LONG_EDGE_MAX}). Pick the image size setting nearest 4000px on the long edge`,
        });
      }
    }
  }

  // 5. Aspect ratio
  if (spec.aspectRatio && ex.aspectRatio) {
    if (norm(ex.aspectRatio) === norm(spec.aspectRatio)) {
      checks.push({ key: "aspect", label: "Aspect ratio", status: "pass", detail: ex.aspectRatio });
    } else {
      checks.push({
        key: "aspect",
        label: "Aspect ratio",
        status: "warn",
        detail: `Screen shows ${ex.aspectRatio}, expected ${spec.aspectRatio}`,
      });
    }
  }

  // 6. Auto white balance
  {
    const wb = norm(ex.whiteBalance);
    if (!wb) {
      checks.push({ key: "wb", label: "Auto white balance", status: "unknown", detail: "White balance not visible" });
    } else if (wb.startsWith("AWB")) {
      checks.push({ key: "wb", label: "Auto white balance", status: "pass", detail: `White balance: ${ex.whiteBalance}` });
    } else {
      checks.push({
        key: "wb",
        label: "Auto white balance",
        status: "fail",
        detail: `Screen shows "${ex.whiteBalance}" — must be AWB`,
      });
    }
  }

  // 7. DRO off
  {
    const dro = norm(ex.droSetting);
    if (!dro) {
      // Not visible on this camera's screen — slide it off entirely rather
      // than blocking the check over evidence that can't exist.
    } else if (dro === "OFF" || dro.endsWith("OFF")) {
      checks.push({ key: "dro", label: `${spec.droLabel} off`, status: "pass", detail: `${spec.droLabel}: ${ex.droSetting}` });
    } else {
      checks.push({
        key: "dro",
        label: `${spec.droLabel} off`,
        status: "fail",
        detail: `Screen shows "${ex.droSetting}" — must be OFF`,
      });
    }
  }

  // 8. Neutral color profile
  {
    const cp = norm(ex.colorProfileRaw).replace(/[^A-Z0-9±]/g, "");
    if (!cp) {
      checks.push({ key: "profile", label: "Neutral color profile", status: "unknown", detail: "Color profile row not visible" });
    } else if (lowConf("colorProfile")) {
      checks.push({
        key: "profile",
        label: "Neutral color profile",
        status: "warn",
        detail: `Uncertain reading: ${ex.colorProfileRaw}`,
      });
    } else if (isNeutralProfile(cp)) {
      checks.push({ key: "profile", label: "Neutral color profile", status: "pass", detail: ex.colorProfileRaw || "" });
    } else if (isKnownNonNeutralProfile(cp)) {
      checks.push({
        key: "profile",
        label: "Neutral color profile",
        status: "fail",
        detail: `Profile reads "${ex.colorProfileRaw}" — must be the neutral profile (NT, or STD on bodies without NT)`,
      });
    } else {
      checks.push({
        key: "profile",
        label: "Neutral color profile",
        status: "warn",
        detail: `Read as: ${ex.colorProfileRaw} — verify it is the neutral profile`,
      });
    }
  }

  // 9. Manual selection vs detected brand cross-check
  if (opts.manualSpec && ex.detectedBrand) {
    const db = norm(ex.detectedBrand).toLowerCase();
    const sb = norm(spec.brand).toLowerCase();
    if (conf(ex, "brand") >= 0.5 && db && sb && db !== sb) {
      checks.push({
        key: "brandmatch",
        label: "Camera brand matches selection",
        status: "warn",
        detail: `Screen looks like ${ex.detectedBrand} but ${spec.brand} was selected — confirm the right body was chosen`,
      });
    }
  }

  // Overall rollup
  let overall: CameraCheckAnalysis["overall"] = "pass";
  if (unreadable || !hasPlayback) overall = "retake";
  else if (checks.some((c) => c.status === "fail")) overall = "fail";
  else if (checks.some((c) => c.status === "warn" || c.status === "unknown")) overall = "review";

  const passCount = checks.filter((c) => c.status === "pass").length;
  const summary =
    overall === "pass"
      ? `All ${checks.length} checks passed`
      : overall === "fail"
        ? `${checks.filter((c) => c.status === "fail").length} check(s) failed`
        : overall === "retake"
          ? "Photos unreadable or incomplete — retake needed"
          : `${passCount}/${checks.length} passed, rest need TL review`;

  // Auto-acceptance requires every core check to pass. Core checks that were
  // never emitted (e.g. tz when no event location is set) don't count against.
  const corePass = CORE_CHECK_KEYS.every((key) => {
    const c = checks.find((ch) => ch.key === key);
    return !c || c.status === "pass";
  }) && ["time", "date", "format", "size", "wb", "profile"].every(
    (key) => checks.find((ch) => ch.key === key)?.status === "pass"
  );

  return { extraction: ex, checks, overall, corePass, summary, model: MODEL, specLabel: spec.label, modelMatched: true };
}

/** Full pipeline: vision extraction + deterministic validation. */
export async function analyzeCameraCheck(
  images: CameraCheckImageInput[],
  spec: CameraSpec,
  opts: ValidateOptions = {}
): Promise<CameraCheckAnalysis> {
  const manual = spec.id !== "auto";
  const extraction = await callGemini(images, spec, opts);
  const resolved = manual
    ? { spec, modelMatched: true }
    : specForDetection(extraction.detectedBrand, extraction.detectedModel);
  const analysis = validateExtraction(extraction, resolved.spec, {
    ...opts,
    manualSpec: manual && spec.id !== "other",
    autoDetect: !manual,
  });
  analysis.specLabel = resolved.spec.label;
  analysis.modelMatched = resolved.modelMatched;
  return analysis;
}
