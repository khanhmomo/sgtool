import Link from "next/link";
import { Plus, CalendarDays } from "lucide-react";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { connectDB } from "@/lib/db";
import { Event } from "@/lib/models";
import { serializeEvent } from "@/lib/serialize";
import { Button, Empty } from "@/components/ui";
import EventCard from "@/components/EventCard";
import type { EventDTO } from "@/types";
import AdminDashboardClient from "@/components/admin/AdminDashboardClient";
import type { DashFilters } from "@/lib/admin-dashboard";

export const dynamic = "force-dynamic";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  // ── Admin: global operations command center ──
  if ((session.user as { role?: string }).role === "admin") {
    const sp = await searchParams;
    const filters: DashFilters = {
      range: sp.range || "7d",
      type: sp.type || "",
      country: sp.country || "",
      tl: sp.tl || "",
      status: sp.status || "",
    };
    // The page is a thin shell by design: auth + initial URL state only.
    // Data flows client-side through SWR — making tab switches instant,
    // background refreshes non-destructive, and return visits cached.
    return <AdminDashboardClient initialTab={sp.tab || "command"} initialFilters={filters} initialView={sp.view || "overview"} initialMonRange={sp.mrange || "24h"} />;
  }

  // ── Team leader: personal dashboard ──
  const acronym = (session.user as { acronym?: string }).acronym || "";

  await connectDB();
  // Cards only — project the few fields they render (see events/page.tsx)
  const CARD_FIELDS =
    "name type date endDate location country status ownerId ownerAcronym teamLeaders photographers shareSlug";
  const events = (await Event.find({ $or: [{ ownerId: session.user.id }, { teamLeaders: session.user.id }] }).select(CARD_FIELDS).sort({ date: -1 }).lean()).map(
    (e) => serializeEvent(e)
  );

  const upcoming = events.filter((e) => e.status !== "archived" && e.status !== "completed");
  const past = events.filter((e) => e.status === "archived" || e.status === "completed");

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Dashboard</h1>
          <p className="text-sm text-slate-500">
            Welcome back, {session.user.name} ({acronym})
          </p>
        </div>
        <Link href="/events/new">
          <Button variant="accent">
            <Plus size={16} /> Create Event
          </Button>
        </Link>
      </div>

      <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">
        My Events
      </h2>

      {events.length === 0 ? (
        <Empty
          icon={<CalendarDays size={28} />}
          title="No events yet"
          hint="Create your first event to start organizing venue info, photographers, positions and files."
          action={
            <Link href="/events/new">
              <Button variant="accent" size="sm">
                <Plus size={14} /> Create Event
              </Button>
            </Link>
          }
        />
      ) : (
        <div className="space-y-6">
          <EventGrid events={upcoming} />
          {past.length > 0 && (
            <>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Completed / Archived
              </h2>
              <EventGrid events={past} dim />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function EventGrid({ events, dim }: { events: EventDTO[]; dim?: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {events.map((e) => (
        <EventCard key={e.id} event={e} dim={dim} />
      ))}
    </div>
  );
}
