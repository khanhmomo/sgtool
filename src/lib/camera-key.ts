import { createHmac, timingSafeEqual } from "crypto";

/** Share key for the co-leader camera-check link — deterministic per event,
    no DB storage needed. Signed with AUTH_SECRET. Fails closed when the
    secret is missing: a forgeable default would expose the roster and
    submission stream of every event. */
export function cameraCheckKey(eventId: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not configured");
  return createHmac("sha256", secret).update(`camera-check:${eventId}`).digest("hex").slice(0, 24);
}

export function validCameraKey(eventId: string, key: string | null): boolean {
  if (!key || !process.env.AUTH_SECRET) return false;
  const expected = cameraCheckKey(eventId);
  if (key.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(key), Buffer.from(expected));
}
