import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { authConfig } from "@/auth.config";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { traceStage } from "@/lib/request-context";
import { resolveAuthRecord } from "@/lib/auth-cache";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = String(credentials?.email || "").toLowerCase().trim();
        const password = String(credentials?.password || "");
        if (!email || !password) return null;

        await connectDB();
        const user = await User.findOne({ email });
        if (!user || user.active === false) return null;
        const ok = await bcrypt.compare(password, user.passwordHash);
        if (!ok) return null;

        return {
          id: String(user._id),
          name: user.name,
          email: user.email,
          image: user.image || undefined,
          acronym: user.acronym,
          role: user.role || "team_leader",
          mustChangePassword: !!user.mustChangePassword,
          passwordVersion: Number(user.passwordVersion || 0),
        };
      },
    }),
  ],
});

/** Require an authenticated user inside route handlers / server pages.
 *
 *  The JWT proves identity; the DATABASE decides validity. Role, acronym and
 *  active-state are read from the cached authoritative record (see
 *  lib/auth-cache) — never trusted from the token — so deactivating an
 *  account or changing a role revokes access within one cache TTL even for
 *  previously issued sessions. Cost: ≤1 user query per user per minute per
 *  serverless instance. */
export async function requireUser() {
  const session = await traceStage("auth", "session lookup", () => auth());
  if (!session?.user?.id) return null;
  const rec = await traceStage("auth", "account validity", () =>
    resolveAuthRecord(session.user!.id!, async (id) => {
      await connectDB();
      const u = await User.findById(id).select("role active acronym mustChangePassword passwordVersion").lean();
      if (!u) return null;
      return {
        active: u.active !== false,
        role: u.role === "admin" ? "admin" : "team_leader",
        acronym: u.acronym || "",
        mustChangePassword: !!u.mustChangePassword,
        passwordVersion: Number((u as { passwordVersion?: number }).passwordVersion || 0),
      };
    })
  );
  if (!rec.active) return null;
  // Password rotation/reset invalidates previously issued tokens: the JWT
  // carries the password version captured at login; any mismatch means the
  // credential this session was established with no longer exists.
  const tokenPwv = Number((session.user as { pwv?: number }).pwv ?? 0);
  if (tokenPwv !== Number((rec as { passwordVersion?: number }).passwordVersion ?? 0)) return null;
  return {
    id: session.user.id,
    name: session.user.name || "",
    email: session.user.email || "",
    acronym: rec.acronym,
    role: rec.role === "admin" ? "admin" : "team_leader",
    mustChangePassword: rec.mustChangePassword,
  };
}

/** Require an admin user — returns null for TLs or anonymous callers. */
export async function requireAdmin() {
  const user = await requireUser();
  return user?.role === "admin" ? user : null;
}
