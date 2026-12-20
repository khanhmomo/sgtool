import { describe, expect, it } from "vitest";
import { classifyRequest, recordSpan, runWithRequestContext, type RequestContext } from "./request-context";

describe("request classification", () => {
  it("classifies instrumented high-traffic pages by audience", () => {
    expect(classifyRequest("/e/[slug]")).toBe("photographer");
    expect(classifyRequest("/events/[id]")).toBe("team-leader");
  });
});

describe("request waterfall span bounds", () => {
  it("reports when the bounded span buffer is full", () => {
    const ctx: RequestContext = { reqId: "r-test", route: "/api/test", startTime: performance.now(), spans: [] };
    runWithRequestContext(ctx, () => {
      for (let i = 0; i < 40; i++) {
        expect(recordSpan("db", `op.${i}`, i, 1)).toBe(true);
      }
      expect(recordSpan("db", "op.overflow", 41, 1)).toBe(false);
    });
    expect(ctx.spans).toHaveLength(40);
  });
});
