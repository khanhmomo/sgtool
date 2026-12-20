#!/usr/bin/env node
import mongoose from "mongoose";
import { assertIsolatedMongoUri, parseArgs } from "./lib.mjs";

const args = parseArgs();
const uri = args.uri;
if (!uri) throw new Error("--uri is required");
assertIsolatedMongoUri(uri);
await mongoose.connect(uri, { bufferCommands: false });
const models = await import("../../src/lib/models.ts");
const list = [
  models.User, models.Event, models.Template, models.FileDoc, models.Preference,
  models.CameraCheckSubmission, models.PageView, models.ActivityLog, models.AppError,
  models.TacticRevision, models.TacticWriteLock, models.OperationalNote,
  models.OperationalNoteCounter, models.LifecycleRun, models.TelemetryRequest,
  models.TelemetryError, models.TelemetryRum, models.TelemetryHealth,
  models.IncidentAck, models.IncidentRecord,
];
await Promise.all(list.map((model) => model.createIndexes()));
console.log(`ensured application indexes for ${list.length} models`);
await mongoose.disconnect();
