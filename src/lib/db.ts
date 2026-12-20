import mongoose from "mongoose";
import { loadtestFaults } from "./loadtest-mocks";

const MONGODB_URI = process.env.MONGODB_URI || "";

if (!MONGODB_URI) {
  // Warn at build/boot rather than throwing so `next build` still compiles.
  console.warn("MONGODB_URI is not set — database calls will fail until configured.");
}

interface Cached {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

const globalCache = globalThis as unknown as { _mongooseCache?: Cached };
const cached: Cached = globalCache._mongooseCache || { conn: null, promise: null };
globalCache._mongooseCache = cached;

export async function connectDB(): Promise<typeof mongoose> {
  const dbDelayMs = Number(loadtestFaults().dbDelayMs || 0);
  if (dbDelayMs > 0) await new Promise((r) => setTimeout(r, Math.min(dbDelayMs, 10000)));
  if (cached.conn) return cached.conn;
  if (!cached.promise) {
    // Reset the shared promise on failure so transient network errors
    // (Atlas failover, cold-start timeouts) recover on the next request
    // instead of poisoning every future connection attempt.
    cached.promise = mongoose
      .connect(MONGODB_URI, {
        bufferCommands: false,
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 10000,
      })
      .then(
        (m) => m,
        (err) => {
          cached.promise = null;
          throw err;
        }
      );
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

