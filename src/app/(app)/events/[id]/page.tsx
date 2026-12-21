import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { headers } from "next/headers";
import { requireUser } from "@/auth";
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
    const user = await requireUser();
    if (!user) redirect("/login");
    const { id } = await props.params;
    const { tab, day, focus } = await props.searchParams;

    await connectDB();
    const isAdmin = user.role === "admin";
    // The files query keys off the URL id, not the event document — running it
    // concurrently with the event lookup removes one full database round trip
    // from the critical path (~250ms at production network latency). Behavior
    // is unchanged: files are only rendered when the event itself resolves.
    // Course geometry (legs[].points — up to 98% of large event documents) is
    // never serialized on this page: the workspace lazy-loads it via the API.
    // Excluding it in the projection removes that transfer/parse cost from the
    // critical path — measured ~1.4s → ~0.3s for the largest production events.
    const [event, files] = await Promise.all([
      Event.findOne(isAdmin ? { _id: id } : { _id: id, $or: [{ ownerId: user.id }, { teamLeaders: user.id }] })
        .select("-course.legs"),
      FileDoc.find({ eventId: id }).sort({ createdAt: -1 }).lean(),
    ]);
    if (!event) notFound();

    // Team-leader traffic analytics — one record per workspace page load (the
    // live poll hits the API, not this page, so it never inflates counts).
    // Reads of request headers must happen before after().
    const h = await headers();
    const country = h.get("x-vercel-ip-country") || "";
    const ua = h.get("user-agent") || "";
    const ip = (h.get("x-forwarded-for") || "").split(",")[0].trim();
    const vid = visitorHash(ip, ua);
    const eventId = event._id;
    const userId = user.id;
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
