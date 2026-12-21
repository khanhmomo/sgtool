import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import { normalizeTheme, oppositeTheme } from "./theme";
import { serializeUser } from "./serialize";
import { createThemePreferenceWriter } from "./theme-write";

describe("theme preference primitives", () => {
  it("defaults absent, malformed and legacy values to light", () => {
    expect(normalizeTheme(undefined)).toBe("light");
    expect(normalizeTheme(null)).toBe("light");
    expect(normalizeTheme("system")).toBe("light");
    expect(normalizeTheme("dark")).toBe("dark");
  });

  it("toggles exactly between the two supported themes", () => {
    expect(oppositeTheme("light")).toBe("dark");
    expect(oppositeTheme("dark")).toBe("light");
  });

  it("serializes dark only when the authoritative account record is dark", () => {
    const base = { _id: "64b64c000000000000000001", name: "TL", acronym: "TL", email: "tl@example.test" };
    expect(serializeUser(base).theme).toBe("light");
    expect(serializeUser({ ...base, theme: "system" }).theme).toBe("light");
    expect(serializeUser({ ...base, theme: "dark" }).theme).toBe("dark");
    expect(serializeUser({ ...base, theme: "light" }).theme).toBe("light");
  });
});

describe("authenticated theme isolation invariants", () => {
  const root = process.cwd();
  const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
  const shell = readFileSync(path.join(root, "src/components/AppShell.tsx"), "utf8");
  const portal = readFileSync(path.join(root, "src/lib/portal.ts"), "utf8");
  const publicEvent = readFileSync(path.join(root, "src/components/PublicEvent.tsx"), "utf8");

  it("uses explicit account themes and never follows the operating system", () => {
    expect(css).toContain('.sg-app[data-theme="dark"]');
    expect(css).not.toContain("prefers-color-scheme");
    expect(css).not.toMatch(/(^|\s)(html|body|:root)\[data-theme/);
  });

  it("keeps dark compatibility selectors inside the authenticated shell", () => {
    const selectors = css.match(/^[^{}\n]+\{[^{}\n]*\}$/gm) || [];
    const darkSelectors = selectors.filter((line) => line.includes('data-theme="dark"'));
    expect(darkSelectors.length).toBeGreaterThan(100);
    for (const line of darkSelectors) expect(line).toContain(".sg-app");
  });

  it("renders portals inside the themed shell rather than document body", () => {
    expect(shell).toContain('id="sg-app-portal-root"');
    expect(shell).toContain('data-theme={theme}');
    expect(portal).toContain('getElementById("sg-app-portal-root")');
  });

  it("does not introduce theme controls or application theme coupling on photographer pages", () => {
    expect(publicEvent).not.toContain("sg-app");
    expect(publicEvent).not.toContain("data-theme");
    expect(publicEvent).not.toMatch(/Switch to (dark|light) mode/);
    expect(publicEvent).not.toContain("/api/me");
  });
});

describe("theme preference write coalescing", () => {

  it("debounces a rapid burst into one final-state save", async () => {
    vi.useFakeTimers();
    const saves: string[] = [];
    const writer = createThemePreferenceWriter({ save: async (theme) => { saves.push(theme); } });
    writer.request("dark");
    writer.request("light");
    writer.request("dark");
    writer.request("light");
    writer.request("dark");
    await vi.advanceTimersByTimeAsync(179);
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.runAllTimersAsync();
    expect(saves).toEqual(["dark"]);
    vi.useRealTimers();
  });

  it("serializes a change that arrives while an earlier save is in flight", async () => {
    vi.useFakeTimers();
    const saves: string[] = [];
    let releaseFirst!: () => void;
    const first = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const writer = createThemePreferenceWriter({
      save: async (theme) => {
        saves.push(theme);
        if (saves.length === 1) await first;
      },
    });
    writer.request("dark");
    await vi.advanceTimersByTimeAsync(180);
    expect(saves).toEqual(["dark"]);
    writer.request("light");
    await vi.advanceTimersByTimeAsync(180);
    releaseFirst();
    await vi.runAllTimersAsync();
    expect(saves).toEqual(["dark", "light"]);
    vi.useRealTimers();
  });

  it("reports a failed final save once without unbounded retries", async () => {
    vi.useFakeTimers();
    let failures = 0;
    let attempts = 0;
    const writer = createThemePreferenceWriter({
      save: async () => { attempts += 1; throw new Error("offline"); },
      onFailure: () => { failures += 1; },
    });
    writer.request("dark");
    await vi.advanceTimersByTimeAsync(180);
    await vi.runAllTimersAsync();
    expect(attempts).toBe(1);
    expect(failures).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(attempts).toBe(1);
    vi.useRealTimers();
  });
});
