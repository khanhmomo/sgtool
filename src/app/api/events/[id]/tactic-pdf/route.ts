import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { serializeEvent } from "@/lib/serialize";
import { requireUser } from "@/auth";
import { renderToBuffer } from "@react-pdf/renderer";
import { pdfCacheKey, renderPdfCached, PdfOverloadError } from "@/lib/pdf-cache";
import { TacticPdf } from "@/lib/tactic-pdf";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

async function GET_handler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const date = new URL(req.url).searchParams.get("date") || "";
  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const event = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: (user as { id: string }).id }, { teamLeaders: (user as { id: string }).id }] }
  ).populate("teamLeaders", "acronym name");
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Day number = position of the requested date among the event's in-range HYROX days
  let dayNum = 0;
  if (date) {
    const start = String(event.date || "").slice(0, 10);
    const end = String(event.endDate || "").slice(0, 10);
    const inRange = (event.hyrox || [])
      .map((d: { date?: string }) => d.date)
      .filter((dt: string | undefined): dt is string => !!dt && (!start || dt >= start) && (!end || dt <= end))
      .sort();
    dayNum = inRange.indexOf(date) + 1;
  }

  const pdfInput = { event: serializeEvent(event), onlyDate: date || undefined, dayNum: dayNum || undefined };
  let buf: Buffer;
  try {
    buf = await renderPdfCached(pdfCacheKey("tactic", pdfInput), () => renderToBuffer(TacticPdf(pdfInput)));
  } catch (err) {
    if (err instanceof PdfOverloadError) {
      return new Response("PDF export is busy — please retry in a few seconds.", { status: 503, headers: { "Retry-After": "5" } });
    }
    throw err;
  }
  const base = String(event.name || "tactic").replace(/[^\w\- ]+/g, "").trim() || "tactic";
  const fname = `${base}${date ? `-${dayNum ? `DAY-${dayNum}` : date}` : ""}-tactic.pdf`;
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fname}"`,
    },
  });
}

export const GET = withTelemetry("/api/events/[id]/tactic-pdf", GET_handler);
