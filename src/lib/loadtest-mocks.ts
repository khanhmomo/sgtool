/**
 * Deterministic external-service mocks used only by the isolated reliability
 * harness. They are inert unless SGTOOL_LOADTEST_MOCKS=1 is explicitly set;
 * production deployments do not set or honor this variable implicitly.
 *
 * `fs`/`path` are resolved at call time through process.getBuiltinModule
 * rather than static imports: this module is reachable from the edge
 * instrumentation graph (instrumentation → telemetry → db), where static
 * Node-builtin imports flood every dev request with edge-runtime warnings.
 * The filesystem helpers below only ever execute in the Node-based harness —
 * every one of them is gated behind loadtestMocksEnabled(), which is always
 * false in production and edge contexts.
 */
type FsBuiltin = typeof import("fs");
type PathBuiltin = typeof import("path");

function fsBuiltin(): FsBuiltin | null {
  try {
    const get = (process as { getBuiltinModule?: (m: string) => unknown }).getBuiltinModule;
    return get ? (get.call(process, "fs") as FsBuiltin) : null;
  } catch {
    return null;
  }
}

function pathBuiltin(): PathBuiltin | null {
  try {
    const get = (process as { getBuiltinModule?: (m: string) => unknown }).getBuiltinModule;
    return get ? (get.call(process, "path") as PathBuiltin) : null;
  } catch {
    return null;
  }
}
export type LoadtestFaults = {
  dbDelayMs?: number;
  gemini?: "timeout" | "quota" | "rate-limit" | "error";
  storage?: "timeout" | "error";
  smtp?: "timeout" | "error";
  retentionPauseBeforeRevalidateMs?: number;
};

export function loadtestMocksEnabled(): boolean {
  // Hard-disabled in real production deployments regardless of configuration:
  // Vercel sets VERCEL_ENV=production only for genuine production deployments,
  // so a QA build run locally or in preview can still use the harness while
  // production can never reach mock storage, fault injection or diagnostics.
  if (process.env.VERCEL_ENV === "production") return false;
  return process.env.SGTOOL_LOADTEST_MOCKS === "1";
}

export function loadtestFaults(): LoadtestFaults {
  if (!loadtestMocksEnabled()) return {};
  const file = process.env.SGTOOL_LOADTEST_FAULT_FILE || "";
  if (!file) return {};
  try {
    const fs = fsBuiltin();
    if (!fs || !fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as LoadtestFaults;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function loadtestStorageConfig(): { dir: string; publicBase: string } | null {
  if (!loadtestMocksEnabled()) return null;
  const dir = process.env.SGTOOL_LOADTEST_STORAGE_DIR || "";
  const publicBase = (process.env.SGTOOL_LOADTEST_STORAGE_BASE || "").replace(/\/+$/, "");
  if (!dir || !publicBase) return null;
  return { dir, publicBase };
}

export function loadtestStoragePath(key: string): string | null {
  const cfg = loadtestStorageConfig();
  if (!cfg) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(key)) return null;
  const path = pathBuiltin();
  if (!path) return null;
  const file = path.join(cfg.dir, key);
  return path.resolve(file).startsWith(path.resolve(cfg.dir) + path.sep) ? file : null;
}

export function ensureLoadtestStorageDir() {
  const cfg = loadtestStorageConfig();
  const fs = fsBuiltin();
  if (cfg && fs) fs.mkdirSync(cfg.dir, { recursive: true });
}

export function recordLoadtestMail(message: { to?: unknown; subject?: unknown }) {
  if (!loadtestMocksEnabled()) return;
  const file = process.env.SGTOOL_LOADTEST_MAIL_LOG || "";
  if (!file) return;
  try {
    const fs = fsBuiltin();
    const path = pathBuiltin();
    if (!fs || !path) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({
      at: new Date().toISOString(),
      to: typeof message.to === "string" ? message.to.replace(/(^.).*(@.*$)/, "$1***$2") : "",
      subject: String(message.subject || "").slice(0, 120),
    }) + "\n");
  } catch {
    // Test-harness evidence collection must never affect the application path.
  }
}

export function recordLoadtestRetentionPause(eventId: string) {
  if (!loadtestMocksEnabled()) return;
  const file = process.env.SGTOOL_LOADTEST_RETENTION_PAUSE_SIGNAL || "";
  if (!file) return;
  try {
    const fs = fsBuiltin();
    const path = pathBuiltin();
    if (!fs || !path) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ eventId, at: new Date().toISOString() }));
  } catch {
    // Test synchronization evidence must never affect retention cleanup.
  }
}
