// Camera brands and models for the camera-check flow.
// Photographer declares brand+model; AI detection only cross-checks.

export const CAMERA_BRANDS: Record<string, string[]> = {
  Sony: [
    "A1", "A1 II", "A9 II", "A9 III", "A7 III", "A7 IV", "A7R IV", "A7R V",
    "A7S III", "A7C II", "A7CR", "A6700", "A6600", "FX3", "FX30", "ZV-E1",
  ],
  Canon: [
    "EOS R1", "EOS R3", "EOS R5", "EOS R5 Mark II", "EOS R6", "EOS R6 Mark II",
    "EOS R7", "EOS R8", "EOS R10", "EOS R50", "EOS 5D Mark IV", "EOS 6D Mark II",
    "EOS-1D X Mark III", "EOS 90D",
  ],
  Nikon: [
    "Z9", "Z8", "Z6 II", "Z6 III", "Z7 II", "Z5", "Z5 II", "Z50", "Zf", "Z30",
    "D850", "D780", "D6", "D500",
  ],
  Fujifilm: [
    "X-T5", "X-T4", "X-T3", "X-H2", "X-H2S", "X-S20", "X100VI", "X-E4",
    "GFX100 II", "GFX100S",
  ],
  Panasonic: [
    "S1 II", "S1R II", "S5 II", "S5 IIX", "GH7", "GH6", "G9 II", "S1H", "S1R",
  ],
  "OM System / Olympus": [
    "OM-1", "OM-1 Mark II", "OM-5", "E-M1 Mark III", "E-M5 Mark III", "E-M10 Mark IV",
  ],
  Leica: ["SL2", "SL3", "Q3", "M11"],
};

export const CAMERA_BRAND_NAMES = Object.keys(CAMERA_BRANDS);

/** Brand-specific terminology for dynamic-range optimization settings. */
export const BRAND_DRO_LABEL: Record<string, string> = {
  sony: "DRO",
  canon: "ALO",
  nikon: "Active D-Lighting",
  fujifilm: "DR",
  panasonic: "i.Dynamic",
  "omsystem/olympus": "Shadow Adjust",
  olympus: "Shadow Adjust",
  leica: "iDR",
};

export function normalizeBrandKey(brand: string): string {
  return brand.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const ROMAN: Record<string, string> = {
  "1": "i", "2": "ii", "3": "iii", "4": "iv", "5": "v", "6": "vi", "7": "vii", "8": "viii", "9": "ix",
};

/**
 * Fuzzy-normalize a hand-typed camera model for matching:
 * "A7v", "A7 mark 5", "a7 V" → "a7v";  "eos r6 mark ii" → "r6ii".
 * Digits only romanize when separated by a space ("a7 4") so "a6700" survives.
 */
export function normalizeModelKey(model: string): string {
  let s = model.toLowerCase().trim();
  s = s.replace(/\beos\b/g, " ");
  s = s.replace(/\bmark\b|\bmk\b/g, " ");
  // romanize a standalone trailing version digit group: "a7 4" → "a7 iv"
  s = s.replace(/(\s)(\d)(?=\s|$)/g, (_, sp, d) => sp + (ROMAN[d] || d));
  return s.replace(/[^a-z0-9]/g, "");
}
