#!/usr/bin/env node
import path from "path";
import { runBrowserStateRegression } from "./browser.mjs";
import { parseArgs, readJson } from "./lib.mjs";

const args = parseArgs();
const outDir = args.out || ".stress-artifacts/run-definitive-full";
const manifest = readJson(path.join(outDir, "fixture-manifest.json"));
if (!manifest) throw new Error(`fixture manifest not found in ${outDir}`);
const event = manifest.liveOutdoor.find((e) => e.large) || manifest.liveOutdoor[0];
const base = args.base || "http://127.0.0.1:4401";
const result = await runBrowserStateRegression({
  base,
  event,
  ownerEmail: event.ownerEmail,
  password: manifest.password,
  adminEmail: manifest.admins[0]?.email,
  outDir,
});
console.log(JSON.stringify({
  checks: result.checks,
  courseViewport: result.courseViewport,
  commandCenterMap: result.commandCenterMap,
  errors: result.errors,
  harnessError: result.harnessError || null,
}, null, 2));
process.exitCode = result.checks.every((c) => c.pass) ? 0 : 1;
