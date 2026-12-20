import { describe, expect, it } from "vitest";
import { pdfCacheKey, renderPdfCached } from "./pdf-cache";

const baseInput = () => ({
  event: {
    id: "ev1", name: "Race", date: "2026-03-14", tactic: "plan",
    updatedAt: "2026-03-01T10:00:00.000Z", createdAt: "2026-02-01T10:00:00.000Z",
  },
  onlyDate: undefined, dayNum: undefined,
});

describe("pdfCacheKey", () => {
  it("is stable for identical content", () => {
    expect(pdfCacheKey("tactic", baseInput())).toBe(pdfCacheKey("tactic", baseInput()));
  });

  it("changes when rendered content changes", () => {
    const a = baseInput();
    const b = { ...baseInput(), event: { ...baseInput().event, tactic: "revised plan" } };
    expect(pdfCacheKey("tactic", a)).not.toBe(pdfCacheKey("tactic", b));
  });


  it("changes with publication state so unpublished content can never reuse a published render", () => {
    const a = { ...baseInput(), event: { ...baseInput().event, tacticPublished: false } };
    const b = { ...baseInput(), event: { ...baseInput().event, tacticPublished: true } };
    expect(pdfCacheKey("tactic-public", a)).not.toBe(pdfCacheKey("tactic-public", b));
  });

  it("changes with day selection inputs", () => {
    const a = baseInput();
    const b = { ...baseInput(), onlyDate: "2026-03-14", dayNum: 1 };
    expect(pdfCacheKey("tactic", a)).not.toBe(pdfCacheKey("tactic", b));
  });

  it("ignores modification-timestamp metadata so unrelated writes do not bust the cache", () => {
    const a = baseInput();
    const b = { ...baseInput(), event: { ...baseInput().event, updatedAt: "2026-03-01T11:30:00.000Z" } };
    expect(pdfCacheKey("tactic", a)).toBe(pdfCacheKey("tactic", b));
  });

  it("separates templates so public and authenticated renders never share entries", () => {
    expect(pdfCacheKey("tactic", baseInput())).not.toBe(pdfCacheKey("tactic-public", baseInput()));
  });
});

describe("renderPdfCached", () => {
  it("renders once and serves subsequent hits from cache", async () => {
    const key = `test:${Date.now()}:once`;
    let renders = 0;
    const render = async () => { renders += 1; return Buffer.from("pdf-bytes"); };
    const first = await renderPdfCached(key, render);
    const second = await renderPdfCached(key, render);
    expect(renders).toBe(1);
    expect(second.equals(first)).toBe(true);
  });

  it("re-renders for a different key", async () => {
    let renders = 0;
    const render = async () => { renders += 1; return Buffer.from(`pdf-${renders}`); };
    await renderPdfCached(`test:${Date.now()}:k1`, render);
    await renderPdfCached(`test:${Date.now()}:k2`, render);
    expect(renders).toBe(2);
  });


  it("shares one in-flight render for concurrent identical content", async () => {
    const key = `test:${Date.now()}:singleflight`;
    let renders = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const render = async () => {
      renders += 1;
      await gate;
      return Buffer.from("shared-pdf");
    };
    const first = renderPdfCached(key, render);
    const second = renderPdfCached(key, render);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(renders).toBe(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.equals(b)).toBe(true);
    expect(renders).toBe(1);
  });

  it("bounds simultaneous different-content renders and starts queued work after completion", async () => {
    // Default PDF_CACHE_MAX_IN_FLIGHT is one render per application instance.
    const prefix = `test:${Date.now()}:bounded`;
    const started: string[] = [];
    const releaseOne: (() => void)[] = [];
    const renderFor = (name: string) => async () => {
      started.push(name);
      await new Promise<void>((resolve) => releaseOne.push(resolve));
      return Buffer.from(name);
    };
    const a = renderPdfCached(`${prefix}:a`, renderFor("a"));
    const b = renderPdfCached(`${prefix}:b`, renderFor("b"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual(["a"]);
    releaseOne.shift()?.();
    await a;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual(["a", "b"]);
    releaseOne.shift()?.();
    await b;
  });

  it("does not cache a failed render", async () => {
    const key = `test:${Date.now()}:failure`;
    let calls = 0;
    await expect(renderPdfCached(key, async () => {
      calls += 1;
      throw new Error("render failed");
    })).rejects.toThrow("render failed");
    const buf = await renderPdfCached(key, async () => {
      calls += 1;
      return Buffer.from("recovered");
    });
    expect(calls).toBe(2);
    expect(buf.toString()).toBe("recovered");
  });
});

import { readFileSync } from "fs";
import { join } from "path";
import { PDF_HASH_EXCLUDED_FIELDS } from "./pdf-cache";

describe("PDF hash exclusion guard", () => {
  it("no PDF template renders an excluded field — otherwise cached output could go stale", () => {
    for (const template of ["tactic-pdf.tsx", "hotel-pdf.tsx"]) {
      const source = readFileSync(join(__dirname, template), "utf8");
      const rendered = new Set([...source.matchAll(/event\.(\w+)/g)].map((m) => m[1]));
      for (const field of PDF_HASH_EXCLUDED_FIELDS) {
        expect(rendered.has(field), `${template} renders event.${field}, which pdf-cache excludes from the content hash — remove it from PDF_HASH_EXCLUDED_FIELDS or stale PDFs will be served`).toBe(false);
      }
    }
  });
});
