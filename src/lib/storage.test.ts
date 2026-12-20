import { afterEach, describe, expect, it, vi } from "vitest";
import { storeFile, uploadContentType, validateUpload } from "./storage";

describe("storage upload type validation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("rejects active image and HTML content even with misleading names", () => {
    expect(uploadContentType("x.svg", "image/svg+xml")).toBeNull();
    expect(uploadContentType("x.pdf", "text/html")).toBeNull();
    expect(uploadContentType("x.exe", "image/png")).toBeNull();
    expect(validateUpload("x.svg", "image/svg+xml", 100)).toMatch(/not supported/);
  });

  it("accepts supported pairs and canonicalizes the stored content type", () => {
    expect(uploadContentType("photo.jpeg", "image/jpeg")).toBe("image/jpeg");
    expect(uploadContentType("course.gpx", "text/xml")).toBe("application/gpx+xml");
    expect(uploadContentType("map.pdf", "application/octet-stream")).toBe("application/pdf");
  });

  it("fails closed in production when R2 is not configured", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "production");
    for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_PUBLIC_BASE_URL"]) {
      vi.stubEnv(key, "");
    }
    const file = new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" });
    await expect(storeFile(file)).rejects.toThrow(/storage is not configured/i);
  });

  it("does not use ephemeral local storage on a Vercel preview", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");
    for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_PUBLIC_BASE_URL"]) {
      vi.stubEnv(key, "");
    }
    const file = new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" });
    await expect(storeFile(file)).rejects.toThrow(/storage is not configured/i);
  });
});

describe("byte-signature validation", () => {
  it("accepts genuine magic bytes", async () => {
    const { bytesMatchType } = await import("./storage");
    expect(bytesMatchType("application/pdf", Buffer.from("%PDF-1.7 rest"))).toBe(true);
    expect(bytesMatchType("image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe(true);
    expect(bytesMatchType("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]))).toBe(true);
    expect(bytesMatchType("image/gif", Buffer.from("GIF89a...."))).toBe(true);
    expect(bytesMatchType("image/webp", Buffer.from("RIFFxxxxWEBPvp8"))).toBe(true);
    expect(bytesMatchType("application/gpx+xml", Buffer.from('<?xml version="1.0"?><gpx version="1.1">'))).toBe(true);
  });
  it("rejects misleading bytes", async () => {
    const { bytesMatchType } = await import("./storage");
    // executable/script content labeled as innocent types
    expect(bytesMatchType("application/pdf", Buffer.from("MZ\x90\x00 exe"))).toBe(false);
    expect(bytesMatchType("image/png", Buffer.from("<script>alert(1)</script>"))).toBe(false);
    expect(bytesMatchType("image/jpeg", Buffer.from("%PDF-1.7"))).toBe(false);
    // binary payload masquerading as XML
    expect(bytesMatchType("text/xml", Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]))).toBe(false);
    expect(bytesMatchType("application/gpx+xml", Buffer.from("not xml at all"))).toBe(false);
  });
});
