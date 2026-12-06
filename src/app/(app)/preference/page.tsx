import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { connectDB } from "@/lib/db";
import { Preference } from "@/lib/models";
import PreferenceClient from "./PreferenceClient";

export const dynamic = "force-dynamic";

export default async function PreferencePage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if ((session.user as { role?: string }).role !== "admin") redirect("/dashboard");

  await connectDB();
  const prefs = await Preference.find({}).lean();
  const initial = prefs.map((p) => ({
    type: p.type as string,
    description: (p.description as string) || "",
    links: ((p.links as { url?: string; link?: string; images?: string[]; error?: string }[]) || []).map((l) => ({
      url: l.url || "",
      link: l.link || "",
      images: l.images || [],
      error: l.error,
    })),
  }));

  return <PreferenceClient initial={JSON.parse(JSON.stringify(initial))} />;
}
