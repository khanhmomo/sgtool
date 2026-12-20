import { describe, expect, it } from "vitest";
import { escapeHtml, headerSafe } from "./mail";

describe("mail safety helpers", () => {
  it("escapes HTML metacharacters in user-controlled email content", () => {
    expect(escapeHtml(`<img src=x onerror=alert(1)> & "quoted" 'single'`))
      .toBe("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot; &#39;single&#39;");
  });

  it("removes header line breaks and bounds subject length", () => {
    expect(headerSafe("good\r\nBcc: attacker@example.com")).toBe("good Bcc: attacker@example.com");
    expect(headerSafe("x".repeat(300))).toHaveLength(160);
  });
});
