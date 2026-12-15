import { BRAND_DRO_LABEL, normalizeBrandKey, normalizeModelKey } from "@/lib/camera-brands";

// Camera body requirement specs for automated camera-check validation.
// Each entry describes what a correctly configured body should show on its
// rear screen. `jpegSize`/`aspectRatio` are null when any value is acceptable.

export interface CameraSpec {
  id: string;
  brand: string;
  model: string;
  label: string;
  /** Expected JPEG quality/size text as shown on screen, e.g. "STD 14M" for Sony A7 IV. */
  jpegSize: string | null;
  /** Expected aspect ratio, e.g. "3:2". */
  aspectRatio: string | null;
  /** How DRO/brightness-optimization is labeled on this brand. */
  droLabel: string;
  /** Typical photos needed for a complete check. */
  photoGuidance: string;
}

export const CAMERA_SPECS: CameraSpec[] = [
  {
    id: "auto",
    brand: "Auto",
    model: "Auto-detect",
    label: "Auto-detect from photos",
    jpegSize: null,
    aspectRatio: "3:2",
    droLabel: "DRO",
    photoGuidance:
      "No need to choose — the AI identifies the brand from the camera screen UI and applies the right checks.",
  },
  {
    id: "sony-a7iv",
    brand: "Sony",
    model: "A7 IV",
    label: "Sony A7 IV",
    jpegSize: "STD 14M",
    aspectRatio: "3:2",
    droLabel: "DRO",
    photoGuidance:
      "Two photos: (1) playback screen showing the clock photo with camera date/time overlay and JPEG size, (2) shooting settings screen showing AWB, D-R and creative look row.",
  },
  {
    id: "sony-a7iii",
    brand: "Sony",
    model: "A7 III",
    label: "Sony A7 III",
    jpegSize: "STD 10M",
    aspectRatio: "3:2",
    droLabel: "DRO",
    photoGuidance:
      "Two photos: playback screen with clock photo + overlay data, and shooting settings screen with AWB/D-R.",
  },
  {
    id: "sony-a9iii",
    brand: "Sony",
    model: "A9 III",
    label: "Sony A9 III",
    jpegSize: "STD 14M",
    aspectRatio: "3:2",
    droLabel: "DRO",
    photoGuidance:
      "Two photos: playback screen with clock photo + overlay data, and shooting settings screen with AWB/D-R.",
  },
  {
    id: "sony-a1",
    brand: "Sony",
    model: "A1",
    label: "Sony A1",
    jpegSize: null,
    aspectRatio: "3:2",
    droLabel: "DRO",
    photoGuidance:
      "Two photos: playback screen with clock photo + overlay data, and shooting settings screen with AWB/D-R.",
  },
  {
    id: "canon-r6ii",
    brand: "Canon",
    model: "EOS R6 Mark II",
    label: "Canon EOS R6 II",
    jpegSize: null,
    aspectRatio: "3:2",
    droLabel: "ALO",
    photoGuidance:
      "Playback photo showing the clock photo with camera date/time and image quality icons, plus settings screen if separate.",
  },
  {
    id: "nikon-z6iii",
    brand: "Nikon",
    model: "Z6 III",
    label: "Nikon Z6 III",
    jpegSize: null,
    aspectRatio: "3:2",
    droLabel: "Active D-Lighting",
    photoGuidance:
      "Playback photo showing the clock photo with camera date/time and image quality, plus settings screen if separate.",
  },
  {
    id: "other",
    brand: "Other",
    model: "Other / unknown",
    label: "Other / unknown",
    jpegSize: null,
    aspectRatio: null,
    droLabel: "DRO",
    photoGuidance:
      "Capture the playback screen showing the clock photo with the camera's date/time overlay, plus any settings screen showing white balance and JPEG quality.",
  },
];

export function cameraSpecById(id: string): CameraSpec {
  return CAMERA_SPECS.find((s) => s.id === id) || CAMERA_SPECS[CAMERA_SPECS.length - 1];
}



/**
 * Resolve the spec to validate against from AI-detected brand/model.
 * Exact model match in the DB → full spec. Brand-only → brand-generic spec
 * (correct terminology, but no model-specific size target).
 */
export function specForDetection(brand: string | null, model: string | null): {
  spec: CameraSpec;
  modelMatched: boolean;
} {
  const b = (brand || "").toLowerCase().replace(/[^a-z]/g, "");
  const m = (model || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (m) {
    const hit = CAMERA_SPECS.find(
      (s) =>
        s.id !== "auto" &&
        s.id !== "other" &&
        (!b || s.brand.toLowerCase().replace(/[^a-z]/g, "") === b) &&
        m === s.model.toLowerCase().replace(/[^a-z0-9]/g, "")
    );
    if (hit) return { spec: hit, modelMatched: true };
  }
  return {
    spec: {
      id: `auto-${b || "unknown"}`,
      brand: brand || "Unknown",
      model: model || "Unknown model",
      label: model ? `${brand} ${model}` : `${brand || "Unknown brand"} (auto-detected)`,
      jpegSize: null,
      aspectRatio: "3:2",
      droLabel: BRAND_DRO_LABEL[b] || "DRO",
      photoGuidance: "",
    },
    modelMatched: false,
  };
}

/** JPEG size targets for bodies with a known team requirement.
 *  Keys are pre-normalized with normalizeModelKey semantics (brand + model). */
const JPEG_SIZE_TARGET: Record<string, string> = {
  "sonya7iv": "STD 14M",
  "sonya7iii": "STD 10M",
  "sonya9iii": "STD 14M",
};

/**
 * Build the validation spec for a photographer-declared brand+model.
 * Known bodies get their exact JPEG size target; others validate the
 * universal checks with correct brand terminology.
 */
export function specForBrandModel(brand: string, model: string): CameraSpec {
  const key = normalizeBrandKey(brand) + normalizeModelKey(model);
  return {
    id: `declared-${normalizeBrandKey(brand)}`,
    brand,
    model,
    label: `${brand} ${model}`.trim(),
    jpegSize: JPEG_SIZE_TARGET[key] || null,
    aspectRatio: "3:2",
    droLabel: BRAND_DRO_LABEL[normalizeBrandKey(brand)] || "DRO",
    photoGuidance: "",
  };
}
