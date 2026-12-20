import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/auth";
import { connectDB } from "@/lib/db";
import { visitorHash } from "@/lib/visitor";
import { Event, FileDoc, PageView } from "@/lib/models";
import { serializeEvent, serializeFile } from "@/lib/serialize";
import EventWorkspace from "@/components/workspace/EventWorkspace";
import { withPageTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

export default async function EventPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; day?: string; focus?: string }>;
}) {
  return withPageTelemetry("/events/[id]", async () => {
    const session = await auth();
    if (!session?.user?.id) redirect("/login");
    const { id } = await props.params;
    const { tab, day, focus } = await props.searchParams;

    await connectDB();
    const isAdmin = (session.user as { role?: string }).role === "admin";
    const event = await Event.findOne(isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: session.user.id }, { teamLeaders: session.user.id }] });
    if (!event) notFound();
    const files = await FileDoc.find({ eventId: event._id }).sort({ createdAt: -1 }).lean();

    // Team-leader traffic analytics — one record per workspace page load (the
    // live poll hits the API, not this page, so it never inflates counts).
    // Reads of request headers must happen before after().
    const h = await headers();
    const country = h.get("x-vercel-ip-country") || "";
    const ua = h.get("user-agent") || "";
    const ip = (h.get("x-forwarded-for") || "").split(",")[0].trim();
    const vid = visitorHash(ip, ua);
    const eventId = event._id;
    const userId = session.user.id;
    const slug = event.shareSlug || "";
    after(async () => {
      try {
        await connectDB();
        await PageView.create({ event: eventId, slug, category: "team_leader", visitorId: vid, userId, country });
      } catch {
        // analytics must never break the workspace
      }
    });

    return (
      <EventWorkspace
        event={serializeEvent(event, { includeCourse: false })}
        files={files.map(serializeFile)}
        initialTab={tab}
        initialDay={day}
        initialFocus={focus}
      />
    );
  });
}
