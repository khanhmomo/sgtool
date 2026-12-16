// One-shot migration: copy every Vercel Blob object referenced in MongoDB
// into Cloudflare R2 and rewrite the stored URLs.
//
// Usage:  node scripts/migrate-blob-to-r2.mjs [--dry-run]
// Reads .env.local for MONGODB_URI + R2_* vars.
//
// Covers: filedocs.url, camerachecksubmissions cameras.photos.url,
//         events bestof.images[], users.avatar.

import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import { AwsClient } from "aws4fetch";

const env = fs.readFileSync(path.join(process.cwd(), ".env.local"), "utf8");
for (const line of env.split("\n")) {
  const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
}

const DRY = process.argv.includes("--dry-run");
const { MONGODB_URI, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
const PUBLIC_BASE = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
if (!MONGODB_URI || !R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !PUBLIC_BASE) {
  console.error("Missing env: need MONGODB_URI, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, R2_PUBLIC_BASE_URL");
  process.exit(1);
}

const aws = new AwsClient({ accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY });
const isBlob = (u) => typeof u === "string" && u.includes(".blob.vercel-storage.com/");
const keyOf = (u) => new URL(u).pathname.replace(/^\/+/, "");

async function copyToR2(url) {
  const key = keyOf(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${res.status}`);
  const buf = await res.arrayBuffer();
  const type = res.headers.get("content-type") || "application/octet-stream";
  const put = await aws.fetch(
    `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET_NAME}/${key}`,
    { method: "PUT", body: buf, headers: { "content-type": type } }
  );
  if (!put.ok) throw new Error(`upload ${put.status}`);
  return `${PUBLIC_BASE}/${key}`;
}

await mongoose.connect(MONGODB_URI);
const db = mongoose.connection.db;

// Gather every blob URL with its rewrite target
const rewrites = []; // { coll, filter, apply(newUrl), url }

for (const d of await db.collection("filedocs").find({ url: /vercel-storage/ }).project({ url: 1 }).toArray()) {
  rewrites.push({
    url: d.url,
    apply: (nu) => db.collection("filedocs").updateOne({ _id: d._id }, { $set: { url: nu } }),
  });
}

for (const d of await db.collection("camerachecksubmissions").find({ "cameras.photos.url": /vercel-storage/ }).project({ cameras: 1 }).toArray()) {
  for (const cam of d.cameras || []) {
    for (const ph of cam.photos || []) {
      if (!isBlob(ph.url)) continue;
      rewrites.push({
        url: ph.url,
        apply: (nu) =>
          db.collection("camerachecksubmissions").updateOne(
            { _id: d._id },
            { $set: { "cameras.$[c].photos.$[p].url": nu } },
            { arrayFilters: [{ "c._id": cam._id }, { "p.url": ph.url }] }
          ),
      });
    }
  }
}

for (const d of await db.collection("events").find({ "bestof.images": /vercel-storage/ }).project({ bestof: 1 }).toArray()) {
  (d.bestof?.images || []).forEach((img, i) => {
    if (!isBlob(img)) return;
    rewrites.push({
      url: img,
      apply: (nu) => db.collection("events").updateOne({ _id: d._id }, { $set: { [`bestof.images.${i}`]: nu } }),
    });
  });
}

for (const d of await db.collection("users").find({ avatar: /vercel-storage/ }).project({ avatar: 1 }).toArray()) {
  rewrites.push({
    url: d.avatar,
    apply: (nu) => db.collection("users").updateOne({ _id: d._id }, { $set: { avatar: nu } }),
  });
}

// Dedupe — the same object may be referenced twice
const unique = [...new Map(rewrites.map((r) => [r.url, r])).values()];
console.log(`${unique.length} blob objects to migrate${DRY ? " (dry run)" : ""}`);

let ok = 0, fail = 0;
for (const r of unique) {
  const key = keyOf(r.url);
  try {
    if (!DRY) {
      const nu = await copyToR2(r.url);
      // Every reference to this URL gets rewritten (not just the first found)
      for (const rr of rewrites.filter((x) => x.url === r.url)) await rr.apply(nu);
    }
    ok++;
    console.log(`  ok  ${key}`);
  } catch (e) {
    fail++;
    console.error(`  FAIL ${key}: ${e.message}`);
  }
}
console.log(`done — ${ok} migrated, ${fail} failed`);
await mongoose.disconnect();
process.exit(fail ? 1 : 0);
