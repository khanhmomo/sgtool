import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import path from "path";

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

describe("API telemetry coverage", () => {
  it("every application route handler uses withTelemetry unless deliberately exempt", () => {
    const root = path.join(process.cwd(), "src", "app", "api");
    const exempt = new Set([
      // Monitoring must not observe itself; this endpoint performs explicit validation.
      path.join(root, "telemetry", "rum", "route.ts"),
      // Explicitly gated isolated-harness helpers return 404 in normal deployments;
      // instrumenting them would make the harness observe its own mock plumbing.
      path.join(root, "loadtest-diagnostics", "route.ts"),
      path.join(root, "loadtest-storage", "[key]", "route.ts"),
    ]);
    const missing = routeFiles(root).filter((file) =>
      !exempt.has(file) && !readFileSync(file, "utf8").includes("withTelemetry")
    );
    expect(missing).toEqual([]);
  });
});
