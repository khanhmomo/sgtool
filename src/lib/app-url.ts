import { isProductionRuntime } from "./runtime-env";

/** Canonical application base URL for outbound links.
 *  AUTH_URL is the production source of truth. Deployment/request hosts are
 *  fallbacks for preview and local development so links never become relative.
 *  In production the client-controlled Host header is deliberately not trusted. */
export function appBaseUrl(req?: Request): string {
  if (process.env.AUTH_URL) return process.env.AUTH_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (!isProductionRuntime() && req) {
    const proto = req.headers.get("x-forwarded-proto") || "http";
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    if (host) return `${proto}://${host.split(",")[0].trim()}`;
  }
  return "https://sgtool.ktprod.com";
}
