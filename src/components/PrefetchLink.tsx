"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef } from "react";

/**
 * Bounded intent-based prefetching. Automatic viewport prefetching is
 * disabled deliberately: a long event list would otherwise fan out one shell
 * request per visible card. A pointer hovering or touching a specific card is
 * a far stronger navigation signal — warming that single route then overlaps
 * the server round trip with the user's own click latency, so navigation
 * feels substantially faster. Cost is bounded to one event per user gesture —
 * never a fan-out.
 */
export default function PrefetchLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const warmed = useRef(false);
  const warm = useCallback(() => {
    if (warmed.current) return;
    warmed.current = true;
    try {
      router.prefetch(href);
    } catch {
      // prefetch is a hint — never block navigation on it
    }
  }, [router, href]);
  return (
    <Link href={href} prefetch={false} className={className} onMouseEnter={warm} onTouchStart={warm} onFocus={warm}>
      {children}
    </Link>
  );
}
