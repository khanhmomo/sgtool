import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";

// File storage: Cloudflare R2 (R2_* env vars), local public/uploads
// fallback for development. R2 is S3-compatible; objects are publicly
// served through the bucket's public base URL (R2_PUBLIC_BASE_URL, no
// trailing slash).

const ALLOWED: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/gpx+xml": ".gpx",
  "text/xml": ".gpx",
  "application/octet-stream": ".bin",
};

const MAX_SIZE = 25 * 1024 * 1024; // 25MB

export function validateUpload(filename: string, mime: string, size: number): string | null {
  const ext = path.extname(filename).toLowerCase();
  const okExt = [".pdf", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".gpx", ".xml"].includes(ext);
  const okMime = mime in ALLOWED || mime.startsWith("image/");
  if (!okExt && !okMime) {
    return `File type not supported. Allowed: PDF, JPG, PNG, WEBP, GIF, GPX.`;
  }
  if (size > MAX_SIZE) return "File is too large (max 25MB).";
  return null;
}

export interface StoredFile {
  url: string;
  filename: string;
  mime: string;
  size: number;
}

function r2Config() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;
  const publicBase = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBase) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket, publicBase };
}

export function r2Enabled() {
  return r2Config() !== null;
}

async function r2Put(key: string, body: ArrayBuffer | Uint8Array, contentType: string) {
  const cfg = r2Config();
  if (!cfg) throw new Error("R2 is not configured");
  const { AwsClient } = await import("aws4fetch");
  const client = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey });
  const endpoint = `https://${cfg.accountId}.r2.cloudflarestorage.com/${cfg.bucket}/${key}`;
  // Content-Length must be explicit — undici otherwise uses chunked encoding
  // for some body types, and R2 rejects chunked PUTs with 411 Length Required.
  const size = body instanceof ArrayBuffer ? body.byteLength : body.length;
  const res = await client.fetch(endpoint, {
    method: "PUT",
    body: body as BodyInit,
    headers: { "content-type": contentType, "content-length": String(size) },
  });
  if (!res.ok) throw new Error(`R2 upload failed (${res.status})`);
  return `${cfg.publicBase}/${key}`;
}

async function r2Delete(key: string) {
  const cfg = r2Config();
  if (!cfg) return;
  const { AwsClient } = await import("aws4fetch");
  const client = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey });
  const endpoint = `https://${cfg.accountId}.r2.cloudflarestorage.com/${cfg.bucket}/${key}`;
  await client.fetch(endpoint, { method: "DELETE" }).catch(() => {});
}

/** Extract the object key from a public R2 URL we issued, or null. */
export function r2KeyFromUrl(url: string): string | null {
  const cfg = r2Config();
  if (!cfg) return null;
  return url.startsWith(`${cfg.publicBase}/`) ? url.slice(cfg.publicBase.length + 1) : null;
}

export { r2Delete };

export async function storeFile(file: File): Promise<StoredFile> {
  const err = validateUpload(file.name, file.type, file.size);
  if (err) throw new Error(err);

  const safeBase =
    path
      .basename(file.name)
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .slice(-80) || "file";
  const key = `${crypto.randomUUID()}-${safeBase}`;

  if (r2Enabled()) {
    const buf = await file.arrayBuffer();
    const url = await r2Put(key, buf, file.type || "application/octet-stream");
    return { url, filename: file.name, mime: file.type, size: file.size };
  }

  // Local fallback — files land in public/uploads (gitignored).
  const dir = path.join(process.cwd(), "public", "uploads");
  await fs.mkdir(dir, { recursive: true });
  const buf = Buffer.from(await file.arrayBuffer());
  await fs.writeFile(path.join(dir, key), buf);
  return {
    url: `/uploads/${key}`,
    filename: file.name,
    mime: file.type || "application/octet-stream",
    size: file.size,
  };
}
