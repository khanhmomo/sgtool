/**
 * Server-side session validity cache — the revocation layer for JWT sessions.
 *
 * JWTs are stateless: a token issued before deactivation remains
 * cryptographically valid until expiry. This module re-validates the
 * account against the database (the only source of truth for `active`,
 * `role`, `acronym`, `mustChangePassword`) with a bounded-cost cache:
 * at most ONE user query per user per TTL per serverless instance.
 *
 * Tradeoffs, honestly:
 *  - Deactivation/role changes propagate within TTL_MS (60s), not instantly.
 *  - Cache is per-instance: serverless fleet instances each hold their own.
 *  - During a DB outage, stale entries are used past TTL (availability of
 *    already-trusted state); without any cache entry the lookup fails closed.
 */

export interface AuthRecord {
  active: boolean;
  role: string;
  acronym: string;
  mustChangePassword: boolean;
  passwordVersion?: number;
  at: number;
}

const TTL_MS = 60_000;
const MAX_ENTRIES = 1000;

const cache = new Map<string, AuthRecord>();
// in-flight dedup — a burst of concurrent requests for the same user shares
// one database round trip
const inflight = new Map<string, Promise<AuthRecord>>();

/** Drop cached state for one user (or all) — called eagerly by admin mutation
    routes so revocation on the same instance is immediate, not TTL-bound. */
export function invalidateAuthCache(userId?: string) {
  if (userId) cache.delete(userId);
  else cache.clear();
}

/** Test hook — read cache state without touching the database. */
export function authCacheSize() {
  return cache.size;
}

type Loader = (id: string) => Promise<Omit<AuthRecord, "at"> | null>;

/**
 * Resolve the cached authoritative record for `id`, refreshing through
 * `load` when missing or expired. Deleted/unknown users are negatively
 * cached as inactive — otherwise every request with a stale token would
 * cost a query.
 */
export async function resolveAuthRecord(id: string, load: Loader): Promise<AuthRecord> {
  const now = Date.now();
  const hit = cache.get(id);
  if (hit && now - hit.at < TTL_MS) return hit;

  let p = inflight.get(id);
  if (!p) {
    p = (async (): Promise<AuthRecord> => {
      try {
        const doc = await load(id);
        const rec: AuthRecord = doc
          ? { ...doc, at: Date.now() }
          : { active: false, role: "team_leader", acronym: "", mustChangePassword: false, passwordVersion: 0, at: Date.now() };
        if (cache.size >= MAX_ENTRIES) {
          // oldest-entry eviction — bounded memory
          let oldestKey = "";
          let oldestAt = Infinity;
          for (const [k, v] of cache) {
            if (v.at < oldestAt) { oldestAt = v.at; oldestKey = k; }
          }
          if (oldestKey) cache.delete(oldestKey);
        }
        cache.set(id, rec);
        return rec;
      } catch (err) {
        // DB trouble: serve the stale entry if we have one — the application
        // is database-dependent anyway, and revocation state doesn't become
        // less trustworthy because the network blinked. No entry → propagate.
        const stale = cache.get(id);
        if (stale) return stale;
        throw err;
      } finally {
        inflight.delete(id);
      }
    })();
    inflight.set(id, p);
  }
  return p;
}
