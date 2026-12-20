import { NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "fs";
import path from "path";
import { Readable } from "stream";
import { loadtestMocksEnabled, loadtestStoragePath } from "@/lib/loadtest-mocks";

type Ctx = { params: Promise<{ key: string }> };

// Isolated-load-test object storage. This route is intentionally absent in
// normal deployments: it returns 404 unless the explicit test-mock environment
// is enabled, and only serves sanitized keys inside the configured scratch dir.
export async function GET(_req: Request, ctx: Ctx) {
  if (!loadtestMocksEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { key } = await ctx.params;
  const file = loadtestStoragePath(key);
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const ext = path.extname(file).toLowerCase();
  const type = ext === ".pdf" ? "application/pdf"
    : ext === ".png" ? "image/png"
    : ext === ".gpx" ? "application/gpx+xml"
    : ext === ".xml" ? "text/xml"
    : ext === ".webp" ? "image/webp"
    : ext === ".gif" ? "image/gif"
    : "image/jpeg";
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: { "content-type": type, "content-length": String(statSync(file).size), "cache-control": "no-store" },
  });
}
