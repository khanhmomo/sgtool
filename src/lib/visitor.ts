import crypto from "crypto";

/** Daily-rotating anonymous visitor id — sha256(ip + ua + UTC date), truncated.
    The daily salt rotation means no long-term tracking is even possible:
    tomorrow the same person produces a different id. Nothing raw is stored. */
export function visitorHash(ip: string, ua: string): string {
  if (!ip) return "";
  const day = new Date().toISOString().slice(0, 10);
  return crypto.createHash("sha256").update(`${ip}|${ua}|${day}`).digest("hex").slice(0, 20);
}
