// Rotating challenge code for camera-check freshness proof.
//
// The clock frame shows a short code derived from the event + current time
// window. Because the photographer must photograph the clock WITH their
// camera, a matching code proves the photos are fresh — reused photos carry
// an expired code, and another event's clock carries a different one.
//
// Not cryptographic security — the goal is making stale-photo reuse fail,
// not resisting determined forgery. Must run identically on client (clock
// display) and server (validation), so it's pure sync arithmetic.

// Unambiguous alphabet — no 0/O, 1/I/L confusion for the vision AI.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Window length: 10 minutes. Validation accepts the current and previous
 *  window, so a code stays valid 10–20 minutes — long enough for the
 *  photograph → upload → validate ritual, short enough to kill day-old reuse. */
export const CHALLENGE_WINDOW_MS = 10 * 60 * 1000;
export const CHALLENGE_GRACE_WINDOWS = 1;

function windowIndex(offset = 0): number {
  return Math.floor(Date.now() / CHALLENGE_WINDOW_MS) - offset;
}

function hashStr(s: string): number {
  // djb2 + integer finalizer — non-cryptographic, but well-mixed enough that
  // consecutive windows/events produce unrelated-looking codes
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** The 5-character challenge code for an event at the current time window
 *  (offset > 0 looks back at previous windows, for validation grace). */
export function challengeCode(eventKey: string, offset = 0): string {
  const win = windowIndex(offset);
  let out = "";
  for (let i = 0; i < 5; i++) {
    out += ALPHABET[hashStr(`${eventKey}#${win}#${i}`) % ALPHABET.length];
  }
  return out;
}

/** All currently acceptable codes — current window plus grace windows. */
export function acceptableChallengeCodes(eventKey: string): string[] {
  const out: string[] = [];
  for (let i = 0; i <= CHALLENGE_GRACE_WINDOWS; i++) out.push(challengeCode(eventKey, i));
  return out;
}

/** Normalize an AI-extracted code for comparison — uppercase, strip anything
 *  that isn't alphanumeric. The alphabet avoids ambiguous glyphs entirely,
 *  so no substitution guessing is needed. */
export function normalizeChallengeInput(raw: string | null): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
