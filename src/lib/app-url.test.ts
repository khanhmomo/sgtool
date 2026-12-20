import { afterEach, describe, expect, it, vi } from "vitest";
import { appBaseUrl } from "./app-url";

describe("appBaseUrl", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("prefers the canonical AUTH_URL", () => {
    vi.stubEnv("AUTH_URL", "https://planner.example.com/");
    expect(appBaseUrl()).toBe("https://planner.example.com");
  });

  it("does not trust the Host header in production", () => {
    vi.stubEnv("AUTH_URL", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "production");
    const req = new Request("https://attacker.example/x", { headers: { host: "attacker.example" } });
    expect(appBaseUrl(req)).toBe("https://sgtool.ktprod.com");
  });

  it("uses the request host for local development links", () => {
    vi.stubEnv("AUTH_URL", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "development");
    const req = new Request("http://localhost:3000/x", { headers: { host: "localhost:3000" } });
    expect(appBaseUrl(req)).toBe("http://localhost:3000");
  });
});
