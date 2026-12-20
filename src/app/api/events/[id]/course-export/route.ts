import { NextResponse } from "next/server";
import { requireUser } from "@/auth";
import { withTelemetry } from "@/lib/api-telemetry";
import { loadCourseExport } from "@/lib/course-export-db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function flag(value: string | null, fallback: boolean): boolean {
  if (value === null) return fallback;
  return value === "1" || value === "true";
}

async function GET_handler(req: Request, ctx: Ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const format = url.searchParams.get("format") === "kml" ? "kml" : url.searchParams.get("format") === "gpx" ? "gpx" : "";
  if (!format) return NextResponse.json({ error: "Unsupported export format" }, { status: 400 });
  const positionIds = [...new Set((url.searchParams.get("positionIds") || "").split(",").map((x) => x.trim()).filter(Boolean))];
  const result = await loadCourseExport(id, user, {
    format,
    includeCourse: flag(url.searchParams.get("course"), true),
    includePositions: flag(url.searchParams.get("positions"), true),
    includeReports: flag(url.searchParams.get("reports"), false),
    day: url.searchParams.get("day") || undefined,
    positionIds,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return new NextResponse(result.result.xml, {
    headers: {
      "Content-Type": result.contentType,
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "no-store",
      "X-Export-Counts": JSON.stringify(result.result.counts),
    },
  });
}

export const GET = withTelemetry("/api/events/[id]/course-export", GET_handler);
