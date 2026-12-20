import type { NextAuthConfig } from "next-auth";

// Edge-safe auth config — providers live in auth.ts.
export const authConfig = {
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  // Required on platforms Auth.js can't auto-detect (Tencent EdgeOne, self-hosted).
  // Harmless on Vercel. Without it every /api/auth/* request fails with the
  // generic "server configuration" error.
  trustHost: true,
  providers: [],
  callbacks: {
    authorized({ auth, request }) {
      const isLoggedIn = !!auth?.user;
      const { pathname } = request.nextUrl;

      const isPublic =
        pathname === "/" ||
        pathname.startsWith("/login") ||
        pathname.startsWith("/register") ||
        pathname.startsWith("/e/");

      if (pathname === "/") {
        return Response.redirect(new URL(isLoggedIn ? "/dashboard" : "/login", request.nextUrl));
      }
      if (isPublic) return true;
      if (!isLoggedIn) return false; // → NextAuth redirects to signIn page
      return true;
    },
    jwt({ token, user }) {
      if (user) {
        token.uid = user.id;
        token.acronym = (user as { acronym?: string }).acronym;
        token.role = (user as { role?: string }).role || "team_leader";
        token.mustChangePassword = !!(user as { mustChangePassword?: boolean }).mustChangePassword;
        token.pwv = Number((user as { passwordVersion?: number }).passwordVersion || 0);
      }
      // NOTE: client-side session update() calls are never trusted as proof
      // of account state — role/validity/password-version are re-established
      // from the database on every server-side authorization check (IA-02).
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = String(token.uid || token.sub || "");
        const u = session.user as { acronym?: string; role?: string; mustChangePassword?: boolean };
        u.acronym = String((token as { acronym?: string }).acronym || "");
        u.role = String((token as { role?: string }).role || "team_leader");
        u.mustChangePassword = !!(token as { mustChangePassword?: boolean }).mustChangePassword;
        (u as { pwv?: number }).pwv = Number((token as { pwv?: number }).pwv ?? 0);
      }
      return session;
    },
  },
} satisfies NextAuthConfig;
