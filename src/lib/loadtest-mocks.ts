import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "fs";
import path from "path";

/**
 * Deterministic external-service mocks used only by the isolated reliability
 * harness. They are inert unless SGTOOL_LOADTEST_MOCKS=1 is explicitly set;
 * production deployments do not set or honor this variable implicitly.
 */
export type LoadtestFaults = {
  dbDelayMs?: number;
  gemini?: "timeout" | "quota" | "rate-limit" | "error";
  storage?: "timeout" | "error";
  smtp?: "timeout" | "error";
  retentionPauseBeforeRevalidateMs?: number;
};

export function loadtestMocksEnabled(): boolean {
  return process.env.SGTOOL_LOADTEST_MOCKS === "1";
}

export function loadtestFaults(): LoadtestFaults {
  if (!loadtestMocksEnabled()) return {};
  const file = process.env.SGTOOL_LOADTEST_FAULT_FILE || "";
  if (!file) return {};
  try {
    if (!existsSync(file)) return {};
    const parsed = JSON.parse(readFileSync(file, "utf8")) as LoadtestFaults;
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
  const file = path.join(cfg.dir, key);
  return path.resolve(file).startsWith(path.resolve(cfg.dir) + path.sep) ? file : null;
}

export function ensureLoadtestStorageDir() {
  const cfg = loadtestStorageConfig();
  if (cfg) mkdirSync(cfg.dir, { recursive: true });
}

export function recordLoadtestMail(message: { to?: unknown; subject?: unknown }) {
  if (!loadtestMocksEnabled()) return;
  const file = process.env.SGTOOL_LOADTEST_MAIL_LOG || "";
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({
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
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ eventId, at: new Date().toISOString() }));
  } catch {
    // Test synchronization evidence must never affect retention cleanup.
  }
}
