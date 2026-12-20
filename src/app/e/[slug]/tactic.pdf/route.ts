import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { serializePublicEvent } from "@/lib/serialize";
import { renderToBuffer } from "@react-pdf/renderer";
import { pdfCacheKey, renderPdfCached, PdfOverloadError } from "@/lib/pdf-cache";
import { TacticPdf } from "@/lib/tactic-pdf";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  await connectDB();
  const event = await Event.findOne({ shareSlug: slug }).populate("teamLeaders", "acronym name");
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const pdfInput = { event: serializePublicEvent(event) };
  let buf: Buffer;
  try {
    buf = await renderPdfCached(pdfCacheKey("tactic-public", pdfInput), () => renderToBuffer(TacticPdf(pdfInput)));
  } catch (err) {
    if (err instanceof PdfOverloadError) {
      return new Response("PDF export is busy — please retry in a few seconds.", { status: 503, headers: { "Retry-After": "5" } });
    }
    throw err;
  }
  const fname = `${String(event.name || "tactic").replace(/[^\w\- ]+/g, "").trim() || "tactic"}-tactic.pdf`;
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fname}"`,
    },
  });
}
