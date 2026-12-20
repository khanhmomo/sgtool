import { createWriteStream } from "fs";
import path from "path";
import os from "os";
import { appendCsvRow, ensureDir } from "./lib.mjs";

/** Process/application sampler. CPU is process CPU time consumed over elapsed
 * wall-clock seconds (100 = one saturated core), so values may exceed 100 on
 * multicore machines. */
export class ProcessMonitor {
  constructor({ env, outDir, intervalMs = 2000 }) {
    this.env = env;
    this.outDir = ensureDir(outDir);
    this.intervalMs = intervalMs;
    this.file = path.join(this.outDir, "process-samples.csv");
    this.stream = createWriteStream(this.file, { flags: "a" });
    appendCsvRow(this.stream, ["ts", "stage", "port", "pid", "uptimeSec", "rssMB", "heapUsedMB", "heapTotalMB", "cpuPercent", "elMeanMs", "elP95Ms", "elP99Ms", "mongoReady", "error"]);
    this.timer = null;
    this.stage = "unstaged";
    this.last = new Map();
    this.samples = [];
  }
  setStage(stage) { this.stage = stage; }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.sample().catch(() => {}), this.intervalMs);
    this.timer.unref?.();
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sample().catch(() => {});
    this.stream.end();
  }
  async sample() {
    for (const app of this.env.apps.filter(Boolean)) {
      const row = { ts: new Date().toISOString(), stage: this.stage, port: app.port, pid: app.pid };
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 2500);
        const res = await fetch(`${app.base}/api/loadtest-diagnostics`, {
          headers: { authorization: `Bearer ${this.env.cronSecret()}` }, signal: controller.signal,
        });
        clearTimeout(t);
        if (!res.ok) throw new Error(`status ${res.status}`);
        const j = await res.json();
        const now = Date.now();
        const prev = this.last.get(app.port);
        let cpuPercent = null;
        if (prev) {
          const cpuDelta = (j.cpuMicros.user + j.cpuMicros.system) - (prev.cpu.user + prev.cpu.system);
          const elapsedMicros = (now - prev.at) * 1000;
          cpuPercent = elapsedMicros > 0 && cpuDelta >= 0 ? (cpuDelta / elapsedMicros) * 100 : null;
        }
        this.last.set(app.port, { at: now, cpu: { user: j.cpuMicros.user, system: j.cpuMicros.system } });
        Object.assign(row, {
          uptimeSec: j.uptimeSec,
          rssMB: j.memory.rssBytes / 1048576,
          heapUsedMB: j.memory.heapUsedBytes / 1048576,
          heapTotalMB: j.memory.heapTotalBytes / 1048576,
          cpuPercent,
          elMeanMs: j.eventLoopDelayMs.mean,
          elP95Ms: j.eventLoopDelayMs.p95,
          elP99Ms: j.eventLoopDelayMs.p99,
          mongoReady: j.mongo.readyState,
        });
      } catch (e) {
        row.error = e instanceof Error ? e.message : String(e);
      }
      this.samples.push(row);
      appendCsvRow(this.stream, [
        row.ts, row.stage, row.port, row.pid, row.uptimeSec ?? "", row.rssMB?.toFixed(1) ?? "",
        row.heapUsedMB?.toFixed(1) ?? "", row.heapTotalMB?.toFixed(1) ?? "", row.cpuPercent?.toFixed(1) ?? "",
        row.elMeanMs?.toFixed(2) ?? "", row.elP95Ms?.toFixed(2) ?? "", row.elP99Ms?.toFixed(2) ?? "", row.mongoReady ?? "", row.error || "",
      ]);
    }
  }
  summary(stage = null) {
    const rows = this.samples.filter((r) => (!stage || r.stage === stage) && !r.error);
    const vals = (key) => rows.map((r) => r[key]).filter((x) => Number.isFinite(x));
    const stat = (key) => {
      const xs = vals(key).sort((a, b) => a - b);
      if (!xs.length) return null;
      return {
        min: xs[0], max: xs[xs.length - 1], avg: xs.reduce((a, b) => a + b, 0) / xs.length,
        p95: xs[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)],
      };
    };
    const trend = (key) => {
      const xs = rows.map((r) => r[key]).filter((x) => Number.isFinite(x));
      if (xs.length < 6) return null;
      const half = Math.floor(xs.length / 2);
      const first = xs.slice(0, half).reduce((a, b) => a + b, 0) / half;
      const second = xs.slice(-half).reduce((a, b) => a + b, 0) / half;
      return { firstHalfAvg: first, secondHalfAvg: second, delta: second - first };
    };
    return {
      samples: rows.length,
      rssMB: stat("rssMB"), heapUsedMB: stat("heapUsedMB"), cpuPercent: stat("cpuPercent"),
      eventLoopP95Ms: stat("elP95Ms"), rssTrendMB: trend("rssMB"), heapTrendMB: trend("heapUsedMB"), cores: os.cpus().length,
    };
  }
}
