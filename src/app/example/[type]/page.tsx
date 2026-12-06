import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { slugify } from "@/lib/utils";
import { loadExampleSections } from "@/lib/example";
import ExampleGallery from "./ExampleGallery";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: { params: Promise<{ type: string }> }): Promise<Metadata> {
  const { type } = await props.params;
  const label = type.replace(/-/g, " ");
  return {
    title: `Into Sportograf — ${label}`,
    description: "understanding on what we're doing",
    openGraph: {
      title: `Into Sportograf — ${label}`,
      description: "understanding on what we're doing",
      images: ["https://www.sportograf.com/images/sg-logo-new-no-text.png"],
    },
    twitter: {
      card: "summary",
      title: `Into Sportograf — ${label}`,
      description: "understanding on what we're doing",
      images: ["https://www.sportograf.com/images/sg-logo-new-no-text.png"],
    },
  };
}

/** Public per-type gallery — full description + every reference photo. */
export default async function ExampleTypePage(props: { params: Promise<{ type: string }> }) {
  const { type: slug } = await props.params;
  const sections = await loadExampleSections();
  const section = sections.find((s) => s.slug === slug || slugify(s.type) === slug);
  if (!section) notFound();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-6xl">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="https://www.sportograf.com/images/sg-logo-new-no-text.png" alt="Sportograf logo" className="mb-2 h-8 w-auto rounded" />
          <Link
            href="/example"
            className="flex w-fit items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white"
          >
            <ArrowLeft size={13} /> All event types
          </Link>
          <h1 className="mt-2 text-2xl font-black uppercase tracking-tight sm:text-3xl">
            {section.type}
          </h1>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
        {section.description.trim() && (
          <p className="mb-6 max-w-3xl whitespace-pre-wrap text-sm leading-relaxed text-slate-300">
            {section.description}
          </p>
        )}
        {section.images.length > 0 ? (
          <ExampleGallery images={section.images} label={section.type} />
        ) : (
          <p className="py-16 text-center text-sm text-slate-500">
            No photos yet for this event type — check back soon.
          </p>
        )}
      </main>

      <footer className="border-t border-slate-800 px-4 py-6 text-center text-xs text-slate-500 sm:px-8">
        Powered by{" "}
        <Link href="/" className="font-semibold text-slate-300 hover:text-white">
          Sportograf TL Tool
        </Link>
      </footer>
    </div>
  );
}
