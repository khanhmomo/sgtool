/**
 * Development-tooling gate — test surfaces (camera-check test pages and their
 * API) must not be live in production by default: they burn paid AI quota and
 * write storage/submissions outside the real event workflow.
 *
 * Non-production: always available (local dev, preview).
 * Production: only when CAMERA_CHECK_TEST_ENABLED=1 is explicitly set.
 */
import { isProductionRuntime } from "./runtime-env";

export function cameraCheckTestEnabled(): boolean {
  if (!isProductionRuntime()) return true;
  return process.env.CAMERA_CHECK_TEST_ENABLED === "1";
}
