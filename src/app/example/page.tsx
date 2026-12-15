import Link from "next/link";
import type { Metadata } from "next";
import { bestofThumb } from "@/lib/bestof";
import { loadExampleSections } from "@/lib/example";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Into Sportograf",
  description: "understanding on what we're doing",
  openGraph: {
    title: "Into Sportograf",
    description: "understanding on what we're doing",
    images: ["https://www.sportograf.com/images/sg-logo-new-no-text.png"],
  },
  twitter: {
    card: "summary",
    title: "Into Sportograf",
    description: "understanding on what we're doing",
    images: ["https://www.sportograf.com/images/sg-logo-new-no-text.png"],
  },
};

/** Public index — pick an event type to see what great coverage looks like. */
export default async function ExampleIndex() {
  const sections = await loadExampleSections();

  return (
    <div className="min-h-svh bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 px-4 py-8 sm:px-8 sm:py-10">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="https://www.sportograf.com/images/sg-logo-new-no-text.png" alt="Sportograf logo" className="h-8 w-auto rounded" />
            <span className="text-xs font-bold uppercase tracking-widest text-yellow-400">Sportograf</span>
          </div>
          <h1 className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">
            Welcome to Sportograf!
          </h1>
          <div className="mt-5 space-y-4 text-sm leading-relaxed text-slate-300 sm:text-[15px]">
            <p>
              We are an international sports photography team, capturing some of the most exciting
              sporting events around the world. From local running races to world-class competitions,
              from muddy obstacle courses to massive indoor fitness arenas, our mission is to turn
              unforgettable sporting moments into lasting memories.
            </p>
            <p>
              But we are more than just photographers taking pictures. We are part of the event
              experience. We work together with event organizers, coordinate photography teams, cover
              race courses and competition venues, and use our technology to help athletes find and
              relive their special moments through our online photo platform.
            </p>
            <p>
              As a Sportograf photographer, you might find yourself photographing an IRONMAN athlete
              crossing the finish line after hours of racing, a Spartan competitor crawling through
              the mud, thousands of runners filling the streets of a marathon, or HYROX athletes
              pushing themselves to their absolute limits. Every event is different, and every event
              brings its own challenges, atmosphere, and excitement.
            </p>
            <p>
              Expect early mornings, long working days, crowded venues, unpredictable weather,
              challenging shooting conditions, and sometimes intense pressure. We value photographers
              who are prepared, creative, reliable, adaptable, and passionate about what they do.
              Technical skills matter, but communication, teamwork, and a positive attitude are
              equally important. You are not working alone; you are part of a larger team, and every
              photographer contributes to the final result.
            </p>
            <p>
              Whether you are an experienced sports photographer or just starting your journey with
              Sportograf, there is always something new to learn. Every event is an opportunity to
              improve your skills, meet new people, explore new places, and become part of incredible
              sporting experiences.
            </p>
            <div className="rounded-xl border border-yellow-400/30 bg-yellow-400/5 p-4">
              <p className="font-bold text-yellow-300">Curious about what we actually photograph?</p>
              <p className="mt-1.5">
                Explore the example galleries below to get a better understanding of what we do across
                different types of events, the moments we aim to capture, and the photography styles
                you can expect in each discipline.
              </p>
              <p className="mt-1.5">
                Take your time, browse the galleries, and get inspired. You might discover a whole
                new side of sports photography!
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
        {sections.length === 0 && (
          <p className="py-16 text-center text-sm text-slate-500">
            No reference galleries yet — check back soon.
          </p>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sections.map((s) => (
            <Link
              key={s.type}
              href={`/example/${s.slug}`}
              className="group overflow-hidden rounded-xl border border-slate-800 bg-slate-900 transition hover:border-slate-600"
            >
              <div className="relative aspect-[16/9] overflow-hidden bg-slate-800">
                {s.images[0] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={bestofThumb(s.images[0])}
                    alt={`${s.type} reference photo`}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-slate-600">
                    photos coming soon
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 px-3 pb-2 pt-8" style={{ background: "linear-gradient(to top, rgba(2,6,23,0.9) 0%, rgba(2,6,23,0.65) 30%, rgba(2,6,23,0.32) 55%, rgba(2,6,23,0.1) 78%, transparent 100%)" }}>
                  <h2 className="text-base font-extrabold uppercase tracking-wide text-white">
                    {s.type}
                  </h2>
                </div>
              </div>
              <div className="flex items-center justify-between px-3 py-2.5">
                <p className="line-clamp-2 text-xs text-slate-400">
                  {s.description.trim() || "Reference gallery"}
                </p>
                {s.images.length > 0 && (
                  <span className="ml-2 shrink-0 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                    {s.images.length} photos
                  </span>
                )}
              </div>
            </Link>
          ))}
        </div>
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
