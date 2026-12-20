import { NextResponse, type NextRequest } from "next/server";
import { handlers } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { allowAuthEndpointPost, allowCredentialAttempt, credentialEmail, isCredentialsCallback } from "@/lib/auth-login-guard";

// Auth.js itself is part of the monitored user-facing surface. Wrapping it
// here keeps sign-in latency/failures visible while the telemetry layer still
// records only the normalized route — never credentials or cookies.
export const GET = withTelemetry("/api/auth/[...nextauth]", (req: Request) => handlers.GET(req as NextRequest));

async function POST_handler(req: Request) {
  // Credential brute-force damping happens before Auth.js verifies the body.
  // The email is read from a clone only to key the per-account budget; it is
  // never logged or persisted by telemetry.
  if (!allowAuthEndpointPost(req)) {
    return NextResponse.json({ error: "Too many authentication requests — try again later" }, { status: 429 });
  }
  const email = isCredentialsCallback(req) ? await credentialEmail(req) : "";
  if (!allowCredentialAttempt(req, email)) {
    return NextResponse.json({ error: "Too many sign-in attempts — try again later" }, { status: 429 });
  }
  return handlers.POST(req as NextRequest);
}

export const POST = withTelemetry("/api/auth/[...nextauth]", POST_handler);
