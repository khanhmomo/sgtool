import { getToken } from "next-auth/jwt";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const OLD_HOST = "sgtool.vercel.app";
const NEW_ORIGIN = "https://sgtool.ktprod.com";

// Next.js 16 "proxy" (formerly middleware).
// Redirects unauthenticated users to /login; public routes pass through.
// Requests to the old domain get a permanent redirect to the new domain,
// preserving path + query and flagging ?moved=1 so the app can show a notice.
//
// NOTE: this deliberately avoids the NextAuth `.auth()` middleware wrapper —
// it rebuilds every response via `new Response(res.body, res)`, which strict
// edge runtimes (Tencent EdgeOne) reject with "The 'status' argument is not
// of type Integer". `getToken` is edge-safe and reconstructs nothing.
export default async function proxy(req: NextRequest) {
  if (req.headers.get("host") === OLD_HOST) {
    const url = new URL(req.nextUrl.pathname + req.nextUrl.search, NEW_ORIGIN);
    url.searchParams.set("moved", "1");
    return NextResponse.redirect(url, 301);
  }

  const secret = process.env.AUTH_SECRET || "dev-secret";
  const token =
    (await getToken({ req, secret, secureCookie: true })) ??
    (await getToken({ req, secret, secureCookie: false }));
  const isLoggedIn = !!token;
  const { pathname } = req.nextUrl;

  const isPublic =
    pathname === "/" ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/register") ||
    pathname.startsWith("/e/");

  if (pathname === "/") {
    return NextResponse.redirect(new URL(isLoggedIn ? "/dashboard" : "/login", req.nextUrl));
  }
  if (isPublic) return NextResponse.next();
  if (!isLoggedIn) {
    const signInUrl = req.nextUrl.clone();
    signInUrl.pathname = "/login";
    signInUrl.searchParams.set("callbackUrl", req.nextUrl.href);
    return NextResponse.redirect(signInUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|uploads|favicon.ico|logo.png).*)"],
};
