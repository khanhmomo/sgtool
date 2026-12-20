import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * IA-10 — exactly one logical request row per invocation, whether the
 * handler returns 2xx/4xx/5xx or THROWS. Stage metrics are classified
 * separately from logical requests.
 */
const captured: unknown[] = [];
vi.mock("./telemetry", () => ({
  bufferRequest: (row: unknown) => captured.push(row),
  captureError: () => {},
  flushTelemetry: async () => ({ flushed: 0 }),
  TELEMETRY_ENV: "test",
  APP_VERSION: "test",
  DEPLOY_REGION: "test",
}));
vi.mock("next/server", () => ({
  after: () => {},
  NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ status: init?.status || 200, json: async () => body }) },
}));

import { withTelemetry } from "./api-telemetry";

describe("IA-10 withTelemetry request accounting", () => {
  beforeEach(() => captured.splice(0));

  async function drain(p: Promise<Response> | Response): Promise<void> {
    await Promise.resolve(p).catch(() => null);
  }

  it("records exactly one row for a returned 200", async () => {
    const h = withTelemetry("/api/x", async () => new Response("ok", { status: 200 }));
    await drain(h(new Request("http://localhost/api/x")));
    expect(captured).toHaveLength(1);
    expect((captured[0] as { status: number }).status).toBe(200);
  });

  it("records exactly one row for a returned 4xx", async () => {
    const h = withTelemetry("/api/x", async () => new Response("no", { status: 422 }));
    await drain(h(new Request("http://localhost/api/x")));
    expect(captured).toHaveLength(1);
    expect((captured[0] as { status: number }).status).toBe(422);
  });

  it("records exactly one row for a returned 5xx", async () => {
    const h = withTelemetry("/api/x", async () => new Response("err", { status: 500 }));
    await drain(h(new Request("http://localhost/api/x")));
    expect(captured).toHaveLength(1);
  });

  it("records exactly one row when the handler THROWS — the request is not lost from statistics", async () => {
    const h = withTelemetry("/api/x", async () => {
      throw new Error("boom");
    });
    await drain(h(new Request("http://localhost/api/x")));
    expect(captured).toHaveLength(1);
    const row = captured[0] as { status: number; ok: boolean; durMs: number };
    expect(row.status).toBe(500);
    expect(row.ok).toBe(false);
    expect(row.durMs).toBeGreaterThanOrEqual(0);
  });
});
