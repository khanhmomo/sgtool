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
