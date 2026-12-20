import { describe, expect, it } from "vitest";
import { extractCoords } from "./coords";

describe("extractCoords malformed input", () => {
  it("returns null for a bare percent sign instead of throwing URIError", () => {
    expect(() => extractCoords("%")).not.toThrow();
    expect(extractCoords("%")).toBeNull();
  });
  it("returns null for truncated percent-encoding inside a maps URL", () => {
    expect(extractCoords("https://maps.google.com/place/%E4%B8")).toBeNull();
  });
  it("still parses valid google maps URLs", () => {
    const c = extractCoords("https://www.google.com/maps/@31.2304,121.4737,15z");
    expect(c).not.toBeNull();
    expect(Math.abs((c?.lat ?? 0) - 31.2304) < 0.01).toBe(true);
  });
});
