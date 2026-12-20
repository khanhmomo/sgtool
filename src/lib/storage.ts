import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";
import { localFilesystemStorageAllowed } from "./runtime-env";
import { ensureLoadtestStorageDir, loadtestFaults, loadtestStorageConfig, loadtestStoragePath } from "./loadtest-mocks";

// File storage: Cloudflare R2 (R2_* env vars), local public/uploads
// fallback for development. R2 is S3-compatible; objects are publicly
// served through the bucket's public base URL (R2_PUBLIC_BASE_URL, no
// trailing slash).

const MAX_SIZE = 25 * 1024 * 1024; // 25MB

// Extension and content type are validated together, then the stored object
// gets the canonical type for its extension. Accepting either one independently
// allowed active content such as image/svg+xml or text/html onto the public
// file host under an innocent-looking filename.
const UPLOAD_TYPES: Record<string, { canonical: string; accepted: Set<string> }> = {
  ".pdf": { canonical: "application/pdf", accepted: new Set(["application/pdf", "application/octet-stream", ""]) },
  ".jpg": { canonical: "image/jpeg", accepted: new Set(["image/jpeg", "application/octet-stream", ""]) },
  ".jpeg": { canonical: "image/jpeg", accepted: new Set(["image/jpeg", "application/octet-stream", ""]) },
  ".png": { canonical: "image/png", accepted: new Set(["image/png", "application/octet-stream", ""]) },
  ".webp": { canonical: "image/webp", accepted: new Set(["image/webp", "application/octet-stream", ""]) },
  ".gif": { canonical: "image/gif", accepted: new Set(["image/gif", "application/octet-stream", ""]) },
  ".gpx": {
    canonical: "application/gpx+xml",
    accepted: new Set(["application/gpx+xml", "application/xml", "text/xml", "text/plain", "application/octet-stream", ""]),
  },
  ".xml": {
    canonical: "text/xml",
    accepted: new Set(["application/gpx+xml", "application/xml", "text/xml", "text/plain", "application/octet-stream", ""]),
  },
};

/** Canonical safe content type for an upload, or null when unsupported/mismatched. */
export function uploadContentType(filename: string, mime: string): string | null {
  const spec = UPLOAD_TYPES[path.extname(filename).toLowerCase()];
  if (!spec) return null;
  const normalized = (mime || "").toLowerCase().trim();
  return spec.accepted.has(normalized) ? spec.canonical : null;
}

export function validateUpload(filename: string, mime: string, size: number): string | null {
  if (!uploadContentType(filename, mime)) {
    return `File type not supported. Allowed: PDF, JPG, PNG, WEBP, GIF, GPX.`;
  }
  if (size > MAX_SIZE) return "File is too large (max 25MB).";
  return null;
}

/**
 * Magic-byte verification for the binary formats and a text sanity check for
 * XML/GPX. Extension/MIME agreement alone does not prove the content really
 * is that type — a renamed executable or script must not be served as an
 * innocent image/PDF from the public file host.
 */
