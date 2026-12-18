import { notFound } from "next/navigation";
import { cameraCheckTestEnabled } from "@/lib/dev-tools";
import TestClient from "./TestClient";

export const dynamic = "force-dynamic";

// Development tool — production access requires CAMERA_CHECK_TEST_ENABLED=1.
// The test flow burns real AI quota and storage; it is not part of the
// production event workflow. See src/lib/dev-tools.ts.
export default function CameraCheckTestPage() {
  if (!cameraCheckTestEnabled()) notFound();
  return <TestClient />;
}
