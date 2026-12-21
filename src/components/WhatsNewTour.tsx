"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { X, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { appPortalTarget } from "@/lib/portal";
import type { ReleaseConfig, ReleaseFrame } from "@/lib/release";

/**
 * Release-agnostic What's New tour. Content, assets and destinations come
 * entirely from the release configuration — a future release only needs a
 * new config object and new images.
 *
 * Accessibility: role=dialog modal semantics, focus trap with restoration,
 * Escape/arrow keyboard control, reduced-motion support, lazy slide assets.
 * Rendered through a portal so no parent transform/stacking context clips it.
 */

function Frame({ frame, eager }: { frame: ReleaseFrame; eager: boolean }) {
  return (
    <figure
      className="absolute m-0"
      style={{ left: `${frame.x}%`, top: `${frame.y}%`, width: `${frame.w}%` }}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-lg shadow-slate-900/10",
          frame.ring && "ring-2 ring-blue-500/50 ring-offset-2 ring-offset-white"
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- release assets are pre-optimized fixed-size JPEGs */}
        <img
          src={frame.src}
          alt={frame.alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          className="block h-auto w-full"
        />
        {(frame.caption || frame.hyroxTag) && (
          <figcaption className="absolute bottom-1.5 left-1.5 hidden items-center gap-1 min-[560px]:flex">
            {frame.caption && (
              <span className="rounded-full bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium tracking-wide text-white backdrop-blur-sm">
                {frame.caption}
              </span>
            )}
            {frame.hyroxTag && (
              <span className="rounded-full bg-blue-600/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                HYROX
              </span>
            )}
          </figcaption>
        )}
      </div>
    </figure>
  );
}

export default function WhatsNewTour({
  release,
  onClose,
  onNavigateTutorial,
}: {
  release: ReleaseConfig;
  /** every exit path (complete, skip, close, escape) — exactly once */
  onClose: (outcome: "completed" | "dismissed") => void;
  onNavigateTutorial?: () => void;
}) {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const closedRef = useRef(false);
  const slides = release.slides;
  const slide = slides[index];
  const last = index === slides.length - 1;

  const finish = useCallback(
    (outcome: "completed" | "dismissed") => {
      if (closedRef.current) return;
      closedRef.current = true;
      onClose(outcome);
    },
    [onClose]
  );

  const go = useCallback(
    (next: number) => setIndex((i) => Math.max(0, Math.min(slides.length - 1, next ?? i))),
    [slides.length]
  );

  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    // initial focus lands on the dialog itself so Escape/arrows work immediately
    const t = setTimeout(() => dialogRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        finish("dismissed");
        return;
      }
      if (e.key === "ArrowRight") {
        if (!last) setIndex((i) => Math.min(slides.length - 1, i + 1));
        else finish("completed");
        return;
      }
      if (e.key === "ArrowLeft") {
        setIndex((i) => Math.max(0, i - 1));
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        // focus trap — cycle within the dialog
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, [tabindex]:not([tabindex="-1"])'
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const lastEl = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && active === first) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && active === lastEl) {
          e.preventDefault();
          first.focus();
        } else if (!dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [finish, last, slides.length]);

  // restore focus when the dialog unmounts
  useEffect(() => {
    return () => {
      const el = restoreFocusRef.current;
      if (el instanceof HTMLElement) el.focus();
    };
  }, []);

  // preload the next slide's images so stepping feels instant without
  // eagerly loading every asset on initial dashboard render
  useEffect(() => {
    const next = slides[index + 1];
    if (!next) return;
    for (const f of next.frames) {
      const img = new window.Image();
      img.src = f.src;
    }
  }, [index, slides]);

  function runAction(kind: "next" | "tutorial" | "close" | "skip") {
    if (kind === "next") {
      if (!last) setIndex((i) => i + 1);
      else finish("completed");
      return;
    }
    if (kind === "tutorial") {
      finish("completed");
      if (onNavigateTutorial) onNavigateTutorial();
      else router.push(release.tutorialHref);
      return;
    }
    // skip/close are intentional dismissals — both acknowledge the release
    finish(kind === "close" && last ? "completed" : "dismissed");
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6"
      role="presentation"
    >
      <div className="absolute inset-0 bg-slate-950/45 backdrop-blur-[2px]" aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`What's new in SGTool ${release.version}`}
        tabIndex={-1}
        className="tour-dialog relative flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl outline-none"
      >
        {/* header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="rounded-md bg-blue-600 px-2 py-0.5 text-xs font-bold tracking-wide text-white">
              {release.version}
            </span>
            <span className="hidden truncate text-xs font-medium text-slate-400 sm:inline">
              {release.title}
            </span>
          </div>
          <button
            onClick={() => finish("dismissed")}
            aria-label="Close tour"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <X size={17} />
          </button>
        </div>

        {/* scrollable body — the modal itself never causes page scroll */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {/* visual area — fixed aspect keeps the modal stable across slides */}
          <div className="px-4 pt-4 sm:px-6">
            <div className="relative w-full" style={{ paddingTop: "62%" }} aria-hidden={false}>
              <div className="absolute inset-0 overflow-hidden rounded-lg bg-gradient-to-b from-slate-50 to-slate-100/60">
                <div key={slide.id} className="tour-slide-visual absolute inset-0">
                  {slide.frames.map((f, fi) => (
                    <Frame key={`${slide.id}-${fi}`} frame={f} eager={index === 0} />
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* copy */}
          <div key={`copy-${slide.id}`} className="tour-slide-copy px-4 pb-2 pt-4 sm:px-6">
            <h2 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
              {slide.headline}
            </h2>
            <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-slate-600">
              {slide.description}
            </p>
            {slide.points && slide.points.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {slide.points.map((p) => (
                  <li
                    key={p}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600"
                  >
                    {p}
                  </li>
                ))}
              </ul>
            )}
            {slide.footnote && (
              <p className="mt-2.5 text-xs leading-relaxed text-slate-400">{slide.footnote}</p>
            )}
          </div>
        </div>

        {/* footer — progress + navigation always reachable */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-1.5" aria-label={`Slide ${index + 1} of ${slides.length}`}>
            {slides.map((s, i) => (
              <span
                key={s.id}
                className={cn(
                  "h-1.5 rounded-full transition-all duration-150",
                  i === index ? "w-5 bg-blue-600" : "w-1.5 bg-slate-200"
                )}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button
                onClick={() => go(index - 1)}
                className="flex h-9 items-center gap-1 rounded-md px-2.5 text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <ChevronLeft size={15} /> Back
              </button>
            )}
            {slide.secondaryAction && !(last && slide.secondaryAction.kind === "skip") && (
              <button
                onClick={() => runAction(slide.secondaryAction!.kind)}
                className="flex h-9 items-center rounded-md px-3 text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                {slide.secondaryAction.label}
              </button>
            )}
            <button
              onClick={() => runAction(slide.primaryAction?.kind || (last ? "close" : "next"))}
              className="flex h-9 items-center gap-1.5 rounded-md bg-blue-600 px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-700"
            >
              {slide.primaryAction?.label || (last ? "Done" : "Next")}
              {(slide.primaryAction?.kind || "next") === "next" && <ChevronRight size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>,
    appPortalTarget()!
  );
}