export function bytesMatchType(canonical: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  switch (canonical) {
    case "application/pdf":
      return buf.subarray(0, 5).toString("latin1") === "%PDF-";
    case "image/jpeg":
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case "image/png":
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    case "image/webp":
      return buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.length >= 12 && buf.subarray(8, 12).toString("latin1") === "WEBP";
    case "image/gif":
      return buf.subarray(0, 3).toString("latin1") === "GIF";
    case "application/gpx+xml":
    case "text/xml": {
      // text formats have no magic bytes; require plausible XML content and
      // reject obviously binary payloads (NUL bytes in the first block)
      const head = buf.subarray(0, Math.min(buf.length, 512));
      if (head.includes(0)) return false;
      return /<\s*(\?xml|gpx|kml)[\s>]/i.test(head.toString("utf8"));
    }
    default:
      return false;
  }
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

/** Configuration shape without exposing any credential material. */
export function r2ConfigurationState(): "configured" | "missing" | "partial" {
  if (r2Config()) return "configured";
  const present = [
    process.env.R2_ACCOUNT_ID,
    process.env.R2_ACCESS_KEY_ID,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.R2_BUCKET_NAME,
    process.env.R2_PUBLIC_BASE_URL,
  ].some(Boolean);
  return present ? "partial" : "missing";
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
  const contentType = uploadContentType(file.name, file.type);
  if (!contentType) throw new Error("File type not supported.");

  // prove the content really is the declared type before it reaches storage
  const sniffBuf = Buffer.from(await file.arrayBuffer());
  if (!bytesMatchType(contentType, sniffBuf)) {
    throw new Error("File content does not match its type — the file may be corrupt or mislabeled.");
  }

  const safeBase =
    path
      .basename(file.name)
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .slice(-80) || "file";
  const key = `${crypto.randomUUID()}-${safeBase}`;

  if (r2Enabled()) {
    const buf = sniffBuf;
    const url = await r2Put(key, buf, contentType);
    return { url, filename: file.name, mime: contentType, size: file.size };
  }

  const mockStorage = loadtestStorageConfig();
  if (mockStorage) {
    const fault = loadtestFaults().storage;
    if (fault === "timeout") await new Promise((r) => setTimeout(r, 8000));
    if (fault) throw new Error(`Mock storage ${fault}`);
    ensureLoadtestStorageDir();
    const out = loadtestStoragePath(key);
    if (!out) throw new Error("Mock storage key is invalid");
    const buf = sniffBuf;
    await fs.writeFile(out, buf);
    return { url: `${mockStorage.publicBase}/${key}`, filename: file.name, mime: contentType, size: file.size };
  }

  // Serverless production filesystems are ephemeral and often read-only. A
  // missing R2 configuration must fail visibly, not appear to accept files
  // that disappear or never reach other instances.
  if (!localFilesystemStorageAllowed()) {
    throw new Error("File storage is not configured (R2 environment is incomplete)");
  }

  // Local development fallback — files land in public/uploads (gitignored).
  const dir = path.join(process.cwd(), "public", "uploads");
  await fs.mkdir(dir, { recursive: true });
  const buf = sniffBuf;
  await fs.writeFile(path.join(dir, key), buf);
  return {
    url: `/uploads/${key}`,
    filename: file.name,
    mime: contentType,
    size: file.size,
  };
}

/** Copy one of our own stored objects to a new key, returning the new URL.
    Used by event duplication so copied content never shares a physical object
    with the source event — deleting either event's file can never break the
    other. Returns null when the source is missing, unreadable, too large or
    not one of ours. Never throws. */
export async function copyStoredObject(url: string, filename: string, mime = ""): Promise<StoredFile | null> {
  try {
    const safeBase =
      path.basename(filename || "file").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-80) || "file";
    const key = `${crypto.randomUUID()}-${safeBase}`;
    // unsupported/mismatched types cannot have been uploaded — never propagate them
    const contentType = uploadContentType(filename, mime || "");
    if (!contentType) return null;

    const r2Key = r2KeyFromUrl(url);
    if (r2Key) {
      // Objects are publicly served — fetch the bytes and re-put under a new
      // key. CopyObject would save egress but cannot be validated without R2
      // credentials in most environments; files are bounded to 25MB.
      const cfg = r2Config();
      if (!cfg) return null;
      const res = await fetch(`${cfg.publicBase}/${r2Key}`);
      if (!res.ok) return null;
      const len = Number(res.headers.get("content-length") || 0);
      if (len > MAX_SIZE) return null;
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_SIZE) return null;
      const newUrl = await r2Put(key, buf, contentType);
      return { url: newUrl, filename, mime: contentType, size: buf.byteLength };
    }

    if (url.startsWith("/uploads/")) {
      if (!localFilesystemStorageAllowed()) return null;
      const dir = path.join(process.cwd(), "public", "uploads");
      const srcPath = path.join(process.cwd(), "public", url);
      // containment check — a crafted url must never read outside uploads
      if (!path.resolve(srcPath).startsWith(path.resolve(dir) + path.sep)) return null;
      const buf = await fs.readFile(srcPath).catch(() => null);
      if (!buf || buf.length > MAX_SIZE) return null;
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, key), buf);
      return { url: `/uploads/${key}`, filename, mime: contentType, size: buf.length };
    }

    const mockMatch = url.match(/\/api\/loadtest-storage\/([A-Za-z0-9._-]+)$/);
    if (mockMatch) {
      const srcPath = loadtestStoragePath(mockMatch[1]);
      if (!srcPath) return null;
      const buf = await fs.readFile(srcPath).catch(() => null);
      if (!buf || buf.length > MAX_SIZE) return null;
      const out = loadtestStoragePath(key);
      if (!out) return null;
      ensureLoadtestStorageDir();
      await fs.writeFile(out, buf);
      const cfg = loadtestStorageConfig();
      if (!cfg) return null;
      return { url: `${cfg.publicBase}/${key}`, filename, mime: contentType, size: buf.length };
    }
    return null;
  } catch {
    return null;
  }
}
