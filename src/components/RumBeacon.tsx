"use client";

/**
 * Real-user monitoring beacon. Lightweight by design:
 *  - web-vitals library (~2KB) for LCP/FCP/INP/CLS/TTFB
 *  - route-change timing measured from user click to meaningful paint
 *    (first contentful paint of the destination via requestAnimationFrame
 *    after the pathname actually changes — not just the URL flip)
 *  - window error / unhandledrejection listeners
 *  - sampling applied client-side; delivery via sendBeacon (never blocks,
 *    survives page unload). No page content, no keystrokes, no ids beyond
 *    coarse route patterns are collected.
 */
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { onLCP, onFCP, onINP, onCLS, onTTFB } from "web-vitals";

const SAMPLE = 0.5; // must mirror server default; client-side pre-filter keeps volume honest

function device(): string {
  if (typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  if (/tablet|ipad/i.test(ua)) return "tablet";
  if (/mobi|android|iphone/i.test(ua)) return "mobile";
  return "desktop";
}
function browser(): string {
  if (typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  if (/edg\//i.test(ua)) return "edge";
  if (/chrome|crios/i.test(ua)) return "chrome";
  if (/safari/i.test(ua) && !/chrome/i.test(ua)) return "safari";
  if (/firefox|fxios/i.test(ua)) return "firefox";
  return "other";
}
function normRoute(path: string): string {
  // collapse ids/slugs into params — cardinality control, and we never send
  // concrete event identifiers in RUM
  return path
    .replace(/\/e\/[^/]+/g, "/e/[slug]")
    .replace(/\/[0-9a-f]{24}(?=\/|$)/g, "/[id]")
    .replace(/\/events\/[^/]+/g, "/events/[id]") || "/";
}

function send(payload: Record<string, unknown>) {
  try {
    const body = JSON.stringify(payload);
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/telemetry/rum", new Blob([body], { type: "application/json" }));
    } else {
      fetch("/api/telemetry/rum", { method: "POST", body, keepalive: true }).catch(() => {});
    }
  } catch {
    // monitoring must never break the app
  }
}

export function RumBeacon() {
  const pathname = usePathname();
  const sampled = useRef<boolean | null>(null);
  // sampling decision must not run during render (impure) — decide once in an effect
  useEffect(() => {
    if (sampled.current === null) sampled.current = Math.random() < SAMPLE;
  }, []);
  const navStart = useRef<{ t: number; from: string } | null>(null);
  const prevPath = useRef<string | null>(null);

  // capture click time on internal links — the honest start of client navigation
  useEffect(() => {
    if (!sampled.current) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.("a[href]");
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (href.startsWith("/")) {
        navStart.current = { t: performance.now(), from: normRoute(window.location.pathname) };
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // web vitals — reported once per page load (library handles batching/attribution)
  useEffect(() => {
    if (!sampled.current) return;
    const route = normRoute(window.location.pathname);
    const base = { route, device: device(), browser: browser() };
    const report = (name: string) => (metric: { value: number }) =>
      send({ type: "web-vital", name, value: Math.round(metric.value * 100) / 100, ...base });
    onLCP(report("LCP"), { reportAllChanges: false });
    onFCP(report("FCP"));
    onINP(report("INP"), { reportAllChanges: false });
    onCLS(report("CLS"), { reportAllChanges: false });
    onTTFB(report("TTFB"));
  }, []);

  // js errors + unhandled rejections
  useEffect(() => {
    if (!sampled.current) return;
    const route = () => normRoute(window.location.pathname);
    const onErr = (e: ErrorEvent) => {
      send({ type: "js-error", name: (e.message || "error").slice(0, 200), value: 1, route: route(), device: device(), browser: browser() });
    };
    const onRej = (e: PromiseRejectionEvent) => {
      const msg = e.reason instanceof Error ? e.reason.message : String(e.reason);
      send({ type: "js-error", name: `unhandledrejection: ${msg}`.slice(0, 200), value: 1, route: route(), device: device(), browser: browser() });
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  // route-change completion: measure click → pathname-changed + two frames
  // (destination content actually painting), not just the URL flip.
  useEffect(() => {
    if (!sampled.current) return;
    if (prevPath.current === null) {
      prevPath.current = pathname;
      return;
    }
    const pending = navStart.current;
    prevPath.current = pathname;
    if (!pending) return;
    navStart.current = null;
    const started = pending.t;
    // wait for paint of the new route
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const dur = performance.now() - started;
        if (dur < 30000) {
          send({
            type: "navigation",
            name: `${pending.from} → ${normRoute(pathname)}`,
            value: Math.round(dur),
            route: normRoute(pathname),
            navType: "client",
            device: device(),
            browser: browser(),
          });
        }
      });
    });
  }, [pathname]);

  return null;
}
