import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const OLD_HOST = "sgtool.vercel.app";
const NEW_ORIGIN = "https://sgtool.ktprod.com";

// Next.js 16 "proxy" (formerly middleware) — intentionally minimal.
//
// NO auth logic here: every protected surface already enforces sessions
// server-side in the Node runtime — the (app) layout redirects to /login,
// station-fit does its own auth() check, and API routes use requireUser.
// The root page redirects to /dashboard, which itself bounces to /login
// when unauthenticated — so the login gating works without middleware.
//
// (Auth was moved out of middleware because edge runtimes like Tencent
// EdgeOne don't expose env vars there, so session JWTs can't be decoded —
// valid logins bounced back to /login.)
export default async function proxy(req: NextRequest) {
  if (req.headers.get("host") === OLD_HOST) {
    const url = new URL(req.nextUrl.pathname + req.nextUrl.search, NEW_ORIGIN);
    url.searchParams.set("moved", "1");
    return NextResponse.redirect(url, 301);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|uploads|favicon.ico|logo.png).*)"],
};
