#!/usr/bin/env node
/**
 * Read-only production dependency check for operators.
 *
 * Usage:
 *   node scripts/ops-check.mjs
 *   node scripts/ops-check.mjs --env-file .env.production
 *
 * The env file is opt-in so a development .env.local is never mistaken for
 * production. Checks perform no writes: MongoDB ping, signed R2 HEAD of a
 * nonexistent object, Gmail SMTP verify, and Gemini model metadata lookup.
 * No secret values are printed.
 */
import { readFileSync } from "fs";
import mongoose from "mongoose";
import nodemailer from "nodemailer";
import { AwsClient } from "aws4fetch";

const args = process.argv.slice(2);
const envFile = args.includes("--env-file") ? args[args.indexOf("--env-file") + 1] : "";
if (envFile) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, "");
    }
  }
}

const results = [];
const add = (service, status, detail) => {
  results.push({ service, status, detail });
  console.log(`${status.padEnd(5)} ${service.padEnd(8)} ${detail}`);
};
const missing = (service, vars) => add(service, "SKIP", `missing ${vars.join(", ")} — not verified`);
const has = (...vars) => vars.every((v) => !!process.env[v]);

async function checkDatabase() {
  if (!has("MONGODB_URI")) return missing("database", ["MONGODB_URI"]);
  let conn;
  try {
    conn = await mongoose.createConnection(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 6000,
      connectTimeoutMS: 6000,
      socketTimeoutMS: 6000,
      bufferCommands: false,
    }).asPromise();
    await conn.db.admin().ping();
    add("database", "PASS", `ping ok against database ${conn.name}`);
  } catch (err) {
    add("database", "FAIL", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  } finally {
    if (conn) await conn.close().catch(() => {});
  }
}

async function checkR2() {
  const vars = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_PUBLIC_BASE_URL"];
  if (!has(...vars)) return missing("r2", vars.filter((v) => !process.env[v]));
  try {
    const aws = new AwsClient({
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    });
    const key = `ops-probe/${crypto.randomUUID()}.missing`;
    const endpoint = `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${process.env.R2_BUCKET_NAME}/${key}`;
    const res = await aws.fetch(endpoint, { method: "HEAD", signal: AbortSignal.timeout(8000) });
    if (res.status === 404) {
      add("r2", "PASS", "signed HEAD accepted; probe object absent as expected");
    } else if (res.status === 401 || res.status === 403) {
      add("r2", "FAIL", `signed HEAD rejected with HTTP ${res.status}; check token/permissions`);
    } else if (res.status >= 500) {
      add("r2", "FAIL", `R2 endpoint returned HTTP ${res.status}`);
    } else {
      add("r2", "FAIL", `unexpected HTTP ${res.status}; probe object should not exist`);
    }
  } catch (err) {
    add("r2", "FAIL", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  }
}

async function checkMail() {
  const vars = ["GMAIL_USER", "GMAIL_APP_PASSWORD"];
  if (!has(...vars)) return missing("mail", vars.filter((v) => !process.env[v]));
  let transport;
  try {
    transport = nodemailer.createTransport({
      service: "gmail",
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 8000,
    });
    await transport.verify();
    add("mail", "PASS", "SMTP verify succeeded; no message was sent");
  } catch (err) {
    add("mail", "FAIL", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  } finally {
    try { transport?.close(); } catch { /* already closed */ }
  }
}

async function checkGemini() {
  if (!has("GEMINI_API_KEY")) return missing("gemini", ["GEMINI_API_KEY"]);
  const model = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`, {
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) add("gemini", "PASS", `model metadata reachable for ${model}; no generation was requested`);
    else if (res.status === 404) add("gemini", "FAIL", `model ${model} is unavailable to this key/project`);
    else if (res.status === 401 || res.status === 403) add("gemini", "FAIL", `API key rejected with HTTP ${res.status}`);
    else add("gemini", "FAIL", `Gemini metadata endpoint returned HTTP ${res.status}`);
  } catch (err) {
    add("gemini", "FAIL", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  }
}

await checkDatabase();
await checkR2();
await checkMail();
await checkGemini();

const failed = results.filter((r) => r.status === "FAIL").length;
const passed = results.filter((r) => r.status === "PASS").length;
const skipped = results.filter((r) => r.status === "SKIP").length;
console.log(`\nsummary: ${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exit(failed ? 1 : 0);
