import { notFound } from "next/navigation";
import { after } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/auth";
import { connectDB } from "@/lib/db";
import { visitorHash } from "@/lib/visitor";
import { Event, FileDoc, PageView } from "@/lib/models";
import { serializePublicEvent, serializeFile } from "@/lib/serialize";
import PublicEvent from "@/components/PublicEvent";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await props.params;
  await connectDB();
  const event = await Event.findOne({ shareSlug: slug }).select("name").lean();
  return { title: event ? `${event.name} — Sportograf TL` : "Event — Sportograf TL" };
}

export default async function PublicEventPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await props.params;
  await connectDB();
  const event = await Event.findOne({ shareSlug: slug }).populate("teamLeaders", "acronym name");
  if (!event) {
    notFound();
  }
  const files = await FileDoc.find({ eventId: event._id, hidden: { $ne: true } }).sort({ createdAt: -1 }).lean();

  // First-party traffic analytics — the geo headers must be read BEFORE after()
  // (request APIs are unavailable inside the callback in Server Components).
  // Signed-in staff previewing their own event are not counted; bots neither.
  const h = await headers();
  const country = h.get("x-vercel-ip-country") || "";
  const referrer = h.get("referer") || "";
  const ua = h.get("user-agent") || "";
  const ip = (h.get("x-forwarded-for") || "").split(",")[0].trim();
  const vid = visitorHash(ip, ua);
  const session = await auth();
  const isBot = /bot|crawl|spider|slurp|headless|lighthouse/i.test(ua);
  const eventId = event._id;
  if (!session?.user?.id && !isBot) {
    after(async () => {
      try {
        await connectDB();
        await PageView.create({ event: eventId, slug, category: "photographer", visitorId: vid, country, referrer: referrer.slice(0, 300) });
      } catch {
        // analytics must never break the public page
      }
    });
  }

  return (
    <PublicEvent event={serializePublicEvent(event)} files={files.map(serializeFile)} />
  );
}
