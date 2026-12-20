import { clientIp, rateLimit } from "./rate-limit";

const WINDOW_MS = 10 * 60_000;
const AUTH_POST_LIMIT = 90;       // sign-in, sign-out and CSRF-carrying auth posts per IP
const LOGIN_IP_LIMIT = 20;        // credential attempts per IP
const LOGIN_IDENTITY_LIMIT = 8;   // credential attempts for one account behind one IP

export function isCredentialsCallback(req: Request): boolean {
  return new URL(req.url).pathname.endsWith("/api/auth/callback/credentials");
}

/** Read the submitted account email without consuming the request passed to Auth.js. */
export async function credentialEmail(req: Request): Promise<string> {
  try {
    const type = req.headers.get("content-type") || "";
    if (!type.includes("application/x-www-form-urlencoded") && !type.includes("multipart/form-data")) return "";
    const length = Number(req.headers.get("content-length") || "0");
    if (length > 64 * 1024) return "";
    const form = await req.clone().formData();
    return String(form.get("email") || "").trim().toLowerCase().slice(0, 160);
  } catch {
    return "";
  }
}

/**
 * Best-effort abuse damping for credentials sign-in. This is deliberately
 * in-memory like the rest of the rate limiter: it raises the cost of casual
 * brute force without putting an extra database write in the authentication
 * availability path. It is not a distributed security boundary. The coarse IP
 * budget is applied before parsing an auth POST body.
 */
export function allowAuthEndpointPost(req: Request): boolean {
  return rateLimit(`auth:post:${clientIp(req)}`, AUTH_POST_LIMIT, WINDOW_MS);
}

/** Credential-attempt budgets applied after the form clone has been bounded/parsed. */
export function allowCredentialAttempt(req: Request, email = ""): boolean {
  if (!isCredentialsCallback(req)) return true;
  const ip = clientIp(req);
  if (!rateLimit(`auth:login:ip:${ip}`, LOGIN_IP_LIMIT, WINDOW_MS)) return false;
  if (email && !rateLimit(`auth:login:id:${ip}:${email}`, LOGIN_IDENTITY_LIMIT, WINDOW_MS)) return false;
  return true;
}

export function allowAuthPost(req: Request, email = ""): boolean {
  return allowAuthEndpointPost(req) && allowCredentialAttempt(req, email);
}

export const authLoginLimits = {
  windowMs: WINDOW_MS,
  authPost: AUTH_POST_LIMIT,
  loginIp: LOGIN_IP_LIMIT,
  loginIdentity: LOGIN_IDENTITY_LIMIT,
};
