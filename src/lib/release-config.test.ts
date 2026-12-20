import { existsSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { CURRENT_RELEASE } from "./release";

describe("release configuration integrity", () => {
  it("has a well-formed versioned identity", () => {
    expect(CURRENT_RELEASE.version).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(CURRENT_RELEASE.title.length).toBeGreaterThan(0);
    expect(CURRENT_RELEASE.tutorialHref).toBe("/tutorial");
  });

  it("every slide has copy, visuals and alt text — no empty or broken slides", () => {
    expect(CURRENT_RELEASE.slides.length).toBe(5);
    for (const s of CURRENT_RELEASE.slides) {
      expect(s.headline.length).toBeGreaterThan(3);
      expect(s.description.length).toBeGreaterThan(10);
      expect(s.frames.length).toBeGreaterThan(0);
      for (const f of s.frames) {
        expect(f.alt.length).toBeGreaterThan(10);
        expect(f.w).toBeGreaterThan(10);
        expect(f.w).toBeLessThanOrEqual(100);
        expect(f.x).toBeGreaterThanOrEqual(0);
        expect(f.y).toBeGreaterThanOrEqual(0);
        expect(f.x + f.w).toBeLessThanOrEqual(102); // small tolerance for shadow
        const file = path.join(process.cwd(), "public", f.src);
        expect(existsSync(file), `missing asset ${f.src}`).toBe(true);
      }
    }
  });

  it("first slide welcomes, last slide points to the tutorial", () => {
    const [first, , , , last] = CURRENT_RELEASE.slides;
    expect(first.primaryAction?.kind).toBe("next");
    expect(first.secondaryAction?.kind).toBe("skip");
    expect(last.primaryAction?.kind).toBe("tutorial");
    expect(last.secondaryAction?.kind).toBe("close");
  });

  it("HYROX-specific visuals are explicitly tagged", () => {
    const hyroxFrames = CURRENT_RELEASE.slides
      .flatMap((s) => s.frames)
      .filter((f) => f.src.includes("hyrox") || f.src.includes("rotation"));
    expect(hyroxFrames.length).toBeGreaterThan(0);
    for (const f of hyroxFrames) expect(f.hyroxTag).toBe(true);
  });
});
