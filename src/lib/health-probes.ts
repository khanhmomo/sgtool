/**
 * Lightweight service health probes — run from the per-minute cron tick,
 * NOT on user traffic. Each probe is cheap, timeout-bounded, and writes a
 * TelemetryHealth sample. Probes measure real dependency reachability;
 * they never fabricate health.
 */
import { performance } from "perf_hooks";
import { loadtestStorageConfig } from "./loadtest-mocks";

export interface ProbeResult {
  service: string;
  ok: boolean;
  durMs: number;
  detail: string;
}

async function timed<T>(fn: () => Promise<T>, timeoutMs = 5000): Promise<{ ok: boolean; durMs: number; detail: string }> {
  const start = performance.now();
  try {
    await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("probe timeout")), timeoutMs)),
    ]);
    return { ok: true, durMs: performance.now() - start, detail: "" };
  } catch (e) {
    return {
      ok: false,
      durMs: performance.now() - start,
      detail: (e instanceof Error ? e.message : String(e)).slice(0, 120),
    };
  }
}

/** Database connectivity + round-trip latency via a real ping command. */
export async function probeDatabase(): Promise<ProbeResult> {
  const r = await timed(async () => {
    const { connectDB } = await import("./db");
    const conn = await connectDB();
    await conn.connection.db?.admin().ping();
  });
  return { service: "database", ...r };
}

/**
 * Storage reachability — HEAD request against the R2 public base URL.
 * Zero-cost, no object writes, no quota impact. In local-dev mode (no R2
 * configured) storage is the filesystem, which needs no network probe.
 */
export async function probeStorage(): Promise<ProbeResult> {
  const { r2ConfigurationState } = await import("./storage");
  const { localFilesystemStorageAllowed } = await import("./runtime-env");
  const config = r2ConfigurationState();
  const mockStorage = loadtestStorageConfig();
  if (config !== "configured" && mockStorage) {
    const r = await timed(async () => {
      const res = await fetch(`${mockStorage.publicBase}/seed.pdf`, { cache: "no-store" });
      if (!res.ok) throw new Error(`mock storage endpoint HTTP ${res.status}`);
      await res.arrayBuffer();
    });
    return { service: "storage", ...r };
  }
  if (config !== "configured") {
    if (localFilesystemStorageAllowed() && config === "missing") {
      return { service: "storage", ok: true, durMs: 0, detail: "local-fs (dev mode)" };
    }
    return {
      service: "storage",
      ok: false,
      durMs: 0,
      detail: config === "partial" ? "R2 configuration incomplete" : "R2 is not configured for this serverless runtime",
    };
  }
  const base = process.env.R2_PUBLIC_BASE_URL;
  const r = await timed(async () => {
    const res = await fetch(base!, { method: "HEAD", cache: "no-store" });
    // 404/403 still prove reachability — only network failure or 5xx means trouble
    if (res.status >= 500) throw new Error(`storage endpoint HTTP ${res.status}`);
  });
  return { service: "storage", ...r };
}

/**
 * Authentication subsystem — verifies the user collection is queryable,
 * which is what every login actually depends on. Does NOT test credentials.
 */
export async function probeAuth(): Promise<ProbeResult> {
  const r = await timed(async () => {
    const { connectDB } = await import("./db");
    const { User } = await import("./models");
    await connectDB();
    await User.countDocuments().limit(1);
  });
  return { service: "auth", ...r };
}

/** Run all probes concurrently — total cost bounded by the slowest probe. */
export async function runAllProbes(): Promise<ProbeResult[]> {
  return Promise.all([probeDatabase(), probeStorage(), probeAuth()]);
}
