import { NextResponse } from "next/server";
import { monitorEventLoopDelay, performance } from "perf_hooks";
import mongoose from "mongoose";
import { loadtestMocksEnabled } from "@/lib/loadtest-mocks";
import { connectDB } from "@/lib/db";

const EVENT_LOOP_RESOLUTION_MS = 20;
const eventLoopDelay = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
eventLoopDelay.enable();

function eventLoopExcessMs(rawNs: number): number {
  return Math.max(0, rawNs / 1e6 - EVENT_LOOP_RESOLUTION_MS);
}

// Process-local diagnostics for the isolated reliability harness. The endpoint
// is inert in normal deployments and additionally requires the cron bearer when
// the explicit test-mock mode is enabled.
export async function GET(req: Request) {
  if (!loadtestMocksEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const expected = process.env.CRON_SECRET || "";
  if (!expected || req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  await connectDB();
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const eventLoopDelayMs = {
    mean: eventLoopExcessMs(eventLoopDelay.mean),
    p50: eventLoopExcessMs(eventLoopDelay.percentile(50)),
    p95: eventLoopExcessMs(eventLoopDelay.percentile(95)),
    p99: eventLoopExcessMs(eventLoopDelay.percentile(99)),
    max: eventLoopExcessMs(eventLoopDelay.max),
  };
  eventLoopDelay.reset();
  return NextResponse.json({
    ok: true,
    pid: process.pid,
    uptimeSec: process.uptime(),
    memory: {
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
      externalBytes: memory.external,
      arrayBuffersBytes: memory.arrayBuffers,
    },
    cpuMicros: cpu,
    eventLoopDelayMs,
    mongo: {
      readyState: mongoose.connection.readyState,
      host: mongoose.connection.host || "",
      name: mongoose.connection.name || "",
    },
    now: performance.now(),
  });
}
