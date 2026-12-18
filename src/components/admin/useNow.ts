"use client";

import { useEffect, useState } from "react";

/** React-compiler-safe clock: Date.now() may not be read during render, so
    time-dependent UI derives from this state value instead. Updates every
    `interval` ms; initial value is null so first paint matches SSR. */
export function useNow(interval = 30000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // first read deferred to a callback — synchronous setState in the effect
    // body is a cascading-render antipattern, timer callbacks are fine
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), interval);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [interval]);
  return now;
}
