import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { serializeEvent } from "@/lib/serialize";
import { requireUser } from "@/auth";
import { renderToBuffer } from "@react-pdf/renderer";
import { pdfCacheKey, renderPdfCached, PdfOverloadError } from "@/lib/pdf-cache";
import { HotelPdf } from "@/lib/hotel-pdf";
import { withTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

async function GET_handler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  await connectDB();
  const isAdmin = (user as { role?: string }).role === "admin";
  const event = await Event.findOne(
    isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: (user as { id: string }).id }, { teamLeaders: (user as { id: string }).id }] }
  ).populate("teamLeaders", "acronym name");
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const pdfInput = { event: serializeEvent(event) };
  let buf: Buffer;
  try {
    buf = await renderPdfCached(pdfCacheKey("hotel", pdfInput), () => renderToBuffer(HotelPdf(pdfInput)));
  } catch (err) {
    if (err instanceof PdfOverloadError) {
      return new Response("PDF export is busy — please retry in a few seconds.", { status: 503, headers: { "Retry-After": "5" } });
    }
    throw err;
  }
  const fname = `${String(event.name || "hotel").replace(/[^\w\- ]+/g, "").trim() || "hotel"}-hotels.pdf`;
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fname}"`,
    },
  });
}

export const GET = withTelemetry("/api/events/[id]/hotel-pdf", GET_handler);
