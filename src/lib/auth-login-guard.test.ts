import { describe, expect, it } from "vitest";
import { allowAuthPost, authLoginLimits, credentialEmail, isCredentialsCallback } from "./auth-login-guard";

function loginRequest(email: string, ip: string) {
  return new Request("http://localhost/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip },
    body: new URLSearchParams({ email, password: "secret", csrfToken: "csrf" }),
  });
}

describe("auth login guard", () => {
  it("detects the credentials callback and reads email from a clone", async () => {
    const req = loginRequest("TL@example.com", "198.51.100.10");
    expect(isCredentialsCallback(req)).toBe(true);
    expect(await credentialEmail(req)).toBe("tl@example.com");
    // the original request body remains available for Auth.js
    expect(await req.text()).toContain("password=secret");
  });

  it("bounds repeated attempts for one account behind one IP", () => {
    const ip = "198.51.100.101";
    for (let i = 0; i < authLoginLimits.loginIdentity; i++) {
      expect(allowAuthPost(loginRequest("same@example.com", ip), "same@example.com")).toBe(true);
    }
    expect(allowAuthPost(loginRequest("same@example.com", ip), "same@example.com")).toBe(false);
  });

  it("does not apply the small identity budget to unrelated auth posts", () => {
    const ip = "198.51.100.102";
    const signout = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: { "x-forwarded-for": ip },
    });
    expect(allowAuthPost(signout)).toBe(true);
  });
});
